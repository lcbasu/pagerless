import { readFileSync } from "node:fs";
import { Ingest, type IngestEvent } from "@pagerless/schema";
import { afterEach, describe, expect, expectTypeOf, it, vi } from "vitest";
import { dependencyOf, describeError, STARTUP_WINDOW_MS } from "./client.js";
import { DEFAULT_EVENTS_URL, ingestUrl, LOCAL_EVENTS_URL, resolveConfig } from "./config.js";
import { capture, close, event, flush, getClient, init, resetForTests } from "./global.js";
import { stableId } from "./hash.js";
import { clock, fakeIngest, testClient } from "./test-helpers.js";
import type { OutgoingEvent } from "./types.js";
import { SDK_VERSION } from "./version.js";

function boom(): Error {
  return new TypeError("Cannot read properties of undefined (reading 'id')");
}

describe("contract", () => {
  it("OutgoingEvent is the same shape as IngestEvent (output side)", () => {
    expectTypeOf<OutgoingEvent>().toEqualTypeOf<IngestEvent>();
  });

  it("ingest constants equal the schema's Ingest", () => {
    expect(DEFAULT_EVENTS_URL).toBe(`${Ingest.baseUrl}${Ingest.eventsPath}`);
    expect(LOCAL_EVENTS_URL).toBe(Ingest.localEventsUrl);
  });

  it("SDK_VERSION equals package.json version", () => {
    const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as { version: string };
    expect(SDK_VERSION).toBe(pkg.version);
  });

  it("PAGERLESS_ENDPOINT is the full events URL; a bare origin gets the path", () => {
    expect(ingestUrl("http://localhost:8787/ingest/v1/events")).toBe("http://localhost:8787/ingest/v1/events");
    expect(ingestUrl("https://in.example.dev")).toBe("https://in.example.dev/v1/events");
    expect(ingestUrl("not a url")).toBe(DEFAULT_EVENTS_URL);
  });

  it("reads config from env, release from host variables", () => {
    const cfg = resolveConfig({
      envSource: { PAGERLESS_KEY: "pl_test_x1234567", VERCEL_GIT_COMMIT_SHA: "abc123", PAGERLESS_SERVICE: "shop" },
    });
    expect(cfg).toMatchObject({ key: "pl_test_x1234567", release: "abc123", service: "shop", url: DEFAULT_EVENTS_URL });
    expect(resolveConfig({ envSource: {}, key: undefined })?.key ?? null).toBe(process.env.PAGERLESS_KEY ?? null);
    expect(resolveConfig({ key: "k", enabled: false })).toBeNull();
  });
});

