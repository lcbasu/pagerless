import { type IngestEvent, jobKey, type Level, SignalKind, type Watcher } from "@pagerless/schema";
import { scrub } from "./scrub.js";
import { is5xx, isErrorLike, isRequestMetric } from "./signals.js";

/**
 * Pure helpers for the per-service activity log (see Activity in @pagerless/schema): what kind of
 * signal an event is, its plain title, the service it is filed under and the tags kept with it.
 * Every text here is untrusted: it is stored for display only.
 */

/** Tags kept per signal, and their sizes (the wire caps them too; this is the second line). */
export const MAX_TAGS = 30;
const TAG_KEY_MAX = 64;
const TAG_VALUE_MAX = 256;

/** Service name used once an app has more distinct names than Activity.maxServicesPerProject. */
export const OVERFLOW_SERVICE = "other";

const ECS_STATUS = /"lastStatus"\s*:\s*"(STOPPED|RUNNING)"/;

/** True when the event is an AWS ECS task state change (EventBridge), whatever ingest tagged. */
function ecsStatus(e: IngestEvent): "STOPPED" | "RUNNING" | null {
  const source = e.tags?.source ?? "";
  const fromEcs = source === "aws.ecs" || /ECS Task State Change/i.test(e.title ?? "");
  if (!fromEcs) return null;
  const m = ECS_STATUS.exec(e.error?.message ?? "");
  return m ? (m[1] as "STOPPED" | "RUNNING") : null;
}

/** Kinds that say a service is healthy again. */
export const RECOVERY_KINDS: ReadonlySet<SignalKind> = new Set<SignalKind>(["task_running", "alarm_ok", "resolved"]);

const isAlarm = (e: IngestEvent) => e.tags?.alarm !== undefined || e.tags?.source === "aws.cloudwatch";

/**
 * The kind of one signal: ingest's own `tags.kind` when it is a known kind, else derived from the
 * event. Never throws; anything unknown is "event".
 */
export function signalKindOf(e: IngestEvent): SignalKind {
  const tagged = SignalKind.safeParse(e.tags?.kind);
  // An error or failed request is never filed as a recovery, whatever its tags say.
  if (tagged.success && !(RECOVERY_KINDS.has(tagged.data) && (e.type === "error" || e.type === "metric"))) {
    return tagged.data;
  }
  switch (e.type) {
    case "checkin":
      return e.checkin?.status === "failed" ? "checkin_failed" : "checkin";
    case "deploy":
      return "deploy";
    case "resolve": {
      const ecs = ecsStatus(e);
      if (ecs === "RUNNING") return "task_running";
      if (ecs === "STOPPED") return "aws_event";
      return isAlarm(e) ? "alarm_ok" : "resolved";
    }
    case "error":
      return "error";
    case "metric":
      return is5xx(e) || isErrorLike(e) ? "http_errors" : "event";
    case "custom": {
      const ecs = ecsStatus(e);
      if (ecs === "STOPPED") return "task_stopped";
      if (ecs === "RUNNING") return "task_running";
      if (isAlarm(e)) return "alarm";
      if ((e.tags?.source ?? "").startsWith("aws.")) return "aws_event";
      return is5xx(e) ? "http_errors" : "event";
    }
    default:
      return "event";
  }
}

/**
 * Whether the event goes in the activity log. Heartbeats only update status, and successful request
 * metrics are traffic: either would push real signals out of the 200 kept per service.
 */
export function isLoggedSignal(e: IngestEvent): boolean {
  if (e.type === "heartbeat") return false;
  if (e.type === "metric") return isRequestMetric(e) ? is5xx(e) || isErrorLike(e) : isErrorLike(e);
  return true;
}

/** The service a signal is filed under: a scheduled job's runs go under "job:<slug>". */
export function activityServiceOf(e: IngestEvent): string {
  if (e.type === "checkin" && e.checkin) return jobKey(e.checkin.slug).slice(0, 100);
  return e.service.slice(0, 100);
}

