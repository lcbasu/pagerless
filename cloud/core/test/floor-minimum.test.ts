import type { Decider } from "@pagerless/schema";
import { describe, expect, it } from "vitest";
import { floorMinimum, floorOfKey } from "../src/signals.js";
import { event, inDO, maya, msg, uid } from "./fixtures.js";

// C5 (walkthrough cycle 2, 22 Oct): a payments problem opened under the floor key before the
// threshold, the decider said "same rate as usual" and the timeline read "Logged; nobody needs to
// look", then 8 s later "Payments are failing: this always wakes someone". Floors are never demoted.
const logsIt: Decider = {
  decide: async () => ({
    level: "log",
    confidence: 0.95,
    decidedBy: "rules",
    reason: "Same rate as usual for this problem. Recorded, no one notified.",
    floor: null,
  }),
};

describe("floor problems are never logged", () => {
  it("a payments problem below the threshold is told, not logged, and the timeline never says nobody needs to look", async () => {
    const acc = uid("acc");
    const out = await inDO(
      acc,
      async (o) => {
        await o.upsertPerson(maya);
        const r = await o.ingest([msg(acc, event({ route: "/api/checkout" }))]);
        const pid = r.opened[0] ?? "";
        return { problem: await o.getProblem(pid), timeline: await o.problemTimeline(pid) };
      },
      { decider: logsIt },
    );
    expect(out.problem?.key).toContain(":floor:payments_failing");
    expect(out.problem?.decision.level).toBe("tell");
    const texts = out.timeline.map((t) => t.text);
    expect(texts.some((t) => t.startsWith("Logged"))).toBe(false);
    expect(texts).toContain(
      "Worth a look, not urgent (Payments are failing is never just logged. Watching it closely)",
    );
  });

  it("an ordinary problem can still be logged", () => {
    const d = { level: "log", confidence: 1, decidedBy: "rules", reason: "x", floor: null } as const;
    expect(floorMinimum("prj:pattern:abc", d)).toBe(d);
    expect(floorMinimum("prj:floor:payments_failing", d).level).toBe("tell");
    expect(floorOfKey("prj:floor:app_silent:shop:production")).toBe("app_silent");
    expect(floorOfKey("prj:floor:nope")).toBeNull();
  });

  it("the timeline is in time order even when an entry carries an earlier event time", async () => {
    const acc = uid("acc");
    const out = await inDO(acc, async (o, { clock }) => {
      await o.upsertPerson(maya);
      const pid = (await o.ingest([msg(acc, event({ route: "/api/products" }))])).opened[0] ?? "";
      clock.t += 10_000;
      await o.recordDelivery(pid, { personId: "per_maya", channelKind: "email", ok: true, at: clock.t });
      // Errors that happened before the page, written after it ("Grouped 10 errors").
      await o.ingest(
        Array.from({ length: 9 }, () =>
          msg(acc, event({ route: "/api/products", ts: clock.t - 5_000 }), clock.t - 5_000),
        ),
      );
      return o.problemTimeline(pid);
    });
    const ats = out.map((t) => t.at);
    expect(ats).toEqual([...ats].sort((a, b) => a - b));
    expect(out.map((t) => t.text).indexOf("Grouped 10 errors into this problem")).toBeLessThan(
      out.map((t) => t.text).indexOf("Paged Maya by email"),
    );
  });
});
