import type { Channel, PolicyPreset, Problem } from "@pagerless/schema";
import { describe, expect, it } from "vitest";
import { SEED_NOW, seed } from "../mock/data";
import { lcdText } from "./format";
import {
  alertsPager,
  appsPager,
  askLine,
  chipStatus,
  connectPager,
  homePager,
  LCD_MAX,
  type PagerView,
  peoplePager,
  pick,
  planPager,
  problemPager,
  problemShort,
  problemsPager,
  rulesPager,
  setupHelperPager,
  shortDuration,
  weeklyPager,
} from "./pager";

const s = seed();
const payments = s.problems[0] as Problem;
const undo = s.actions[0];
if (!undo) throw new Error("seed has the undo action");

/** The pager rule: exactly two lines, each within the limit, already LCD text. */
function fits(v: PagerView): PagerView {
  expect(v.lines).toHaveLength(2);
  for (const l of v.lines) {
    expect(l.length).toBeGreaterThan(0);
    expect(l.length).toBeLessThanOrEqual(LCD_MAX);
    expect(l).toBe(lcdText(l));
  }
  return v;
}

const LONG = "Bartholomew Featherstonehaugh-Smythe's Wonderful Shop";

describe("pick: never cut, pick a shorter phrase", () => {
  it("takes the first candidate that fits, in LCD text", () => {
    expect(pick("Maya's Shop: up", "YOUR APP IS UP")).toBe("MAYA'S SHOP: UP");
    expect(pick(`${LONG}: up`, "YOUR APP IS UP")).toBe("YOUR APP IS UP");
    expect(pick("", "YOUR APP")).toBe("YOUR APP");
  });

  it("short durations for words", () => {
    expect(shortDuration(9_000)).toBe("9 SEC");
    expect(shortDuration(347_000)).toBe("6 MIN");
    expect(shortDuration(2 * 3_600_000 + 5 * 60_000)).toBe("2 HR 5 MIN");
  });
});

