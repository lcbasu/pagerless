import { ewma } from "@pagerless/decide";
import { type Decision, FloorKind, type IngestEvent } from "@pagerless/schema";
import { sha256Hex } from "./hash.js";

/**
 * Pure signal logic: grouping keys, floor classification and baselines. No storage, no clock.
 * Thresholds are deliberately low: the floor can only make Pagerless louder (CLAUDE.md, code bar).
 */
export const Floor = {
  /** Rolling bucket for rates and baselines. */
  bucketS: 300,
  /** payments_failing wakes at this many payment errors in one bucket. */
  paymentsMinErrors: 3,
  /** …and, when request totals are known for payment routes, at least this share of them failed. */
  paymentsMinRate: 0.02,
  /** http_5xx wakes when the window has at least this many 5xx… */
  http5xxMinCount: 10,
  /** …at least this share of all requests (when request metrics are known)… */
  http5xxMinRate: 0.05,
  /** …and at least this multiple of the usual (EWMA) count per bucket. */
  http5xxBaselineFactor: 3,
  /** crash_loop wakes when startup errors or process exits span this many restarts in the window. */
  crashLoopMinStarts: 3,
  /** Default seconds without a heartbeat before app_silent (overridable by env). */
  silentAfterS: 300,
  /** EWMA weight of the newest completed bucket. */
  ewmaAlpha: 0.2,
} as const;

const PAYMENT_RE = /payment|checkout|stripe|billing|(^|\/)pay(\/|$)|paypal|braintree|adyen|razorpay|paddle/i;
/** SDK convention: errors thrown while the process boots carry tags.phase = "startup". */
const STARTUP_PHASES = new Set(["startup", "start", "boot", "init"]);

export function isErrorLike(e: IngestEvent): boolean {
  return e.type === "error" || (e.status !== undefined && e.status >= 500);
}

/**
 * SDK request metrics: one `metric` event per route+status per window, `count` = requests.
 * 5xx responses arrive only this way (the Go and JS SDKs), so they are the denominator and numerator
 * of the error rate.
 */
export function isRequestMetric(e: IngestEvent): boolean {
  return e.type === "metric" && e.status !== undefined;
}

export function isPaymentRoute(e: IngestEvent): boolean {
  if (e.route && PAYMENT_RE.test(e.route)) return true;
  for (const [k, v] of Object.entries(e.tags ?? {})) {
    if (PAYMENT_RE.test(k) || PAYMENT_RE.test(v)) return true;
  }
  return false;
}

export function isPaymentEvent(e: IngestEvent): boolean {
  return isErrorLike(e) && isPaymentRoute(e);
}

export function isStartupCrash(e: IngestEvent): boolean {
  if (e.type !== "error") return false;
  const phase = e.tags?.phase ?? e.tags?.lifecycle;
  return phase !== undefined && STARTUP_PHASES.has(phase.toLowerCase());
}

/** SDK convention (sdk/js): an uncaught error that ends the process carries tags.exit = "1". */
export function isProcessExit(e: IngestEvent): boolean {
  return e.type === "error" && e.tags?.exit === "1";
}

/**
 * How many process restarts this event proves for crash_loop (0 or 1). A deploy marker never
 * counts: a re-announced release is also every healthy restart and every serverless cold start,
 * and ingest may drop it as a repeat. A process exit is one restart. A startup-phase error is one
 * restart only as its process's first report of that error: SDKs send the first one at once
 * (no window_s) and fold repeats from the same process into windowed counts (window_s set), so
 * one boot that fails many times still counts once.
 */
export function crashRestarts(e: IngestEvent): 0 | 1 {
  if (e.type !== "error") return 0;
  if (isProcessExit(e)) return 1;
  return isStartupCrash(e) && e.window_s === undefined ? 1 : 0;
}

/** crash_loop: crashes across at least `crashLoopMinStarts` restarts within the window (two buckets). */
export function crashLoopOverThreshold(restartsInWindow: number): boolean {
  return restartsInWindow >= Floor.crashLoopMinStarts;
}

export function is5xx(e: IngestEvent): boolean {
  return e.status !== undefined && e.status >= 500 && e.status <= 599;
}

/** Normalises ids out of a route so /orders/123 and /orders/456 group together. */
export function normaliseRoute(route: string | undefined): string {
  if (!route) return "";
  const path = route.split("?", 1)[0] ?? "";
  return path
    .split("/")
    .map((seg) =>
      /^\d+$/.test(seg) || /^[0-9a-f-]{16,}$/i.test(seg) || /^[A-Za-z0-9_-]{20,}$/.test(seg) ? ":id" : seg,
    )
    .join("/")
    .slice(0, 200);
}

/**
 * Grouping fingerprint: the SDK's when present; otherwise hash(error type + normalised route),
 * or hash(status class + route) for bare 5xx events, or the custom title.
 */
export function fingerprintOf(e: IngestEvent): string {
  if (e.fingerprint) return e.fingerprint;
  const route = normaliseRoute(e.route);
  if (e.error) return `h:${sha256Hex(`${e.service}\n${e.error.type}\n${route}`).slice(0, 32)}`;
  if (e.status !== undefined)
    return `h:${sha256Hex(`${e.service}\nstatus:${Math.floor(e.status / 100)}xx\n${route}`).slice(0, 32)}`;
  return `h:${sha256Hex(`${e.service}\n${e.type}\n${e.title ?? ""}`).slice(0, 32)}`;
}

