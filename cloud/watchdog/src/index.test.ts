import {
  createExecutionContext,
  createScheduledController,
  env,
  reset,
  runDurableObjectAlarm,
  waitOnExecutionContext,
} from "cloudflare:test";
import { IngestBatch, signWebhook, WEBHOOK_SIGNATURE_HEADER } from "@pagerless/schema";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import worker, { handle } from "./index.js";
import { twilioSignature } from "./signature.js";
import { FakeNet, T0 } from "./test-helpers.js";
import { WATCHDOG_NAME } from "./watchdog-do.js";

const SECRET = "test-canary-ack-secret-0123456789";
let net: FakeNet;

beforeEach(async () => {
  await reset();
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(T0);
  net = new FakeNet();
  vi.spyOn(globalThis, "fetch").mockImplementation(net.fetch);
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

async function cron(): Promise<string> {
  const ctx = createExecutionContext();
  await worker.scheduled(createScheduledController({ scheduledTime: Date.now(), cron: "* * * * *" }), env, ctx);
  await waitOnExecutionContext(ctx);
  const bodies = net.bodiesTo("/v1/events");
  const id = IngestBatch.parse(JSON.parse(bodies[bodies.length - 1] ?? "{}")).events[0]?.id;
  if (!id) throw new Error("cron sent no canary");
  return id;
}

/** What the canary account's webhook channel would post (shape is deliver's; we only need the id in it). */
async function ackRequest(id: string, opts: { secret?: string; at?: number; body?: string } = {}): Promise<Request> {
  const body = opts.body ?? JSON.stringify({ type: "problem.opened", problem: { title: `Canary ${id}` } });
  return new Request("https://watchdog.test/canary/ack", {
    method: "POST",
    headers: { [WEBHOOK_SIGNATURE_HEADER]: await signWebhook(opts.secret ?? SECRET, body, opts.at ?? Date.now()) },
    body,
  });
}

const stub = () => env.WATCHDOG.get(env.WATCHDOG.idFromName(WATCHDOG_NAME));

describe("worker", () => {
  it("cron sends a canary and a signed ack records it", async () => {
    const id = await cron();
    vi.setSystemTime(T0 + 1_200);
    const res = await handle(await ackRequest(id), env);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ status: "recorded", latencyMs: 1_200, onTime: true, recovered: false });

    const status = await handle(new Request("https://watchdog.test/status"), env);
    expect(status.headers.get("access-control-allow-origin")).toBe("*");
    expect(await status.json()).toMatchObject({
      healthy: true,
      lastSent: { id, at: T0, ok: true },
      lastAcked: { id, latencyMs: 1_200 },
      lastHour: { sent: 1, acked: 1, missed: 0, p50Ms: 1_200, p99Ms: 1_200 },
      outage: null,
    });
  });

  it.each([
    ["wrong secret", { secret: "another-secret-entirely-0000" }, "signature mismatch"],
    ["stale timestamp", { at: T0 - 301_000 }, "signature stale"],
  ])("rejects an ack with a %s", async (_name, opts, error) => {
    const id = await cron();
    const res = await handle(await ackRequest(id, opts), env);
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ error });
  });

  it("accepts an ack signed with the previous secret during a rotation", async () => {
    const id = await cron();
    const prev = "previous-canary-ack-secret-0123";
    const rotating = { ...env, CANARY_ACK_SECRET_PREVIOUS: prev };
    expect((await handle(await ackRequest(id, { secret: prev }), env)).status).toBe(401);
    expect((await handle(await ackRequest(id, { secret: prev }), rotating)).status).toBe(200);
  });

  it("rejects an unsigned ack, a tampered body and a body without a canary id", async () => {
    const id = await cron();
    const unsigned = new Request("https://watchdog.test/canary/ack", { method: "POST", body: id });
    expect((await handle(unsigned, env)).status).toBe(401);

    const signed = await ackRequest(id);
    const tampered = new Request(signed.url, {
      method: "POST",
      headers: signed.headers,
      body: JSON.stringify({ problem: { title: `Canary ${id}!` } }),
    });
    expect((await handle(tampered, env)).status).toBe(401);

    expect((await handle(await ackRequest(id, { body: '{"hello":"world"}' }), env)).status).toBe(400);
    expect((await handle(await ackRequest(id, { body: "x".repeat(70_000) }), env)).status).toBe(413);
  });

  it("alarm fires at the deadline and pages through Twilio, exactly once", async () => {
    await cron();
    vi.setSystemTime(T0 + 60_000);
    expect(await runDurableObjectAlarm(stub())).toBe(true);
    expect(net.to("https://twilio.test/2010-04-01/Accounts/ACwatchdoglocal/Calls.json")).toHaveLength(1);
    expect(net.to("/Messages.json")).toHaveLength(1);
    expect(net.to("https://resend.test/emails")).toHaveLength(1);

    // The next alarm is the re-page, 5 minutes out; running a cron in between does not page again.
    vi.setSystemTime(T0 + 120_000);
    await cron();
    expect(net.to("/Calls.json")).toHaveLength(1);
  });

  it("operator presses 1 on the call: signed Twilio callback stops re-pages", async () => {
    await cron();
    vi.setSystemTime(T0 + 60_000);
    await runDurableObjectAlarm(stub());

    const params = new URLSearchParams({ CallSid: "CA123", Digits: "1" });
    const sig = await twilioSignature("test-twilio-token", "https://watchdog.test/twilio/gather", params);
    const bad = new Request("https://watchdog.test/twilio/gather", {
      method: "POST",
      headers: { "x-twilio-signature": "AAAA", "content-type": "application/x-www-form-urlencoded" },
      body: params,
    });
    expect((await handle(bad, env)).status).toBe(403);

    const good = new Request("https://watchdog.test/twilio/gather", {
      method: "POST",
      headers: { "x-twilio-signature": sig, "content-type": "application/x-www-form-urlencoded" },
      body: params,
    });
    const res = await handle(good, env);
    expect(res.status).toBe(200);
    expect(await res.text()).toContain("Reminders are stopped");

    vi.setSystemTime(T0 + 4 * 3600_000);
    await runDurableObjectAlarm(stub());
    expect(net.to("/Calls.json")).toHaveLength(1);
  });

  it("POST /outage/ack needs the operator token", async () => {
    await cron();
    vi.setSystemTime(T0 + 60_000);
    await runDurableObjectAlarm(stub());
    const req = (token: string) =>
      new Request("https://watchdog.test/outage/ack", {
        method: "POST",
        headers: { authorization: `Bearer ${token}` },
      });
    expect((await handle(req("nope"), env)).status).toBe(401);
    const ok = await handle(req("test-operator-token-0123456789"), env);
    expect(await ok.json()).toEqual({ acknowledged: true });
  });

  it("returns a plain 500 without config details when misconfigured", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const res = await handle(new Request("https://watchdog.test/status"), { ...env, TWILIO_AUTH_TOKEN: "" });
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: "watchdog misconfigured" });
    expect(String(error.mock.calls[0]?.[0])).toContain("TWILIO_AUTH_TOKEN");
  });

  it("404s unknown routes", async () => {
    expect((await handle(new Request("https://watchdog.test/nope"), env)).status).toBe(404);
  });
});
