import type { IngestEvent, IngestKeyRecord, QueueMessage } from "@pagerless/schema";
import { Limits } from "./limits.js";
import type { Lru } from "./lru.js";

export type Accepted = { accepted: number; duplicates: number };

/** The queue refused some messages. The client should retry; ids make the retry safe. */
export class QueueUnavailable extends Error {
  constructor(
    readonly sent: number,
    readonly failed: number,
    cause: unknown,
  ) {
    super(`queue send failed for ${failed} message(s) (${sent} sent)`, { cause });
    this.name = "QueueUnavailable";
  }
}

const encoder = new TextEncoder();
export const jsonBytes = (v: unknown): number => encoder.encode(JSON.stringify(v)).byteLength;

/**
 * Splits messages into sendBatch calls that respect both the count and the total-size limit.
 * Each message must already be under `maxBytes` (see `oversized`).
 */
export function chunkMessages<T>(
  items: T[],
  maxCount: number = Limits.queueChunkCount,
  maxBytes: number = Limits.queueChunkBytes,
): T[][] {
  const chunks: T[][] = [];
  let cur: T[] = [];
  let curBytes = 0;
  for (const item of items) {
    const size = jsonBytes(item);
    if (cur.length > 0 && (cur.length >= maxCount || curBytes + size > maxBytes)) {
      chunks.push(cur);
      cur = [];
      curBytes = 0;
    }
    cur.push(item);
    curBytes += size;
  }
  if (cur.length > 0) chunks.push(cur);
  return chunks;
}

/** Indexes of events whose queue message would exceed the per-message limit. */
export function oversized(events: IngestEvent[], max: number = Limits.maxMessageBytes): number[] {
  const out: number[] = [];
  for (const [i, e] of events.entries()) {
    // Envelope fields (accountId, projectId, receivedAt) add < 200 bytes.
    if (jsonBytes(e) + 200 > max) out.push(i);
  }
  return out;
}

/**
 * Drops events already seen in this isolate (and repeats within the batch), enqueues one
 * QueueMessage per remaining event, and marks only successfully sent ids as seen, so a failed
 * send can be retried with the same ids.
 */
export async function acceptEvents(
  events: IngestEvent[],
  ctx: {
    key: IngestKeyRecord;
    now: () => number;
    seen: Lru<true>;
    queue: Queue<QueueMessage>;
  },
): Promise<Accepted> {
  const receivedAt = ctx.now();
  const batchIds = new Set<string>();
  const fresh: QueueMessage[] = [];
  let duplicates = 0;
  for (const event of events) {
    const dedupeKey = `${ctx.key.projectId}:${event.id}`;
    if (batchIds.has(dedupeKey) || ctx.seen.has(dedupeKey)) {
      duplicates++;
      continue;
    }
    batchIds.add(dedupeKey);
    fresh.push({ accountId: ctx.key.accountId, projectId: ctx.key.projectId, receivedAt, event });
  }

  const chunks = chunkMessages(fresh);
  const results = await Promise.allSettled(
    chunks.map((chunk) => ctx.queue.sendBatch(chunk.map((body) => ({ body, contentType: "json" as const })))),
  );
  let sent = 0;
  let failed = 0;
  let firstError: unknown;
  for (const [i, r] of results.entries()) {
    const chunk = chunks[i] ?? [];
    if (r.status === "fulfilled") {
      sent += chunk.length;
      for (const m of chunk) ctx.seen.set(`${m.projectId}:${m.event.id}`, true);
    } else {
      failed += chunk.length;
      firstError ??= r.reason;
    }
  }
  if (failed > 0) throw new QueueUnavailable(sent, failed, firstError);
  return { accepted: sent, duplicates };
}
