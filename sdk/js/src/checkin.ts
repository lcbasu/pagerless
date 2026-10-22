import { readEnv } from "./config.js";
import { getClient, platformFetch } from "./global.js";
import { scrubString } from "./scrub.js";
import type { CheckInSchedule, CheckInStatus } from "./types.js";

/**
 * Scheduled-job check-ins: a job reports each run, and Pagerless tells (or wakes) you once when a run
 * is missed or fails. Sent at once, not batched: cron jobs and Lambdas often exit right after.
 */

export interface CheckInOptions {
  /** Default "ok". */
  status?: CheckInStatus;
  durationMs?: number;
  /** Why it failed (scrubbed before sending). */
  message?: string;
  /** Creates the check-in on first use and keeps it in step (unless edited in the web app). */
  schedule?: CheckInSchedule;
  /** Idempotency key for this run; a retry with the same id counts once. */
  id?: string;
  /** Default: the running client's key, else env PAGERLESS_KEY. */
  key?: string;
  /** Events URL as for `init` (the check-in URL is derived from it). Default: client, env, production. */
  endpoint?: string;
  /** Default 5000 ms. */
  timeoutMs?: number;
  fetch?: typeof fetch;
  /** Clock for `monitor`'s run time. Default Date.now. */
  now?: () => number;
  /** Environment variables source (Workers `env`). */
  envSource?: Record<string, unknown>;
}

const DEFAULT_EVENTS = "https://events.pagerless.dev/v1/events";
const SLUG = /^[a-z0-9][a-z0-9._-]{0,63}$/;

/** "…/v1/events" → "…/v1/checkins/<slug>" (same host and prefix, so local dev's /ingest works too). */
export function checkInUrl(eventsUrl: string, slug: string): string {
  const base = eventsUrl.replace(/\/v1\/events\/?$/, "");
  return `${base.replace(/\/+$/, "")}/v1/checkins/${encodeURIComponent(slug)}`;
}

function warn(message: string): void {
  try {
    if (readEnv("PAGERLESS_DEBUG") === "1") console.warn(`[pagerless] ${message}`);
  } catch {
    // never break the job
  }
}

/**
 * Reports one run of a scheduled job. Resolves true when Pagerless accepted it; false when it could not
 * be sent (no key, bad slug, network). Never rejects.
 *
 *   await checkIn("nightly-backup", { schedule: { cron: "30 3 * * *" } });
 */
export async function checkIn(slug: string, options: CheckInOptions = {}): Promise<boolean> {
  try {
    const name = String(slug).trim().toLowerCase();
    if (!SLUG.test(name)) {
      warn(`check-in "${String(slug).slice(0, 64)}" ignored: use 1-64 letters, digits, '.', '_' or '-'`);
      return false;
    }
    const client = getClient();
    const key = options.key ?? client?.config.key ?? readEnv("PAGERLESS_KEY", options.envSource);
    if (!key) return false;
    const events =
      options.endpoint ?? client?.config.url ?? readEnv("PAGERLESS_ENDPOINT", options.envSource) ?? DEFAULT_EVENTS;
    const doFetch = options.fetch ?? platformFetch();
    if (!doFetch) return false;
    const body: Record<string, unknown> = { status: options.status ?? "ok" };
    if (options.durationMs !== undefined && Number.isFinite(options.durationMs) && options.durationMs >= 0) {
      body.durationMs = Math.round(options.durationMs);
    }
    if (options.message) body.message = scrubString(options.message).slice(0, 500);
    if (options.schedule) body.schedule = options.schedule;
    if (options.id) body.id = options.id;
    if (client) body.env = client.config.environment;
    const controller = typeof AbortController === "function" ? new AbortController() : undefined;
    const timer = controller ? setTimeout(() => controller.abort(), options.timeoutMs ?? 5000) : undefined;
    try {
      const res = await doFetch(checkInUrl(events, name), {
        method: "POST",
        headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
        body: JSON.stringify(body),
        ...(controller ? { signal: controller.signal } : {}),
      });
      if (!res.ok) warn(`check-in "${name}" was refused (${res.status})`);
      return res.ok;
    } finally {
      if (timer !== undefined) clearTimeout(timer);
    }
  } catch (err) {
    warn(`check-in failed: ${err instanceof Error ? err.message : String(err)}`);
    return false;
  }
}

/**
 * Runs `fn` and reports the run: "ok" with its duration, or "failed" with the error's message (then
 * rethrows it). A run that never finishes is caught as a miss by the schedule.
 *
 *   await monitor("nightly-backup", { cron: "30 3 * * *" }, () => backup());
 */
export async function monitor<T>(
  slug: string,
  schedule: CheckInSchedule,
  fn: () => T | Promise<T>,
  options: Omit<CheckInOptions, "status" | "schedule" | "durationMs" | "message"> = {},
): Promise<T> {
  const now = options.now ?? (() => Date.now());
  const started = now();
  let result: T;
  try {
    result = await fn();
  } catch (err) {
    const message = err instanceof Error ? `${err.name}: ${err.message}` : String(err);
    await checkIn(slug, { ...options, schedule, status: "failed", durationMs: now() - started, message });
    throw err;
  }
  await checkIn(slug, { ...options, schedule, status: "ok", durationMs: now() - started });
  return result;
}
