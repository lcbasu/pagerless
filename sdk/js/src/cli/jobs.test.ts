import { describe, expect, it } from "vitest";
import type { Job } from "./detect.js";
import { jobSchedule, jobSlug, pingLine } from "./jobs.js";

const job = (schedule: string): Job => ({ name: "x", schedule, source: "aws-scheduler", file: "a.tf" });

describe("job schedules for check-in pings", () => {
  it("AWS cron → 5-field cron (? → *, weekdays 1-7 → 0-6); rate and intervals → seconds", () => {
    expect(jobSchedule(job("cron(0 2 * * ? *)"))).toEqual({ cron: "0 2 * * *", tz: "UTC" });
    expect(jobSchedule(job("cron(0 4 ? * 1 *)"))).toEqual({ cron: "0 4 * * 0", tz: "UTC" });
    expect(jobSchedule(job("cron(0 4 ? * SUN *)"))).toEqual({ cron: "0 4 * * SUN", tz: "UTC" });
    expect(jobSchedule(job("rate(1 hour)"))).toEqual({ expectEverySeconds: 3600 });
    expect(jobSchedule(job("every 30 minutes"))).toEqual({ expectEverySeconds: 1800 });
    expect(jobSchedule(job("*/15 * * * *"))).toEqual({ cron: "*/15 * * * *", tz: "UTC" });
  });
  it("gives up rather than guess (L, W, #)", () => {
    expect(jobSchedule(job("cron(0 0 L * ? *)"))).toBeNull();
  });
  it("slugs fit the check-in rules", () => {
    expect(jobSlug("proofsource-edge (cron)")).toBe("proofsource-edge-cron");
    expect(jobSlug("Nightly Report!")).toBe("nightly-report");
  });
  it("a Temporal schedule needs nothing once its worker has the interceptor", () => {
    const j: Job = { name: "Nightly Export", schedule: "0 3 * * *", source: "temporal", file: "w.go" };
    expect(pingLine(j, "https://events.pagerless.dev", true)).toMatch(/^nothing: /);
    expect(pingLine(j, "https://events.pagerless.dev")).toContain("pagerlesstemporal.New(c)");
    expect(pingLine(j, "https://events.pagerless.dev")).toContain('pagerless.CheckIn(ctx, "nightly-export"');
  });
});

describe("missed-run windows for EventBridge rules", () => {
  it("are twice the rate (at least 5 minutes) up to 6 hours, and none for daily or cron schedules", async () => {
    const { rateSeconds, watchedRules } = await import("./codemod.js");
    expect(rateSeconds("rate(1 minute)")).toBe(60);
    expect(rateSeconds("rate(6 hours)")).toBe(21600);
    expect(rateSeconds("cron(30 3 * * ? *)")).toBeNull();
    const d = {
      jobs: [
        {
          name: "probe",
          schedule: "rate(1 minute)",
          source: "eventbridge",
          file: "a.tf",
          resource: "aws_cloudwatch_event_rule.probe",
        },
        {
          name: "status",
          schedule: "rate(5 minutes)",
          source: "eventbridge",
          file: "a.tf",
          resource: "aws_cloudwatch_event_rule.status",
        },
        {
          name: "check",
          schedule: "rate(6 hours)",
          source: "eventbridge",
          file: "a.tf",
          resource: "aws_cloudwatch_event_rule.check",
        },
        {
          name: "digest",
          schedule: "cron(30 3 * * ? *)",
          source: "eventbridge",
          file: "a.tf",
          resource: "aws_cloudwatch_event_rule.digest",
        },
        { name: "sched", schedule: "rate(1 hour)", source: "aws-scheduler", file: "a.tf" },
      ],
    } as unknown as Parameters<typeof watchedRules>[0];
    expect(watchedRules(d).map((r) => [r.job.name, r.missedPeriod])).toEqual([
      ["probe", 300],
      ["status", 600],
      ["check", 43200],
      ["digest", null],
    ]);
  });
});
