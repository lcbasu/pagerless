import { Hono } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import { z } from "zod";
import { type AppEnv, type Ctx, SIGNED_IN_HOME, safeNext } from "../context.js";
import { b64url, safeEqual, sha256B64url } from "../crypto.js";
import type { Config } from "../env.js";
import { ApiError } from "../errors.js";
import { completeSignIn } from "./session.js";

export const OAUTH_STATE_TTL_MS = 10 * 60_000;
export const OAUTH_COOKIE = "__Host-pl_oauth";

export type ProviderId = "google" | "github";

type Provider = {
  authorizeUrl: string;
  tokenUrl: string;
  scope: string;
  extraParams: Record<string, string>;
  credentials(config: Config): { clientId: string; clientSecret: string } | null;
  /** Returns a verified email or throws. */
  identify(accessToken: string, f: typeof fetch): Promise<{ subject: string; email: string; name: string | null }>;
};

const GoogleUser = z.object({
  sub: z.string(),
  email: z.string().email(),
  email_verified: z.boolean(),
  name: z.string().optional(),
});
const GithubUser = z.object({ id: z.number(), login: z.string(), name: z.string().nullable().optional() });
const GithubEmails = z.array(z.object({ email: z.string(), primary: z.boolean(), verified: z.boolean() }));
const TokenResponse = z.object({ access_token: z.string().min(1) });

async function getJson(f: typeof fetch, url: string, token: string): Promise<unknown> {
  const res = await f(url, {
    headers: { authorization: `Bearer ${token}`, accept: "application/json", "user-agent": "pagerless" },
  });
  if (!res.ok) throw new ApiError("upstream", "We couldn't read your profile from the sign-in provider.");
  return res.json();
}

export const PROVIDERS: Record<ProviderId, Provider> = {
  google: {
    authorizeUrl: "https://accounts.google.com/o/oauth2/v2/auth",
    tokenUrl: "https://oauth2.googleapis.com/token",
    scope: "openid email profile",
    extraParams: { prompt: "select_account" },
    credentials: (c) => c.google,
    async identify(token, f) {
      const u = GoogleUser.parse(await getJson(f, "https://openidconnect.googleapis.com/v1/userinfo", token));
      if (!u.email_verified) throw new ApiError("forbidden", "Your Google email isn't verified yet.");
      return { subject: u.sub, email: u.email, name: u.name ?? null };
    },
  },
  github: {
    authorizeUrl: "https://github.com/login/oauth/authorize",
    tokenUrl: "https://github.com/login/oauth/access_token",
    scope: "read:user user:email",
    extraParams: { allow_signup: "true" },
    credentials: (c) => c.github,
    async identify(token, f) {
      const u = GithubUser.parse(await getJson(f, "https://api.github.com/user", token));
      const emails = GithubEmails.parse(await getJson(f, "https://api.github.com/user/emails", token));
      const primary = emails.find((e) => e.primary && e.verified) ?? emails.find((e) => e.verified);
      if (!primary) throw new ApiError("forbidden", "Your GitHub account has no verified email.");
      return { subject: String(u.id), email: primary.email, name: u.name ?? u.login };
    },
  },
};

function providerOf(c: Ctx): [ProviderId, Provider, { clientId: string; clientSecret: string }] {
  const id = c.req.param("provider");
  if (id !== "google" && id !== "github") throw new ApiError("not_found", "Unknown sign-in provider.");
  const p = PROVIDERS[id];
  const creds = p.credentials(c.var.deps.config);
  const label = id === "google" ? "Google" : "GitHub";
  if (!creds) throw new ApiError("not_configured", `${label} sign-in isn't set up on this server.`);
  return [id, p, creds];
}

const redirectUri = (config: Config, id: ProviderId) => `${config.apiOrigin}/v1/auth/oauth/${id}/callback`;

export const oauthAuth = new Hono<AppEnv>();

/** Providers this server can sign in with, so the web shows only working buttons. */
export function configuredProviders(config: Config): ProviderId[] {
  return (Object.keys(PROVIDERS) as ProviderId[]).filter((id) => PROVIDERS[id].credentials(config) !== null);
}

oauthAuth.get("/providers", (c) => c.json({ providers: configuredProviders(c.var.deps.config) }));

oauthAuth.get("/:provider/start", async (c) => {
  const [id, p, creds] = providerOf(c);
  const { directory, random, now, config } = c.var.deps;
  const state = b64url(random(32));
  const verifier = b64url(random(32));
  await directory.putOAuthState({
    state,
    provider: id,
    verifier,
    next: safeNext(c.req.query("next")),
    expiresAt: now() + OAUTH_STATE_TTL_MS,
  });
  // Binds the flow to this browser: a callback carrying someone else's state is refused.
  setCookie(c, OAUTH_COOKIE, state, {
    httpOnly: true,
    secure: true,
    sameSite: "Lax",
    path: "/",
    maxAge: OAUTH_STATE_TTL_MS / 1000,
  });
  const url = new URL(p.authorizeUrl);
  const params: Record<string, string> = {
    client_id: creds.clientId,
    redirect_uri: redirectUri(config, id),
    response_type: "code",
    scope: p.scope,
    state,
    code_challenge: await sha256B64url(verifier),
    code_challenge_method: "S256",
    ...p.extraParams,
  };
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
  return c.redirect(url.toString(), 302);
});

oauthAuth.get("/:provider/callback", async (c) => {
  const { config } = c.var.deps;
  const fail = (code: string) => {
    deleteCookie(c, OAUTH_COOKIE, { path: "/", secure: true });
    return c.redirect(`${config.webOrigin}/login?error=${code}`, 302);
  };
  const [id, p, creds] = providerOf(c);
  const { directory, now, fetch: f } = c.var.deps;
  if (c.req.query("error")) return fail("oauth_denied");
  const state = c.req.query("state") ?? "";
  const code = c.req.query("code") ?? "";
  const cookieState = getCookie(c, OAUTH_COOKIE) ?? "";
  if (!state || !code || !cookieState || !safeEqual(state, cookieState)) return fail("oauth_state");
  const saved = await directory.takeOAuthState(state, now());
  if (!saved || saved.provider !== id) return fail("oauth_state");

  const tokenRes = await f(p.tokenUrl, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
    body: new URLSearchParams({
      grant_type: "authorization_code",
      code,
      redirect_uri: redirectUri(config, id),
      client_id: creds.clientId,
      client_secret: creds.clientSecret,
      code_verifier: saved.verifier,
    }),
  });
  const tokenJson = tokenRes.ok ? TokenResponse.safeParse(await tokenRes.json()) : null;
  if (!tokenJson?.success) return fail("oauth_exchange");

  let who: { subject: string; email: string; name: string | null };
  try {
    who = await p.identify(tokenJson.data.access_token, f);
  } catch (err) {
    return fail(err instanceof ApiError && err.code === "forbidden" ? "oauth_email_unverified" : "oauth_profile");
  }
  const res = await completeSignIn(c, {
    email: who.email,
    name: who.name,
    identity: { provider: id, subject: who.subject },
  });
  deleteCookie(c, OAUTH_COOKIE, { path: "/", secure: true });
  return c.redirect(`${config.webOrigin}${res.isNew ? "/setup" : (saved.next ?? SIGNED_IN_HOME)}`, 302);
});
