import { describe, expect, it } from "vitest";
import { HumanQuestion, ProblemSignal, whyNotReportable } from "./agent.js";
import { Action } from "./wire.js";

describe("agent loop contract", () => {
  it("accepts an unanswered question and rejects a non yes/no answer", () => {
    const q = {
      id: "qst_1",
      problemId: "prb_1",
      question: "Is it safe to undo the 3:08 update?",
      askedBy: "agent:tok_1",
      askedAt: 1,
      expiresAt: 2,
      answer: null,
      answeredBy: null,
      answeredAt: null,
    };
    expect(HumanQuestion.parse(q)).toEqual(q);
    expect(HumanQuestion.safeParse({ ...q, answer: "maybe" }).success).toBe(false);
  });

  it("validates a problem signal", () => {
    const s = {
      samples: [{ type: "TypeError", message: "x is undefined", route: "/pay", at: 1 }],
      deploys: [{ release: "v142", service: null, at: 1 }],
      baselinePerMinute: null,
    };
    expect(ProblemSignal.parse(s)).toEqual(s);
    expect(ProblemSignal.safeParse({ ...s, baselinePerMinute: -1 }).success).toBe(false);
  });

  it("keeps Action backward compatible: policyReason is optional", () => {
    const base = {
      id: "act_1",
      problemId: "prb_1",
      kind: "restart",
      title: "Restart the shop",
      params: {},
      target: null,
      proposedBy: "agent",
      policy: "ask",
      state: "awaiting_approval",
      reversible: true,
      approval: null,
      result: null,
      createdAt: 1,
      updatedAt: 1,
    };
    expect(Action.safeParse(base).success).toBe(true);
    expect(Action.parse({ ...base, policyReason: "rule restart=ask" }).policyReason).toBe("rule restart=ask");
  });
});

describe("whyNotReportable", () => {
  const base = { state: "approved" as const, target: null, proposedBy: "agent" as const };
  it("allows an approved, target-less agent action", () => {
    expect(whyNotReportable(base)).toBeNull();
  });
  it("refuses other states, targeted actions and non-agent proposals", () => {
    expect(whyNotReportable({ ...base, state: "awaiting_approval" })).toMatch(/not approved/);
    expect(whyNotReportable({ ...base, target: { hostId: "h", connectionId: "c", resource: "r" } })).toMatch(
      /Pagerless runs/,
    );
    expect(whyNotReportable({ ...base, proposedBy: "helper" })).toMatch(/only an agent/);
  });
});
