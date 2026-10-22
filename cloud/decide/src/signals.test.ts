import type { DecideInput } from "@pagerless/schema";
import { describe, expect, it } from "vitest";
import {
  baselineDecision,
  classifyBaseline,
  ewma,
  floorDecision,
  guardUnsure,
  isHighImpact,
  rulesDecision,
} from "./signals.js";

const base: DecideInput = {
  problemKey: "k",
  title: "t",
  floor: null,
  rate: { now: 1, baseline: null },
  recentDeploy: null,
  samples: [],
};

describe("signals", () => {
  it("floor is always wake with full confidence", () => {
    for (const f of ["app_silent", "crash_loop", "http_5xx", "payments_failing"] as const) {
      expect(floorDecision(f)).toMatchObject({ level: "wake", confidence: 1, decidedBy: "floor", floor: f });
    }
  });

  it("baseline: clear spike wakes, clear normal logs, the rest is unclear", () => {
    expect(baselineDecision(classifyBaseline({ now: 50, baseline: 2 }))).toMatchObject({ level: "wake" });
    expect(baselineDecision(classifyBaseline({ now: 2, baseline: 2 }))).toMatchObject({ level: "log" });
    expect(baselineDecision(classifyBaseline({ now: 6, baseline: 2 }))).toBeNull();
    expect(baselineDecision(classifyBaseline({ now: 6, baseline: null }))).toBeNull();
    expect(baselineDecision(classifyBaseline({ now: 6, baseline: 0 }))).toBeNull();
  });

  it("ewma", () => {
    expect(ewma(null, 4)).toBe(4);
    expect(ewma(10, 0, 0.5)).toBe(5);
  });

  it("high impact: recent deploy, big ratio, or a money/sign-in route", () => {
    const now = 1_000_000_000;
    expect(isHighImpact(base, now)).toBe(false);
    expect(isHighImpact({ ...base, recentDeploy: { release: "v2", at: now - 60_000 } }, now)).toBe(true);
    expect(isHighImpact({ ...base, recentDeploy: { release: "v2", at: now - 3 * 3600_000 } }, now)).toBe(false);
    expect(isHighImpact({ ...base, rate: { now: 8, baseline: 2 } }, now)).toBe(true);
    expect(isHighImpact({ ...base, samples: [{ type: "E", message: "m", route: "/api/checkout" }] }, now)).toBe(true);
  });

  it("unsure log becomes tell; confident log and any wake/tell pass through", () => {
    const d = { level: "log", confidence: 0.6, decidedBy: "claude", reason: "r", floor: null } as const;
    expect(guardUnsure(d).level).toBe("tell");
    expect(guardUnsure({ ...d, confidence: 0.9 }).level).toBe("log");
    expect(guardUnsure({ ...d, level: "wake" }).level).toBe("wake");
  });

  it("rules never log", () => {
    expect(rulesDecision("x")).toMatchObject({ level: "tell", decidedBy: "rules" });
  });
});
