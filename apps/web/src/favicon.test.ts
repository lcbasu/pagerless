import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

describe("favicon", () => {
  it("is the pager: three keys with the middle one lit, like every pager on the site", () => {
    const svg = readFileSync(resolve(__dirname, "../public/favicon.svg"), "utf8");
    const keys = [...svg.matchAll(/<rect x="([\d.]+)" y="22"[^>]*fill="(#[0-9A-F]+)"/g)].map((m) => [
      Number(m[1]),
      m[2],
    ]);
    expect(keys).toHaveLength(3);
    const sorted = [...keys].sort((a, b) => Number(a[0]) - Number(b[0]));
    expect(sorted.map((k) => k[1])).toEqual(["#3B4045", "#FF5A1F", "#3B4045"]);
  });
});
