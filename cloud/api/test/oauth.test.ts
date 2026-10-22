import { describe, expect, it } from "vitest";
import { OAUTH_COOKIE, OAUTH_STATE_TTL_MS } from "../src/auth/oauth.js";
import { SESSION_COOKIE } from "../src/context.js";
import { sha256B64url } from "../src/crypto.js";
import { email, harness, WEB } from "./harness.js";

function providerFetch(addr: string, opts: { verified?: boolean } = {}) {
  return async (url: string): Promise<Response> => {
    if (url.includes("oauth2.googleapis.com/token") || url.includes("github.com/login/oauth/access_token")) {
      return Response.json({ access_token: "at_123", token_type: "bearer" });
    }
    if (url.includes("openidconnect.googleapis.com")) {
      return Response.json({ sub: `g-${addr}`, email: addr, email_verified: opts.verified ?? true, name: "Maya Lee" });
    }
    if (url === "https://api.github.com/user") return Response.json({ id: 4242, login: "maya", name: null });
    if (url === "https://api.github.com/user/emails") {
      return Response.json([
        { email: "old@example.com", primary: false, verified: false },
        { email: addr, primary: true, verified: opts.verified ?? true },
      ]);
    }
    return new Response("not found", { status: 404 });
  };
}

async function start(h: ReturnType<typeof harness>, provider: string) {
  const res = await h.req("GET", `/v1/auth/oauth/${provider}/start?next=/problems`);
  expect(res.status).toBe(302);
  const loc = new URL(res.headers.get("location") ?? "");
  return { loc, state: loc.searchParams.get("state") ?? "" };
}

describe("OAuth sign-in (Google, GitHub) with PKCE and state", () => {
  it("lists only the providers this server is set up for (regression: prod showed buttons that failed)", async () => {
    const off = await harness().req("GET", "/v1/auth/oauth/providers");
    expect(off.status).toBe(200);
    expect(await off.json()).toEqual({ providers: [] });
    const on = await harness({ oauth: true }).req("GET", "/v1/auth/oauth/providers");
    expect(await on.json()).toEqual({ providers: ["google", "github"] });
  });

  it("redirects with S256 PKCE and a state bound to a cookie", async () => {
    const h = harness({ oauth: true });
    const { loc, state } = await start(h, "google");
    expect(loc.origin + loc.pathname).toBe("https://accounts.google.com/o/oauth2/v2/auth");
    expect(loc.searchParams.get("code_challenge_method")).toBe("S256");
    expect(loc.searchParams.get("code_challenge")).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(loc.searchParams.get("redirect_uri")).toBe("http://localhost:8787/v1/auth/oauth/google/callback");
    expect(state).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(h.jar.get(OAUTH_COOKIE)).toBe(state);
  });

  it("completes Google sign-in, sending the PKCE verifier that matches the challenge", async () => {
    const addr = email();
    const h = harness({ oauth: true, fetch: providerFetch(addr) });
    const { loc, state } = await start(h, "google");
    const cb = await h.req("GET", `/v1/auth/oauth/google/callback?code=c1&state=${state}`);
    expect(cb.status).toBe(302);
    expect(cb.headers.get("location")).toBe(`${WEB}/setup`);
    expect(h.jar.has(SESSION_COOKIE)).toBe(true);
    expect(h.jar.has(OAUTH_COOKIE)).toBe(false);

    const tokenCall = h.fetchCalls.find((f) => f.url.includes("/token"));
    const sent = new URLSearchParams(String(tokenCall?.init?.body));
    expect(sent.get("code")).toBe("c1");
    expect(await sha256B64url(sent.get("code_verifier") ?? "")).toBe(loc.searchParams.get("code_challenge"));

    // Second sign-in with the same Google identity is the same user, sent to `next`.
    h.jar.clear();
    const again = await start(h, "google");
    const cb2 = await h.req("GET", `/v1/auth/oauth/google/callback?code=c2&state=${again.state}`);
    expect(cb2.headers.get("location")).toBe(`${WEB}/problems`);
  });

  it("completes GitHub sign-in with the primary verified email", async () => {
    const addr = email();
    const h = harness({ oauth: true, fetch: providerFetch(addr) });
    const { state } = await start(h, "github");
    const cb = await h.req("GET", `/v1/auth/oauth/github/callback?code=c1&state=${state}`);
    expect(cb.headers.get("location")).toBe(`${WEB}/setup`);
    const me = (await (await h.req("GET", "/v1/me")).json()) as { user: { email: string } };
    expect(me.user.email).toBe(addr);
  });

  it("refuses a callback whose state doesn't match this browser's cookie", async () => {
    const h = harness({ oauth: true, fetch: providerFetch(email()) });
    await start(h, "google");
    const other = harness({ oauth: true });
    const { state: attackerState } = await start(other, "google");
    const cb = await h.req("GET", `/v1/auth/oauth/google/callback?code=c&state=${attackerState}`);
    expect(cb.headers.get("location")).toBe(`${WEB}/login?error=oauth_state`);
    expect(h.fetchCalls).toHaveLength(0);
  });

  it("refuses a missing cookie, a replayed state and an expired state", async () => {
    const h = harness({ oauth: true, fetch: providerFetch(email()) });
    const a = await start(h, "google");
    h.jar.delete(OAUTH_COOKIE);
    expect(
      (await h.req("GET", `/v1/auth/oauth/google/callback?code=c&state=${a.state}`)).headers.get("location"),
    ).toMatch(/oauth_state/);

    const b = await start(h, "google");
    await h.req("GET", `/v1/auth/oauth/google/callback?code=c&state=${b.state}`);
    h.jar.set(OAUTH_COOKIE, b.state);
    expect(
      (await h.req("GET", `/v1/auth/oauth/google/callback?code=c&state=${b.state}`)).headers.get("location"),
    ).toMatch(/oauth_state/);

    const c = await start(h, "google");
    h.clock.t += OAUTH_STATE_TTL_MS + 1;
    expect(
      (await h.req("GET", `/v1/auth/oauth/google/callback?code=c&state=${c.state}`)).headers.get("location"),
    ).toMatch(/oauth_state/);
  });

  it("refuses a state issued for another provider", async () => {
    const h = harness({ oauth: true, fetch: providerFetch(email()) });
    const { state } = await start(h, "google");
    const cb = await h.req("GET", `/v1/auth/oauth/github/callback?code=c&state=${state}`);
    expect(cb.headers.get("location")).toMatch(/oauth_state/);
  });

  it("refuses an unverified email", async () => {
    const h = harness({ oauth: true, fetch: providerFetch(email(), { verified: false }) });
    const { state } = await start(h, "google");
    const cb = await h.req("GET", `/v1/auth/oauth/google/callback?code=c&state=${state}`);
    expect(cb.headers.get("location")).toBe(`${WEB}/login?error=oauth_email_unverified`);
    expect(h.jar.has(SESSION_COOKIE)).toBe(false);
  });

  it("says plainly when a provider isn't configured", async () => {
    const h = harness();
    const res = await h.req("GET", "/v1/auth/oauth/github/start");
    expect(res.status).toBe(503);
    expect(((await res.json()) as { error: { message: string } }).error.message).toBe(
      "GitHub sign-in isn't set up on this server.",
    );
  });
});
