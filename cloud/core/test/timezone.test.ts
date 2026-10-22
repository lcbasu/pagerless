import { accountErrorCode } from "@pagerless/schema";
import { describe, expect, it } from "vitest";
import { clockTime } from "../src/plan.js";
import { inDO, maya, uid } from "./fixtures.js";

// Demo bug: the problem page said "started 10:02 am" (Maya's IST) while the helper said "the 4:32
// update" (UTC), because the account zone was never set and fell back to UTC.
describe("time zone for plain-words times", () => {
  it("no zone anywhere: unknown (null), not UTC", async () => {
    const out = await inDO(uid("acc"), (o) => o.getSettings());
    expect(out.timeZone).toBeNull();
  });

  it("falls back to the quiet hours zone", async () => {
    const out = await inDO(uid("acc"), async (o) => {
      await o.setAlertSettings(
        { quietHours: { start: "22:00", end: "07:00", tz: "Asia/Kolkata" }, wakeFor: [], morningSummary: null },
        "per_maya",
      );
      return o.getSettings();
    });
    expect(out.timeZone).toBe("Asia/Kolkata");
  });

  it("then to a channel's tz; an unknown zone is skipped; the account setting wins", async () => {
    const out = await inDO(uid("acc"), async (o) => {
      await o.upsertPerson(maya);
      for (const [id, tz] of [
        ["chn_a", "Mars/Olympus"],
        ["chn_b", "Asia/Kolkata"],
      ] as const)
        await o.upsertChannel({
          id,
          kind: "email",
          personId: "per_maya",
          config: { to: "maya@example.com", tz },
          levels: ["tell"],
          lastTestAt: null,
          lastTestOk: null,
        });
      const fromChannel = await o.getSettings();
      await o.setTimeZone("America/New_York", "per_maya");
      return { fromChannel, set: await o.getSettings() };
    });
    expect(out.fromChannel.timeZone).toBe("Asia/Kolkata");
    expect(out.set.timeZone).toBe("America/New_York");
  });

  it("setTimeZone trims and validates the zone", async () => {
    const out = await inDO(uid("acc"), async (o) => {
      const set = await o.setTimeZone(" Asia/Kolkata ", "per_maya");
      const bad = await o.setTimeZone("Mars/Olympus", "per_maya").then(
        () => null,
        (e: unknown) => accountErrorCode(e),
      );
      return { set, bad, now: await o.getSettings() };
    });
    expect(out.set).toEqual({ timeZone: "Asia/Kolkata" });
    expect(out.bad).toBe("invalid_input");
    expect(out.now.timeZone).toBe("Asia/Kolkata");
  });

  it("clockTime names UTC when the zone is unknown, so it never reads as local", () => {
    const at = Date.UTC(2030, 9, 22, 4, 32);
    expect(clockTime(at, "Asia/Kolkata")).toBe("10:02 AM");
    expect(clockTime(at, null)).toBe("4:32 AM UTC");
    expect(clockTime(at, "Mars/Olympus")).toBe("4:32 AM UTC");
  });
});
