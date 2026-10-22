import type { Channel, Problem } from "@pagerless/schema";
import { describe, expect, it } from "vitest";
import { SEED_NOW, seed } from "../mock/data";
import {
  alertsPager,
  appsPager,
  askLine,
  connectPager,
  fitLine,
  homePager,
  LCD_MAX,
  type PagerView,
  peoplePager,
  planPager,
  problemPager,
  problemShort,
  problemsPager,
  rulesPager,
  setupHelperPager,
  weeklyPager,
} from "./pager";

const s = seed();
const payments = s.problems[0] as Problem;
const undo = s.actions[0];
if (!undo) throw new Error("seed has the undo action");

/** Every line of every pager fits the LCD. */
const fits = (v: PagerView) => {
  for (const l of v.lines) expect(l.length).toBeLessThanOrEqual(LCD_MAX);
  return v;
};

describe("fitLine", () => {
  it("upper-cases and cuts at a word, never mid-word", () => {
    expect(fitLine("Payments stopped working right now")).toBe("PAYMENTS STOPPED");
    expect(fitLine("Maya's Shop")).toBe("MAYAS SHOP");
    expect(fitLine("ABCDEFGHIJKLMNOPQRSTUVWXYZ")).toBe("ABCDEFGHIJKLMNOPQRSTU");
  });
});

describe("pager lines per screen", () => {
  it("home: needs you, or all good, with today's fixes", () => {
    expect(fits(homePager({ needsYou: 1, fixedToday: 12 }))).toEqual({
      lines: ["1 NEEDS YOU", "12 FIXED TODAY"],
      tone: "red",
    });
    expect(homePager({ needsYou: 0, fixedToday: 3 })).toEqual({ lines: ["ALL GOOD", "3 FIXED TODAY"], tone: "green" });
  });

  it("problems: how many need you, then fixed today or this week", () => {
    expect(fits(problemsPager(s.problems, SEED_NOW))).toEqual({
      lines: ["1 NEEDS YOU", "2 FIXED THIS WEEK"],
      tone: "red",
    });
    const fixedToday = s.problems.map((p) => ({ ...p, state: "resolved" as const, resolvedAt: SEED_NOW - 60_000 }));
    expect(problemsPager(fixedToday, SEED_NOW)).toEqual({ lines: ["NOTHING OPEN", "3 FIXED TODAY"], tone: "green" });
  });

  it("problem: the question first, then what's broken", () => {
    expect(askLine("Undo the 3:08 update")).toBe("UNDO 3:08 UPDATE?");
    expect(problemShort(payments)).toBe("PAYMENTS FAILING");
    expect(
      fits(problemPager({ problem: payments, phase: "needs_you", waiting: undo, running: null, spentMs: null })),
    ).toEqual({ lines: ["UNDO 3:08 UPDATE?", "PAYMENTS FAILING"], tone: "red" });
    expect(
      problemPager({
        problem: payments,
        phase: "fixing",
        waiting: null,
        running: { ...undo, state: "verifying" },
        spentMs: null,
      }).lines,
    ).toEqual(["CHECKING THE FIX", "PAYMENTS FAILING"]);
    const fixed = { ...payments, state: "resolved" as const, resolvedAt: payments.openedAt + 389_000 };
    expect(
      fits(problemPager({ problem: fixed, phase: "fixed", waiting: null, running: null, spentMs: 9_000 })).lines,
    ).toEqual(["FIXED IN 6 MIN 29 SEC", "YOU SPENT 9 SEC"]);
  });

  it("apps: a down app leads; otherwise all up with the tally", () => {
    expect(fits(appsPager(s.projects))).toEqual({ lines: ["ALL APPS UP", "2 UP, 1 PAUSED"], tone: "green" });
    const down = s.projects.map((p, i) => (i === 0 ? { ...p, state: "down" as const } : p));
    expect(appsPager(down)).toEqual({ lines: ["MAYAS SHOP DOWN", "1 UP, 1 PAUSED"], tone: "red" });
    expect(appsPager(s.projects.slice(0, 1)).lines).toEqual(["MAYAS SHOP: UP", "1 UP"]);
  });

  it("rules: the preset and how much the helper does alone", () => {
    expect(fits(rulesPager(["alone", "alone", "ask", "ask", "ask", "ask", "ask", "never"], "balanced"))).toEqual({
      lines: ["HELPER: BALANCED", "2 ALONE, 5 ASK"],
      tone: "green",
    });
    expect(rulesPager([], null).lines[0]).toBe("HELPER: CUSTOM");
    expect(fits(setupHelperPager("careful")).lines).toEqual(["CAREFUL", "ASKS BEFORE ANY FIX"]);
  });

  it("people: who is on call and who is next", () => {
    expect(fits(peoplePager(s.people))).toEqual({ lines: ["MAYA ON CALL", "SAM NEXT"], tone: "green" });
    expect(peoplePager(s.people.slice(0, 1))).toEqual({ lines: ["MAYA ON CALL", "NO BACKUP YET"], tone: "amber" });
  });

  it("alerts: all ok, a failing channel, or untested", () => {
    expect(fits(alertsPager(s.channels, SEED_NOW))).toEqual({
      lines: ["ALL CHANNELS OK", "TESTED TODAY"],
      tone: "green",
    });
    const email: Channel = {
      id: "chn_email",
      kind: "email",
      personId: "per_maya",
      config: {},
      levels: ["tell"],
      lastTestAt: SEED_NOW,
      lastTestOk: false,
    };
    expect(alertsPager([...s.channels, email], SEED_NOW)).toEqual({
      lines: ["EMAIL FAILING", "FIX IT NOW"],
      tone: "red",
    });
    expect(alertsPager([{ ...email, lastTestAt: null, lastTestOk: null }], SEED_NOW).lines).toEqual([
      "1 CHANNEL ON",
      "NOT TESTED YET",
    ]);
    expect(alertsPager([], SEED_NOW).tone).toBe("red");
  });

  it("plan: the plan and what is used of the caps", () => {
    expect(fits(planPager(s.plan))).toEqual({ lines: ["FREE PLAN: FULL", "2/2 PEOPLE, 3/3 APPS"], tone: "amber" });
  });

  it("weekly: fixes, wake-ups and the time it cost", () => {
    expect(fits(weeklyPager({ fixedByHelper: 213, neededYou: 1, secondsSpent: 411 })).lines).toEqual([
      "HELPER FIXED 213",
      "NEEDED YOU 1X",
      "SPENT 6 MIN 51 SEC",
    ]);
    expect(weeklyPager({ fixedByHelper: 5, neededYou: 0, secondsSpent: 0 }).lines).toEqual([
      "HELPER FIXED 5",
      "0 WAKE-UPS",
    ]);
  });

  it("setup connect: waiting, then online", () => {
    expect(connectPager({ online: false, name: null }).lines).toEqual(["WAITING FOR", "YOUR APP"]);
    expect(connectPager({ online: true, name: "Maya's Shop" }).lines).toEqual(["MAYAS-SHOP", "IS ONLINE"]);
  });
});
