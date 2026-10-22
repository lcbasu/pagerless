import type { OutgoingEvent } from "./types.js";
import { SDK_NAME, SDK_VERSION } from "./version.js";

export interface TransportOptions {
  url: string;
  key: string;
  fetch: typeof fetch;
  now: () => number;
  random: () => number;
  maxQueue: number;
  timeoutMs: number;
  warn: (message: string) => void;
  /**
   * Browser sends: `keepalive` so a send started as the page hides still completes (the browser
   * caps those bodies at 64 KB, so batches stay under it), and no `x-pagerless-sdk` header, which
   * the ingest CORS preflight does not allow (the SDK name is in every event's tags anyway).
   */
  browser?: boolean;
  /** Cap on the queue's total JSON size (persisted queues); the oldest waiting events go first. */
  maxBytes?: number;
  /** Called after the queue changes, so a persisted copy can follow it. Must not throw. */
  onChange?: () => void;
}

export type TransportState = "ok" | "backoff" | "disabled";

const MAX_BATCH_EVENTS = 500; // IngestBatch max
const MAX_BATCH_BYTES = 512 * 1024;
const MAX_KEEPALIVE_BYTES = 60 * 1024;
const BACKOFF_BASE_MS = 1000;
const BACKOFF_MAX_MS = 5 * 60_000;

/** Full-jitter exponential backoff (AWS architecture blog), capped. */
export function backoffMs(failures: number, random: () => number): number {
  const ceiling = Math.min(BACKOFF_MAX_MS, BACKOFF_BASE_MS * 2 ** Math.min(failures - 1, 20));
  return Math.max(BACKOFF_BASE_MS / 2, Math.floor(ceiling * random()));
}

function retryAfterMs(res: Response, now: number): number | undefined {
  const h = res.headers.get("retry-after");
  if (!h) return undefined;
  const secs = Number(h);
  if (Number.isFinite(secs)) return Math.max(0, secs * 1000);
  const at = Date.parse(h);
  return Number.isFinite(at) ? Math.max(0, at - now) : undefined;
}

/**
 * Bounded queue plus one in-flight POST at a time. Never throws, never blocks the caller.
 * When the endpoint is down it backs off with jitter and keeps events up to `maxQueue`; beyond that
 * the oldest waiting events are dropped and counted; the client reports the count on its next heartbeat.
 * A 401/403 means the key is wrong or revoked: the transport turns itself off and says so once.
 */
export class Transport {
  private queue: OutgoingEvent[] = [];
  private inFlight: Promise<void> | null = null;
  /** Events at the head of the queue that belong to the in-flight batch. */
  private inFlightCount = 0;
  private failures = 0;
  private backoffUntil = 0;
  private _dropped = 0;
  private _state: TransportState = "ok";
  private sent = 0;
  private readonly sizes = new WeakMap<OutgoingEvent, number>();

  constructor(private readonly opts: TransportOptions) {}

  private changed(): void {
    try {
      this.opts.onChange?.();
    } catch {
      // A persistence hook must never break sending.
    }
  }

  private sizeOf(ev: OutgoingEvent): number {
    let n = this.sizes.get(ev);
    if (n === undefined) {
      n = JSON.stringify(ev).length + 1;
      this.sizes.set(ev, n);
    }
    return n;
  }

  /** Drops the oldest waiting events (never in-flight ones) while over the count or byte cap. */
  private enforceCaps(): void {
    const maxBytes = this.opts.maxBytes;
    while (this.queue.length > this.opts.maxQueue && this.queue.length > this.inFlightCount) {
      this.queue.splice(this.inFlightCount, 1);
      this._dropped++;
    }
    if (maxBytes === undefined) return;
    let bytes = 0;
    for (const ev of this.queue) bytes += this.sizeOf(ev);
    while (bytes > maxBytes && this.queue.length > this.inFlightCount) {
      const [gone] = this.queue.splice(this.inFlightCount, 1);
      if (gone) bytes -= this.sizeOf(gone);
      this._dropped++;
    }
  }

  /** A copy of everything waiting (in-flight events included: they are not delivered yet). */
  snapshot(): OutgoingEvent[] {
    return this.queue.slice();
  }

