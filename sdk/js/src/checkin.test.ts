import { CheckInBody, Ingest } from "@pagerless/schema";
import { afterEach, describe, expect, it } from "vitest";
import { checkIn, checkInUrl, monitor } from "./checkin.js";
import { init, resetForTests } from "./global.js";
import pagerless from "./index.js";

type Call = { url: string; headers: Record<string, string>; body: unknown };

function fakeCheckins(status = 202) {
  const calls: Call[] = [];
  const f = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const body = JSON.parse(String(init?.body)) as unknown;
    CheckInBody.parse(body); // contract drift fails the test
    calls.push({ url: String(input), headers: Object.fromEntries(new Headers(init?.headers).entries()), body });
    return new Response(null, { status });
  };
  return { fetch: f as typeof fetch, calls };
}

const KEY = "pl_test_abcdefgh1234";

afterEach(() => resetForTests());

describe("checkIn", () => {
  it("URL follows the events URL (production and local dev)", () => {
    expect(checkInUrl(`${Ingest.baseUrl}${Ingest.eventsPath}`, "nightly-backup")).toBe(
      `${Ingest.baseUrl}${Ingest.checkinsPath}/nightly-backup`,
    );
    expect(checkInUrl(Ingest.localEventsUrl, "a.b")).toBe("http://localhost:8787/ingest/v1/checkins/a.b");
  });

  it("posts one run at once with the schedule", async () => {
    const ingest = fakeCheckins();
    const ok = await checkIn("Nightly-Backup", {
      key: KEY,
      fetch: ingest.fetch,
      schedule: { cron: "30 3 * * *", tz: "Europe/London", level: "wake" },
      durationMs: 1234.4,
    });
    expect(ok).toBe(true);
    expect(ingest.calls).toHaveLength(1);
    expect(ingest.calls[0]?.url).toBe("https://events.pagerless.dev/v1/checkins/nightly-backup");
    expect(ingest.calls[0]?.headers.authorization).toBe(`Bearer ${KEY}`);
    expect(ingest.calls[0]?.body).toEqual({
      status: "ok",
      durationMs: 1234,
      schedule: { cron: "30 3 * * *", tz: "Europe/London", level: "wake" },
    });
  });

  it("uses the running client's key, endpoint and environment", async () => {
    const ingest = fakeCheckins();
    init({
      key: KEY,
      endpoint: "http://localhost:8787/ingest/v1/events",
      environment: "staging",
      fetch: ingest.fetch,
      timers: false,
      deployMarker: false,
      envSource: {},
    });
    expect(await checkIn("sync", { fetch: ingest.fetch })).toBe(true);
    expect(ingest.calls[0]?.url).toBe("http://localhost:8787/ingest/v1/checkins/sync");
    expect(ingest.calls[0]?.body).toMatchObject({ env: "staging" });
  });

  it("never throws: no key, bad slug, refused or network failure resolve false", async () => {
    const ingest = fakeCheckins();
    expect(await checkIn("sync", { fetch: ingest.fetch, envSource: {} })).toBe(false);
    expect(await checkIn("-bad", { key: KEY, fetch: ingest.fetch })).toBe(false);
    expect(ingest.calls).toHaveLength(0);
    expect(await checkIn("sync", { key: KEY, fetch: fakeCheckins(401).fetch })).toBe(false);
    const down = (async () => {
      throw new TypeError("fetch failed");
    }) as typeof fetch;
    expect(await checkIn("sync", { key: KEY, fetch: down })).toBe(false);
  });

  it("scrubs the failure message", async () => {
    const ingest = fakeCheckins();
    await checkIn("sync", {
      key: KEY,
      fetch: ingest.fetch,
      status: "failed",
      message: "auth failed for postgres://admin:hunter2@db.internal/prod",
    });
    const sent = ingest.calls[0]?.body as { status: string; message: string };
    expect(sent.status).toBe("failed");
    expect(sent.message).not.toContain("hunter2");
  });
});

describe("monitor", () => {
  it("reports ok with the run time and returns the result", async () => {
    const ingest = fakeCheckins();
    let t = 1000;
    const out = await monitor(
      "report",
      { expectEverySeconds: 86400 },
      async () => {
        t += 2500;
        return 42;
      },
      { key: KEY, fetch: ingest.fetch, now: () => t },
    );
    expect(out).toBe(42);
    expect(ingest.calls[0]?.body).toEqual({ status: "ok", durationMs: 2500, schedule: { expectEverySeconds: 86400 } });
  });

  it("reports failed with the error and rethrows it", async () => {
    const ingest = fakeCheckins();
    const run = monitor(
      "report",
      { cron: "@daily" },
      () => {
        throw new RangeError("disk full");
      },
      { key: KEY, fetch: ingest.fetch, now: () => 0 },
    );
    await expect(run).rejects.toThrow("disk full");
    expect(ingest.calls[0]?.body).toEqual({
      status: "failed",
      durationMs: 0,
      message: "RangeError: disk full",
      schedule: { cron: "@daily" },
    });
  });

  it("a failed check-in never hides the job's own result", async () => {
    const down = (async () => {
      throw new TypeError("fetch failed");
    }) as typeof fetch;
    expect(await monitor("x", { cron: "@hourly" }, () => "done", { key: KEY, fetch: down })).toBe("done");
  });

  it("is on the default export", () => {
    expect(pagerless.checkIn).toBe(checkIn);
    expect(pagerless.monitor).toBe(monitor);
  });
});
