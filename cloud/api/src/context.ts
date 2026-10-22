import { type AccountErrorCode, accountErrorCode, CLI_TOKEN_PREFIX } from "@pagerless/schema";
import type { Context } from "hono";
import { getCookie } from "hono/cookie";
import type { z } from "zod";
import { sha256Hex } from "./crypto.js";
import type { Role, User } from "./directory.js";
import type { Deps, Env } from "./env.js";
import { ApiError, badRequest, type ErrorCode, forbidden, unauthorized, zodIssues } from "./errors.js";

export const SESSION_COOKIE = "__Host-pl_session";
export const SESSION_PREFIX = "pls_";
export const API_TOKEN_PREFIX = "plt_";
export const ACCOUNT_HEADER = "x-pagerless-account";

export type Principal =
  | { kind: "user"; user: User; sessionHash: string; via: "cookie" | "bearer" }
  | { kind: "token"; tokenId: string; accountId: string; name: string }
  /** `npx pagerless connect` after an owner approved it with their passkey: one account, connect routes only, 1 h. */
  | { kind: "cli"; grantId: string; accountId: string; userId: string; repo: string | null };

export type AccountCtx = {
  accountId: string;
  /** null for agent tokens: they are not people. */
  personId: string | null;
  role: Role | "agent";
  /** Who to record in audit entries: a person id or `agent:<tokenId>`. */
  actor: string;
};

export type Vars = { deps: Deps; requestId: string; principal: Principal | null };
export type AppEnv = { Bindings: Env; Variables: Vars };
export type Ctx = Context<AppEnv>;

/** Reads the caller from a session cookie, `Bearer pls_…` (phones) or `Bearer plt_…` (agents). */
export async function loadPrincipal(c: Ctx): Promise<Principal | null> {
  const { directory, now } = c.var.deps;
  const auth = c.req.header("authorization");
  const bearer = auth?.startsWith("Bearer ") ? auth.slice(7).trim() : null;
  if (bearer?.startsWith(API_TOKEN_PREFIX)) {
    const t = await directory.resolveApiToken(await sha256Hex(bearer), now());
    if (!t) throw unauthorized("This API token is not valid or was revoked.");
    return { kind: "token", tokenId: t.id, accountId: t.accountId, name: t.name };
  }
  if (bearer?.startsWith(CLI_TOKEN_PREFIX)) {
    const g = await directory.resolveCliToken(await sha256Hex(bearer), now());
    if (!g) throw unauthorized("This terminal sign-in has expired. Run npx pagerless connect again.");
    return { kind: "cli", grantId: g.grantId, accountId: g.accountId, userId: g.userId, repo: g.repo };
  }
  const raw = bearer ?? getCookie(c, SESSION_COOKIE) ?? null;
  if (!raw?.startsWith(SESSION_PREFIX)) return null;
  const hash = await sha256Hex(raw);
  const s = await directory.getSession(hash, now());
  if (!s) return null;
  return { kind: "user", user: s.user, sessionHash: hash, via: bearer ? "bearer" : "cookie" };
}

export function requireUser(c: Ctx): Extract<Principal, { kind: "user" }> {
  const p = c.var.principal;
  if (!p) throw unauthorized();
  if (p.kind !== "user") throw forbidden("This needs a person signed in, not an API token.");
  return p;
}

/**
 * Resolves and authorizes the account for this request. Every account route calls this first.
 * People pick an account with the X-Pagerless-Account header (default: their first account).
 */
