import { describe, expect, it } from "vitest";
import {
  CHECKIN_EARLY_TOLERANCE_MS,
  type CheckInTiming,
  checkInName,
  defaultGraceSeconds,
  effectiveGraceSeconds,
  followingCheckInDue,
  nextCheckInDue,
} from "./checkin.js";
import { CronError, cronGapSeconds, fromWallClock, isValidCron, nextCronTick, parseCron, wallClock } from "./cron.js";
import { CheckInBody, CheckInEdit, CheckInSchedule, IngestEvent } from "./wire.js";

const H = 3_600_000;
const D = 24 * H;
const iso = (ms: number | null) => (ms === null ? null : new Date(ms).toISOString());
const timing = (t: Partial<CheckInTiming>): CheckInTiming => ({
  expectEverySeconds: null,
  cron: null,
  tz: null,
  graceSeconds: null,
  ...t,
});

describe("cron parsing", () => {
  it("reads numbers, ranges, steps, lists, names and macros", () => {
    const c = parseCron("*/15 9-17/4 1,15 jan-mar MON-fri");
    expect([...c.minutes]).toEqual([0, 15, 30, 45]);
    expect([...c.hours]).toEqual([9, 13, 17]);
    expect([...c.days]).toEqual([1, 15]);
    expect([...c.months]).toEqual([1, 2, 3]);
    expect([...c.weekdays]).toEqual([1, 2, 3, 4, 5]);
    expect(c.anyDay).toBe(false);
    expect(parseCron("@daily")).toEqual(parseCron("0 0 * * *"));
    expect(parseCron("0 0 * * 7").weekdays.has(0)).toBe(true);
    expect([...parseCron("5/20 * * * *").minutes]).toEqual([5, 25, 45]);
  });

  it("rejects bad expressions with a reason", () => {
    for (const bad of ["", "* * * *", "60 * * * *", "* 24 * * *", "5-1 * * * *", "*/0 * * * *", "a * * * *"]) {
      expect(() => parseCron(bad), bad).toThrow(CronError);
    }
    expect(isValidCron("0 0 31 2 *")).toBe(false); // never fires
    expect(isValidCron("30 3 * * *")).toBe(true);
  });
});

describe("cron ticks", () => {
  it("finds the next tick in UTC", () => {
    const at = Date.UTC(2026, 9, 22, 3, 30);
    expect(iso(nextCronTick(parseCron("30 3 * * *"), at, "UTC"))).toBe("2026-10-23T03:30:00.000Z");
    expect(iso(nextCronTick(parseCron("30 3 * * *"), at - 1, "UTC"))).toBe("2026-10-22T03:30:00.000Z");
    expect(iso(nextCronTick(parseCron("0 0 1 * *"), at, "UTC"))).toBe("2026-11-01T00:00:00.000Z");
    // Thursday 22 Oct 2026; next Monday is the 26th.
    expect(iso(nextCronTick(parseCron("0 9 * * 1"), at, "UTC"))).toBe("2026-10-26T09:00:00.000Z");
  });

  it("restricted day-of-month and weekday match either day", () => {
    // The 1st, or any Friday (the 23rd is the first after the 22nd).
    expect(iso(nextCronTick(parseCron("0 0 1 * 5"), Date.UTC(2026, 9, 22), "UTC"))).toBe("2026-10-23T00:00:00.000Z");
  });

  it("follows the zone's wall clock", () => {
    const at = Date.UTC(2026, 9, 22, 0, 0);
    // 03:30 in Kolkata (UTC+5:30) is 22:00 UTC the day before.
    expect(iso(nextCronTick(parseCron("30 3 * * *"), at, "Asia/Kolkata"))).toBe("2026-10-22T22:00:00.000Z");
  });

  it("DST spring forward: a skipped time runs as if the clock hadn't moved, once", () => {
    // US clocks jump 02:00 EST → 03:00 EDT on 8 March 2026; 02:30 doesn't exist that night.
    const before = Date.UTC(2026, 2, 7, 12);
    const t = nextCronTick(parseCron("30 2 * * *"), before, "America/New_York");
    expect(iso(t)).toBe("2026-03-08T07:30:00.000Z"); // 03:30 EDT
    // The day after it is back to 02:30 EDT.
    expect(iso(nextCronTick(parseCron("30 2 * * *"), t ?? 0, "America/New_York"))).toBe("2026-03-09T06:30:00.000Z");
  });

  it("DST fall back: a time that happens twice runs the first time, once", () => {
    // 01:30 happens twice on 1 November 2026 in New York (EDT, then EST).
    const before = Date.UTC(2026, 9, 31, 12);
    const first = nextCronTick(parseCron("30 1 * * *"), before, "America/New_York");
    expect(iso(first)).toBe("2026-11-01T05:30:00.000Z"); // 01:30 EDT
    // Not again at 01:30 EST an hour later: next is the 2nd.
    expect(iso(nextCronTick(parseCron("30 1 * * *"), first ?? 0, "America/New_York"))).toBe("2026-11-02T06:30:00.000Z");
  });

  it("wall clock round trip and DST gap/overlap", () => {
    const tz = "Europe/London";
    const at = Date.UTC(2026, 6, 1, 12);
    expect(fromWallClock(wallClock(at, tz), tz)).toBe(at);
    expect(iso(fromWallClock(Date.UTC(2026, 2, 29, 1, 30), tz))).toBe("2026-03-29T01:30:00.000Z"); // gap → 02:30 BST
    expect(iso(fromWallClock(Date.UTC(2026, 9, 25, 1, 30), tz))).toBe("2026-10-25T00:30:00.000Z"); // first 01:30 (BST)
  });

  it("gap between ticks", () => {
    expect(cronGapSeconds(parseCron("0 */6 * * *"), Date.UTC(2026, 0, 1), "UTC")).toBe(6 * 3600);
  });
});

