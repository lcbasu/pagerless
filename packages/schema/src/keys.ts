import { z } from "zod";

/**
 * Ingest keys. The api worker creates a key, shows it once, and writes
 * `KEYS[await hashIngestKey(key)] = JSON.stringify(IngestKeyRecord)`. The ingest worker reads it.
 * Only the hash is stored, so a KV dump never reveals a usable key.
 */
export const IngestKeyRecord = z.object({
  accountId: z.string().min(1),
  projectId: z.string().min(1),
  revoked: z.boolean(),
  /** The `key_…` id, for audit and rotation. Optional so older records stay valid. */
  keyId: z.string().optional(),
  /**
   * Signing secrets for alert webhooks, by HookSource (Stripe whsec_…, Sentry client secret, or one
   * you chose). Optional: older records and keys without saved secrets stay valid.
   */
  hookSecrets: z.record(z.string().max(32), z.string().min(1).max(256)).optional(),
});
export type IngestKeyRecord = z.infer<typeof IngestKeyRecord>;

/** KV key for an ingest key: lowercase hex SHA-256 of the raw key (UTF-8). Uses Web Crypto only. */
export async function hashIngestKey(rawKey: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(rawKey));
  let hex = "";
  for (const b of new Uint8Array(digest)) hex += b.toString(16).padStart(2, "0");
  return hex;
}
