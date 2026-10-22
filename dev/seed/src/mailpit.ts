/**
 * Reads sign-in links from the shared Mailpit (:8025). Read-only: the inbox is shared by every
 * project on this machine, so we only search by recipient and never delete anything.
 */

export type MailpitDeps = {
  baseUrl: string;
  fetch: typeof fetch;
  now: () => number;
  sleep: (ms: number) => Promise<void>;
};

type Summary = { ID: string; Created: string; To?: Array<{ Address: string }> };

/** Pulls the sign-in token from an email body: a `token=` query param in the link. */
export function extractToken(text: string): string | null {
  const m = /[?&#]token=([A-Za-z0-9._~-]{16,})/.exec(text);
  return m?.[1] ? decodeURIComponent(m[1]) : null;
}

/** Waits for the newest message to `to` created at or after `since` and returns its sign-in token. */
export async function waitForSignInToken(
  d: MailpitDeps,
  to: string,
  since: number,
  timeoutMs = 20_000,
): Promise<string> {
  const deadline = d.now() + timeoutMs;
  const search = new URL("/api/v1/search", d.baseUrl);
  search.searchParams.set("query", `to:"${to}"`);
  search.searchParams.set("limit", "5");
  while (d.now() < deadline) {
    const res = await d.fetch(search);
    if (!res.ok) throw new Error(`Mailpit search failed: HTTP ${res.status}`);
    const body = (await res.json()) as { messages?: Summary[] };
    // Allow 2 s of clock skew between the api and this process.
    const fresh = (body.messages ?? []).filter((m) => Date.parse(m.Created) >= since - 2000);
    for (const m of fresh) {
      const msg = await d.fetch(new URL(`/api/v1/message/${encodeURIComponent(m.ID)}`, d.baseUrl));
      if (!msg.ok) continue;
      const full = (await msg.json()) as { Text?: string; HTML?: string };
      const token = extractToken(`${full.Text ?? ""}\n${full.HTML ?? ""}`);
      if (token) return token;
    }
    await d.sleep(500);
  }
  throw new Error(`No sign-in email for ${to} arrived in Mailpit (${d.baseUrl}) within ${timeoutMs / 1000}s`);
}
