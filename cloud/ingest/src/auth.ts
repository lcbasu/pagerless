import { hashIngestKey, IngestKeyRecord } from "@pagerless/schema";
import { Limits } from "./limits.js";
import { Lru } from "./lru.js";

export type AuthOk = { ok: true; keyHash: string; record: IngestKeyRecord };
export type AuthFail = { ok: false; reason: "missing" | "unknown" | "revoked" };
export type AuthResult = AuthOk | AuthFail;

/** Thrown when KEYS holds a value that is not an IngestKeyRecord. That is our bug, never a 401. */
export class KeyRecordCorrupt extends Error {
  constructor(keyHashPrefix: string, detail: string) {
    super(`KEYS record ${keyHashPrefix}… is not a valid IngestKeyRecord: ${detail}`);
    this.name = "KeyRecordCorrupt";
  }
}

/** Extracts the token from `Authorization: Bearer <token>`. Scheme is case-insensitive (RFC 9110). */
export function parseBearer(header: string | null): string | null {
  if (header === null) return null;
  const match = /^\s*bearer\s+(\S+)\s*$/i.exec(header);
  return match?.[1] ?? null;
}

/**
 * The key from `Authorization: Basic base64(user:key)`, as SNS sends when the subscription URL is
 * https://user:key@host/…. The password is the key; with no password, the user name is.
 */
export function parseBasicKey(header: string | null): string | null {
  if (header === null) return null;
  const match = /^\s*basic\s+([A-Za-z0-9+/=]+)\s*$/i.exec(header);
  if (!match?.[1]) return null;
  let decoded: string;
  try {
    decoded = atob(match[1]);
  } catch {
    return null;
  }
  const i = decoded.indexOf(":");
  const key = i < 0 ? decoded : decoded.slice(i + 1) || decoded.slice(0, i);
  return key === "" ? null : key;
}

export type KeyResolver = (rawKey: string) => Promise<AuthResult>;

/**
 * Resolves an ingest key against KV. Valid (non-revoked) records are cached in the isolate for
 * `ttlMs`, so a revocation takes effect within ttlMs plus KV propagation. Unknown and revoked
 * keys are never cached, so a freshly created key works on its first request.
 */
export function createKeyResolver(opts: {
  kv: KVNamespace;
  now: () => number;
  ttlMs?: number;
  max?: number;
}): KeyResolver {
  const cache = new Lru<IngestKeyRecord>({
    max: opts.max ?? Limits.authCacheMax,
    ttlMs: opts.ttlMs ?? Limits.authCacheTtlMs,
    now: opts.now,
  });
  return async (rawKey) => {
    const keyHash = await hashIngestKey(rawKey);
    const cached = cache.get(keyHash);
    if (cached !== undefined) return { ok: true, keyHash, record: cached };

    const raw = await opts.kv.get(keyHash, "text");
    if (raw === null) return { ok: false, reason: "unknown" };
    let json: unknown;
    try {
      json = JSON.parse(raw);
    } catch {
      throw new KeyRecordCorrupt(keyHash.slice(0, 8), "not JSON");
    }
    const parsed = IngestKeyRecord.safeParse(json);
    if (!parsed.success) throw new KeyRecordCorrupt(keyHash.slice(0, 8), parsed.error.message);
    if (parsed.data.revoked) return { ok: false, reason: "revoked" };
    cache.set(keyHash, parsed.data);
    return { ok: true, keyHash, record: parsed.data };
  };
}