describe("check-in due times", () => {
  const at = Date.UTC(2026, 9, 22, 3, 31);

  it("interval: elapsed time plus grace (default a tenth, 5 min to 1 h)", () => {
    expect(defaultGraceSeconds(60)).toBe(300);
    expect(defaultGraceSeconds(6 * 3600)).toBe(2160);
    expect(defaultGraceSeconds(30 * 86400)).toBe(3600);
    const due = nextCheckInDue(timing({ expectEverySeconds: 6 * 3600 }), at, null);
    expect(due).toEqual({ dueAt: at + 6 * H, alertAt: at + 6 * H + 2160_000 });
    const set = nextCheckInDue(timing({ expectEverySeconds: 86400, graceSeconds: 600 }), at, null);
    expect(set).toEqual({ dueAt: at + D, alertAt: at + D + 600_000 });
  });

  it("interval ignores DST (elapsed time)", () => {
    const sat = Date.UTC(2026, 2, 7, 8); // 03:00 EST
    const due = nextCheckInDue(timing({ expectEverySeconds: 86400 }), sat, "America/New_York");
    expect(due?.dueAt).toBe(sat + D);
  });

  it("cron: the next tick after the run, in the cron's zone, else the account's, else UTC", () => {
    const nightly = timing({ cron: "30 3 * * *", graceSeconds: 900 });
    expect(iso(nextCheckInDue(nightly, at, null)?.dueAt ?? null)).toBe("2026-10-23T03:30:00.000Z");
    expect(iso(nextCheckInDue(nightly, at, "Asia/Kolkata")?.dueAt ?? null)).toBe("2026-10-22T22:00:00.000Z");
    expect(iso(nextCheckInDue({ ...nightly, tz: "UTC" }, at, "Asia/Kolkata")?.dueAt ?? null)).toBe(
      "2026-10-23T03:30:00.000Z",
    );
    const due = nextCheckInDue(nightly, at, null);
    expect(due && due.alertAt - due.dueAt).toBe(900_000);
  });

  it("a run reported slightly early still counts for its tick", () => {
    const tick = Date.UTC(2026, 9, 22, 3, 30);
    const early = tick - 2_000;
    expect(CHECKIN_EARLY_TOLERANCE_MS).toBeGreaterThan(2_000);
    expect(iso(nextCheckInDue(timing({ cron: "30 3 * * *" }), early, null)?.dueAt ?? null)).toBe(
      "2026-10-23T03:30:00.000Z",
    );
  });

  it("cron DST in the account zone: due moves with the wall clock", () => {
    const nightly = timing({ cron: "0 3 * * *" });
    const sat = Date.UTC(2026, 2, 7, 8, 1); // Sat 03:01 EST
    const sun = nextCheckInDue(nightly, sat, "America/New_York")?.dueAt ?? 0;
    expect(iso(sun)).toBe("2026-03-08T07:00:00.000Z"); // Sun 03:00 EDT: only 23 hours later
  });

  it("default grace for cron is from its gap", () => {
    expect(effectiveGraceSeconds(timing({ cron: "0 */6 * * *" }), at, null)).toBe(2160);
    expect(effectiveGraceSeconds(timing({ cron: "0 0 1 * *" }), at, null)).toBe(3600);
  });

  it("no schedule: no due time", () => {
    expect(nextCheckInDue(timing({}), at, null)).toBeNull();
  });

  it("after a miss, skips every tick whose alert has also passed", () => {
    const every = timing({ expectEverySeconds: 3600, graceSeconds: 300 });
    const due = { dueAt: at, alertAt: at + 300_000 };
    expect(followingCheckInDue(every, due, at + 300_000, null)).toEqual({
      dueAt: at + H,
      alertAt: at + H + 300_000,
    });
    // Slept 5 hours: one step to the first alert still ahead.
    const later = followingCheckInDue(every, due, at + 5 * H + 300_000, null);
    expect(later?.alertAt).toBeGreaterThan(at + 5 * H + 300_000);
    expect(later?.dueAt).toBe(at + 6 * H);
    const nightly = timing({ cron: "30 3 * * *", graceSeconds: 900 });
    const d0 = nextCheckInDue(nightly, at - D, null);
    expect(d0 && iso(followingCheckInDue(nightly, d0, d0.alertAt + 3 * D, null)?.dueAt ?? null)).toBe(
      "2026-10-26T03:30:00.000Z",
    );
  });

  it("names from slugs", () => {
    expect(checkInName("nightly-backup")).toBe("Nightly backup");
    expect(checkInName("sync.orders_daily")).toBe("Sync orders daily");
  });
});

