import { describe, expect, it } from "vitest";
import { outboxBackoffMs } from "./account.js";
import { decideSafely, rulesDecider } from "./decider.js";
import { canonicalJson, fromBase64url, sha256Hex, toHex } from "./hash.js";
import { ulid } from "./ids.js";
import { monthKey, priceMicroUsd } from "./meter.js";
import { scrub, scrubRoute } from "./scrub.js";
import {
  bucketStart,
  crashLoopOverThreshold,
  crashRestarts,
  fingerprintOf,
  http5xxOverThreshold,
  isPaymentEvent,
  normaliseRoute,
  paymentsOverThreshold,
  rollCounter,
  windowCount,
} from "./signals.js";
import { actionStateText } from "./timeline.js";

const e = (over = {}) => ({
  v: 1 as const,
  id: "evt_12345678",
  type: "error" as const,
  ts: 0,
  service: "shop",
  env: "production",
  count: 1,
  ...over,
});

describe("sha256", () => {
  it("matches known vectors and WebCrypto", async () => {
    expect(sha256Hex("")).toBe("e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855");
    expect(sha256Hex("abc")).toBe("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
    for (const s of ["a".repeat(55), "a".repeat(56), "a".repeat(64), "ünïcødé ✓".repeat(40)]) {
      const web = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s)));
      expect(sha256Hex(s)).toBe(toHex(web));
    }
  });

  it("canonical JSON sorts keys and drops undefined", () => {
    expect(canonicalJson({ b: 1, a: { d: undefined, c: [1, "x"] } })).toBe('{"a":{"c":[1,"x"]},"b":1}');
  });

  it("base64 decoding accepts both alphabets and padding", () => {
    expect(fromBase64url("_-8")).toEqual(fromBase64url("/+8="));
  });
});

describe("ids", () => {
  it("ulid is time-ordered and 26 chars", () => {
    const r = (n: number) => new Uint8Array(n).fill(7);
    const a = ulid(1_000, r);
    const b = ulid(2_000, r);
    expect(a).toHaveLength(26);
    expect(a < b).toBe(true);
  });
});

describe("signals", () => {
  it("fingerprint falls back to error type + normalised route", () => {
    const a = fingerprintOf(e({ route: "/orders/123", error: { type: "TypeError", message: "a" } }));
    const b = fingerprintOf(e({ route: "/orders/987?x=1", error: { type: "TypeError", message: "b" } }));
    const c = fingerprintOf(e({ route: "/orders/987", error: { type: "RangeError", message: "b" } }));
    expect(a).toBe(b);
    expect(a).not.toBe(c);
    expect(fingerprintOf(e({ fingerprint: "sdk-fp" }))).toBe("sdk-fp");
    expect(normaliseRoute("/u/3fa85f64-5717-4562-b3fc-2c963f66afa6/x")).toBe("/u/:id/x");
  });

  it("payment detection uses routes and tags, only for failures", () => {
    expect(isPaymentEvent(e({ route: "/api/checkout" }))).toBe(true);
    expect(isPaymentEvent(e({ route: "/x", tags: { provider: "stripe" } }))).toBe(true);
    expect(isPaymentEvent(e({ type: "metric", route: "/api/checkout", status: 200 }))).toBe(false);
    expect(isPaymentEvent(e({ type: "metric", route: "/api/checkout", status: 502 }))).toBe(true);
    expect(isPaymentEvent(e({ route: "/api/payroll-report" }))).toBe(false);
  });

  it("thresholds", () => {
    expect(paymentsOverThreshold(3, 0)).toBe(true);
    expect(paymentsOverThreshold(2, 0)).toBe(false);
    expect(paymentsOverThreshold(5, 1000)).toBe(false);
    expect(http5xxOverThreshold(10, 0, null)).toBe(true);
    expect(http5xxOverThreshold(30, 100_000, null)).toBe(false);
    expect(http5xxOverThreshold(30, 100, 20)).toBe(false); // usual is 40 per window
    expect(http5xxOverThreshold(130, 1000, 20)).toBe(true);
  });

  it("counters roll buckets into the EWMA and decay over gaps", () => {
    const t0 = bucketStart(1_000_000_000);
    let c = { bucketStart: t0, count: 10, prevCount: 0, ewma: null as number | null };
    c = rollCounter(c, t0 + 300_000);
    expect(c).toEqual({ bucketStart: t0 + 300_000, count: 0, prevCount: 10, ewma: 10 });
    c = rollCounter({ ...c, count: 20 }, t0 + 3 * 300_000);
    expect(c.prevCount).toBe(0);
    expect(c.ewma).toBeCloseTo((0.2 * 20 + 0.8 * 10) * 0.8);
    expect(windowCount({ ...c, count: 3, prevCount: 4 })).toBe(7);
  });
});

