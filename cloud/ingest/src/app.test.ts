import { env } from "cloudflare:workers";
import { QueueMessage } from "@pagerless/schema";
import { beforeEach, describe, expect, it } from "vitest";
import { createIngest } from "./app.js";
import type { Env } from "./env.js";
import { tokenBucketLimiter } from "./ratelimit.js";
import { event, FakeQueue, putKey } from "./testing.js";

const BASE = "https://ingest.test";
const KEY = "plk_test_live_key_0001";
const RECORD = { accountId: "acc_maya", projectId: "prj_shop", revoked: false };

let clock: number;
let queue: FakeQueue;
let testEnv: Env;
let app: ReturnType<typeof createIngest>;
let ids: number;

beforeEach(async () => {
  clock = 1_760_000_000_000;
  ids = 0;
  queue = new FakeQueue();
  testEnv = { KEYS: env.KEYS, INGEST_QUEUE: queue.asQueue() };
  app = createIngest({
    now: () => clock,
    randomId: () => `uuid-${++ids}`,
    // Generous by default; the rate-limit test builds its own app.
    limiter: () => tokenBucketLimiter({ now: () => clock, capacity: 10_000 }),
  });
  await putKey(env.KEYS, KEY, RECORD);
});

function post(path: string, body: unknown, headers: Record<string, string> = {}): Request {
  return new Request(BASE + path, {
    method: "POST",
    headers: { authorization: `Bearer ${KEY}`, "content-type": "application/json", ...headers },
    body: typeof body === "string" || body instanceof Uint8Array ? body : JSON.stringify(body),
  });
}

async function call(req: Request): Promise<{ status: number; body: Record<string, unknown>; res: Response }> {
  const res = await app.fetch(req, testEnv);
  const text = await res.text();
  return { status: res.status, body: text ? (JSON.parse(text) as Record<string, unknown>) : {}, res };
}