/** One plain line for the signal, scrubbed and capped at 200 characters. */
export function signalTitle(e: IngestEvent, kind: SignalKind): string {
  let t: string;
  if (e.title) t = e.title;
  else if (e.type === "checkin" && e.checkin) {
    t = e.checkin.status === "failed" ? `${e.checkin.slug} failed` : `${e.checkin.slug} ran`;
  } else if (e.type === "deploy") t = e.release ? `New update ${e.release}` : "New update";
  else if (e.error) t = `${e.error.type}: ${e.error.message}`;
  else if (e.status !== undefined) {
    t = `${e.count} request${e.count === 1 ? "" : "s"} failed with ${e.status}${e.route ? ` on ${e.route}` : ""}`;
  } else if (kind === "alarm_ok") t = `${e.tags?.alarm ?? "Alarm"} is back to OK`;
  else if (kind === "resolved") t = "Back to normal";
  else t = `${e.type} from ${e.service}`;
  return scrub(t.replace(/\s+/g, " ").trim(), 200) || kind;
}

/** How loud the source asked for it to be; null when it didn't say. */
export function signalLevel(e: IngestEvent): Level | null {
  if (e.severity) return e.severity;
  if (e.type === "checkin") return e.checkin?.schedule?.level ?? null;
  return null;
}

/** At most MAX_TAGS tags, keys and values capped and scrubbed again. */
export function capTags(tags: Record<string, string> | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  let n = 0;
  for (const [k, v] of Object.entries(tags ?? {})) {
    if (n >= MAX_TAGS) break;
    const key = k.slice(0, TAG_KEY_MAX);
    if (!key || key in out) continue;
    out[key] = scrub(String(v), TAG_VALUE_MAX);
    n++;
  }
  return out;
}

/** Where the service runs, as its tags say: `service_platform`, else the AWS source or namespace. */
export function platformOf(tags: Record<string, string> | undefined): string | null {
  const p = tags?.service_platform?.trim().toLowerCase();
  if (p) return p.slice(0, 40);
  const source = tags?.source ?? "";
  const ns = tags?.namespace ?? "";
  if (source === "aws.ecs" || ns === "AWS/ECS" || ns === "ECS/ContainerInsights") return "ecs";
  if (source === "aws.lambda" || ns === "AWS/Lambda") return "lambda";
  if (source.startsWith("aws.")) return "aws";
  return null;
}

/** The CloudWatch alarm or EventBridge rule that sent the signal, when its tags name one. */
export function watcherOf(tags: Record<string, string> | undefined): Watcher | null {
  const alarm = tags?.alarm?.trim();
  if (alarm) return { kind: "alarm", name: alarm.slice(0, 256) };
  const rule = (tags?.aws_rule ?? ((tags?.source ?? "").startsWith("aws.") ? tags?.rule : undefined))?.trim();
  if (rule) return { kind: "aws_rule", name: rule.slice(0, 256) };
  return null;
}

/** Adds a watcher to a stored list (no duplicates, at most 50). */
export function withWatcher(list: Watcher[], w: Watcher | null): Watcher[] {
  if (!w || list.length >= 50 || list.some((x) => x.kind === w.kind && x.name === w.name)) return list;
  return [...list, w];
}

/** Parses a stored watcher list; anything unreadable is an empty list. */
export function parseWatchers(raw: string | null): Watcher[] {
  if (!raw) return [];
  try {
    const v = JSON.parse(raw) as unknown;
    if (!Array.isArray(v)) return [];
    return v
      .filter(
        (w): w is Watcher =>
          typeof w === "object" &&
          w !== null &&
          ((w as Watcher).kind === "alarm" || (w as Watcher).kind === "aws_rule") &&
          typeof (w as Watcher).name === "string",
      )
      .slice(0, 50);
  } catch {
    return [];
  }
}

/**
 * A started task proves the service healthy only once no task stopped for this long after it: ECS
 * replaces a crashed task within a minute, so a crash loop must not close its own alert.
 */
export const RUNNING_STEADY_MS = 10 * 60_000;

/** "proofsource-api-api is running again" */
export function runningAgainText(service: string): string {
  return `${service} is running again`;
}
