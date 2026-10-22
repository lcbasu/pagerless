import { describe, expect, it } from "vitest";
import { problemNeedsYou } from "./views.js";

const p = (state: "open" | "acked" | "fixing" | "resolved", level: "wake" | "tell" = "wake") => ({
  state,
  decision: { level, confidence: 1, decidedBy: "rules" as const, reason: "x", floor: null },
});

// B3 (walkthrough, 22 Oct): after a failed fix paged everyone, the problem still read "the helper is
// watching / nothing needs you".
describe("problemNeedsYou", () => {
  it("a failed fix on an open problem needs a person", () => {
    expect(problemNeedsYou({ problem: p("open"), actions: [{ state: "failed" }], pagedAt: 1 })).toBe(true);
    expect(problemNeedsYou({ problem: p("open", "tell"), actions: [{ state: "failed" }], pagedAt: null })).toBe(true);
  });

  it("a fix waiting for a yes, or a wake page, needs a person", () => {
    expect(problemNeedsYou({ problem: p("open"), actions: [{ state: "awaiting_approval" }], pagedAt: null })).toBe(
      true,
    );
    expect(problemNeedsYou({ problem: p("open"), actions: [], pagedAt: 5 })).toBe(true);
  });

  it("not while the helper is still on it, someone acked, a fix runs, or it is resolved", () => {
    expect(problemNeedsYou({ problem: p("open"), actions: [], pagedAt: null })).toBe(false);
    expect(problemNeedsYou({ problem: p("open", "tell"), actions: [{ state: "done" }], pagedAt: 5 })).toBe(false);
    for (const s of ["acked", "fixing", "resolved"] as const) {
      expect(problemNeedsYou({ problem: p(s), actions: [{ state: "failed" }], pagedAt: 5 })).toBe(false);
    }
  });
});
