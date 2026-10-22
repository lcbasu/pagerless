import { describe, expect, it } from "vitest";
import { clean } from "./untrusted.js";
import { isRecovered, watchRecovery } from "./verify.js";

describe("isRecovered", () => {
  it("needs zero events when there is no baseline", () => {
    expect(isRecovered(0, null)).toBe(true);
    expect(isRecovered(0.1, null)).toBe(false);
  });
  it("allows 25% above the usual rate", () => {
    expect(isRecovered(1.25, 1)).toBe(true);
    expect(isRecovered(1.3, 1)).toBe(false);
    expect(isRecovered(0, 0)).toBe(true);
  });
});

describe("watchRecovery", () => {
  function run(rates: number[], timeoutS: number) {
    let t = 0;
    let i = 0;
    return watchRecovery({
      rate: async () => ({
        problemId: "p",
        windowS: 60,
        count: 0,
        perMinute: rates[Math.min(i++, rates.length - 1)] ?? 0,
        at: t,
      }),
      baselinePerMinute: null,
      now: () => t,
      sleep: async (ms) => {
        t += ms;
      },
      pollMs: 10_000,
      timeoutS,
    });
  }

  it("needs two good checks in a row", async () => {
    expect(await run([0, 3, 0, 0], 60)).toMatchObject({ recovered: true, checks: 4 });
  });
  it("stops at the deadline", async () => {
    const r = await run([1], 30);
    expect(r).toMatchObject({ recovered: false, checks: 4 });
  });
});

describe("clean", () => {
  it("strips control, zero-width and bidi characters but keeps newlines", () => {
    expect(clean("a\u0007b​c‮d\ne", 100)).toBe("abcd\ne");
  });
  it("truncates with a marker", () => {
    expect(clean("abcdef", 4)).toBe("abc…");
  });
});
