import type { Decider } from "@pagerless/schema";
import { describe, expect, it } from "vitest";
import { floorMinimum, floorOfKey } from "../src/signals.js";
import { event, inDO, maya, msg, uid } from "./fixtures.js";

// C5 (walkthrough cycle 2, 22 Oct): a payments problem opened under the floor key before the
// threshold, the decider said "same rate as usual" and the timeline read "Logged; nobody needs to
// look", then 8 s later "Payments are failing: this always wakes someone". Floors are never demoted.
const PLACEHOLDER = {
  what: "The helper couldn't diagnose this problem.",
  why: "The helper couldn't work out the cause this time.",
  plan: [],
  confidence: 0,
  model: "none",
};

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
  it("C5: the first payment error wakes at its first decision: no tell or log step, no placeholder line", async () => {
    const acc = uid("acc");
    const out = await inDO(
      acc,
      async (o) => {
        await o.upsertPerson(maya);
        const r = await o.ingest([msg(acc, event({ route: "/api/checkout" }))]);
        const pid = r.opened[0] ?? "";
        return { problem: await o.getProblem(pid), timeline: await o.problemTimeline(pid) };
      },
      { decider: logsIt, helper: { diagnose: async () => PLACEHOLDER } },
    );
    expect(out.problem?.decision).toMatchObject({ level: "wake", decidedBy: "floor" });
    expect(out.problem?.diagnosis?.model).toBe("none"); // stored, but not news
    expect(out.timeline.map((t) => t.text)).toEqual([
      "Problem opened: Payments are failing",
      "Payments are failing: this always wakes someone",
    ]);
  });

  it("C5: a placeholder diagnosis is retried once more errors arrive; only the real cause is shown", async () => {
    const acc = uid("acc");
    let calls = 0;
    const real = {
      what: "People can't pay.",
      why: "The 10:58 update broke checkout.",
      plan: [],
      confidence: 0.9,
      model: "claude-opus-5-5",
    };
    const out = await inDO(
      acc,
      async (o) => {
        await o.upsertPerson(maya);
        const pid = (await o.ingest([msg(acc, event({ route: "/api/checkout" }))])).opened[0] ?? "";
        await o.ingest([msg(acc, event({ route: "/api/checkout" }))]);
        await o.ingest([msg(acc, event({ route: "/api/checkout" }))]); // retried once only
        return { problem: await o.getProblem(pid), timeline: await o.problemTimeline(pid) };
      },
      { helper: { diagnose: async () => (++calls === 1 ? PLACEHOLDER : real) } },
    );
    expect(calls).toBe(2);
    expect(out.problem?.diagnosis?.why).toBe(real.why);
    const texts = out.timeline.map((t) => t.text);
    expect(texts.filter((t) => t.startsWith("Likely cause"))).toEqual([
      "Likely cause: The 10:58 update broke checkout.",
    ]);
    expect(texts.some((t) => t.includes("couldn't"))).toBe(false);
  });

  it("a tiny share of payments failing (request metrics) is told, never logged", async () => {
    const acc = uid("acc");
    const out = await inDO(
      acc,
      async (o) => {
        await o.upsertPerson(maya);
        await o.ingest([
          msg(acc, event({ type: "metric", route: "/api/checkout", status: 200, count: 1000, error: undefined })),
        ]);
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