export async function requireAccount(
  c: Ctx,
  opts: { humanOnly?: boolean; ownerOnly?: boolean } = {},
): Promise<AccountCtx> {
  const p = c.var.principal;
  if (!p) throw unauthorized();
  if (p.kind === "token") {
    if (opts.humanOnly || opts.ownerOnly) throw forbidden("This needs a person signed in, not an API token.");
    return { accountId: p.accountId, personId: null, role: "agent", actor: `agent:${p.tokenId}` };
  }
  if (p.kind === "cli") {
    if (opts.humanOnly) throw forbidden("Do this from the Pagerless app, not the terminal.");
    // The approving owner's own membership, re-read each time: a demoted owner's CLI loses owner rights.
    const m = (await c.var.deps.directory.listMemberships(p.userId)).find((x) => x.accountId === p.accountId);
    if (!m) throw forbidden("You are no longer a member of this account.");
    if (opts.ownerOnly && m.role !== "owner") throw forbidden("Only the account owner can do this.");
    return { accountId: m.accountId, personId: m.personId, role: m.role, actor: `cli:${p.grantId}` };
  }
  const memberships = await c.var.deps.directory.listMemberships(p.user.id);
  const wanted = c.req.header(ACCOUNT_HEADER);
  const m = wanted ? memberships.find((x) => x.accountId === wanted) : memberships[0];
  if (!m) throw forbidden(wanted ? "You are not a member of this account." : "You don't belong to an account yet.");
  if (opts.ownerOnly && m.role !== "owner") throw forbidden("Only the account owner can do this.");
  return { accountId: m.accountId, personId: m.personId, role: m.role, actor: m.personId };
}

export function personOf(a: AccountCtx): string {
  if (!a.personId) throw forbidden("This needs a person signed in, not an API token.");
  return a.personId;
}

export async function readJson<S extends z.ZodType>(c: Ctx, schema: S): Promise<z.infer<S>> {
  let raw: unknown;
  try {
    raw = await c.req.json();
  } catch {
    throw badRequest("The request body must be JSON.");
  }
  const r = schema.safeParse(raw);
  if (!r.success) throw badRequest("Some fields are missing or not valid.", zodIssues(r.error));
  return r.data;
}

export function parseQuery<S extends z.ZodType>(c: Ctx, schema: S): z.infer<S> {
  const r = schema.safeParse(c.req.query());
  if (!r.success) throw badRequest("Some query parameters are not valid.", zodIssues(r.error));
  return r.data;
}

/**
 * Plain-words answers for typed AccountDO errors (AccountError codes travel in the message across RPC).
 * Approval codes use the `challenge_*` names the phone and web clients switch on.
 */
const ACCOUNT_ERRORS: Record<AccountErrorCode, [ErrorCode, string, string]> = {
  not_found: ["not_found", "not_found", "We couldn't find that."],
  invalid_input: ["bad_request", "bad_request", "Some fields are not valid."],
  invalid_state: ["conflict", "invalid_state", "This has already changed. Refresh to see where it is now."],
  approval_missing: ["conflict", "challenge_missing", "Ask for a new approval first, then try again."],
  approval_expired: ["gone", "challenge_expired", "This approval request expired. Ask again."],
  approval_replayed: ["conflict", "challenge_used", "This approval was already used."],
  approval_mismatch: ["bad_request", "challenge_mismatch", "This approval was for a different fix."],
  passkey_required: ["forbidden", "passkey_required", "This fix needs your passkey (Face ID or fingerprint)."],
  proof_invalid: ["forbidden", "proof_invalid", "The passkey check failed. Please try again."],
};

/**
 * Wraps AccountDO / deliver RPC. Typed AccountDO errors become their HTTP status with plain words;
 * anything else becomes a clear 502, never a hang or a raw stack.
 */
export async function upstream<T>(c: Ctx, what: string, fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (err) {
    if (err instanceof ApiError) throw err;
    const code = accountErrorCode(err);
    if (code) {
      const [base, specific, message] = ACCOUNT_ERRORS[code];
      const status = new ApiError(base, message).status;
      throw new ApiError(base, message, { reason: code }, { code: specific, status });
    }
    console.error(
      JSON.stringify({
        level: "error",
        requestId: c.var.requestId,
        what,
        error: String((err as Error)?.message ?? err),
      }),
    );
    throw new ApiError("upstream", `We couldn't ${what} right now. Please try again.`);
  }
}

/** Only same-site relative paths, so `next` can never be an open redirect. */
/** Where a returning user lands after sign-in when no `next` was asked for: the dashboard, not the marketing page. */
export const SIGNED_IN_HOME = "/home";

export function safeNext(next: string | null | undefined): string | null {
  if (!next?.startsWith("/") || next.startsWith("//") || next.includes("\\")) return null;
  return next.length > 300 ? null : next;
}
