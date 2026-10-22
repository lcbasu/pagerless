import { describe, expect, it } from "vitest";
import { clock, dayClock, greeting, lcdDuration, lcdSlug, lcdText, shortClock } from "./format";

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

  it("LCD text is upper-case ASCII the pager font can show", () => {
    expect(lcdSlug("Maya's Shop")).toBe("MAYAS-SHOP");
    expect(lcdText("Café “déjà vu” ✓ [YES]")).toBe("CAFE DEJA VU  [YES]");
    expect(lcdDuration(9_000)).toBe("9 SEC");
    expect(lcdDuration(6.5 * 60_000)).toBe("6 MIN");
    expect(lcdDuration(3 * 3_600_000)).toBe("3 HR");
  });
});
