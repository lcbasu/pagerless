import { describe, expect, it } from "vitest";
import { clock, dayClock, greeting, homeLine, lcdDuration, lcdSlug, lcdText, shortClock } from "./format";

const t = (h: number, m: number) => new Date(2026, 9, 22, h, m).getTime();

describe("format", () => {
  it("clock reads like a person", () => {
    expect(clock(t(3, 9))).toBe("3:09 am");
    expect(clock(t(0, 5))).toBe("12:05 am");
    expect(clock(t(12, 0))).toBe("12:00 pm");
    expect(clock(t(19, 40))).toBe("7:40 pm");
    expect(shortClock(t(15, 10))).toBe("3:10");
    expect(dayClock(t(19, 40))).toBe("Thu 7:40 pm");
  });

  it("greeting follows the hour", () => {
    expect(greeting(t(3, 0))).toBe("Hello");
    expect(greeting(t(8, 0))).toBe("Good morning");
    expect(greeting(t(14, 0))).toBe("Good afternoon");
    expect(greeting(t(21, 0))).toBe("Good evening");
  });

  it("the home line agrees with the needed-you count (bug #4)", () => {
    // Regression (walkthrough, 22 Oct): "You haven't been needed" next to a "needed you 3" stat.
    expect(homeLine({ needsYouNow: 0, neededYouThisWeek: 3, upDays: 7 })).toBe(
      "Nothing needs you now. You were needed 3 times this week.",
    );
    expect(homeLine({ needsYouNow: 0, neededYouThisWeek: 1, upDays: null })).toBe(
      "Nothing needs you now. You were needed once this week.",
    );
    expect(homeLine({ needsYouNow: 1, neededYouThisWeek: 3, upDays: 7 })).toBe(
      "Something needs a yes from you. Everything else is handled.",
    );
    expect(homeLine({ needsYouNow: 0, neededYouThisWeek: 0, upDays: 7 })).toBe(
      "Your apps have been up all week. You haven't been needed.",
    );
    expect(homeLine({ needsYouNow: 0, neededYouThisWeek: 0, upDays: 2 })).toBe(
      "Your apps are up. You haven't been needed.",
    );
  });

  it("LCD text is upper-case ASCII the pager font can show", () => {
    expect(lcdSlug("Maya's Shop")).toBe("MAYAS-SHOP");
    expect(lcdText("Café “déjà vu” ✓ [YES]")).toBe("CAFE DEJA VU  [YES]");
    expect(lcdDuration(9_000)).toBe("9 SEC");
    expect(lcdDuration(6 * 60_000)).toBe("6 MIN");
    expect(lcdDuration(3 * 3_600_000)).toBe("3 HR");
  });

  it("durations read as minutes and seconds, never raw seconds (bug #15)", () => {
    // Regression (walkthrough, 22 Oct): the weekly LCD said "> 411 SECONDS".
    expect(lcdDuration(0)).toBe("0 SEC");
    expect(lcdDuration(59_000)).toBe("59 SEC");
    expect(lcdDuration(60_000)).toBe("1 MIN");
    expect(lcdDuration(411_000)).toBe("6 MIN 51 SEC");
    expect(lcdDuration(6.5 * 60_000)).toBe("6 MIN 30 SEC");
    expect(lcdDuration(3_599_000)).toBe("59 MIN 59 SEC");
    expect(lcdDuration(3_600_000)).toBe("1 HR");
    expect(lcdDuration(2 * 3_600_000 + 5 * 60_000 + 40_000)).toBe("2 HR 5 MIN");
    expect(lcdDuration(-5)).toBe("0 SEC");
  });
});
