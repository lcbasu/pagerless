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
  // The web app's page (bugs #10, #16); on a phone with the app installed it opens as a universal link.
  const link = `${config.webOrigin}/auth/verify?token=${token}`;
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
 * Links emailed before bug #10 land here. GET never consumes the token (mail scanners prefetch
 * links); it sends the browser to the web app's sign-in page, which POSTs the token back.
 */
emailAuth.get("/verify", (c) => {
  const token = c.req.query("token") ?? "";
  const base = `${c.var.deps.config.webOrigin}/auth/verify`;
  return c.redirect(TOKEN_RE.test(token) ? `${base}?token=${token}` : base, 302);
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
