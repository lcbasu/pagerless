import { describe, expect, it } from "vitest";
import { chunkMessages, jsonBytes, oversized } from "./accept.js";
import { parseBearer } from "./auth.js";
import { mediaKind } from "./body.js";
import { Lru } from "./lru.js";
import { bindingLimiter, tokenBucketLimiter } from "./ratelimit.js";
import { event } from "./testing.js";

describe("Lru", () => {
  it("evicts the least recently used entry", () => {
    const l = new Lru<number>({ max: 2 });
    l.set("a", 1);
    l.set("b", 2);
    l.get("a");
    l.set("c", 3);
    expect(l.has("a")).toBe(true);
    expect(l.has("b")).toBe(false);
    expect(l.size).toBe(2);
  });

  it("expires entries after ttl", () => {
    let t = 0;
    const l = new Lru<number>({ max: 5, ttlMs: 100, now: () => t });
    l.set("a", 1);
    t = 99;
    expect(l.get("a")).toBe(1);
    t = 100;
    expect(l.get("a")).toBeUndefined();
    expect(l.size).toBe(0);
  });

  it("rejects a non-positive max", () => {
    expect(() => new Lru({ max: 0 })).toThrow(RangeError);
  });
});

describe("parseBearer", () => {
  it("parses the token and rejects other shapes", () => {
    expect(parseBearer("Bearer abc")).toBe("abc");
    expect(parseBearer("  BEARER   abc  ")).toBe("abc");
    expect(parseBearer("Bearer")).toBeNull();
    expect(parseBearer("Bearer a b")).toBeNull();
    expect(parseBearer("Basic abc")).toBeNull();
    expect(parseBearer(null)).toBeNull();
  });
});

describe("mediaKind", () => {
  it("only protobuf is special", () => {
    expect(mediaKind("application/x-protobuf")).toBe("protobuf");
    expect(mediaKind("application/protobuf")).toBe("protobuf");
    expect(mediaKind("application/json; charset=utf-8")).toBe("json");
    expect(mediaKind(null)).toBe("json");
    expect(mediaKind("text/plain")).toBe("other");
  });
});

describe("chunkMessages", () => {
  it("respects the count limit", () => {
    const chunks = chunkMessages(
      Array.from({ length: 250 }, (_, i) => i),
      100,
      1e9,
    );
    expect(chunks.map((c) => c.length)).toEqual([100, 100, 50]);
  });

  it("respects the byte limit and keeps order", () => {
    const items = Array.from({ length: 10 }, (_, i) => ({ i, pad: "x".repeat(100) }));
    const per = jsonBytes(items[0]);
    const chunks = chunkMessages(items, 100, per * 3);
    expect(chunks.map((c) => c.length)).toEqual([3, 3, 3, 1]);
    expect(chunks.flat()).toEqual(items);
  });

  it("returns no chunks for no items", () => {
    expect(chunkMessages([])).toEqual([]);
  });
});

describe("oversized", () => {
  it("flags events whose message would pass the limit", () => {
    const small = event();
    const big = event({ tags: { a: "x".repeat(500) } });
    expect(oversized([small, big], jsonBytes(small) + 300)).toEqual([1]);
  });
});

describe("limiters", () => {
  it("bindingLimiter passes the key and maps success", async () => {
    const seen: string[] = [];
    const limiter = bindingLimiter({
      limit: async ({ key }) => {
        seen.push(key);
        return { success: key !== "blocked" };
      },
    });
    expect(await limiter("ok")).toBe(true);
    expect(await limiter("blocked")).toBe(false);
    expect(seen).toEqual(["ok", "blocked"]);
  });

  it("token bucket is per key and refills over time", async () => {
    let t = 0;
    const limiter = tokenBucketLimiter({ now: () => t, capacity: 1, refillPerSecond: 2 });
    expect(await limiter("a")).toBe(true);
    expect(await limiter("a")).toBe(false);
    expect(await limiter("b")).toBe(true);
    t = 500;
    expect(await limiter("a")).toBe(true);
  });
});
