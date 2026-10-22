import { env, runInDurableObject } from "cloudflare:test";
import { IngestBatch } from "@pagerless/schema";
import { describe, expect, it } from "vitest";
import { CANARY_ID } from "./canary.js";
import { type Config, loadConfig } from "./config.js";
import { FakeNet, T0 } from "./test-helpers.js";
import { percentile, repageDelayMs, Watchdog, WatchdogError } from "./watchdog.js";

const S = 1000;

type H = { wd: Watchdog; net: FakeNet; clock: { t: number }; advance: (ms: number) => void };

async function withWatchdog(fn: (h: H) => Promise<void>, over: Partial<Config> = {}): Promise<void> {
  const stub = env.WATCHDOG.get(env.WATCHDOG.newUniqueId());
  await runInDurableObject(stub, async (_instance, state) => {
    const cfg = { ...loadConfig(env), ...over };
    const net = new FakeNet();
    const clock = { t: T0 };
    let seed = 0;
    const wd = new Watchdog(state.storage.sql, cfg, {
      fetch: net.fetch,
      now: () => clock.t,
      random: (n) => new Uint8Array(n).fill(seed++ % 256),
    });
    await fn({ wd, net, clock, advance: (ms) => (clock.t += ms) });
  });
}

/** The canary ID the watchdog sent in its most recent ingest call. */
function lastCanaryId(net: FakeNet): string {
  const bodies = net.bodiesTo("/v1/events");
  const batch = IngestBatch.parse(JSON.parse(bodies[bodies.length - 1] ?? "{}"));
  const id = batch.events[0]?.id;
  if (!id) throw new Error("no canary sent");
  return id;
}

describe("canary send", () => {
  it("posts one valid canary event to the public ingest URL with the canary key", async () => {
    await withWatchdog(async ({ wd, net }) => {
      const next = await wd.tick();
      const [req] = net.to("/v1/events");
      expect(req?.url).toBe("https://ingest.test/v1/events");
      expect(req?.method).toBe("POST");
      expect(req?.headers.get("authorization")).toBe("Bearer pl_canary_test_key");
      const batch = IngestBatch.parse(JSON.parse(net.bodies[0] ?? ""));
      expect(batch.events).toHaveLength(1);
      const ev = batch.events[0];
      expect(ev?.id).toMatch(CANARY_ID);
      expect(ev).toMatchObject({ type: "custom", severity: "wake", fingerprint: ev?.id, ts: T0 });
      expect(next).toBe(T0 + 60 * S);
      expect(wd.status().lastSent).toEqual({ id: ev?.id, at: T0, ok: true });
    });
  });

  it("counts a canary the ingest rejected toward a missed deadline", async () => {
    await withWatchdog(async ({ wd, net, advance }) => {
      net.status["ingest.test"] = 503;
      await wd.tick();
      expect(wd.status().lastSent?.ok).toBe(false);
      advance(61 * S);
      await wd.check();
      expect(net.to("/Calls.json")).toHaveLength(1);
    });
  });
});

describe("ack", () => {
  it("records latency, is idempotent, ignores unknown ids", async () => {
    await withWatchdog(async ({ wd, net, advance }) => {
      await wd.tick();
      const id = lastCanaryId(net);
      advance(2_500);
      expect(await wd.ack(id)).toEqual({ status: "recorded", latencyMs: 2_500, onTime: true, recovered: false });
      expect(await wd.ack(id)).toEqual({ status: "duplicate" });
      expect(await wd.ack("cnr_0000000000aaaaaaaaaaaaaaaa")).toEqual({ status: "unknown" });
      const s = wd.status();
      expect(s.lastAcked).toMatchObject({ id, latencyMs: 2_500 });
      expect(s.lastHour).toEqual({ sent: 1, acked: 1, missed: 0, p50Ms: 2_500, p99Ms: 2_500 });
      expect(s.healthy).toBe(true);
      // Nothing pending: no alarm needed.
      expect(wd.nextWake()).toBeNull();
    });
  });

  it("reports p50 and p99 over the last hour only", async () => {
    await withWatchdog(async ({ wd, net, advance }) => {
      for (let i = 1; i <= 70; i++) {
        await wd.tick();
        advance(i * 100);
        await wd.ack(lastCanaryId(net));
        advance(60 * S - i * 100);
      }
      const { lastHour } = wd.status();
      // The first ~10 canaries fell out of the hour window.
      expect(lastHour.sent).toBe(60);
      expect(lastHour.p50Ms).toBe(4_000);
      expect(lastHour.p99Ms).toBe(7_000);
    });
  });
});

