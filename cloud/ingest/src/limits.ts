/** Request and resource limits for pl-ingest. Changing one is a customer-visible change. */
export const Limits = {
  /** Max request body, after decompression. */
  maxBodyBytes: 1024 * 1024,
  /** Max events in one JSON batch (also enforced by IngestBatch). */
  maxBatch: 500,
  /** Queues: at most 100 messages per sendBatch. */
  queueChunkCount: 100,
  /** Queues: a sendBatch is at most 256 KB in total; keep headroom for envelope overhead. */
  queueChunkBytes: 240 * 1024,
  /** Queues: one message is at most 128 KB; keep headroom. */
  maxMessageBytes: 120 * 1024,
  /** Positive key lookups are cached in the isolate for this long (revocation lag bound). */
  authCacheTtlMs: 60_000,
  authCacheMax: 10_000,
  /** Recently seen event ids per isolate. The AccountDO does durable dedupe. */
  dedupeMax: 50_000,
  /** Fallback token bucket (used only without the RATE_LIMIT binding): requests per key. */
  bucketCapacity: 600,
  bucketRefillPerSecond: 10,
  bucketMaxKeys: 10_000,
} as const;