describe("Client", () => {
  it("start sends a heartbeat and a deploy marker whose id replicas share", async () => {
    const { client, ingest } = testClient();
    client.start();
    await client.flush();
    const [hb, dep] = ingest.events();
    expect(hb).toMatchObject({ type: "heartbeat", count: 1, service: "shop", env: "production" });
    expect(dep).toMatchObject({ type: "deploy", title: "Deployed 2026.10.22-1", release: "2026.10.22-1" });
    expect(dep?.id).toBe(stableId("dep_", "shop", "production", "2026.10.22-1"));
    expect(ingest.sent[0]?.url).toBe("http://localhost:8787/ingest/v1/events");
    expect(ingest.sent[0]?.headers.authorization).toBe("Bearer pl_test_abcdefgh1234");
  });

  it("sends a new error once with its stack, then one count per window", async () => {
    const { client, ingest, clock: c } = testClient();
    for (let i = 0; i < 25; i++) client.capture(boom(), { route: "POST /api/pay/123" });
    await client.flush();
    let evs = ingest.events();
    expect(evs).toHaveLength(1);
    expect(evs[0]).toMatchObject({ type: "error", count: 1, route: "POST /api/pay/:id", tags: { rate: "new" } });
    expect(evs[0]?.error?.stack).toContain("boom");
    c.advance(10_000);
    client.tick();
    await client.flush();
    evs = ingest.events();
    expect(evs).toHaveLength(2);
    expect(evs[1]).toMatchObject({ type: "error", count: 24, window_s: 10, fingerprint: evs[0]?.fingerprint });
    expect(evs[1]?.error?.stack).toBeUndefined();
    expect(evs[1]?.tags?.rate).toBe("rising");
  });

  it("tags errors in the first 30 s after start with phase=startup, grouped apart from later ones", async () => {
    const { client, ingest, clock: c } = testClient();
    client.capture(boom());
    client.capture(boom());
    client.capture(new Error("ready"), { tags: { phase: "migrate" } });
    c.advance(STARTUP_WINDOW_MS);
    client.capture(boom());
    client.tick(true);
    await client.flush();
    const errs = ingest.events().filter((e) => e.type === "error");
    expect(errs.map((e) => [e.tags?.phase, e.count, e.window_s ?? null])).toEqual([
      ["startup", 1, null],
      ["migrate", 1, null],
      [undefined, 1, null],
      ["startup", 1, 30],
    ]);
    // Same pattern either way: only the phase differs.
    expect(new Set(errs.filter((e) => e.error?.type === "TypeError").map((e) => e.fingerprint)).size).toBe(1);
  });

  it("scrubs messages, stacks, routes and tags before anything is queued", async () => {
    const { client, ingest } = testClient();
    const err = new Error("charge failed for maya@example.com with card 4242 4242 4242 4242");
    client.capture(err, { route: "/pay?token=abc123", tags: { password: "hunter2", user: "maya@example.com" } });
    await client.flush();
    const body = JSON.stringify(ingest.sent);
    expect(body).not.toContain("maya@example.com");
    expect(body).not.toContain("4242 4242");
    expect(body).not.toContain("hunter2");
    expect(body).not.toContain("abc123");
    expect(ingest.events()[0]?.error?.message).toBe("charge failed for [email] with card [card]");
  });

  it("custom events carry title and severity and group by title", async () => {
    const { client, ingest, clock: c } = testClient();
    client.event({ title: "Refunds paused", severity: "wake", tags: { by: "ops" } });
    client.event({ title: "Refunds paused", severity: "wake" });
    // Invalid severity is sent as tell (never quieter).
    client.event({ title: "Odd", severity: "loud" as never });
    c.advance(10_000);
    client.tick();
    await client.flush();
    const evs = ingest.events();
    expect(evs[0]).toMatchObject({ type: "custom", title: "Refunds paused", severity: "wake", count: 1 });
    expect(evs[1]).toMatchObject({ type: "custom", severity: "tell", title: "Odd" });
    expect(evs[2]).toMatchObject({ type: "custom", title: "Refunds paused", count: 1, window_s: 10 });
  });

  it("HTTP requests become one metric per route+status per window (Go SDK shape)", async () => {
    const { client, ingest, clock: c } = testClient();
    client.recordHttp({ method: "post", path: "/checkout", status: 502, durationMs: 80 });
    client.recordHttp({ method: "POST", path: "/checkout", status: 502, durationMs: 120 });
    client.recordHttp({ method: "GET", path: "/orders/42", status: 200, durationMs: 5 });
    await client.flush();
    expect(ingest.events()).toHaveLength(0);
    c.advance(10_000);
    client.tick();
    await client.flush();
    expect(ingest.events()).toEqual([
      expect.objectContaining({
        type: "metric",
        route: "POST /checkout",
        status: 502,
        count: 2,
        window_s: 10,
        metric: { name: "http.server.duration", value: 100, unit: "ms" },
        tags: expect.objectContaining({ max_ms: "120" }),
      }),
      expect.objectContaining({ route: "GET /orders/:id", status: 200, count: 1 }),
    ]);
  });

  it("reports failing outbound calls, never our own ingest host or healthy calls", async () => {
    const { client, ingest } = testClient();
    client.recordOutbound({ method: "POST", host: "api.stripe.com", status: 502 });
    client.recordOutbound({ method: "POST", host: "api.openai.com", code: "ECONNRESET", message: "socket hang up" });
    client.recordOutbound({ method: "GET", host: "api.stripe.com", status: 404 });
    client.recordOutbound({ method: "POST", host: "localhost:8787", status: 503 });
    await client.flush();
    const evs = ingest.events();
    expect(evs).toHaveLength(2);
    expect(evs[0]).toMatchObject({ status: 502, tags: { dependency: "stripe", peer: "api.stripe.com" } });
    expect(evs[1]?.error).toMatchObject({
      type: "ECONNRESET",
      message: "POST api.openai.com failed (ECONNRESET): socket hang up",
    });
    expect(dependencyOf("API.Anthropic.com:443")).toBe("anthropic");
  });

  it("heartbeats every 60 s; a full queue drops the oldest and the next heartbeat reports the count", async () => {
    let status = 503;
    const ingest = fakeIngest(() => status);
    const { client, clock: c } = testClient({ maxQueue: 2 }, ingest);
    for (let i = 0; i < 5; i++) client.capture(new Error(`e${i}`), { fingerprint: `fp${i}` });
    expect(client.stats.dropped).toBe(3);
    c.advance(60_000);
    client.tick();
    status = 202;
    await client.flush(1000, true);
    const evs = ingest.events();
    expect(evs.map((e) => e.type)).toEqual(["error", "heartbeat"]);
    expect(evs[0]?.fingerprint).toBe("fp4"); // newest error kept
    expect(evs[1]?.tags?.dropped).toBe("3");
    expect(client.stats.dropped).toBe(1); // fp3 made room for the heartbeat; reported next time
  });

  it("heartbeat: false never sends a heartbeat, at start or later", async () => {
    const { client, ingest, clock: c } = testClient({ heartbeat: false });
    client.start();
    c.advance(120_000);
    client.tick();
    await client.flush();
    expect(ingest.events().filter((e) => e.type === "heartbeat")).toEqual([]);
  });

  it("truncates to schema limits so the batch always validates", async () => {
    const { client, ingest } = testClient();
    const e = new Error("m".repeat(5000));
    e.name = "N".repeat(500);
    e.stack = "s".repeat(40_000);
    const tags: Record<string, string> = {};
    for (let i = 0; i < 100; i++) tags[`k${i}${"x".repeat(100)}`] = "v".repeat(1000);
    client.capture(e, { route: `/${"r".repeat(1000)}`, tags, status: 9999 });
    client.event({ title: "t".repeat(1000) });
    await client.flush(); // fakeIngest validates with IngestBatch.parse
    expect(ingest.events()).toHaveLength(2);
  });
});