async function gzip(text: string): Promise<Uint8Array> {
  const stream = new Blob([text]).stream().pipeThrough(new CompressionStream("gzip"));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

describe("routing", () => {
  it("GET /health is open and needs no key", async () => {
    const r = await call(new Request(`${BASE}/health`));
    expect(r.status).toBe(200);
    expect(r.body).toEqual({ ok: true, service: "pl-ingest" });
  });

  it("unknown path is 404, wrong method is 405 with Allow", async () => {
    expect((await call(post("/v1/nope", {}))).status).toBe(404);
    const r = await call(new Request(`${BASE}/v1/events`, { method: "GET" }));
    expect(r.status).toBe(405);
    expect(r.res.headers.get("allow")).toContain("POST");
  });

  it("serves exactly the contract paths from @pagerless/schema Ingest", async () => {
    const { Ingest } = await import("@pagerless/schema");
    expect((await call(post(Ingest.eventsPath, { events: [event()] }))).status).toBe(202);
    expect((await call(post(Ingest.heartbeatPath, { service: "web" }))).status).toBe(202);
    expect((await call(post(Ingest.otlpLogsPath, {}))).status).toBe(200);
    expect((await call(post(Ingest.otlpTracesPath, {}))).status).toBe(200);
    expect((await call(post(`/ingest${Ingest.eventsPath}`, { events: [event()] }))).status).toBe(404);
  });

  it("answers CORS preflight", async () => {
    const r = await call(new Request(`${BASE}/v1/events`, { method: "OPTIONS" }));
    expect(r.status).toBe(204);
    expect(r.res.headers.get("access-control-allow-headers")).toContain("authorization");
  });

  it("exposes no read endpoints: GET on every ingest path is refused", async () => {
    for (const p of ["/v1/events", "/v1/otlp/v1/logs", "/v1/otlp/v1/traces", "/v1/heartbeat"]) {
      const r = await call(new Request(BASE + p, { headers: { authorization: `Bearer ${KEY}` } }));
      expect(r.status).toBe(405);
    }
  });
});

describe("auth", () => {
  it("401 without a key, with a plain message and WWW-Authenticate", async () => {
    const r = await call(new Request(`${BASE}/v1/events`, { method: "POST", body: "{}" }));
    expect(r.status).toBe(401);
    expect(r.body.error).toMatch(/Missing ingest key/);
    expect(r.res.headers.get("www-authenticate")).toContain("Bearer");
  });

  it("401 for an unknown key and for a non-Bearer scheme", async () => {
    expect((await call(post("/v1/events", { events: [event()] }, { authorization: "Bearer nope" }))).status).toBe(401);
    expect((await call(post("/v1/events", { events: [event()] }, { authorization: `Basic ${KEY}` }))).status).toBe(401);
    expect(queue.messages).toHaveLength(0);
  });

  it("accepts a lowercase scheme", async () => {
    const r = await call(post("/v1/events", { events: [event()] }, { authorization: `bearer ${KEY}` }));
    expect(r.status).toBe(202);
  });

  it("401 for a revoked key", async () => {
    await putKey(env.KEYS, "plk_revoked_key_0001", { ...RECORD, revoked: true });
    const r = await call(post("/v1/events", { events: [event()] }, { authorization: "Bearer plk_revoked_key_0001" }));
    expect(r.status).toBe(401);
    expect(r.body.error).toMatch(/revoked/);
  });

  it("caches a valid key for 60 s, then sees the revocation", async () => {
    expect((await call(post("/v1/events", { events: [event()] }))).status).toBe(202);
    await putKey(env.KEYS, KEY, { ...RECORD, revoked: true });
    clock += 59_000;
    expect((await call(post("/v1/events", { events: [event()] }))).status).toBe(202);
    clock += 2_000;
    expect((await call(post("/v1/events", { events: [event()] }))).status).toBe(401);
  });

  it("does not cache unknown keys, so a new key works at once", async () => {
    const fresh = "plk_created_just_now";
    expect((await call(post("/v1/events", { events: [event()] }, { authorization: `Bearer ${fresh}` }))).status).toBe(
      401,
    );
    await putKey(env.KEYS, fresh, RECORD);
    expect((await call(post("/v1/events", { events: [event()] }, { authorization: `Bearer ${fresh}` }))).status).toBe(
      202,
    );
  });

  it("a corrupt KEYS record is a loud 500, never a quiet 401", async () => {
    const { hashIngestKey } = await import("@pagerless/schema");
    await env.KEYS.put(await hashIngestKey("plk_corrupt"), '{"accountId":1}');
    const r = await call(post("/v1/events", { events: [event()] }, { authorization: "Bearer plk_corrupt" }));
    expect(r.status).toBe(500);
  });
});

describe("POST /v1/events", () => {
  it("202 with one QueueMessage per event", async () => {
    const events = [event(), event({ type: "metric", error: undefined, metric: { name: "rps", value: 3 } })];
    const r = await call(post("/v1/events", { events }));
    expect(r.status).toBe(202);
    expect(r.body).toEqual({ accepted: 2, duplicates: 0 });
    expect(queue.messages).toHaveLength(2);
    for (const [i, m] of queue.messages.entries()) {
      expect(QueueMessage.parse(m)).toEqual(m);
      expect(m).toMatchObject({ accountId: "acc_maya", projectId: "prj_shop", receivedAt: clock });
      expect(m.event.id).toBe(events[i]?.id);
    }
  });

  it("applies schema defaults (env, count) before enqueueing", async () => {
    const { env: _e, count: _c, ...bare } = event();
    await call(post("/v1/events", { events: [bare] }));
    expect(queue.messages[0]?.event).toMatchObject({ env: "production", count: 1 });
  });

  it("400 with field paths for invalid events", async () => {
    const r = await call(post("/v1/events", { events: [event(), { ...event(), type: "explosion", id: "x" }] }));
    expect(r.status).toBe(400);
    const paths = (r.body.issues as Array<{ path: string }>).map((i) => i.path);
    expect(paths).toContain("events.1.type");
    expect(paths).toContain("events.1.id");
    expect(queue.messages).toHaveLength(0);
  });

  it("400 for invalid JSON, empty body and empty events", async () => {
    expect((await call(post("/v1/events", "{nope"))).body.error).toMatch(/not valid JSON/);
    expect((await call(post("/v1/events", ""))).status).toBe(400);
    expect((await call(post("/v1/events", { events: [] }))).status).toBe(400);
  });

  it("parses JSON even when curl sends a form content type", async () => {
    const r = await call(
      post("/v1/events", { events: [event()] }, { "content-type": "application/x-www-form-urlencoded" }),
    );
    expect(r.status).toBe(202);
  });

  it("413 for more than 500 events", async () => {
    const events = Array.from({ length: 501 }, () => event());
    const r = await call(post("/v1/events", { events }));
    expect(r.status).toBe(413);
    expect(r.body.error).toMatch(/at most 500/);
  });

  it("accepts exactly 500 events in chunks of at most 100", async () => {
    const events = Array.from({ length: 500 }, () => event());
    const r = await call(post("/v1/events", { events }));
    expect(r.body).toEqual({ accepted: 500, duplicates: 0 });
    expect(queue.batches.length).toBe(5);
    expect(Math.max(...queue.batches.map((b) => b.length))).toBe(100);
  });

  it("splits by size too: big events never exceed 256 KB per sendBatch", async () => {
    const stack = "at x (file.js:1:1)\n".repeat(800); // ~15 KB
    const events = Array.from({ length: 40 }, () => event({ error: { type: "E", message: "m", stack } }));
    const r = await call(post("/v1/events", { events }));
    expect(r.status).toBe(202);
    expect(queue.batches.length).toBeGreaterThan(1);
    for (const b of queue.batches) expect(new TextEncoder().encode(JSON.stringify(b)).byteLength).toBeLessThan(256_000);
  });

  it("400 for a single event larger than a queue message allows (huge tags)", async () => {
    const tags: Record<string, string> = {};
    for (let i = 0; i < 600; i++) tags[`k${i}`] = "v".repeat(250);
    const r = await call(post("/v1/events", { events: [event({ tags })] }));
    expect(r.status).toBe(400);
    expect(r.body.error).toMatch(/too large/);
  });

  it("413 when Content-Length says over 1 MB", async () => {
    const big = "x".repeat(1024 * 1024 + 1);
    const r = await call(post("/v1/events", big));
    expect(r.status).toBe(413);
  });

  it("413 when a streamed body without Content-Length passes 1 MB", async () => {
    const chunk = new TextEncoder().encode("x".repeat(64 * 1024));
    let sent = 0;
    const body = new ReadableStream<Uint8Array>({
      pull(c) {
        if (sent++ < 20) c.enqueue(chunk);
        else c.close();
      },
    });
    const req = new Request(`${BASE}/v1/events`, {
      method: "POST",
      headers: { authorization: `Bearer ${KEY}` },
      body,
      duplex: "half",
    } as RequestInit);
    const r = await call(req);
    expect(r.status).toBe(413);
  });

  it("accepts a gzip body", async () => {
    const r = await call(
      post("/v1/events", await gzip(JSON.stringify({ events: [event()] })), { "content-encoding": "gzip" }),
    );
    expect(r.status).toBe(202);
    expect(queue.messages).toHaveLength(1);
  });

  it("413 for a gzip bomb: the limit applies after decompression", async () => {
    const bomb = await gzip(" ".repeat(2 * 1024 * 1024));
    expect(bomb.byteLength).toBeLessThan(10_000);
    const r = await call(post("/v1/events", bomb, { "content-encoding": "gzip" }));
    expect(r.status).toBe(413);
  });

  it("415 for an unsupported content encoding", async () => {
    const r = await call(post("/v1/events", "{}", { "content-encoding": "br" }));
    expect(r.status).toBe(415);
  });
});

describe("idempotency", () => {
  it("the same batch twice counts duplicates and enqueues once", async () => {
    const events = [event(), event()];
    expect((await call(post("/v1/events", { events }))).body).toEqual({ accepted: 2, duplicates: 0 });
    expect((await call(post("/v1/events", { events }))).body).toEqual({ accepted: 0, duplicates: 2 });
    expect(queue.messages).toHaveLength(2);
  });

  it("repeats inside one batch are duplicates", async () => {
    const e = event();
    expect((await call(post("/v1/events", { events: [e, e, event()] }))).body).toEqual({ accepted: 2, duplicates: 1 });
  });

  it("the same id in two projects is not a duplicate", async () => {
    await putKey(env.KEYS, "plk_other_project", { ...RECORD, projectId: "prj_other" });
    const e = event();
    await call(post("/v1/events", { events: [e] }));
    const r = await call(post("/v1/events", { events: [e] }, { authorization: "Bearer plk_other_project" }));
    expect(r.body).toEqual({ accepted: 1, duplicates: 0 });
  });

  it("503 when the queue fails, and the retry is accepted (failed ids are not marked seen)", async () => {
    const events = Array.from({ length: 150 }, () => event());
    queue.failOn = (n) => n === 1;
    const r = await call(post("/v1/events", { events }));
    expect(r.status).toBe(503);
    expect(r.res.headers.get("retry-after")).toBe("5");
    queue.failOn = () => false;
    const retry = await call(post("/v1/events", { events }));
    expect(retry.body).toEqual({ accepted: 50, duplicates: 100 });
    expect(new Set(queue.messages.map((m) => m.event.id)).size).toBe(150);
  });
});

describe("rate limit", () => {
  it("429 with Retry-After once the key's bucket is empty, then refills", async () => {
    app = createIngest({
      now: () => clock,
      randomId: () => "x",
      limiter: () => tokenBucketLimiter({ now: () => clock, capacity: 2, refillPerSecond: 1 }),
    });
    expect((await call(post("/v1/events", { events: [event()] }))).status).toBe(202);
    expect((await call(post("/v1/events", { events: [event()] }))).status).toBe(202);
    const limited = await call(post("/v1/events", { events: [event()] }));
    expect(limited.status).toBe(429);
    expect(limited.res.headers.get("retry-after")).toBe("10");
    clock += 1_000;
    expect((await call(post("/v1/events", { events: [event()] }))).status).toBe(202);
  });

  it("does not spend the bucket on unauthenticated requests", async () => {
    let calls = 0;
    app = createIngest({
      now: () => clock,
      randomId: () => "x",
      limiter: () => async () => {
        calls++;
        return true;
      },
    });
    await call(post("/v1/events", { events: [event()] }, { authorization: "Bearer nope" }));
    expect(calls).toBe(0);
  });
});

describe("POST /v1/checkins/:slug", () => {
  it("an empty body is an ok run", async () => {
    const r = await call(post("/v1/checkins/Nightly-Backup", ""));
    expect(r.status).toBe(202);
    expect(queue.messages[0]?.event).toMatchObject({
      type: "checkin",
      id: "ci_uuid-1",
      ts: clock,
      checkin: { slug: "nightly-backup", status: "ok" },
    });
    expect(QueueMessage.safeParse(queue.messages[0]).success).toBe(true);
  });

  it("carries status, duration, message and the schedule", async () => {
    const schedule = { cron: "30 3 * * *", tz: "Europe/London", graceSeconds: 900, level: "wake" };
    const r = await call(
      post("/v1/checkins/sync", {
        status: "failed",
        durationMs: 1234,
        message: "disk full",
        schedule,
        id: "run-000001",
      }),
    );
    expect(r.status).toBe(202);
    expect(queue.messages[0]?.event).toMatchObject({
      id: "run-000001",
      checkin: { slug: "sync", status: "failed", durationMs: 1234, message: "disk full", schedule },
    });
    // Same id again: counted once.
    expect((await call(post("/v1/checkins/sync", { id: "run-000001" }))).body).toMatchObject({ duplicates: 1 });
  });

  it("rejects a bad name, a bad schedule and a missing key", async () => {
    expect((await call(post("/v1/checkins/-bad", {}))).status).toBe(400);
    expect((await call(post("/v1/checkins/a/b", {}))).status).toBe(404);
    expect((await call(post("/v1/checkins/", {}))).status).toBe(404);
    const bad = await call(post("/v1/checkins/sync", { schedule: { cron: "every day" } }));
    expect(bad.status).toBe(400);
    expect(bad.body.issues).toBeDefined();
    expect((await call(post("/v1/checkins/sync", {}, { authorization: "" }))).status).toBe(401);
    expect(queue.messages).toHaveLength(0);
  });
});

describe("POST /v1/heartbeat", () => {
  it("accepts a JSON body", async () => {
    const r = await call(post("/v1/heartbeat", { service: "cron-nightly", env: "staging", release: "v7" }));
    expect(r.status).toBe(202);
    expect(queue.messages[0]?.event).toMatchObject({
      type: "heartbeat",
      service: "cron-nightly",
      env: "staging",
      release: "v7",
      ts: clock,
      id: "hb_uuid-1",
      count: 1,
    });
  });

  it("accepts an empty body with ?service= (curl from cron)", async () => {
    const r = await call(post("/v1/heartbeat?service=worker", ""));
    expect(r.status).toBe(202);
    expect(queue.messages[0]?.event).toMatchObject({ service: "worker", env: "production" });
  });

  it("dedupes a caller-supplied id", async () => {
    await call(post("/v1/heartbeat", { service: "web", id: "hb_fixed_0001" }));
    expect((await call(post("/v1/heartbeat", { service: "web", id: "hb_fixed_0001" }))).body).toEqual({
      accepted: 0,
      duplicates: 1,
    });
  });

  it("400 without a service", async () => {
    const r = await call(post("/v1/heartbeat", {}));
    expect(r.status).toBe(400);
    expect(r.body.error).toMatch(/service/);
  });
});

describe("OTLP", () => {
  const logs = {
    resourceLogs: [
      {
        resource: { attributes: [{ key: "service.name", value: { stringValue: "checkout" } }] },
        scopeLogs: [
          {
            logRecords: [
              { timeUnixNano: "1760000000123000000", severityNumber: 9, body: { stringValue: "fine" } },
              {
                timeUnixNano: "1760000000456000000",
                severityNumber: 17,
                severityText: "ERROR",
                body: { stringValue: "payment failed" },
                attributes: [{ key: "exception.type", value: { stringValue: "StripeError" } }],
              },
            ],
          },
        ],
      },
    ],
  };

  it("logs: 200 {} and only ERROR+ records become error events", async () => {
    const r = await call(post("/v1/otlp/v1/logs", logs));
    expect(r.status).toBe(200);
    expect(r.body).toEqual({});
    expect(queue.messages).toHaveLength(1);
    expect(queue.messages[0]?.event).toMatchObject({
      type: "error",
      service: "checkout",
      ts: 1760000000456,
      error: { type: "StripeError", message: "payment failed" },
    });
  });

  it("logs: a retried export is deduped (deterministic ids)", async () => {
    await call(post("/v1/otlp/v1/logs", logs));
    await call(post("/v1/otlp/v1/logs", logs));
    expect(queue.messages).toHaveLength(1);
  });

  it("traces: exception events become error events", async () => {
    const traces = {
      resourceSpans: [
        {
          resource: { attributes: [{ key: "service.name", value: { stringValue: "api" } }] },
          scopeSpans: [
            {
              spans: [
                {
                  traceId: "5b8efff798038103d269b633813fc60c",
                  spanId: "eee19b7ec3c1b174",
                  name: "POST /pay",
                  kind: 2,
                  attributes: [{ key: "http.route", value: { stringValue: "/pay" } }],
                  events: [
                    {
                      name: "exception",
                      timeUnixNano: "1760000000000000000",
                      attributes: [
                        { key: "exception.type", value: { stringValue: "TypeError" } },
                        { key: "exception.message", value: { stringValue: "x is undefined" } },
                      ],
                    },
                  ],
                },
              ],
            },
          ],
        },
      ],
    };
    const r = await call(post("/v1/otlp/v1/traces", traces));
    expect(r.status).toBe(200);
    expect(queue.messages[0]?.event).toMatchObject({ service: "api", route: "/pay", error: { type: "TypeError" } });
  });

  it("an empty export is a 200 with nothing enqueued", async () => {
    expect((await call(post("/v1/otlp/v1/traces", {}))).status).toBe(200);
    expect((await call(post("/v1/otlp/v1/logs", ""))).status).toBe(200);
    expect(queue.messages).toHaveLength(0);
  });

  it("400 for a body that is not OTLP", async () => {
    const r = await call(post("/v1/otlp/v1/logs", { resourceLogs: "nope" }));
    expect(r.status).toBe(400);
  });

  it("protobuf is read on OTLP paths (empty answer = full success) and refused elsewhere", async () => {
    const proto = { "content-type": "application/x-protobuf" };
    const ok = await app.fetch(post("/v1/otlp/v1/traces", new Uint8Array([10, 0]), proto), testEnv);
    expect(ok.status).toBe(200);
    expect(ok.headers.get("content-type")).toBe("application/x-protobuf");
    expect((await ok.arrayBuffer()).byteLength).toBe(0);
    expect((await call(post("/v1/events", new Uint8Array([10, 0]), proto))).status).toBe(415);
  });

  it("400 for a protobuf body that is not an OTLP message", async () => {
    const r = await call(
      post("/v1/otlp/v1/logs", new Uint8Array([10, 9, 1]), { "content-type": "application/x-protobuf" }),
    );
    expect(r.status).toBe(400);
    expect(r.body.error).toMatch(/Not a valid OTLP logs protobuf/);
  });

  it("401 applies to OTLP too", async () => {
    expect((await call(post("/v1/otlp/v1/logs", logs, { authorization: "Bearer nope" }))).status).toBe(401);
  });
});

describe("client keys (apps on people's devices)", () => {
  const CLIENT = "pl_pub_test_client_0001";
  const fromPhone = (path: string, body: unknown, ip = "203.0.113.7") =>
    post(path, body, {
      authorization: `Bearer ${CLIENT}`,
      "cf-connecting-ip": ip,
    });

  beforeEach(async () => {
    await putKey(env.KEYS, CLIENT, { ...RECORD, kind: "client" });
  });

  it("sends errors, custom events and metrics", async () => {
    const r = await call(
      fromPhone("/v1/events", {
        events: [
          event(),
          event({
            type: "custom",
            title: "Checkout stuck",
            severity: "tell",
            error: undefined,
          }),
          event({
            type: "metric",
            metric: { name: "cold_start_ms", value: 812 },
            error: undefined,
          }),
        ],
      }),
    );
    expect(r.status).toBe(202);
    expect(queue.messages).toHaveLength(3);
  });

  it("can't wake anyone by itself: a custom wake arrives as tell", async () => {
    const r = await call(
      fromPhone("/v1/events", {
        events: [event({ type: "custom", title: "x", severity: "wake" })],
      }),
    );
    expect(r.status).toBe(202);
    expect(queue.messages[0]?.event.severity).toBe("tell");
  });

  it("refuses events that steer alerting, and queues nothing from that batch", async () => {
    for (const type of ["heartbeat", "deploy", "resolve"] as const) {
      const r = await call(
        fromPhone("/v1/events", {
          events: [event(), event({ type, error: undefined })],
        }),
      );
      expect(r.status).toBe(400);
      expect(JSON.stringify(r.body.issues)).toContain("events.1.type");
    }
    expect(queue.messages).toHaveLength(0);
  });

  it("works only on /v1/events", async () => {
    for (const path of ["/v1/heartbeat", "/v1/checkins/nightly", "/v1/otlp/v1/logs"]) {
      const r = await call(fromPhone(path, { service: "web" }));
      expect(r.status, path).toBe(403);
      expect(String(r.body.error)).toContain("client key");
    }
    expect(queue.messages).toHaveLength(0);
  });

  it("rate-limits per device, not per key", async () => {
    app = createIngest({
      now: () => clock,
      randomId: () => "x",
      limiter: () =>
        tokenBucketLimiter({
          now: () => clock,
          capacity: 1,
          refillPerSecond: 0.001,
        }),
    });
    expect((await call(fromPhone("/v1/events", { events: [event()] }, "198.51.100.1"))).status).toBe(202);
    expect((await call(fromPhone("/v1/events", { events: [event()] }, "198.51.100.1"))).status).toBe(429);
    // Another phone with the same app is unaffected.
    expect((await call(fromPhone("/v1/events", { events: [event()] }, "198.51.100.2"))).status).toBe(202);
  });

  it("server keys keep every path", async () => {
    expect((await call(post("/v1/heartbeat", { service: "web" }))).status).toBe(202);
    expect(
      (
        await call(
          post("/v1/events", {
            events: [event({ type: "deploy", error: undefined })],
          }),
        )
      ).status,
    ).toBe(202);
  });
});