  /**
   * Puts events saved by an earlier run back, ahead of anything queued since (they are older);
   * events already queued (same id) are skipped. `dropped` adds to the drop counter.
   */
  restore(events: readonly OutgoingEvent[], dropped = 0): void {
    if (this._state === "disabled") return;
    const have = new Set(this.queue.map((e) => e.id));
    const fresh = events.filter((e) => !have.has(e.id));
    this.queue.splice(this.inFlightCount, 0, ...fresh);
    if (dropped > 0) this._dropped += Math.floor(dropped);
    this.enforceCaps();
    this.changed();
  }

  /** Forgets everything waiting and the drop counter (opt-out). */
  clear(): void {
    this.queue.splice(this.inFlightCount);
    this._dropped = 0;
    this.changed();
  }

  get dropped(): number {
    return this._dropped;
  }

  /** Returns and resets the drop counter; the client reports it on the next heartbeat (as the Go SDK does). */
  takeDropped(): number {
    const n = this._dropped;
    this._dropped = 0;
    return n;
  }

  get queued(): number {
    return this.queue.length;
  }

  get state(): TransportState {
    if (this._state === "ok" && this.opts.now() < this.backoffUntil) return "backoff";
    return this._state;
  }

  get sentCount(): number {
    return this.sent;
  }

  /** Full queue: the oldest event not already in flight makes room (fresh signals win, as in the Go SDK). */
  enqueue(event: OutgoingEvent): void {
    if (this._state === "disabled") {
      this._dropped++;
      return;
    }
    if (this.queue.length >= this.opts.maxQueue) {
      this._dropped++;
      if (this.inFlightCount >= this.queue.length) return;
      this.queue.splice(this.inFlightCount, 1);
    }
    this.queue.push(event);
    if (this.opts.maxBytes !== undefined) this.enforceCaps();
    this.changed();
  }

  /**
   * Sends until the queue is empty, the endpoint fails, or the timeout passes.
   * Resolves true when everything queued at the time of the call was delivered.
   * `force` ignores an active backoff (used on shutdown: one last try).
   */
  flush(timeoutMs: number = this.opts.timeoutMs, force = false): Promise<boolean> {
    const run = this.drain(force);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<boolean>((resolve) => {
      timer = setTimeout(() => resolve(false), timeoutMs);
      unref(timer);
    });
    return Promise.race([run, timeout]).finally(() => {
      if (timer !== undefined) clearTimeout(timer);
    });
  }

  /**
   * The page is going away: every waiting event leaves now, in keepalive requests started before this
   * returns, without waiting on an in-flight send or a backoff (both would outlive the page). A batch
   * that fails goes back in the queue, for when the page was only hidden. Never throws.
   */
  sendAllNow(): void {
    try {
      if (this._state === "disabled") return;
      const waiting = this.queue.splice(this.inFlightCount);
      while (waiting.length > 0) {
        const batch = waiting.splice(0, this.batchSize(waiting));
        void this.post(batch).then(
          (outcome) => {
            if (outcome === "ok") this.sent += batch.length;
            else if (outcome === "reject" || outcome === "unauthorized") this._dropped += batch.length;
            else for (const ev of batch) this.enqueue(ev);
            this.changed();
          },
          () => undefined,
        );
      }
    } catch (err) {
      this.opts.warn(`send on page hide failed: ${String(err)}`);
    }
  }

  private async drain(force: boolean): Promise<boolean> {
    try {
      for (let guard = 0; guard < 1000; guard++) {
        if (this.inFlight) {
          await this.inFlight;
          continue;
        }
        if (this._state === "disabled") return false;
        if (this.queue.length === 0) return true;
        if (!force && this.opts.now() < this.backoffUntil) return false;
        const ok = await this.sendOne();
        if (!ok) return false;
        force = false;
      }
      return this.queue.length === 0;
    } catch (err) {
      this.opts.warn(`flush failed: ${String(err)}`);
      return false;
    }
  }

  private takeBatch(): OutgoingEvent[] {
    return this.queue.slice(0, this.batchSize(this.queue));
  }