describe("never throws into the app", () => {
  it("survives hostile thrown values", async () => {
    const { client, ingest } = testClient();
    const hostile = new Proxy(
      {},
      {
        get() {
          throw new Error("trap");
        },
      },
    );
    const getterBomb = Object.defineProperty(new Error("x"), "stack", {
      get() {
        throw new Error("no stack for you");
      },
    });
    const circular: Record<string, unknown> = {};
    circular.self = circular;
    for (const v of [hostile, getterBomb, circular, null, undefined, 42, Symbol("s"), () => 1, BigInt(1)]) {
      expect(() => client.capture(v)).not.toThrow();
    }
    expect(() => client.event(null as never)).not.toThrow();
    expect(() => client.recordHttp(null as never)).not.toThrow();
    expect(() => client.recordOutbound({} as never)).not.toThrow();
    await expect(client.flush()).resolves.toBeTypeOf("boolean");
    expect(ingest.events().length).toBeGreaterThan(0);
  });

  it("a throwing beforeSend sends the event unchanged; null drops it", async () => {
    const throwing = testClient({
      beforeSend: () => {
        throw new Error("user bug");
      },
    });
    throwing.client.capture(boom());
    await throwing.client.flush();
    expect(throwing.ingest.events()).toHaveLength(1);
    const dropping = testClient({ beforeSend: () => null });
    dropping.client.capture(boom());
    await dropping.client.flush();
    expect(dropping.ingest.events()).toHaveLength(0);
  });

  it("a fetch that throws synchronously or rejects only returns false", async () => {
    const { client } = testClient({
      fetch: (() => {
        throw new Error("sync");
      }) as unknown as typeof fetch,
    });
    client.capture(boom());
    await expect(client.flush()).resolves.toBe(false);
    await expect(client.close(50)).resolves.toBe(false);
  });

  it("describeError reads Error subclasses, causes and plain values", () => {
    class PaymentError extends Error {}
    const e = new PaymentError("declined", { cause: new RangeError("amount") });
    const d = describeError(e);
    expect(d.type).toBe("PaymentError");
    expect(d.stack).toContain("Caused by: RangeError: amount");
    expect(describeError("plain")).toEqual({ type: "NonError", message: "plain" });
    expect(describeError({ code: 1 })).toEqual({ type: "NonError", message: '{"code":1}' });
  });
});

describe("global API", () => {
  afterEach(() => {
    resetForTests();
  });

  it("stays off without a key and never throws", async () => {
    vi.stubEnv("PAGERLESS_KEY", "");
    expect(init({ envSource: {} })).toBeUndefined();
    expect(capture(new Error("x"))).toBeUndefined();
    expect(event({ title: "x" })).toBeUndefined();
    await expect(flush()).resolves.toBe(true);
    await expect(close()).resolves.toBe(true);
    vi.unstubAllEnvs();
  });

  it("init → capture → flush through the singleton", async () => {
    const ingest = fakeIngest();
    const c = clock();
    const client = init({
      key: "pl_test_abcdefgh1234",
      endpoint: Ingest.localEventsUrl,
      service: "shop",
      timers: false,
      fetch: ingest.fetch,
      now: c.now,
      envSource: {},
      // envSource falls back to process.env, where CI sets GITHUB_SHA (a release) and so a deploy
      // marker; this test is about the singleton, so the marker stays off.
      deployMarker: false,
    });
    expect(getClient()).toBe(client);
    expect(capture(boom(), { route: "/x" })).toMatch(/^[0-9a-f]{32}$/);
    expect(event({ title: "Signup spike", severity: "log" })).toMatch(/^[0-9a-f]{32}$/);
    await expect(flush()).resolves.toBe(true);
    expect(ingest.events().map((e) => e.type)).toEqual(["heartbeat", "error", "custom"]);
    await close();
  });
});
