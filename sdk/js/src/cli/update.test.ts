import { describe, expect, it } from "vitest";
import { isNewer, latestVersion } from "./update.js";

describe("connect stays current", () => {
  it("compares versions numerically and ignores anything odd", () => {
    expect(isNewer("0.2.1", "0.2.0")).toBe(true);
    expect(isNewer("0.10.0", "0.9.9")).toBe(true);
    expect(isNewer("0.2.0", "0.2.0")).toBe(false);
    expect(isNewer("0.1.9", "0.2.0")).toBe(false);
    expect(isNewer("0.3.0-beta.1", "0.2.0")).toBe(false);
  });

  it("reads npm's latest, and carries on when npm doesn't answer", async () => {
    const ok: typeof fetch = async () => new Response(JSON.stringify({ name: "pagerless", version: "0.2.2" }));
    expect(await latestVersion(ok)).toBe("0.2.2");
    const down: typeof fetch = async () => {
      throw new TypeError("fetch failed");
    };
    expect(await latestVersion(down)).toBeNull();
    expect(await latestVersion(async () => new Response("nope", { status: 503 }))).toBeNull();
  });
});
