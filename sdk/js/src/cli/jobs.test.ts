import { describe, expect, it } from "vitest";
import type { Job } from "./detect.js";
import { jobSchedule, jobSlug } from "./jobs.js";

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
});