describe("scrub", () => {
  it("removes secrets, emails, cards and query values", () => {
    const out = scrub(
      "Bearer abc.def.ghijkl key sk_live_123456789abc user bob@x.io card 4111 1111 1111 1111 password=hunter2",
    );
    for (const s of ["abc.def.ghijkl", "sk_live_123456789abc", "bob@x.io", "4111", "hunter2"]) {
      expect(out).not.toContain(s);
    }
    expect(scrubRoute("/reset?token=abc123&email=a@b.co")).toBe("/reset?token=&email=");
  });
});

describe("decider guard", () => {
  it("rules: floor wakes, the rest tells", async () => {
    expect((await rulesDecider.decide(input("payments_failing"))).level).toBe("wake");
    expect((await rulesDecider.decide(input(null))).level).toBe("tell");
  });

  it("times out a slow decider", async () => {
    const slow = { decide: () => new Promise<never>(() => {}) };
    await expect(decideSafely(slow, input(null), 10)).rejects.toThrow(/did not answer/);
  });

  it("rejects malformed answers", async () => {
    const bad = { decide: async () => ({ level: "panic" }) as never };
    await expect(decideSafely(bad, input(null), 1000)).rejects.toThrow();
  });
});

describe("meter and outbox backoff", () => {
  it("prices Opus by D-7 and keys by UTC month", () => {
    expect(priceMicroUsd({ model: "claude-opus-5-5", inputTokens: 1000, outputTokens: 100 })).toBe(6000);
    expect(monthKey(Date.UTC(2026, 9, 31, 23, 59))).toBe("2026-10");
  });

  it("backs off exponentially, capped at five minutes", () => {
    expect([1, 2, 3, 20].map(outboxBackoffMs)).toEqual([1000, 2000, 4000, 300_000]);
  });
});

function input(floor: "payments_failing" | null) {
  return {
    problemKey: "k",
    title: "t",
    floor,
    rate: { now: 1, baseline: null },
    recentDeploy: null,
    samples: [],
  };
}

describe("crash_loop signals", () => {
  it("a deploy marker (re-announced release) never counts as a crash restart", () => {
    expect(crashRestarts(e({ type: "deploy", release: "v2" }))).toBe(0);
    expect(crashRestarts(e({ type: "deploy", release: "v2", tags: { phase: "startup" } }))).toBe(0);
  });

  it("a startup-phase error counts once per process: the first report, not windowed repeats", () => {
    expect(crashRestarts(e({ tags: { phase: "startup" } }))).toBe(1);
    expect(crashRestarts(e({ tags: { phase: "startup" }, count: 30, window_s: 10 }))).toBe(0);
    expect(crashRestarts(e({ tags: { phase: "request" } }))).toBe(0);
    expect(crashRestarts(e())).toBe(0);
  });

  it("a process exit counts as one restart", () => {
    expect(crashRestarts(e({ tags: { exit: "1" } }))).toBe(1);
    expect(crashRestarts(e({ type: "custom", tags: { exit: "1" } }))).toBe(0);
  });

  it("wakes at 3 restarts in the window", () => {
    expect(crashLoopOverThreshold(2)).toBe(false);
    expect(crashLoopOverThreshold(3)).toBe(true);
  });
});

describe("actionStateText", () => {
  it("#11: a fix done but not confirmed (no traffic) never says it worked", () => {
    expect(actionStateText("done", "Undo the 3:08 update", { ok: false })).toBe(
      "Done: Undo the 3:08 update. Couldn't confirm it worked",
    );
    expect(actionStateText("done", "Undo the 3:08 update", { ok: true })).toBe("Verified: Undo the 3:08 update worked");
    expect(actionStateText("done", "Undo the 3:08 update")).toBe("Verified: Undo the 3:08 update worked");
  });
});
