import type { AuditEntry } from "@pagerless/schema";
import { canonicalJson, sha256Hex } from "./hash.js";

/**
 * Hash-chained audit log (task 28). Each entry commits to the previous one:
 *   hash = sha256(prevHash + canonicalJson({seq, at, actor, kind, data}))
 * Editing, deleting or reordering any entry breaks every hash after it.
 * Callers append inside the same transaction as the state change they record.
 */
export const GENESIS_HASH = "0".repeat(64);

type AuditRow = { seq: number; at: number; actor: string; kind: string; data: string; prev_hash: string; hash: string };

export function entryHash(prevHash: string, e: Pick<AuditEntry, "seq" | "at" | "actor" | "kind" | "data">): string {
  return sha256Hex(prevHash + canonicalJson({ seq: e.seq, at: e.at, actor: e.actor, kind: e.kind, data: e.data }));
}

export function appendAudit(
  sql: SqlStorage,
  at: number,
  actor: string,
  kind: string,
  data: Record<string, unknown>,
): AuditEntry {
  const last = sql
    .exec<{ seq: number; hash: string }>("SELECT seq, hash FROM audit ORDER BY seq DESC LIMIT 1")
    .toArray()[0];
  const seq = last ? last.seq + 1 : 0;
  const prevHash = last ? last.hash : GENESIS_HASH;
  // Round-trip through JSON so the stored text and the hashed value are the same thing.
  const clean = JSON.parse(canonicalJson(data)) as Record<string, unknown>;
  const entry = { seq, at, actor: actor.slice(0, 100), kind: kind.slice(0, 60), data: clean };
  const hash = entryHash(prevHash, entry);
  sql.exec(
    "INSERT INTO audit (seq, at, actor, kind, data, prev_hash, hash) VALUES (?, ?, ?, ?, ?, ?, ?)",
    seq,
    at,
    entry.actor,
    entry.kind,
    canonicalJson(clean),
    prevHash,
    hash,
  );
  return { ...entry, prevHash, hash };
}

export function rowToEntry(r: AuditRow): AuditEntry {
  return {
    seq: r.seq,
    at: r.at,
    actor: r.actor,
    kind: r.kind,
    data: JSON.parse(r.data) as Record<string, unknown>,
    prevHash: r.prev_hash,
    hash: r.hash,
  };
}

export function readAudit(sql: SqlStorage, fromSeq: number, limit: number): AuditEntry[] {
  return sql
    .exec<AuditRow>("SELECT * FROM audit WHERE seq >= ? ORDER BY seq LIMIT ?", fromSeq, limit)
    .toArray()
    .map(rowToEntry);
}

/** Walks the whole chain. `brokenAt` is the first seq whose link or hash does not check out. */
export function verifyChain(sql: SqlStorage): { ok: boolean; brokenAt: number | null } {
  let expectedSeq = 0;
  let prevHash = GENESIS_HASH;
  for (const r of sql.exec<AuditRow>("SELECT * FROM audit ORDER BY seq")) {
    if (r.seq !== expectedSeq || r.prev_hash !== prevHash) return { ok: false, brokenAt: expectedSeq };
    let data: Record<string, unknown>;
    try {
      data = JSON.parse(r.data) as Record<string, unknown>;
    } catch {
      return { ok: false, brokenAt: r.seq };
    }
    if (entryHash(prevHash, { seq: r.seq, at: r.at, actor: r.actor, kind: r.kind, data }) !== r.hash) {
      return { ok: false, brokenAt: r.seq };
    }
    prevHash = r.hash;
    expectedSeq++;
  }
  return { ok: true, brokenAt: null };
}