  /** How many events from the head of `events` fit one request. */
  private batchSize(events: readonly OutgoingEvent[]): number {
    let n = 0;
    let bytes = 16;
    const maxBytes = this.opts.browser ? MAX_KEEPALIVE_BYTES : MAX_BATCH_BYTES;
    for (const ev of events) {
      const size = JSON.stringify(ev).length + 1;
      if (n > 0 && (n >= MAX_BATCH_EVENTS || bytes + size > maxBytes)) break;
      n++;
      bytes += size;
    }
    return n;
  }

  private sendOne(): Promise<boolean> {
    const batch = this.takeBatch();
    this.inFlightCount = batch.length;
    let result = false;
    const p = this.post(batch)
      .then((outcome) => {
        if (outcome === "ok") {
          this.queue.splice(0, batch.length);
          this.sent += batch.length;
          this.failures = 0;
          this.backoffUntil = 0;
          result = true;
        } else if (outcome === "reject") {
          // The server will never accept this batch (bad payload): drop it, count it, move on.
          this.queue.splice(0, batch.length);
          this._dropped += batch.length;
          this.failures = 0;
          result = true;
        } else if (outcome === "unauthorized") {
          this._dropped += this.queue.length;
          this.queue = [];
          this._state = "disabled";
          this.opts.warn("the ingest key was refused (401/403); Pagerless is off until the key is fixed");
        } else {
          this.failures++;
          const wait = typeof outcome === "number" ? outcome : backoffMs(this.failures, this.opts.random);
          this.backoffUntil = this.opts.now() + wait;
        }
      })
      .finally(() => {
        this.inFlight = null;
        this.inFlightCount = 0;
        if (result || this._state === "disabled") this.changed();
      });
    this.inFlight = p;
    return p.then(() => result);
  }

  /** "ok" | "reject" | "unauthorized" | retry delay in ms | "retry" (default backoff). */
  private async post(events: OutgoingEvent[]): Promise<"ok" | "reject" | "unauthorized" | "retry" | number> {
    const controller = typeof AbortController === "function" ? new AbortController() : undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    if (controller) {
      timer = setTimeout(() => controller.abort(), this.opts.timeoutMs);
      unref(timer);
    }
    try {
      // Called as a plain function: Workers and browsers throw "Illegal invocation" if fetch runs
      // with `this` bound to anything but the global object.
      const doFetch = this.opts.fetch;
      const body = JSON.stringify({ events });
      const headers: Record<string, string> = {
        "content-type": "application/json",
        authorization: `Bearer ${this.opts.key}`,
      };
      if (!this.opts.browser) headers["x-pagerless-sdk"] = `${SDK_NAME}/${SDK_VERSION}`;
      const res = await doFetch(this.opts.url, {
        method: "POST",
        headers,
        body,
        ...(this.opts.browser && body.length <= MAX_KEEPALIVE_BYTES ? { keepalive: true } : {}),
        ...(controller ? { signal: controller.signal } : {}),
      });
      // Release the connection; the body is not needed.
      res.body?.cancel().catch(() => undefined);
      if (res.ok) return "ok";
      if (res.status === 401 || res.status === 403) return "unauthorized";
      if (res.status === 429 || res.status === 503) {
        const after = retryAfterMs(res, this.opts.now());
        return after !== undefined ? Math.min(after, BACKOFF_MAX_MS) : "retry";
      }
      if (res.status === 408 || res.status >= 500) return "retry";
      this.opts.warn(`ingest refused a batch of ${events.length} events (HTTP ${res.status}); dropped`);
      return "reject";
    } catch {
      return "retry";
    } finally {
      if (timer !== undefined) clearTimeout(timer);
    }
  }
}

export function unref(timer: unknown): void {
  try {
    // Deno's timers are numbers and keep the process alive unless unref'd through Deno.
    const deno = (globalThis as { Deno?: { unrefTimer?: (id: number) => void } }).Deno;
    if (typeof timer === "number" && typeof deno?.unrefTimer === "function") deno.unrefTimer(timer);
    else (timer as { unref?: () => void } | undefined)?.unref?.();
  } catch {
    // Not every runtime returns an object from setTimeout.
  }
}
