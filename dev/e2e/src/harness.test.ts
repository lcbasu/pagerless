import { describe, expect, it } from "vitest";
import { stripDrillBlock } from "./drill/api-session.js";
import { HttpFailure } from "./http.js";
import { WaitTimeout, waitFor } from "./poll.js";
import { checkStack, formatMissing, type Piece } from "./stack.js";

/** A fake clock: sleep advances time instantly, so polling tests are deterministic. */
function fakeClock(start = 0) {
  let t = start;
  return {
    now: () => t,
    sleep: async (ms: number) => {
      t += ms;
    },
  };
}

describe("waitFor", () => {
  it("returns the first value that satisfies the condition", async () => {
    let n = 0;
    const v = await waitFor(
      async () => ++n,
      (x) => x >= 3,
      { what: "n to reach 3", timeoutMs: 10_000, intervalMs: 100 },
      fakeClock(),
    );
    expect(v).toBe(3);
  });

  it("times out naming what it waited for and what it last saw", async () => {
    const err = await waitFor(
      async () => ({ state: "open" }),
      (p) => p.state === "resolved",
      { what: "the problem to resolve", timeoutMs: 1000, intervalMs: 300 },
      fakeClock(),
    ).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(WaitTimeout);
    expect(String(err)).toMatch(/the problem to resolve.*"state":"open"/);
  });

  it("retries probe errors and reports the last one on timeout", async () => {
    const err = await waitFor(
      async () => {
        throw new Error("ECONNREFUSED");
      },
      () => true,
      { what: "the api", timeoutMs: 500, intervalMs: 100 },
      fakeClock(),
    ).catch((e: unknown) => e);
    expect(String(err)).toMatch(/last error: ECONNREFUSED/);
  });

  it("stops at once on an error retryOn rejects", async () => {
    const boom = new Error("bad shape");
    await expect(
      waitFor(
        async () => {
          throw boom;
        },
        () => true,
        { what: "x", timeoutMs: 10_000, retryOn: () => false },
        fakeClock(),
      ),
    ).rejects.toBe(boom);
  });
});

describe("checkStack", () => {
  const pieces: Piece[] = [
    { name: "api", port: 8787, url: "http://localhost:8787/health", hint: "make dev" },
    { name: "watchdog", port: 8790, url: "http://localhost:8790/healthz", hint: "make dev" },
  ];

  it("lists only the pieces that did not answer, with a start hint", async () => {
    const fakeFetch = (async (url: string | URL | Request) => {
      if (String(url).includes("8790")) throw new TypeError("fetch failed");
      return new Response("{}", { status: 404 }); // any HTTP answer counts as up
    }) as typeof fetch;
    const missing = await checkStack(pieces, fakeFetch);
    expect(missing.map((m) => m.piece.name)).toEqual(["watchdog"]);
    const text = formatMissing(missing);
    expect(text).toMatch(/watchdog on :8790/);
    expect(text).toMatch(/Start it with: make dev/);
  });
});

describe("HttpFailure", () => {
  it("names the owning package on a 404 and reads cloud/api's error code", () => {
    const body = JSON.stringify({ error: { code: "challenge_used", message: "x", details: { reason: "r" } } });
    const e = new HttpFailure("GET", "http://localhost:8787/v1/x", 404, body, "cloud/api");
    expect(e.message).toMatch(/route missing\? owner: cloud\/api/);
    expect(e.apiError).toEqual({ code: "challenge_used", reason: "r" });
  });
});

describe("drill vars block", () => {
  it("removes only the marked block and leaves the developer's own vars", () => {
    const text = [
      "SECRETS_MASTER_KEY=abc",
      "# >>> make drill (removed when the drill ends)",
      "AI=live",
      "# <<< make drill",
      "OTHER=1",
      "",
    ].join("\n");
    expect(stripDrillBlock(text)).toBe("SECRETS_MASTER_KEY=abc\nOTHER=1\n");
    expect(stripDrillBlock("A=1\n")).toBe("A=1\n");
  });
});
