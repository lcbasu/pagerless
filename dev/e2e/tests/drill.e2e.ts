import type { Problem } from "@pagerless/schema";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";
import type { Api } from "../src/clients/api.js";
import { FakeHost, FakeTwilio, PushBridge, type PushRecord, pushProblemId } from "../src/clients/dev.js";
import { sendEvents } from "../src/clients/ingest.js";
import { people, timing, urls } from "../src/config.js";
import {
  clearCoreVars,
  freeze,
  listenerPids,
  setCoreVars,
  startSession,
  stopSession,
  thaw,
} from "../src/drill/api-session.js";
import { Watchdog, watchdogVars } from "../src/drill/watchdog.js";
import { Http } from "../src/http.js";
import { waitFor } from "../src/poll.js";
import { readSeededEnv, type SeededEnv } from "../src/seed.js";
import { signIn } from "../src/session.js";
import { startTraffic, type Traffic } from "../src/traffic.js";

/**
 * make drill: Pagerless gets louder, never quieter, when its own pieces fail.
 *  1. A channel is revoked → the daily ChannelCheck reports it to the person on a channel that works.
 *  2. Core is down (the api session frozen) → the watchdog calls on-call through fake Twilio within 2 min.
 *  3. The AI is down (core pointed at a dead URL) → problems still page: floor → wake, others → tell.
 * Needs `make dev` and a seeded account (make e2e or the dev seed). Drill 3 restarts the api session
 * twice (with the dead AI, then normal); the restarted session logs to dev/e2e/.data/api-session.log.
 */

const DEV_TWILIO_TOKEN = "fake-twilio-dev-token";
const host = new FakeHost();
const twilio = new FakeTwilio();
const bridge = new PushBridge();
const watchdog = new Watchdog();

let api: Api;
let seeded: SeededEnv;
let accountId: string;
let traffic: Traffic | null = null;
let frozen: number[] = [];
let restarted = false;

const plTitle = (p: PushRecord): string => {
  const aps = p.payload.aps as { alert?: { title?: unknown } } | undefined;
  return typeof aps?.alert?.title === "string" ? aps.alert.title : "";
};
const plLevel = (p: PushRecord): string | null => {
  const pl = p.payload.pl as { level?: unknown } | undefined;
  return typeof pl?.level === "string" ? pl.level : null;
};

async function closeOpenProblems(): Promise<void> {
  for (const p of await api.problems()) {
    if (p.state !== "resolved") await api.resolve(p.id, "Closed by make drill.");
  }
}

