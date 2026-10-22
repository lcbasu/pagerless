import { Hono } from "hono";
import { z } from "zod";
import { type AppEnv, type Ctx, readJson, SIGNED_IN_HOME, safeNext } from "../context.js";
import { b64url, sha256Hex } from "../crypto.js";
import { ApiError, badRequest, forbidden } from "../errors.js";
import { sendAccountEmail } from "../mail.js";
import { completeSignIn, nativeSession, normalizeEmail } from "./session.js";

export const SIGNIN_TTL_MS = 15 * 60_000;
/** At most this many links per address per TTL window: stops mailbox flooding and token farming. */
export const SIGNIN_MAX_PER_WINDOW = 5;

const StartBody = z.object({ email: z.string().trim().email().max(254), next: z.string().max(300).optional() });
const VerifyJson = z.object({ token: z.string().min(20).max(100) });
const TOKEN_RE = /^[A-Za-z0-9_-]{20,100}$/;

/** Allowed origins for browser POSTs that start a session (blocks login CSRF). */
function originAllowed(c: Ctx, origin: string | undefined): boolean {
  const { config } = c.var.deps;
  return origin !== undefined && (origin === config.apiOrigin || config.webOrigins.includes(origin));
}

function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (ch) => `&#${ch.charCodeAt(0)};`);
}

export const emailAuth = new Hono<AppEnv>();

/** POST /v1/auth/email/start (phones, seed) and POST /v1/auth/email (web) both land here. */
export const startEmailSignIn = async (c: Ctx) => {
  const { directory, now, random, config } = c.var.deps;
  const body = await readJson(c, StartBody);
  const email = normalizeEmail(body.email);
  const at = now();
  if ((await directory.countSigninTokensSince(email, at - SIGNIN_TTL_MS)) >= SIGNIN_MAX_PER_WINDOW) {
    throw new ApiError(
      "rate_limited",
      "We've sent a few links already. Use the newest one, or try again in 15 minutes.",
    );
  }
  const token = b64url(random(32));
  await directory.createSigninToken({
    hash: await sha256Hex(token),
    email,
    next: safeNext(body.next),
    at,
    expiresAt: at + SIGNIN_TTL_MS,
  });
  const link = `${config.apiOrigin}/v1/auth/email/verify?token=${token}`;
  const sent = await sendAccountEmail(c.var.deps, {
    to: email,
    name: email,
    subject: "Your Pagerless sign-in link",
    body: "Tap the link to sign in. It works once and expires in 15 minutes. If you didn't ask for it, ignore this email.",
    link,
  });
  if (!sent.ok) throw new ApiError("upstream", "We couldn't send the email. Please try again in a minute.");
  // Same answer whether or not the address has an account: no account enumeration.
  return c.json({ sent: true, expiresInS: SIGNIN_TTL_MS / 1000 }, 202);
};
emailAuth.post("/start", startEmailSignIn);
emailAuth.post("/", startEmailSignIn);

/**
 * The emailed link lands here. GET never consumes the token (mail scanners prefetch links);
 * it shows one button that POSTs back.
 */
emailAuth.get("/verify", (c) => {
  const token = c.req.query("token") ?? "";
  if (!TOKEN_RE.test(token)) return c.html(page("This sign-in link is not valid.", null), 400);
  return c.html(page("Sign in to Pagerless", token));
});

emailAuth.post("/verify", async (c) => {
  const { directory, now, config } = c.var.deps;
  const isForm = (c.req.header("content-type") ?? "").includes("application/x-www-form-urlencoded");
  let token: string;
  if (isForm) {
    if (!originAllowed(c, c.req.header("origin"))) throw forbidden("This sign-in request came from another site.");
    const form = await c.req.parseBody();
    token = typeof form.token === "string" ? form.token : "";
  } else {
    const origin = c.req.header("origin");
    if (origin !== undefined && !originAllowed(c, origin))
      throw forbidden("This sign-in request came from another site.");
    const body = await readJson(c, VerifyJson);
    token = body.token;
  }
  if (!TOKEN_RE.test(token)) throw badRequest("This sign-in link is not valid.");

  const r = await directory.consumeSigninToken(await sha256Hex(token), now());
  if (!r.ok) {
    const message =
      r.reason === "expired"
        ? "This sign-in link has expired. Ask for a new one."
        : r.reason === "used"
          ? "This sign-in link was already used. Ask for a new one."
          : "This sign-in link is not valid.";
    if (isForm) return c.redirect(`${config.webOrigin}/login?error=link_${r.reason}`, 303);
    throw new ApiError("gone", message);
  }
  const res = await completeSignIn(c, { email: r.email, name: null, identity: null });
  if (isForm) {
    const dest = res.isNew ? "/setup" : (r.next ?? SIGNED_IN_HOME);
    return c.redirect(`${config.webOrigin}${dest}`, 303);
  }
  return c.json({
    user: res.user,
    isNew: res.isNew,
    next: res.isNew ? "/setup" : (r.next ?? SIGNED_IN_HOME),
    ...(await nativeSession(c, res.sessionToken, res.user.id)),
  });
});

function page(title: string, token: string | null): string {
  const form = token
    ? `<form method="post" action="/v1/auth/email/verify"><input type="hidden" name="token" value="${escapeHtml(token)}"><button type="submit">Continue</button></form>`
    : `<p>Ask for a new link from the sign-in page.</p>`;
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="referrer" content="strict-origin"><title>${escapeHtml(title)}</title><style>body{font-family:system-ui,sans-serif;max-width:420px;margin:15vh auto;padding:0 16px;text-align:center}button{font-size:1rem;padding:.75rem 1.5rem;border:1px solid #111;border-radius:8px;background:#111;color:#fff;cursor:pointer}</style></head><body><h1>${escapeHtml(title)}</h1>${form}</body></html>`;
}
