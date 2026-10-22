import type { OutgoingEvent } from "./types.js";

/** Everything about an event except the per-send fields. */
export type Template = Omit<OutgoingEvent, "v" | "id" | "ts" | "count" | "window_s" | "service" | "env" | "release">;

export type RateHint = "new" | "rising" | "falling" | "steady";

export interface WindowCount {
  template: Template;
  count: number;
  prev: number;
  windowMs: number;
  rate: RateHint;
}

interface Entry {
  template: Template;
  count: number;
  prev: number;
  /** Seen but not yet reported at all (over the new-pattern budget). */
  fresh: boolean;
}

/** Rising/falling only on a real change (2x and at least 5 events apart), so noise reads as steady. */
export function rateHint(count: number, prev: number): RateHint {
  if (count >= prev * 2 && count - prev >= 5) return "rising";
  if (count * 2 <= prev && prev - count >= 5) return "falling";
  return "steady";
}

/**
 * Counts events per fingerprint per window. A fingerprint seen for the first time is reported
 * immediately (the caller sends it); repeats are only counted and reported once per window.
 * Memory is bounded: at most `maxPatterns` entries, least recently seen evicted first (its pending
 * count is reported early, never lost). New-pattern immediate sends are budgeted per window so a
 * burst of unique errors cannot flood the queue; over-budget patterns are reported at window end.
 */
export class Grouper {
  private readonly entries = new Map<string, Entry>();
  private windowStart: number;
  private newThisWindow = 0;

  constructor(
    private readonly maxPatterns: number,
    private readonly windowMs: number,
    start: number,
    private readonly newPerWindow = 50,
  ) {
    this.windowStart = start;
  }

  get size(): number {
    return this.entries.size;
  }

  /** Returns whether to send now, plus any counts flushed early by eviction. */
  record(fp: string, template: Template): { sendNow: boolean; evicted: WindowCount[] } {
    const evicted: WindowCount[] = [];
    const existing = this.entries.get(fp);
    if (existing) {
      // LRU touch: re-insert at the end of the Map's insertion order.
      this.entries.delete(fp);
      this.entries.set(fp, existing);
      existing.count++;
      existing.template = template;
      return { sendNow: false, evicted };
    }
    while (this.entries.size >= this.maxPatterns) {
      const oldest = this.entries.keys().next();
      if (oldest.done) break;
      const e = this.entries.get(oldest.value);
      this.entries.delete(oldest.value);
      if (e && e.count > 0) evicted.push(this.toWindow(e, this.windowMs));
    }
    const sendNow = this.newThisWindow < this.newPerWindow;
    if (sendNow) this.newThisWindow++;
    this.entries.set(fp, { template, count: sendNow ? 0 : 1, prev: 0, fresh: !sendNow });
    return { sendNow, evicted };
  }

  /** Closes the window when it has elapsed (or when forced) and returns the counts to report. */
  tick(now: number, force = false): WindowCount[] {
    const elapsed = now - this.windowStart;
    if (!force && elapsed < this.windowMs) return [];
    const windowMs = Math.max(elapsed, 1000);
    const out: WindowCount[] = [];
    for (const e of this.entries.values()) {
      if (e.count > 0) out.push(this.toWindow(e, windowMs));
      e.prev = e.count;
      e.count = 0;
    }
    this.windowStart = now;
    this.newThisWindow = 0;
    return out;
  }

  private toWindow(e: Entry, windowMs: number): WindowCount {
    const rate = e.fresh ? "new" : rateHint(e.count, e.prev);
    e.fresh = false;
    return { template: e.template, count: e.count, prev: e.prev, windowMs, rate };
  }
}

interface RouteStats {
  route: string;
  status: number;
  count: number;
  sumMs: number;
  maxMs: number;
}

export interface RouteSummary {
  route: string;
  status: number;
  count: number;
  avgMs: number;
  maxMs: number;
  windowMs: number;
}

export const OTHER_ROUTE = "(other)";

/**
 * Per route+status request count and latency (average, max) per window, the same shape the Go SDK
 * sends. Bounded: at most `maxRoutes` buckets per window; the rest fold into "(other)".
 */
export class HttpStats {
  private buckets = new Map<string, RouteStats>();
  private windowStart: number;

  constructor(
    private readonly maxRoutes: number,
    private readonly windowMs: number,
    start: number,
  ) {
    this.windowStart = start;
  }

  record(route: string, status: number, durationMs: number): void {
    let key = `${route}\u0000${status}`;
    let b = this.buckets.get(key);
    if (!b && this.buckets.size >= this.maxRoutes) {
      route = OTHER_ROUTE;
      key = `${route}\u0000${status}`;
      b = this.buckets.get(key);
    }
    if (!b) {
      b = { route, status, count: 0, sumMs: 0, maxMs: 0 };
      this.buckets.set(key, b);
    }
    const ms = Number.isFinite(durationMs) ? Math.max(0, durationMs) : 0;
    b.count++;
    b.sumMs += ms;
    if (ms > b.maxMs) b.maxMs = ms;
  }

  tick(now: number, force = false): RouteSummary[] {
    const elapsed = now - this.windowStart;
    if (!force && elapsed < this.windowMs) return [];
    const windowMs = Math.max(elapsed, 1000);
    const out: RouteSummary[] = [];
    for (const b of this.buckets.values()) {
      out.push({
        route: b.route,
        status: b.status,
        count: b.count,
        avgMs: b.sumMs / b.count,
        maxMs: b.maxMs,
        windowMs,
      });
    }
    this.buckets = new Map();
    this.windowStart = now;
    return out;
  }
}
