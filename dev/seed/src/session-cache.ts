import type { Session } from "./api.js";

/**
 * Re-running the seed must not cost a sign-in email each time: cloud/api allows 5 links per address
 * per 15 minutes, and `make e2e` re-seeds on every run. A session that /v1/me still accepts is
 * reused; anything else signs in again through the email link.
 */

export type SessionStore = {
  read: () => Record<string, Session>;
  write: (all: Record<string, Session>) => void;
};

export async function cachedSignIn(
  email: string,
  d: {
    store: SessionStore;
    /** True when the api still accepts the session. */
    valid: (s: Session) => Promise<boolean>;
    signIn: (email: string) => Promise<Session>;
  },
): Promise<Session> {
  const all = d.store.read();
  const cached = all[email];
  if (cached && (await d.valid(cached))) return cached;
  const fresh = await d.signIn(email);
  d.store.write({ ...d.store.read(), [email]: fresh });
  return fresh;
}
