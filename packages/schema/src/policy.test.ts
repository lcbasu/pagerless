import { describe, expect, it } from "vitest";
import { evaluatePolicy, PRESETS } from "./policy.js";
import type { PolicyRule } from "./wire.js";

const base = { floor: null, sinceDeployS: null, reversible: true } as const;

describe("evaluatePolicy", () => {
  it("never allows data changes, even if a rule says alone", () => {
    const rules: PolicyRule[] = [{ kind: "data_change", mode: "alone" }];
    expect(evaluatePolicy(rules, "data_change", base).mode).toBe("never");
  });

  it("balanced: restart alone, undo asks", () => {
    expect(evaluatePolicy(PRESETS.balanced, "restart", base).mode).toBe("alone");
    expect(evaluatePolicy(PRESETS.balanced, "undo_update", base).mode).toBe("ask");
  });

  it("specific rule wins when its conditions match (Maya's taught rule)", () => {
    const rules: PolicyRule[] = [
      ...PRESETS.balanced,
      { kind: "undo_update", mode: "alone", when: { floor: ["payments_failing"], afterDeployWithinS: 600 } },
    ];
    expect(
      evaluatePolicy(rules, "undo_update", { floor: "payments_failing", sinceDeployS: 60, reversible: true }).mode,
    ).toBe("alone");
    expect(evaluatePolicy(rules, "undo_update", { floor: "http_5xx", sinceDeployS: 60, reversible: true }).mode).toBe(
      "ask",
    );
  });

  it("caps capacity at the rule's factor", () => {
    expect(evaluatePolicy(PRESETS.balanced, "add_capacity", { ...base, capacityFactor: 2 }).mode).toBe("alone");
    expect(evaluatePolicy(PRESETS.balanced, "add_capacity", { ...base, capacityFactor: 4 }).mode).toBe("ask");
  });

  it("irreversible actions are never alone", () => {
    expect(evaluatePolicy(PRESETS.handsoff, "undo_update", { ...base, reversible: false }).mode).toBe("ask");
  });

  it("defaults to ask with no rule", () => {
    expect(evaluatePolicy([], "restart", base).mode).toBe("ask");
  });
});