describe("outage paging", () => {
  it("a missed canary pages exactly once: call, then SMS and email", async () => {
    await withWatchdog(async ({ wd, net, advance }) => {
      await wd.tick();
      advance(59 * S);
      await wd.check();
      expect(net.to("/Calls.json")).toHaveLength(0);

      advance(1 * S);
      await wd.check();
      expect(net.to("/Calls.json")).toHaveLength(1);
      expect(net.to("/Messages.json")).toHaveLength(1);
      expect(net.to("/emails")).toHaveLength(1);
      expect(net.requests.findIndex((r) => r.url.includes("/Calls.json"))).toBeLessThan(
        net.requests.findIndex((r) => r.url.includes("/Messages.json")),
      );

      // More canaries keep failing for the next four minutes: still one page.
      for (let i = 0; i < 4; i++) {
        advance(60 * S);
        await wd.tick();
      }
      expect(net.to("/Calls.json")).toHaveLength(1);
      expect(wd.status().outage).toMatchObject({ startedAt: T0, pages: 1, acknowledgedAt: null });
      expect(wd.status().lastHour.missed).toBe(4);

      const call = net.bodiesTo("/Calls.json")[0] ?? "";
      const form = new URLSearchParams(call);
      expect(form.get("To")).toBe("+15555550100");
      expect(form.get("Twiml")).toContain("Pagerless alerts are not getting through");
      expect(form.get("Twiml")).toContain('action="https://watchdog.test/twilio/gather"');
      expect(net.to("/Calls.json")[0]?.headers.get("authorization")).toBe(
        `Basic ${btoa("ACwatchdoglocal:test-twilio-token")}`,
      );
    });
  });

  it("re-pages with exponential backoff until acknowledged, capped at the max", async () => {
    await withWatchdog(async ({ wd, net, clock, advance }) => {
      await wd.tick();
      const callTimes: number[] = [];
      for (let m = 1; m <= 200; m++) {
        advance(60 * S);
        const before = net.to("/Calls.json").length;
        await wd.check();
        if (net.to("/Calls.json").length > before) callTimes.push(clock.t);
      }
      const gaps = callTimes.slice(1).map((t, i) => (t - (callTimes[i] ?? 0)) / S);
      expect(callTimes[0]).toBe(T0 + 60 * S);
      expect(gaps.slice(0, 6)).toEqual([300, 600, 1200, 2400, 3600, 3600]);
      expect(new URLSearchParams(net.bodiesTo("/Messages.json")[1] ?? "").get("Body")).toContain("Reminder 2.");
    });
  });

  it("stops re-paging once the operator acknowledges", async () => {
    await withWatchdog(async ({ wd, net, advance }) => {
      await wd.tick();
      advance(60 * S);
      await wd.check();
      expect(wd.operatorAck("call")).toBe(true);
      expect(wd.operatorAck("api")).toBe(false);
      advance(3 * 3600 * S);
      await wd.check();
      expect(net.to("/Calls.json")).toHaveLength(1);
      expect(wd.status().outage?.acknowledgedAt).toBe(T0 + 60 * S);
    });
  });

  it("sends one recovery message when canaries flow again, and a new outage pages again", async () => {
    await withWatchdog(async ({ wd, net, advance }) => {
      await wd.tick();
      const missedId = lastCanaryId(net);
      advance(60 * S);
      await wd.tick(); // canary 2, also check → page
      expect(net.to("/Calls.json")).toHaveLength(1);

      // A late ack of the first canary proves nothing about now.
      advance(5 * S);
      expect(await wd.ack(missedId)).toMatchObject({ onTime: false, recovered: false });

      const healthyId = lastCanaryId(net);
      expect(await wd.ack(healthyId)).toMatchObject({ onTime: true, recovered: true });
      expect(net.to("/Messages.json")).toHaveLength(2);
      expect(net.to("/emails")).toHaveLength(2);
      expect(new URLSearchParams(net.bodiesTo("/Messages.json")[1] ?? "").get("Body")).toContain(
        "getting through again",
      );
      expect(wd.status().healthy).toBe(true);

      // Further healthy canaries: no more recovery messages.
      advance(55 * S);
      await wd.tick();
      advance(1 * S);
      expect(await wd.ack(lastCanaryId(net))).toMatchObject({ recovered: false });
      expect(net.to("/Messages.json")).toHaveLength(2);
      expect(net.to("/Calls.json")).toHaveLength(1);

      // A fresh outage is a fresh page.
      advance(59 * S);
      await wd.tick();
      advance(61 * S);
      await wd.check();
      expect(net.to("/Calls.json")).toHaveLength(2);
    });
  });

  it("gets louder when every channel fails: throws, retries in 30 s, keeps the page count", async () => {
    await withWatchdog(async ({ wd, net, advance }) => {
      await wd.tick();
      net.failHosts.add("twilio.test");
      net.status["resend.test"] = 500;
      advance(60 * S);
      await expect(wd.check()).rejects.toBeInstanceOf(WatchdogError);
      expect(wd.status().outage?.pages).toBe(0);
      expect(wd.nextWake()).toBe(T0 + 90 * S);

      net.failHosts.clear();
      advance(30 * S);
      await wd.check();
      expect(wd.status().outage?.pages).toBe(1);
      expect(net.to("/Calls.json")).toHaveLength(2);
    });
  });

  it("one working channel is enough to count the page", async () => {
    await withWatchdog(async ({ wd, net, advance }) => {
      await wd.tick();
      net.status["twilio.test"] = 500;
      advance(60 * S);
      await wd.check();
      expect(wd.status().outage?.pages).toBe(1);
    });
  });

  it("never stores or logs provider secrets in notification details", async () => {
    await withWatchdog(async ({ wd, net, advance }) => {
      await wd.tick();
      net.status["twilio.test"] = 401;
      advance(60 * S);
      await wd.check();
      const dump = JSON.stringify(wd.notifications());
      expect(dump).not.toContain("test-twilio-token");
      expect(dump).not.toContain("re_test_key");
      expect(dump).toContain("provider returned 401");
    });
  });

  it("honours a configured ack timeout", async () => {
    await withWatchdog(
      async ({ wd, net, advance }) => {
        await wd.tick();
        advance(15 * S);
        await wd.check();
        expect(net.to("/Calls.json")).toHaveLength(1);
      },
      { ackTimeoutMs: 15 * S },
    );
  });
});

describe("pure helpers", () => {
  it("repageDelayMs doubles from base and caps", () => {
    expect([1, 2, 3, 4, 5, 6, 7].map((n) => repageDelayMs(n, 300, 3600))).toEqual([
      300, 600, 1200, 2400, 3600, 3600, 3600,
    ]);
  });
  it("percentile is nearest-rank", () => {
    expect(percentile([], 50)).toBeNull();
    expect(percentile([5], 99)).toBe(5);
    expect(percentile([1, 2, 3, 4], 50)).toBe(2);
    expect(percentile([1, 2, 3, 4], 99)).toBe(4);
  });
});
