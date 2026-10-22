import { IdPrefix, type Person } from "@pagerless/schema";
import { deleteCookie, setCookie } from "hono/cookie";
import { type Ctx, SESSION_COOKIE, SESSION_PREFIX } from "../context.js";
import { newId, newSecret, sha256Hex } from "../crypto.js";
import type { User } from "../directory.js";
import { ApiError } from "../errors.js";
import { pushPasskeys } from "./sync.js";

export const SESSION_TTL_MS = 30 * 24 * 3600_000;
/** Local to the directory; not part of the shared contract. */
const USER_PREFIX = "usr";

/** Creates a session and sets the cookie. Returns the raw token for native clients that asked for it. */
export async function issueSession(c: Ctx, userId: string): Promise<string> {
  const { directory, now, random } = c.var.deps;
  const token = newSecret(SESSION_PREFIX, random);
  const at = now();
  await directory.createSession({ hash: await sha256Hex(token), userId, at, expiresAt: at + SESSION_TTL_MS });
  setCookie(c, SESSION_COOKIE, token, {
    httpOnly: true,
    secure: true,
    sameSite: "Lax",
    path: "/",
    maxAge: Math.floor(SESSION_TTL_MS / 1000),
  });
  return token;
}

/**
 * Phones and other native clients (no Origin header: browsers always send one on POST) get the
 * session token in the body to use as `Authorization: Bearer`. Browsers only ever get the cookie,
 * so page script can never read a session token.
 */
export async function nativeSession(
  c: Ctx,
  token: string,
  userId: string,
): Promise<{ session?: { token: string; personId: string | null; expiresAt: number } }> {
  if (c.req.header("origin") !== undefined) return {};
  const first = (await c.var.deps.directory.listMemberships(userId))[0];
  return { session: { token, personId: first?.personId ?? null, expiresAt: c.var.deps.now() + SESSION_TTL_MS } };
}

export async function endSession(c: Ctx, sessionHash: string): Promise<void> {
  await c.var.deps.directory.deleteSession(sessionHash);
  deleteCookie(c, SESSION_COOKIE, { path: "/", secure: true });
}

export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

function nameFromEmail(email: string): string {
  const local = email.split("@")[0] ?? email;
  const word = local.split(/[._+-]/)[0] ?? local;
  return word.charAt(0).toUpperCase() + word.slice(1);
}

export type SignInResult = { user: User; isNew: boolean; sessionToken: string };

/**
 * Shared end of every sign-in path (email link, Google, GitHub): find or create the user,
 * accept pending invites, give a brand-new user their own account, then start a session.
 * The email must already be verified by the caller.
 */
export async function completeSignIn(
  c: Ctx,
  who: { email: string; name: string | null; identity: { provider: string; subject: string } | null },
): Promise<SignInResult> {
  const { directory, now, random } = c.var.deps;
  const at = now();
  const email = normalizeEmail(who.email);

  let user = who.identity ? await directory.findUserByIdentity(who.identity.provider, who.identity.subject) : null;
  user ??= await directory.findUserByEmail(email);
  let isNew = false;
  if (!user) {
    isNew = true;
    user = await directory.createUser({
      id: newId(USER_PREFIX, at, random),
      email,
      name: who.name?.trim() || nameFromEmail(email),
      createdAt: at,
    });
  }
  if (who.identity) await directory.linkIdentity(who.identity.provider, who.identity.subject, user.id);

  const accepted = await directory.acceptInvites(email, user.id, at);
  // An existing user who joins another account brings their passkeys, so they can approve there too.
  if (accepted.length) await pushPasskeys(c.var.deps, await directory.listPasskeys(user.id), accepted);
  const memberships = await directory.listMemberships(user.id);
  if (memberships.length === 0) await createOwnAccount(c, user);

  const sessionToken = await issueSession(c, user.id);
  return { user, isNew, sessionToken };
}

/** A new user gets one account where they are the owner and first person to wake. */
async function createOwnAccount(c: Ctx, user: User): Promise<void> {
  const { directory, now, random, account } = c.var.deps;
  const at = now();
  const accountId = newId(IdPrefix.account, at, random);
  const person: Person = {
    id: newId(IdPrefix.person, at, random),
    name: user.name,
    email: user.email,
    role: "owner",
    order: 0,
    phoneE164: null,
  };
  // AccountDO first: if it is down, sign-up fails loudly and nothing half-made is left in the directory.
  try {
    await account(accountId).upsertPerson(person);
  } catch (err) {
    console.error(JSON.stringify({ level: "error", what: "create account person", error: String(err) }));
    throw new ApiError("upstream", "We couldn't finish creating your account. Please try again.");
  }
  await directory.createAccount({ id: accountId, name: `${user.name}'s account`, plan: "free", at });
  await directory.addMembership({ userId: user.id, accountId, personId: person.id, role: "owner", at });
}