describe("pager lines per screen", () => {
  it("home: needs you, being fixed, or all good; line 2 says who fixed things today", () => {
    expect(fits(homePager({ needsYou: 1, inProgress: 0, helperToday: 12, youToday: 0 }))).toEqual({
      lines: ["1 NEEDS YOU", "HELPER FIXED 12 TODAY"],
      tone: "red",
    });
    expect(fits(homePager({ needsYou: 0, inProgress: 1, helperToday: 0, youToday: 0 }))).toEqual({
      lines: ["1 BEING FIXED", "HELPER FIXED 0 TODAY"],
      tone: "amber",
    });
    expect(fits(homePager({ needsYou: 0, inProgress: 0, helperToday: 0, youToday: 1 }))).toEqual({
      lines: ["ALL GOOD", "YOU FIXED 1 TODAY"],
      tone: "green",
    });
  });

  it("f: the top-bar chip never says all good while a fix is running", () => {
    const fixing = { ...payments, state: "fixing" as const };
    expect(chipStatus([fixing])).toEqual({ tone: "amber", text: "FIXING NOW" });
    expect(chipStatus([payments, fixing])).toEqual({ tone: "red", text: "1 NEEDS YOU" });
    expect(chipStatus([{ ...payments, state: "acked" }])).toEqual({ tone: "amber", text: "YOU TOOK IT" });
    expect(chipStatus([{ ...payments, state: "resolved" }])).toEqual({ tone: "green", text: "ALL GOOD" });
    // E1: not loaded yet is unlit and wordless, never ALL GOOD.
    expect(chipStatus(null)).toEqual({ tone: "off", text: "..." });
  });

  it("problems: how many need you, then fixed today or this week", () => {
    expect(fits(problemsPager(s.problems, SEED_NOW))).toEqual({
      lines: ["1 NEEDS YOU", "2 CLOSED THIS WEEK"],
      tone: "red",
    });
    const fixedToday = s.problems.map((p) => ({ ...p, state: "resolved" as const, resolvedAt: SEED_NOW - 60_000 }));
    expect(fits(problemsPager(fixedToday, SEED_NOW))).toEqual({
      lines: ["NOTHING OPEN", "3 CLOSED TODAY"],
      tone: "green",
    });
  });

  it("problem: the question first, then what's broken; long titles fall back to the kind", () => {
    expect(askLine(undo)).toBe("UNDO 3:08 UPDATE?");
    expect(askLine({ ...undo, title: `Undo the update that ${LONG} shipped` })).toBe("UNDO THE UPDATE?");
    expect(problemShort(payments)).toBe("PAYMENTS FAILING");
    expect(problemShort({ ...payments, title: LONG, decision: { ...payments.decision, floor: null } })).toBe(
      "1 PROBLEM OPEN",
    );
    const base = { problem: payments, waiting: undo, running: null, fixedBy: { by: "hand" } as const };
    expect(fits(problemPager({ ...base, phase: "needs_you" }))).toEqual({
      lines: ["UNDO 3:08 UPDATE?", "PAYMENTS FAILING"],
      tone: "red",
    });
    expect(fits(problemPager({ ...base, phase: "fixing", running: { ...undo, state: "verifying" } })).lines).toEqual([
      "CHECKING THE FIX",
      "PAYMENTS FAILING",
    ]);
    for (const phase of ["on_it", "watching"] as const) fits(problemPager({ ...base, phase }));
    // 11: a failed fix pages people; the pager says it needs you, in red.
    expect(fits(problemPager({ ...base, waiting: null, phase: "needs_you", fixFailed: true }))).toEqual({
      lines: ["FIX FAILED, NEEDS YOU", "PAYMENTS FAILING"],
      tone: "red",
    });
  });

  it("h: fixed says your effort (one tap, and when), or who closed it", () => {
    const fixed = { ...payments, state: "resolved" as const, resolvedAt: payments.openedAt + 377_000 };
    const base = { problem: fixed, phase: "fixed" as const, waiting: null, running: null };
    expect(fits(problemPager({ ...base, fixedBy: { by: "you", answeredMs: 347_000 } })).lines).toEqual([
      "FIXED IN 6 MIN 17 SEC",
      "YOU TAPPED IN 6 MIN",
    ]);
    // Every width of duration fits without falling back (regression: "30 SEC" made the line 23 long).
    for (const ms of [9_000, 30_000, 59_000, 600_000, 3_540_000, 7_500_000, 360_000_000]) {
      expect(fits(problemPager({ ...base, fixedBy: { by: "you", answeredMs: ms } })).lines[1]).toMatch(
        /^YOU TAPPED IN/,
      );
    }
    expect(fits(problemPager({ ...base, fixedBy: { by: "helper" } })).lines[1]).toBe("HELPER DID IT ALONE");
    expect(fits(problemPager({ ...base, fixedBy: { by: "hand" } })).lines[1]).toBe("CLOSED BY HAND");
    const slow = { ...fixed, resolvedAt: fixed.openedAt + 125 * 3_600_000 + 59 * 60_000 };
    fits(problemPager({ ...base, problem: slow, fixedBy: { by: "you", answeredMs: 100 * 3_600_000 } }));
  });

  it("4: an app with an open problem is failing (red), never up; one app's line 2 says where it runs", () => {
    // Regression (walkthrough): "MAYAS SHOP: UP / 1 UP" in green while payments were failing.
    const [shop] = s.projects;
    if (!shop) throw new Error("seed has apps");
    expect(fits(appsPager([shop], [payments]))).toEqual({
      lines: ["MAYA'S SHOP FAILING", "1 PROBLEM OPEN"],
      tone: "red",
    });
    expect(fits(appsPager([shop], []))).toEqual({ lines: ["MAYA'S SHOP: UP", "ON VERCEL"], tone: "green" });
    expect(fits(appsPager(s.projects, []))).toEqual({ lines: ["ALL APPS UP", "2 UP, 1 PAUSED"], tone: "green" });
    expect(fits(appsPager(s.projects, [payments])).lines).toEqual(["MAYA'S SHOP FAILING", "1 PROBLEM OPEN"]);
    const down = s.projects.map((p, i) => (i === 1 ? { ...p, state: "down" as const } : p));
    expect(fits(appsPager(down, [payments])).lines).toEqual(["2 APPS FAILING", "1 PROBLEM OPEN"]);
    const long = { ...shop, name: LONG };
    fits(appsPager([long], []));
    fits(appsPager([long], [payments]));
    fits(appsPager([{ ...long, state: "waiting" }], []));
    fits(appsPager([], []));
  });

  it("rules: the preset and how much the helper does alone", () => {
    expect(fits(rulesPager(["alone", "alone", "ask", "ask", "ask", "ask", "ask", "never"], "balanced"))).toEqual({
      lines: ["HELPER: BALANCED", "2 ALONE, 5 ASK"],
      tone: "green",
    });
    expect(fits(rulesPager([], null)).lines[0]).toBe("HELPER: CUSTOM");
    for (const p of ["careful", "balanced", "handsoff"] as PolicyPreset[]) fits(setupHelperPager(p));
    expect(setupHelperPager("careful").lines).toEqual(["CAREFUL", "ASKS BEFORE ANY FIX"]);
  });

  it("people: who is on call and who is next", () => {
    expect(fits(peoplePager(s.people))).toEqual({ lines: ["MAYA ON CALL", "SAM NEXT"], tone: "green" });
    expect(fits(peoplePager(s.people.slice(0, 1)))).toEqual({
      lines: ["MAYA ON CALL", "NO BACKUP YET"],
      tone: "amber",
    });
    fits(peoplePager(s.people.map((p) => ({ ...p, name: LONG }))));
    fits(peoplePager([]));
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
    expect(fits(alertsPager([...s.channels, email], SEED_NOW))).toEqual({
      lines: ["EMAIL FAILING", "FIX IT NOW"],
      tone: "red",
    });
    expect(fits(alertsPager([{ ...email, lastTestAt: null, lastTestOk: null }], SEED_NOW)).lines).toEqual([
      "1 CHANNEL ON",
      "NOT TESTED YET",
    ]);
    expect(fits(alertsPager([], SEED_NOW)).tone).toBe("red");
    fits(alertsPager([{ ...email, lastTestOk: true, lastTestAt: SEED_NOW - 9 * 86_400_000 }], SEED_NOW));
  });

  it("plan: the plan and what is used of the caps", () => {
    // 7: usage, not an alarm.
    expect(fits(planPager(s.plan))).toEqual({ lines: ["FREE PLAN", "PEOPLE 2/2, APPS 3/3"], tone: "green" });
  });

  it("i: weekly is two self-explanatory lines", () => {
    expect(fits(weeklyPager({ fixedByHelper: 0, neededYou: 7 })).lines).toEqual([
      "HELPER FIXED 0",
      "YOU ANSWERED 7 PAGES",
    ]);
    expect(fits(weeklyPager({ fixedByHelper: 5, neededYou: 0 })).lines).toEqual(["HELPER FIXED 5", "NOBODY WAS PAGED"]);
  });

  it("setup connect: waiting, then online", () => {
    expect(fits(connectPager({ online: false, name: null })).lines).toEqual(["WAITING FOR", "YOUR APP"]);
    expect(fits(connectPager({ online: true, name: "Maya's Shop" })).lines).toEqual(["MAYA'S SHOP", "IS CONNECTED"]);
    expect(fits(connectPager({ online: true, name: LONG })).lines).toEqual(["YOUR APP", "IS CONNECTED"]);
  });
});
