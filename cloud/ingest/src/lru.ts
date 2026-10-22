/**
 * Bounded LRU map with an optional per-entry TTL. Map preserves insertion order, so the first
 * key is the least recently used once `get` re-inserts on hit.
 */
export class Lru<V> {
  readonly #max: number;
  readonly #ttlMs: number | null;
  readonly #now: () => number;
  readonly #map = new Map<string, { value: V; expiresAt: number }>();

  constructor(opts: { max: number; ttlMs?: number; now?: () => number }) {
    if (!Number.isInteger(opts.max) || opts.max < 1) throw new RangeError("Lru max must be a positive integer");
    this.#max = opts.max;
    this.#ttlMs = opts.ttlMs ?? null;
    this.#now = opts.now ?? Date.now;
  }

  get size(): number {
    return this.#map.size;
  }

  get(key: string): V | undefined {
    const hit = this.#map.get(key);
    if (hit === undefined) return undefined;
    if (hit.expiresAt <= this.#now()) {
      this.#map.delete(key);
      return undefined;
    }
    this.#map.delete(key);
    this.#map.set(key, hit);
    return hit.value;
  }

  has(key: string): boolean {
    return this.get(key) !== undefined;
  }

  set(key: string, value: V): void {
    const expiresAt = this.#ttlMs === null ? Number.POSITIVE_INFINITY : this.#now() + this.#ttlMs;
    this.#map.delete(key);
    this.#map.set(key, { value, expiresAt });
    while (this.#map.size > this.#max) {
      const oldest = this.#map.keys().next();
      if (oldest.done) break;
      this.#map.delete(oldest.value);
    }
  }

  delete(key: string): void {
    this.#map.delete(key);
  }
}
