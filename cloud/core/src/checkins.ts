import {
  type CheckInLevel,
  type CheckInState,
  type CheckInStatus,
  type CheckInView,
  effectiveGraceSeconds,
  wallClock,
} from "@pagerless/schema";
import { clockTime } from "./plan.js";

/**
 * Pure check-in logic for AccountDO: row mapping and plain-words copy. No storage, no clock.
 * One problem per job, on `checkInKey`: a miss and a failure of the same job share it.
 */

export type CheckInRow = {
  project_id: string;
  slug: string;
  name: string;
  every_s: number | null;
  cron: string | null;
  tz: string | null;
  grace_s: number | null;
  level: CheckInLevel;
  edited: number;
  paused: number;
  created_at: number;
  last_at: number | null;
  last_status: CheckInStatus | null;
  last_duration_ms: number | null;
  due_at: number | null;
  alert_at: number | null;
};

/** Most check-ins one project may have; past this, new slugs are ignored (and logged). */
export const MAX_CHECKINS_PER_PROJECT = 200;

export function checkInKey(projectId: string, slug: string): string {
  return `${projectId}:checkin:${slug}`.slice(0, 200);
}

export function timingOf(r: CheckInRow) {
  return { expectEverySeconds: r.every_s, cron: r.cron, tz: r.tz, graceSeconds: r.grace_s };
}

export function hasSchedule(r: Pick<CheckInRow, "every_s" | "cron">): boolean {
  return r.every_s !== null || r.cron !== null;
}

export function checkInState(r: CheckInRow, problemOpen: boolean): CheckInState {
  if (r.paused === 1) return "paused";
  if (problemOpen) return r.last_status === "failed" ? "failed" : "late";
  if (r.last_status === "failed") return "failed";
  if (!hasSchedule(r)) return "unscheduled";
  return r.last_at === null ? "new" : "ok";
}

export function toCheckInView(
  r: CheckInRow,
  problemId: string | null,
  accountTz: string | null,
  nowMs: number,
): CheckInView {
  return {
    projectId: r.project_id,
    slug: r.slug,
    name: r.name,
    expectEverySeconds: r.every_s,
    cron: r.cron,
    tz: r.tz,
    graceSeconds: effectiveGraceSeconds(timingOf(r), r.last_at ?? nowMs, accountTz),
    level: r.level,
    editedInApp: r.edited === 1,
    paused: r.paused === 1,
    createdAt: r.created_at,
    lastAt: r.last_at,
    lastStatus: r.last_status,
    lastDurationMs: r.last_duration_ms,
    nextDueAt: r.paused === 1 ? null : r.due_at,
    state: checkInState(r, problemId !== null),
    problemId,
  };
}

/** "3:30 AM", or "Mon 3:30 AM" when it isn't the same day as `nowMs` (in the zone; UTC named when unknown). */
export function whenText(atMs: number, tz: string | null, nowMs: number): string {
  const clock = clockTime(atMs, tz);
  const zone = tz ?? "UTC";
  let sameDay = true;
  try {
    sameDay = Math.floor(wallClock(atMs, zone) / 86_400_000) === Math.floor(wallClock(nowMs, zone) / 86_400_000);
  } catch {
    // Unknown zone: clockTime already fell back to UTC; leave the day out.
  }
  if (sameDay) return clock;
  const day = new Intl.DateTimeFormat("en-US", { weekday: "short", timeZone: tz ?? "UTC" }).format(atMs);
  return `${day} ${clock}`;
}

/** Problem title for a missed run: "Nightly backup didn't run · due 3:30 AM". */
export function missedTitle(name: string, dueAt: number, tz: string | null, nowMs: number): string {
  return `${name} didn't run · due ${whenText(dueAt, tz, nowMs)}`.slice(0, 200);
}

/** Problem title for a failed run: "Nightly backup failed". */
export function failedTitle(name: string): string {
  return `${name} failed`.slice(0, 200);
}

export function missedAgainText(dueAt: number, tz: string | null, nowMs: number): string {
  return `Missed again: due ${whenText(dueAt, tz, nowMs)}`;
}

/** "Ran at 3:12 AM and failed: disk full". The job's message is untrusted; it is only displayed. */
export function failedRunText(at: number, tz: string | null, message: string | undefined): string {
  const why = message?.trim() ? `: ${message.trim()}` : "";
  return `Ran at ${clockTime(at, tz)} and failed${why}`;
}

/** Resolve summary when a good run arrives: "Ran at 3:41 AM (took 2 min)." */
export function ranText(at: number, tz: string | null, durationMs: number | undefined): string {
  return `Ran at ${clockTime(at, tz)}${durationMs !== undefined ? ` (took ${durationText(durationMs)})` : ""}.`;
}

export function durationText(ms: number): string {
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s} s`;
  const m = Math.round(s / 60);
  if (m < 120) return `${m} min`;
  const h = Math.round(m / 60);
  return h < 48 ? `${h} h` : `${Math.round(h / 24)} days`;
}

/** Decision reason: why this job is as loud as it is. */
export function levelReason(name: string, level: CheckInLevel): string {
  return level === "wake"
    ? `You asked to be woken if ${name} misses a run or fails`
    : `You asked to be told if ${name} misses a run or fails`;
}
