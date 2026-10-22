import type { Job } from "./detect.js";

/**
 * Scheduled jobs become check-ins on their first ping: the ping carries the schedule, so Pagerless
 * starts watching from the first real run. connect never pre-registers a job (its clock would start
 * before the job pings, and page for a run that was never wired).
 */

/** A check-in slug from a job name: "proofsource-nightly-report", "reconcile-payouts". */
export function jobSlug(name: string): string {
  const s = name
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/^[^a-z0-9]+|-+$/g, "")
    .slice(0, 64);
  return s || "job";
}

export type JobSchedule = { cron: string; tz: string } | { expectEverySeconds: number };

const UNIT_S: Record<string, number> = { minute: 60, minutes: 60, hour: 3600, hours: 3600, day: 86_400, days: 86_400 };

/**
 * The schedule a ping should declare. AWS `cron(m h dom mon dow year)` becomes 5-field cron
 * (`?` → `*`, AWS weekdays 1-7 → 0-6); `rate(…)` and Temporal intervals become seconds. Null when
 * it can't be said exactly (L, W, # and the like): the ping then creates an unscheduled check-in.
 */
export function jobSchedule(j: Job): JobSchedule | null {
  const s = j.schedule.trim();
  const rate = /^rate\((\d+)\s+(\w+)\)$/.exec(s) ?? /^every (\d+) (\w+)$/.exec(s);
  if (rate) {
    const unit = UNIT_S[rate[2] ?? ""];
    const n = Number(rate[1]) * (unit ?? (rate[2]?.startsWith("second") ? 1 : 0));
    return n >= 60 ? { expectEverySeconds: n } : null;
  }
  const aws = /^cron\((.+)\)$/.exec(s);
  if (aws) {
    const f = (aws[1] ?? "").trim().split(/\s+/);
    if (f.length !== 6 || f.some((x) => /[LW#]/.test(x))) return null;
    const dow = (f[4] ?? "*").replace(/\b([1-7])\b/g, (d) => String(Number(d) - 1));
    return { cron: [f[0], f[1], f[2] === "?" ? "*" : f[2], f[3], dow === "?" ? "*" : dow].join(" "), tz: "UTC" };
  }
  return s.split(/\s+/).length === 5 || s.startsWith("@") ? { cron: s, tz: "UTC" } : null;
}

function scheduleJs(s: JobSchedule | null): string {
  if (!s) return "";
  return "cron" in s
    ? `, { schedule: { cron: "${s.cron}" } }`
    : `, { schedule: { expectEverySeconds: ${s.expectEverySeconds} } }`;
}

function scheduleGo(s: JobSchedule | null): string {
  if (!s) return "";
  return "cron" in s
    ? `, pagerless.WithSchedule(pagerless.Schedule{Cron: "${s.cron}"})`
    : `, pagerless.WithSchedule(pagerless.Schedule{Every: ${s.expectEverySeconds} * time.Second})`;
}

/**
 * The one line that makes this job report each run, in the job's own language. A Temporal
 * schedule needs none once its worker has the Pagerless interceptor (`temporalWired`).
 */
export function pingLine(j: Job, eventsBase: string, temporalWired = false): string {
  const slug = j.name === "<job>" ? "<job>" : jobSlug(j.name);
  const sch = jobSchedule(j);
  switch (j.source) {
    case "wrangler":
      return `in scheduled(): await checkIn("${slug}"${scheduleJs(sch)}) (from "pagerless")`;
    case "temporal":
      return temporalWired
        ? "nothing: the worker's Pagerless interceptor checks in every scheduled run"
        : `in worker.Options: Interceptors: []interceptor.WorkerInterceptor{pagerlesstemporal.New(c)} (or pagerless.CheckIn(ctx, "${slug}"${scheduleGo(sch)}) at the end of the workflow)`;
    default:
      return `at the end of its target: POST ${eventsBase}/v1/checkins/${slug} with Authorization: Bearer $PAGERLESS_KEY`;
  }
}
