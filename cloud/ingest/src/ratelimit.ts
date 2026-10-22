import { Limits } from "./limits.js";
import { Lru } from "./lru.js";

/** Per-key request limiter. `true` means the request may proceed. */
export type Limiter = (key: string) => Promise<boolean>;

/**
 * Production path: the Workers Rate Limiting binding (configured in wrangler.jsonc). It is
 * per-location and eventually consistent by design: a cheap abuse brake, not billing-grade.
 * Miniflare implements it locally, so dev and tests use the same code path.
 */
export function bindingLimiter(binding: RateLimit): Limiter {
  return async (key) => (await binding.limit({ key })).success;
}

/**
 * Fallback when the binding is absent: an in-isolate token bucket per key. Weaker (each isolate
 * has its own buckets) but never unbounded; the bucket map itself is an LRU.
 */
export function tokenBucketLimiter(opts: {
  now: () => number;
  capacity?: number;
  refillPerSecond?: number;
  maxKeys?: number;
}): Limiter {
  const capacity = opts.capacity ?? Limits.bucketCapacity;
  const refill = opts.refillPerSecond ?? Limits.bucketRefillPerSecond;
  const buckets = new Lru<{ tokens: number; at: number }>({ max: opts.maxKeys ?? Limits.bucketMaxKeys });
  return async (key) => {
    const now = opts.now();
    const prev = buckets.get(key) ?? { tokens: capacity, at: now };
    const elapsedS = Math.max(0, now - prev.at) / 1000;
    const tokens = Math.min(capacity, prev.tokens + elapsedS * refill);
    if (tokens < 1) {
      buckets.set(key, { tokens, at: now });
      return false;
    }
    buckets.set(key, { tokens: tokens - 1, at: now });
    return true;
  };
}
