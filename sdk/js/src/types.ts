import type { AllowRule } from "./scrub.js";

/**
 * Public types. The wire format itself is `IngestEvent` in @pagerless/schema; it is imported as a
 * type only inside the SDK (and checked against the zod schema in tests) so the published package
 * carries no zod and no private workspace types.
 */

/** How loud a custom event is: wake someone, tell them, or just log it. */
export type Severity = "wake" | "tell" | "log";

export type Tags = Record<string, string>;

export interface PagerlessOptions {
  /** Ingest key (write-only). Default: env PAGERLESS_KEY. No key means the SDK stays off. */
  key?: string;
  /**
   * Full events URL. Default: env PAGERLESS_ENDPOINT, else https://events.pagerless.dev/v1/events.
   * Local dev: http://localhost:8787/ingest/v1/events. A bare origin gets `/v1/events` appended.
   */
  endpoint?: string;
  /** Service name. Default: env PAGERLESS_SERVICE, host-provided names, npm package name, "app". */
  service?: string;
  /** Environment name. Default: env PAGERLESS_ENV, VERCEL_ENV, NODE_ENV, "production". */
  environment?: string;
  /** Release / commit. Default: env PAGERLESS_RELEASE, then the host's commit or deployment id. */
  release?: string;
  /** Tags added to every event (scrubbed like any other tag). */
  tags?: Tags;
  /** Grouping window. Default 10 000 ms. */
  windowMs?: number;
  /** Heartbeat interval. Default 60 000 ms. */
  heartbeatMs?: number;
  /**
   * Send heartbeats, so Pagerless notices when the app goes quiet. Default true; the browser
   * entry turns it off (a closed tab is not an outage).
   */
  heartbeat?: boolean;
  /** Most distinct error patterns kept in memory (LRU). Default 1000. */
  maxPatterns?: number;
  /** Most route+status buckets per window; the rest fold into "(other)". Default 200. */
  maxRoutes?: number;
  /** Most events waiting to send; beyond this, events are dropped and counted. Default 1000. */
  maxQueue?: number;
  /** Values that must never be redacted (exact strings or patterns). */
  allow?: AllowRule[];
  /** Extra patterns to redact everywhere. */
  scrubPatterns?: RegExp[];
  /** Last look at each event before it is queued; return null to drop it. Runs after scrubbing. */
  beforeSend?: (event: OutgoingEvent) => OutgoingEvent | null;
  /** Set false to turn the SDK off without removing it. */
  enabled?: boolean;
  /** Log SDK problems to console.warn. Default false. */
  debug?: boolean;
  /** Send a deploy marker when the SDK starts. Default true. */
  deployMarker?: boolean;
  /** Use timers for windows, heartbeats and sends. Default true in Node, false on edge runtimes. */
  timers?: boolean;
  /** Request timeout for sends. Default 5000 ms. */
  timeoutMs?: number;
  /** Injected for tests and unusual runtimes. */
  fetch?: typeof fetch;
  now?: () => number;
  random?: () => number;
  /** Environment variables source (Workers `env`). Default: process.env when available. */
  envSource?: Record<string, unknown>;
}

export interface CaptureContext {
  route?: string;
  tags?: Tags;
  /** HTTP status this error produced, if any. */
  status?: number;
  /** Override the computed grouping key. */
  fingerprint?: string;
}

export interface EventInput {
  title: string;
  severity?: Severity;
  tags?: Tags;
  route?: string;
  /** Override the grouping key (default: the title). */
  fingerprint?: string;
}

/** Structural mirror of `IngestEvent` (output side) for beforeSend; kept equal by a type test. */
export interface OutgoingEvent {
  v: 1;
  id: string;
  type: "error" | "metric" | "heartbeat" | "deploy" | "custom" | "resolve" | "checkin";
  ts: number;
  service: string;
  env: string;
  release?: string | undefined;
  fingerprint?: string | undefined;
  route?: string | undefined;
  count: number;
  window_s?: number | undefined;
  status?: number | undefined;
  error?: { type: string; message: string; stack?: string | undefined } | undefined;
  metric?: { name: string; value: number; unit?: string | undefined } | undefined;
  tags?: Record<string, string> | undefined;
  severity?: Severity | undefined;
  title?: string | undefined;
  checkin?:
    | {
        slug: string;
        status: CheckInStatus;
        durationMs?: number | undefined;
        message?: string | undefined;
        schedule?: CheckInSchedule | undefined;
      }
    | undefined;
}

export type CheckInStatus = "ok" | "failed";

/**
 * When a scheduled job should report. Give exactly one of `expectEverySeconds` (time since the last run)
 * or `cron` ("30 3 * * *", in `tz`; default your account's time zone, else UTC).
 */
export interface CheckInSchedule {
  /** Plain-words name for alerts ("Nightly backup"). Default: from the slug. */
  name?: string | undefined;
  expectEverySeconds?: number | undefined;
  cron?: string | undefined;
  /** IANA time zone for `cron`, e.g. "Europe/London". */
  tz?: string | undefined;
  /** How late a run may be before it counts as missed. Default: a tenth of the gap, 5 min to 1 h. */
  graceSeconds?: number | undefined;
  /** "tell" (default) or "wake" when a run is missed or fails. */
  level?: "tell" | "wake" | undefined;
}
