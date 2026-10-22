import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { hashKey, sha256Hex, stableId } from "./hash.js";

describe("sha256Hex", () => {
  it.each([
    "",
    "abc",
    "abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq",
    "x".repeat(55),
    "x".repeat(56),
    "x".repeat(64),
    "x".repeat(1000),
    "ünïcödé 🚨 error",
  ])("matches node:crypto for %#", (input) => {
    expect(sha256Hex(input)).toBe(createHash("sha256").update(input, "utf8").digest("hex"));
  });

  it("hashKey is 32 hex chars", () => {
    expect(hashKey("anything")).toMatch(/^[0-9a-f]{32}$/);
  });
});

describe("stableId", () => {
  it("is byte-identical to the Go SDK's deploy id (sdk/go/testdata/golden_batch.json)", () => {
    expect(stableId("dep_", "shop", "production", "2026.10.22-2")).toBe("dep_c543c3df7bc61d1b0b53f43a71b9ae24");
  });
});
