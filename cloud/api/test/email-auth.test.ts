import { describe, expect, it } from "vitest";
import { SIGNIN_MAX_PER_WINDOW, SIGNIN_TTL_MS } from "../src/auth/email.js";
import { SESSION_COOKIE } from "../src/context.js";
import { API, email, harness, WEB } from "./harness.js";

describe("email sign-in link", () => {
  it("sends one link through DELIVER email and signs a new user in with a strict session cookie", async () => {
    const h = harness();
    const addr = email();
    const start = await h.req("POST", "/v1/auth/email/start", { json: { email: addr.toUpperCase() } });
    expect(start.status).toBe(202);
    const sent = h.deliver.sent.at(-1);
    expect(sent?.channel.kind).toBe("email");
    // pl-deliver refuses empty ids (regression: sign-in mail was rejected as deliver.invalid).
    expect(sent?.accountId).not.toBe("");
    expect(sent?.problemId).not.toBe("");
    expect(sent?.person.email).toBe(addr);
    // Bugs #10, #16: the link opens the web app (and, as a universal link, the phone app).
    expect(sent?.deepLink).toMatch(new RegExp(`^${WEB}/auth/verify\\?token=[A-Za-z0-9_-]{43}$`));

    const res = await h.req("POST", "/v1/auth/email/verify", { json: { token: h.deliver.lastLinkToken() } });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { isNew: boolean; next: string; session?: unknown };
    expect(body.isNew).toBe(true);
    expect(body.next).toBe("/setup");
    // A browser (Origin sent) never sees the token in the body.
    expect(body.session).toBeUndefined();

    const cookie = res.headers.getSetCookie().find((c) => c.startsWith(`${SESSION_COOKIE}=`)) ?? "";
    expect(cookie).toMatch(/HttpOnly/i);
    expect(cookie).toMatch(/Secure/i);
    expect(cookie).toMatch(/SameSite=Lax/i);
    expect(cookie).toMatch(/Path=\//i);
    expect(cookie).not.toMatch(/Domain=/i);

    const me = (await (await h.req("GET", "/v1/me")).json()) as {
      user: { email: string };
      accounts: Array<{ accountId: string; personId: string; role: string }>;
    };
    expect(me.user.email).toBe(addr);
    expect(me.accounts).toHaveLength(1);
    expect(me.accounts[0]?.role).toBe("owner");
    // The owner is the first person to wake in their new AccountDO.
    const acc = h.account(me.accounts[0]?.accountId ?? "");
    expect(acc.people).toEqual([expect.objectContaining({ email: addr, role: "owner", order: 0 })]);
  });

  it("is single use", async () => {
    const h = harness();
    await h.req("POST", "/v1/auth/email/start", { json: { email: email() } });
    const token = h.deliver.lastLinkToken();
    expect((await h.req("POST", "/v1/auth/email/verify", { json: { token } })).status).toBe(200);
    const again = await h.req("POST", "/v1/auth/email/verify", { json: { token } });
    expect(again.status).toBe(410);
    expect(((await again.json()) as { error: { message: string } }).error.message).toMatch(/already used/);
  });

  it("expires after 15 minutes", async () => {
    const h = harness();
    await h.req("POST", "/v1/auth/email/start", { json: { email: email() } });
    h.clock.t += SIGNIN_TTL_MS;
    const res = await h.req("POST", "/v1/auth/email/verify", { json: { token: h.deliver.lastLinkToken() } });
    expect(res.status).toBe(410);
    expect(((await res.json()) as { error: { message: string } }).error.message).toMatch(/expired/);
  });

  it("old links: GET redirects to the web sign-in page and does not consume the link (bugs #10, #16)", async () => {
    // Regression (walkthrough, 22 Oct): old emails linked to the api's own unstyled page.
    const h = harness();
    await h.req("POST", "/v1/auth/email/start", { json: { email: email() } });
    const token = h.deliver.lastLinkToken();
    const page = await h.req("GET", `/v1/auth/email/verify?token=${token}`);
    expect(page.status).toBe(302);
    expect(page.headers.get("location")).toBe(`${WEB}/auth/verify?token=${token}`);
    const bad = await h.req("GET", "/v1/auth/email/verify?token=%3Cscript%3E");
    expect(bad.status).toBe(302);
    expect(bad.headers.get("location")).toBe(`${WEB}/auth/verify`);
    // Still unused: the form POST (kept for pages already open) signs in.
    const form = await h.req("POST", "/v1/auth/email/verify", { form: { token }, origin: API });
    expect(form.status).toBe(303);
    expect(form.headers.get("location")).toBe(`${WEB}/setup`);
  });

  it("a returning user lands on the dashboard, not the marketing page", async () => {
    // Regression (walkthrough, 22 Oct): returning users were sent to "/", which is the landing page.
    const h = harness();
    const addr = email();
    await h.req("POST", "/v1/auth/email/start", { json: { email: addr } });
    await h.req("POST", "/v1/auth/email/verify", { form: { token: h.deliver.lastLinkToken() }, origin: API });
    await h.req("POST", "/v1/auth/email/start", { json: { email: addr } });
    const again = await h.req("POST", "/v1/auth/email/verify", {
      form: { token: h.deliver.lastLinkToken() },
      origin: API,
    });
    expect(again.status).toBe(303);
    expect(again.headers.get("location")).toBe(`${WEB}/home`);
  });

  it("refuses a form POST from another site (login CSRF)", async () => {
    const h = harness();
    await h.req("POST", "/v1/auth/email/start", { json: { email: email() } });
    const res = await h.req("POST", "/v1/auth/email/verify", {
      form: { token: h.deliver.lastLinkToken() },
      origin: "https://evil.example",
    });
    expect(res.status).toBe(403);
  });

  it("rate-limits links per address", async () => {
    const h = harness();
    const addr = email();
    for (let i = 0; i < SIGNIN_MAX_PER_WINDOW; i++) {
      expect((await h.req("POST", "/v1/auth/email/start", { json: { email: addr } })).status).toBe(202);
    }
    const res = await h.req("POST", "/v1/auth/email/start", { json: { email: addr } });
    expect(res.status).toBe(429);
  });

  it("fails loudly when the email can't be sent", async () => {
    const h = harness();
    h.deliver.fail = true;
    const res = await h.req("POST", "/v1/auth/email/start", { json: { email: email() } });
    expect(res.status).toBe(502);
    const body = (await res.json()) as { error: { code: string; requestId: string } };
    expect(body.error.code).toBe("upstream");
    expect(body.error.requestId).toMatch(/^req_/);
  });

  it("gives phones (no Origin) a bearer session token", async () => {
    const h = harness();
    await h.req("POST", "/v1/auth/email/start", { json: { email: email() } });
    const res = await h.req("POST", "/v1/auth/email/verify", {
      json: { token: h.deliver.lastLinkToken() },
      origin: null,
    });
    const body = (await res.json()) as { session: { token: string; personId: string } };
    expect(body.session.token).toMatch(/^pls_/);
    expect(body.session.personId).toMatch(/^per_/);
    h.jar.clear();
    const me = await h.req("GET", "/v1/me", { headers: { authorization: `Bearer ${body.session.token}` } });
    expect(me.status).toBe(200);
    const out = await h.req("POST", "/v1/auth/sign-out", {
      headers: { authorization: `Bearer ${body.session.token}` },
      origin: null,
    });
    expect(out.status).toBe(200);
    const after = await h.req("GET", "/v1/me", { headers: { authorization: `Bearer ${body.session.token}` } });
    expect(after.status).toBe(401);
  });
});

describe("router basics", () => {
  it("returns JSON errors with the caller's request id", async () => {
    const h = harness();
    const res = await h.req("GET", "/v1/problems", { headers: { "x-request-id": "trace-12345678" } });
    expect(res.status).toBe(401);
    expect(res.headers.get("x-request-id")).toBe("trace-12345678");
    expect(await res.json()).toEqual({
      error: { code: "unauthorized", message: "Please sign in.", requestId: "trace-12345678" },
    });
  });

  it("allows CORS with credentials for the web app origin only", async () => {
    const h = harness();
    const ok = await h.req("OPTIONS", "/v1/problems", {
      headers: { origin: WEB, "access-control-request-method": "POST" },
    });
    expect(ok.headers.get("access-control-allow-origin")).toBe(WEB);
    expect(ok.headers.get("access-control-allow-credentials")).toBe("true");
    const bad = await h.req("OPTIONS", "/v1/problems", {
      headers: { origin: "https://evil.example", "access-control-request-method": "POST" },
    });
    expect(bad.headers.get("access-control-allow-origin")).toBeNull();
  });

  it("refuses cookie-authenticated writes from another origin (CSRF)", async () => {
    const h = harness();
    await h.signIn(email());
    const res = await h.req("POST", "/v1/rules/preset", {
      json: { preset: "careful" },
      origin: "https://evil.example",
    });
    expect(res.status).toBe(403);
  });

  it("forwards /ingest/* to pl-ingest without the prefix", async () => {
    const h = harness();
    const res = await h.req("POST", "/ingest/v1/events?x=1", { json: { events: [] }, origin: null });
    expect(res.status).toBe(202);
    expect(new URL(h.ingestCalls[0]?.url ?? "").pathname).toBe("/v1/events");
    expect(new URL(h.ingestCalls[0]?.url ?? "").search).toBe("?x=1");
  });
});