/** Plain-words title for a non-floor problem. Error text is untrusted; it is only ever displayed. */
export function patternTitle(e: IngestEvent): string {
  if (e.type === "custom" && e.title) return e.title.slice(0, 200);
  const where = e.route ? ` on ${normaliseRoute(e.route)}` : "";
  if (e.error) return `${e.error.type}${where}`.slice(0, 200);
  if (e.status !== undefined) return `Requests failing with ${e.status}${where}`.slice(0, 200);
  return `${e.title ?? e.type} in ${e.service}`.slice(0, 200);
}

export const FLOOR_TITLES: Record<FloorKind, string> = {
  payments_failing: "Payments are failing",
  http_5xx: "Many requests are failing",
  crash_loop: "The app keeps crashing on start",
  app_silent: "The app has gone quiet",
};

export function floorKey(projectId: string, kind: FloorKind): string {
  return `${projectId}:floor:${kind}`;
}

/** The floor a problem key belongs to ("prj:floor:payments_failing" → payments_failing), else null. */
export function floorOfKey(key: string): FloorKind | null {
  const i = key.indexOf(":floor:");
  if (i < 0) return null;
  const kind = FloorKind.safeParse(key.slice(i + ":floor:".length).split(":")[0]);
  return kind.success ? kind.data : null;
}

/**
 * Floors are never demoted (C5): a problem on a floor key that hasn't crossed its threshold yet may be
 * decided "tell", never "log", so the timeline never says "nobody needs to look" for payments.
 */
export function floorMinimum(key: string, d: Decision): Decision {
  const floor = floorOfKey(key);
  if (!floor || d.level !== "log") return d;
  return { ...d, level: "tell", reason: `${FLOOR_TITLES[floor]} is never just logged. Watching it closely` };
}

export function patternKey(projectId: string, fingerprint: string): string {
  return `${projectId}:pattern:${fingerprint}`.slice(0, 200);
}

export function bucketStart(atMs: number, bucketS: number = Floor.bucketS): number {
  const size = bucketS * 1000;
  return Math.floor(atMs / size) * size;
}

/**
 * Rolls a counter forward to `atMs`. When the bucket changes, the completed bucket (and any empty
 * buckets skipped since) are folded into the EWMA baseline.
 */
export type Counter = { bucketStart: number; count: number; prevCount: number; ewma: number | null };

export function rollCounter(c: Counter, atMs: number, alpha: number = Floor.ewmaAlpha): Counter {
  const start = bucketStart(atMs);
  if (start <= c.bucketStart) return c;
  const skipped = Math.min(1000, Math.round((start - c.bucketStart) / (Floor.bucketS * 1000)) - 1);
  let next = ewma(c.ewma, c.count, alpha);
  // Empty buckets since then each fold in a zero: (1 - alpha)^skipped.
  if (skipped > 0) next *= (1 - alpha) ** skipped;
  return { bucketStart: start, count: 0, prevCount: skipped > 0 ? 0 : c.count, ewma: next };
}

/** Events in the current and previous bucket: a 5–10 minute window that never splits a burst in two. */
export function windowCount(c: Counter): number {
  return c.count + c.prevCount;
}

/**
 * `failed` and `requests` span two buckets (see windowCount); `baselinePerBucket` is the EWMA of
 * one bucket of 5xx. `requests` is 0 when the app sends no request metrics (rate check skipped).
 */
export function http5xxOverThreshold(failed: number, requests: number, baselinePerBucket: number | null): boolean {
  if (failed < Floor.http5xxMinCount) return false;
  if (requests > 0 && failed / Math.max(requests, failed) < Floor.http5xxMinRate) return false;
  if (baselinePerBucket === null) return true;
  return failed >= Floor.http5xxBaselineFactor * Math.max(2 * baselinePerBucket, 1);
}

/**
 * Heartbeat cadence, per service + env. Edge runtimes only beat when requests arrive, so silence is
 * only meaningful once a steady cadence was seen: armed after `armAfter` consecutive beats roughly
 * `expectMs` apart; any long gap breaks the streak and disarms. Never armed by a single beat.
 */
export const Heartbeat = { expectMs: 60_000, minGapMs: 30_000, maxGapMs: 120_000, armAfter: 10 } as const;

export type Cadence = { lastAt: number | null; streak: number; armed: boolean };

export function nextCadence(prev: Cadence, at: number): Cadence {
  if (prev.lastAt === null) return { lastAt: at, streak: 1, armed: false };
  const gap = at - prev.lastAt;
  // Out of order, or a burst (a restart beats at once): keep the streak, never move time back.
  if (gap < Heartbeat.minGapMs) return { ...prev, lastAt: Math.max(prev.lastAt, at) };
  if (gap > Heartbeat.maxGapMs) return { lastAt: at, streak: 1, armed: false };
  const streak = prev.streak + 1;
  return { lastAt: at, streak, armed: prev.armed || streak >= Heartbeat.armAfter };
}

export function silentKey(projectId: string, service: string, env: string): string {
  return `${floorKey(projectId, "app_silent")}:${service}:${env}`.slice(0, 200);
}

/** Payments: a few failures are enough; with request metrics, also a minimum failure share. */
/** Request metrics show only a tiny share of payments failing (below the floor rate). */
export function paymentsShareBelowFloor(failed: number, requests: number): boolean {
  return requests > 0 && failed / Math.max(requests, failed) < Floor.paymentsMinRate;
}

export function paymentsOverThreshold(failed: number, requests: number): boolean {
  if (failed < Floor.paymentsMinErrors) return false;
  if (requests > 0 && failed / Math.max(requests, failed) < Floor.paymentsMinRate) return false;
  return true;
}