describe("check-in wire schemas", () => {
  it("schedule needs exactly one of interval or cron", () => {
    expect(CheckInSchedule.safeParse({ expectEverySeconds: 3600 }).success).toBe(true);
    expect(CheckInSchedule.safeParse({ cron: "@daily", tz: "Europe/London", level: "wake" }).success).toBe(true);
    expect(CheckInSchedule.safeParse({}).success).toBe(false);
    expect(CheckInSchedule.safeParse({ expectEverySeconds: 3600, cron: "@daily" }).success).toBe(false);
    expect(CheckInSchedule.safeParse({ expectEverySeconds: 30 }).success).toBe(false);
    expect(CheckInSchedule.safeParse({ cron: "0 0 31 2 *" }).success).toBe(false);
    expect(CheckInSchedule.safeParse({ cron: "@daily", tz: "Mars/Base" }).success).toBe(false);
    expect(CheckInSchedule.safeParse({ cron: "@daily", level: "log" }).success).toBe(false);
    expect(CheckInEdit.safeParse({ cron: "@daily", paused: true }).success).toBe(true);
  });

  it("empty body is an ok run", () => {
    expect(CheckInBody.parse({})).toEqual({ status: "ok" });
    expect(CheckInBody.safeParse({ status: "maybe" }).success).toBe(false);
  });

  it("a checkin event carries a lowercased slug", () => {
    const e = IngestEvent.parse({
      v: 1,
      id: "ci_12345678",
      type: "checkin",
      ts: 1,
      service: "cron",
      checkin: { slug: " Nightly-Backup ", status: "failed", durationMs: 1200 },
    });
    expect(e.checkin).toEqual({ slug: "nightly-backup", status: "failed", durationMs: 1200 });
    expect(
      IngestEvent.safeParse({ v: 1, id: "ci_12345678", type: "checkin", ts: 1, service: "c", checkin: { slug: "-x" } })
        .success,
    ).toBe(false);
  });
});
