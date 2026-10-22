/**
 * Isolate-level cache for provider auth tokens (APNs JWT ~50 min, FCM access token until near expiry).
 * Concurrent misses share one in-flight mint so a burst of alerts signs once.
 */
type Entry = { value: string; expiresAt: number };

export class TokenCache {
  private readonly entries = new Map<string, Entry>();
  private readonly inflight = new Map<string, Promise<string>>();

  async get(key: string, now: number, mint: () => Promise<{ value: string; ttlMs: number }>): Promise<string> {
    const hit = this.entries.get(key);
    if (hit && hit.expiresAt > now) return hit.value;
    const pending = this.inflight.get(key);
    if (pending) return pending;
    const p = mint()
      .then(({ value, ttlMs }) => {
        this.entries.set(key, { value, expiresAt: now + ttlMs });
        return value;
      })
      .finally(() => this.inflight.delete(key));
    this.inflight.set(key, p);
    return p;
  }

  invalidate(key: string): void {
    this.entries.delete(key);
  }
}
