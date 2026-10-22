import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { z } from "zod";
import { Api } from "./clients/api.js";
import { extractToken, Mailpit } from "./clients/dev.js";
import { DATA_DIR } from "./config.js";
import { HttpFailure } from "./http.js";
import { waitFor } from "./poll.js";

/**
 * A native (Bearer) session for a seeded person, through the real email-link sign-in: start →
 * read the link from Mailpit → verify. cloud/api allows 5 links per address per 15 minutes, so
 * the session token is cached in dev/e2e/.data (git-ignored, 0600) and reused while /v1/me accepts
 * it. Three green runs in a row then cost one link, not three.
 */

const Cache = z.record(z.string(), z.object({ token: z.string(), at: z.number() }));
const CACHE_FILE = resolve(DATA_DIR, "sessions.json");

function readCache(): z.infer<typeof Cache> {
  if (!existsSync(CACHE_FILE)) return {};
  const parsed = Cache.safeParse(JSON.parse(readFileSync(CACHE_FILE, "utf8")));
  return parsed.success ? parsed.data : {};
}

function writeCache(c: z.infer<typeof Cache>): void {
  mkdirSync(DATA_DIR, { recursive: true });
  writeFileSync(CACHE_FILE, JSON.stringify(c), { mode: 0o600 });
}

export async function signIn(email: string): Promise<{ api: Api; token: string }> {
  const cache = readCache();
  const cached = cache[email];
  if (cached) {
    const api = new Api(cached.token);
    try {
      const me = await api.me();
      if (me.user.email === email) return { api, token: cached.token };
    } catch (e) {
      if (!(e instanceof HttpFailure) || (e.status !== 401 && e.status !== 403)) throw e;
    }
  }
  const anon = new Api(null);
  const mail = new Mailpit();
  const since = Date.now();
  await anon.startEmailLink(email);
  const token = await waitFor(
    async () => {
      for (const m of await mail.since(email, since)) {
        const t = extractToken(m.text);
        if (t) return t;
      }
      return null;
    },
    (t) => t !== null,
    { what: `the sign-in email for ${email} in Mailpit`, timeoutMs: 20_000 },
  );
  // Safe: waitFor only returns once the token is non-null.
  const session = await anon.verifyEmailLink(token as string);
  writeCache({ ...cache, [email]: { token: session.token, at: Date.now() } });
  return { api: new Api(session.token), token: session.token };
}