describe("failure drills", () => {
  beforeAll(async () => {
    // A drill block left behind by an aborted run would keep the AI down: clear it first.
    if (clearCoreVars()) {
      await stopSession();
      await startSession();
    }
    seeded = readSeededEnv();
    api = (await signIn(people.maya.email)).api;
    const me = await api.me();
    accountId = me.accounts[0]?.accountId ?? "";
    expect(accountId, "Maya has an account (run make e2e or the seed first)").not.toBe("");
    await closeOpenProblems();
    await host.reset();
  });

  afterAll(async () => {
    thaw(frozen);
    await traffic?.stop();
    if (restarted || clearCoreVars()) {
      clearCoreVars();
      await stopSession().catch(() => {});
      await startSession();
    }
    await api?.putSecret("twilio_auth_token", "dev", DEV_TWILIO_TOKEN).catch(() => {});
    await host.reset().catch(() => {});
    await closeOpenProblems().catch(() => {});
  });

  it("1. revoked channel: ChannelCheck reports it to Maya on a channel that still works", async () => {
    const started = Date.now();
    // Maya's Twilio token is revoked: calls through it now fail authentication at Twilio.
    await api.putSecret("twilio_auth_token", "dev", "revoked-by-make-drill");
    try {
      // Core's alarm starts ChannelCheck once a day; the drill starts the same workflow now.
      const explorer = new Http({ base: urls.api, owner: "wrangler local explorer" });
      await explorer.post(
        "/cdn-cgi/local/explorer/api/workflows/pl-channel-check/instances",
        z.looseObject({ success: z.literal(true) }),
        { id: `drill_chk_${started}`, params: { accountId } },
      );
      const notice = await waitFor(
        async () =>
          (await bridge.pushes()).find(
            (p) =>
              p.at >= started &&
              pushProblemId(p) === `chk_${seeded.mayaPersonId}` &&
              /stopped working/.test(plTitle(p)),
          ),
        (p) => p !== undefined,
        { what: "the broken-channel notice at Maya's phone (push-bridge)", timeoutMs: 90_000, intervalMs: 1000 },
      );
      expect(plTitle(notice as PushRecord)).toMatch(/phone calls/);

      const mine = (await api.channels()).filter((c) => c.personId === seeded.mayaPersonId);
      const call = mine.find((c) => c.kind === "call");
      const push = mine.find((c) => c.kind === "push_ios" && c.lastTestOk === true);
      expect(call?.lastTestOk, "the call channel is recorded as broken").toBe(false);
      expect(call?.lastTestAt ?? 0).toBeGreaterThanOrEqual(started);
      expect(push, "the notice went out on a push channel that tested fine").toBeDefined();
    } finally {
      await api.putSecret("twilio_auth_token", "dev", DEV_TWILIO_TOKEN);
    }
  });

  it("2. core down: the watchdog calls on-call through fake Twilio within 2 minutes", async () => {
    const wd = watchdogVars();
    // Healthy first: a canary round trip with core up (and any outage left by an aborted run closed),
    // so the page below is caused by this drill.
    if ((await watchdog.status()).outage !== null) await watchdog.operatorAck(wd.operatorAckToken);
    await waitFor(
      async () => {
        await watchdog.tick();
        await new Promise((r) => setTimeout(r, 2000));
        return watchdog.status();
      },
      (s) => s.outage === null && s.lastAcked !== null && s.lastAcked.id === s.lastSent?.id,
      { what: "a canary acked with core up", timeoutMs: 60_000, intervalMs: 1000 },
    );

    const downAt = Date.now();
    frozen = await freeze();
    try {
      // The cron keeps running every minute while core is down.
      const cron = setInterval(() => void watchdog.tick(), 60_000);
      await watchdog.tick();
      try {
        const page = await waitFor(
          async () => (await twilio.calls()).find((c) => c.to === wd.oncallPhone && c.createdAt >= downAt),
          (c) => c !== undefined,
          { what: `the watchdog's call to on-call (${wd.oncallPhone})`, timeoutMs: 120_000, intervalMs: 2000 },
        );
        expect((page?.createdAt ?? 0) - downAt, "paged within 2 minutes").toBeLessThanOrEqual(120_000);
      } finally {
        clearInterval(cron);
      }
    } finally {
      thaw(frozen);
      frozen = [];
    }
    // The operator says "I'm on it"; then canaries flow again and the outage closes.
    expect(await watchdog.operatorAck(wd.operatorAckToken)).toBe(true);
    await waitFor(
      async () => {
        await watchdog.tick();
        return watchdog.status();
      },
      (s) => s.outage === null,
      { what: "the watchdog to see core back and close the outage", timeoutMs: 60_000, intervalMs: 5000 },
    );
  });

  it("3. AI down: a floor problem still wakes Maya (push + call), a new pattern is told, nothing is logged", async () => {
    // Core pointed at a dead AI: live mode, unreachable Anthropic and Jev endpoints.
    setCoreVars({
      AI: "live",
      ANTHROPIC_API_KEY: "sk-ant-drill-dead",
      ANTHROPIC_BASE_URL: "http://127.0.0.1:9",
      JEV_API_KEY: "jev-drill-dead",
      JEV_BASE_URL: "http://127.0.0.1:9",
    });
    restarted = true;
    await stopSession();
    await startSession();
    expect((await listenerPids()).length).toBeGreaterThan(0);

    const started = Date.now();
    // (a) A brand-new, non-floor pattern: the decider can't reach any model, so it must tell, never log.
    const fp = `drill-ai-down-${started}`;
    await sendEvents(seeded.ingestKey, [
      { fingerprint: fp, route: "GET /images/:id", error: { type: "TimeoutError", message: "image resize timed out" } },
    ]);
    const opened = await waitFor(
      async () => (await api.problems()).find((p) => p.key.includes(fp)),
      (p) => p !== undefined,
      { what: "a problem for the new pattern", timeoutMs: 30_000 },
    );
    const tp = opened as Problem;
    // Escalation starts only after the decider has answered, so the first push carries its verdict.
    const toldPush = await waitFor(
      async () => (await bridge.pushes()).find((p) => pushProblemId(p) === tp.id),
      (p) => p !== undefined,
      { what: "the message about the new pattern on Maya's phone", timeoutMs: 60_000, intervalMs: 1000 },
    );
    expect(plLevel(toldPush as PushRecord)).toBe("tell");
    const decided = (await api.problem(tp.id)).problem.decision;
    expect(decided.level, JSON.stringify(decided)).toBe("tell");
    expect(decided.decidedBy, "no model answered, so the rules decided").toBe("rules");

    // (b) The payments floor: wake, push then a call, with the helper down (no fix proposed).
    await host.deploy("v2", true);
    traffic = startTraffic(timing.trafficRate);
    const floor = await waitFor(
      async () => (await api.problems()).find((p) => p.openedAt >= started && p.decision.floor === "payments_failing"),
      (p) => p !== undefined,
      { what: "the payments floor problem", timeoutMs: 60_000 },
    );
    const fp2 = floor as Problem;
    expect(fp2.decision).toMatchObject({ level: "wake", decidedBy: "floor" });
    const wakePush = await waitFor(
      async () => (await bridge.pushes()).find((p) => pushProblemId(p) === fp2.id && plLevel(p) === "wake"),
      (p) => p !== undefined,
      { what: "the wake push for the payments problem", timeoutMs: 30_000 },
    );
    const call = await waitFor(
      async () =>
        (await twilio.calls()).find((c) => c.to === people.maya.phone && c.createdAt >= (wakePush as PushRecord).at),
      (c) => c !== undefined,
      { what: "the call to Maya", timeoutMs: (timing.escalateStepS + 30) * 1000 },
    );
    expect(call).toBeDefined();
    const view = await api.problem(fp2.id);
    expect(view.actions, "with the helper down nothing is proposed or done alone").toEqual([]);
    expect(view.problem.diagnosis?.plan ?? []).toEqual([]);
    await traffic.stop();
    traffic = null;
  });
});
