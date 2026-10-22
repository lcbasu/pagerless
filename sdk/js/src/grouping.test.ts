import { describe, expect, it } from "vitest";
import { Grouper, HttpStats, OTHER_ROUTE, rateHint, type Template } from "./grouping.js";

const t = (fp: string): Template => ({ type: "error", fingerprint: fp, error: { type: "E", message: fp } });

describe("Grouper", () => {
  it("sends a new fingerprint now and counts repeats per window", () => {
    const g = new Grouper(100, 10_000, 0);
    expect(g.record("a", t("a")).sendNow).toBe(true);
    for (let i = 0; i < 4; i++) expect(g.record("a", t("a")).sendNow).toBe(false);
    expect(g.tick(9_999)).toEqual([]);
    const out = g.tick(10_000);
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({ count: 4, prev: 0, windowMs: 10_000 });
    // Quiet window: nothing to report; the pattern stays known.
    expect(g.tick(20_000)).toEqual([]);
    expect(g.record("a", t("a")).sendNow).toBe(false);
  });

  it("keeps total counts exact (first send + window counts)", () => {
    const g = new Grouper(100, 10_000, 0);
    let sentNow = 0;
    for (let i = 0; i < 1000; i++) if (g.record("a", t("a")).sendNow) sentNow++;
    const windowed = g.tick(10_000).reduce((n, w) => n + w.count, 0);
    expect(sentNow + windowed).toBe(1000);
  });

  it("bounds memory with LRU eviction and reports evicted counts early", () => {
    const g = new Grouper(2, 10_000, 0);
    g.record("a", t("a"));
    g.record("a", t("a")); // a: 1 pending
    g.record("b", t("b"));
    g.record("a", t("a")); // touch a → b is now least recent
    const { evicted } = g.record("c", t("c"));
    expect(g.size).toBe(2);
    expect(evicted).toEqual([]); // b had no pending count
    const r = g.record("d", t("d")); // evicts a (pending 2)
    expect(r.evicted).toHaveLength(1);
    expect(r.evicted[0]).toMatchObject({ count: 2 });
    expect(g.size).toBe(2);
  });

  it("budgets immediate sends for bursts of unique errors; the rest report at window end as new", () => {
    const g = new Grouper(1000, 10_000, 0, 3);
    const now = Array.from({ length: 10 }, (_, i) => g.record(`f${i}`, t(`f${i}`)).sendNow);
    expect(now.filter(Boolean)).toHaveLength(3);
    const out = g.tick(10_000);
    expect(out).toHaveLength(7);
    expect(out.every((w) => w.rate === "new" && w.count === 1)).toBe(true);
  });

  it("gives rate-change hints", () => {
    expect(rateHint(20, 2)).toBe("rising");
    expect(rateHint(2, 20)).toBe("falling");
    expect(rateHint(6, 4)).toBe("steady");
    expect(rateHint(3, 0)).toBe("steady");
    const g = new Grouper(10, 1000, 0);
    g.record("a", t("a"));
    for (let i = 0; i < 2; i++) g.record("a", t("a"));
    g.tick(1000);
    for (let i = 0; i < 30; i++) g.record("a", t("a"));
    expect(g.tick(2000)[0]).toMatchObject({ count: 30, prev: 2, rate: "rising" });
  });
});

describe("HttpStats", () => {
  it("summarises count, average and max per route+status", () => {
    const h = new HttpStats(10, 10_000, 0);
    h.record("POST /checkout", 502, 80);
    h.record("POST /checkout", 502, 120);
    h.record("POST /checkout", 200, 30);
    expect(h.tick(5_000)).toEqual([]);
    const out = h.tick(10_000);
    expect(out).toEqual([
      { route: "POST /checkout", status: 502, count: 2, avgMs: 100, maxMs: 120, windowMs: 10_000 },
      { route: "POST /checkout", status: 200, count: 1, avgMs: 30, maxMs: 30, windowMs: 10_000 },
    ]);
    expect(h.tick(20_000)).toEqual([]);
  });

  it("folds routes beyond the bound into (other)", () => {
    const h = new HttpStats(2, 1000, 0);
    for (let i = 0; i < 10; i++) h.record(`GET /r${i}`, 200, 1);
    const out = h.tick(1000);
    expect(out).toHaveLength(3);
    expect(out.find((s) => s.route === OTHER_ROUTE)?.count).toBe(8);
  });
});
