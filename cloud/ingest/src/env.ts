import type { QueueMessage } from "@pagerless/schema";

/** Bindings for pl-ingest. Names match `Bindings` in @pagerless/schema and wrangler.jsonc. */
export interface Env {
  /** sha256(ingest key) → IngestKeyRecord JSON. Written by api. */
  KEYS: KVNamespace;
  /** Producer for pl-ingest-events, consumed by core. */
  INGEST_QUEUE: Queue<QueueMessage>;
  /**
   * Workers Rate Limiting binding, keyed by ingest key hash. Optional: when absent (a config
   * without `ratelimits`), ingest falls back to an in-isolate token bucket.
   */
  RATE_LIMIT?: RateLimit;
}
