import { describe, expect, it, vi } from "vitest";
import { clock } from "./test-helpers.js";
import { backoffMs, Transport } from "./transport.js";
import type { OutgoingEvent } from "./types.js";

const ev = (i: number): OutgoingEvent => ({
  v: 1,
  id: `evt_${String(i).padStart(8, "0")}`,
  type: "heartbeat",
  ts: 1,
  service: "shop",
  env: "production",
  count: 1,
});

function make(fetchImpl: typeof fetch, maxQueue = 10) {
  const c = clock(0);
  const warn = vi.fn();
  const t = new Transport({
    url: "http://localhost:8787/ingest/v1/events",
    key: "pl_test_key12345",
    fetch: fetchImpl,
    now: c.now,
    random: () => 1,
    maxQueue,
    timeoutMs: 1000,
    warn,
  });
  return { t, c, warn };
}

const respond = (status: number, headers?: Record<string, string>) =>
  vi.fn(async () => new Response(null, { status, ...(headers ? { headers } : {}) })) as unknown as typeof fetch &
    ReturnType<typeof vi.fn>;

describe("Transport", () => {
  it("posts batches with the bearer key and empties the queue", async () => {
    const f = respond(202);
    const { t } = make(f);
    t.enqueue(ev(1));
    t.enqueue(ev(2));
    expect(await t.flush()).toBe(true);
    expect(t.queued).toBe(0);
    const [url, init] = f.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("http://localhost:8787/ingest/v1/events");
    expect((init.headers as Record<string, string>).authorization).toBe("Bearer pl_test_key12345");
    expect(JSON.parse(String(init.body)).events).toHaveLength(2);
  });

  it("backs off when the endpoint is down, keeps events, and retries after the delay", async () => {
    let status = 503;
    const f = vi.fn(async () => new Response(null, { status })) as unknown as typeof fetch & ReturnType<typeof vi.fn>;
    const { t, c } = make(f);
    t.enqueue(ev(1));
    expect(await t.flush()).toBe(false);
    expect(t.state).toBe("backoff");
    expect(t.queued).toBe(1);
    // Within backoff: no network call at all.
    expect(await t.flush()).toBe(false);
    expect(f).toHaveBeenCalledTimes(1);
    c.advance(backoffMs(1, () => 1));
    status = 202;
    expect(await t.flush()).toBe(true);
    expect(t.queued).toBe(0);
    expect(f).toHaveBeenCalledTimes(2);
  });

  it("network errors back off exponentially (capped) and never throw", async () => {
    const f = vi.fn(() => {
      throw new TypeError("fetch failed");
    }) as unknown as typeof fetch;
    const { t, c } = make(f);
    t.enqueue(ev(1));
    for (let i = 0; i < 30; i++) {
      await expect(t.flush()).resolves.toBe(false);
      c.advance(10 * 60_000);
    }
    expect(backoffMs(1, () => 1)).toBe(1000);
    expect(backoffMs(4, () => 1)).toBe(8000);
    expect(backoffMs(50, () => 1)).toBe(300_000);
    expect(backoffMs(3, () => 0)).toBe(500);
  });

  it("drops with a counter when the queue is full", () => {
    const { t } = make(respond(503), 3);
    for (let i = 0; i < 10; i++) t.enqueue(ev(i));
    expect(t.queued).toBe(3);
    expect(t.dropped).toBe(7);
    expect(t.takeDropped()).toBe(7);
    expect(t.dropped).toBe(0);
  });

  it("honours Retry-After on 429", async () => {
    const { t, c } = make(respond(429, { "retry-after": "30" }));
    t.enqueue(ev(1));
    await t.flush();
    c.advance(29_000);
    expect(t.state).toBe("backoff");
    c.advance(1_000);
    expect(t.state).toBe("ok");
  });

  it("turns itself off on 401 and says so once", async () => {
    const f = respond(401);
    const { t, warn } = make(f);
    t.enqueue(ev(1));
    t.enqueue(ev(2));
    expect(await t.flush()).toBe(false);
    expect(t.state).toBe("disabled");
    expect(t.dropped).toBe(2);
    t.enqueue(ev(3));
    expect(await t.flush()).toBe(false);
    expect(f).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it("drops a batch the server rejects (400) and keeps going", async () => {
    const { t } = make(respond(400));
    t.enqueue(ev(1));
    expect(await t.flush()).toBe(true);
    expect(t.queued).toBe(0);
    expect(t.dropped).toBe(1);
  });

  it("splits large queues into batches of at most 500", async () => {
    const f = respond(202);
    const { t } = make(f, 2000);
    for (let i = 0; i < 1200; i++) t.enqueue(ev(i));
    expect(await t.flush()).toBe(true);
    const sizes = f.mock.calls.map((c) => JSON.parse(String((c[1] as RequestInit).body)).events.length);
    expect(sizes).toEqual([500, 500, 200]);
  });

  it("flush resolves false on timeout instead of hanging", async () => {
    const f = vi.fn(() => new Promise<Response>(() => undefined)) as unknown as typeof fetch;
    const { t } = make(f);
    t.enqueue(ev(1));
    expect(await t.flush(20)).toBe(false);
  });
});

describe("Transport in the browser", () => {
  it("uses keepalive, drops the x-pagerless-sdk header (not in the ingest CORS allow-list) and keeps batches under 64 KB", async () => {
    const calls: RequestInit[] = [];
    const t = new Transport({
      url: "https://events.pagerless.dev/v1/events",
      key: "pl_test_key12345",
      fetch: (async (_u: RequestInfo | URL, init?: RequestInit) => {
        calls.push(init ?? {});
        return new Response(null, { status: 202 });
      }) as typeof fetch,
      now: () => 0,
      random: () => 1,
      maxQueue: 1000,
      timeoutMs: 1000,
      warn: () => undefined,
      browser: true,
    });
    const big = "x".repeat(2000);
    for (let i = 0; i < 100; i++) t.enqueue({ ...ev(i), tags: { pad: big } });
    expect(await t.flush()).toBe(true);
    expect(calls.length).toBeGreaterThan(1);
    for (const c of calls) {
      expect(c.keepalive).toBe(true);
      expect(String(c.body).length).toBeLessThanOrEqual(60 * 1024);
      expect(Object.keys(c.headers as Record<string, string>)).not.toContain("x-pagerless-sdk");
    }
  });

  it("server runtimes keep the sdk header and no keepalive", async () => {
    let init: RequestInit = {};
    const { t } = make((async (_u: RequestInfo | URL, i?: RequestInit) => {
      init = i ?? {};
      return new Response(null, { status: 202 });
    }) as typeof fetch);
    t.enqueue(ev(1));
    await t.flush();
    expect((init.headers as Record<string, string>)["x-pagerless-sdk"]).toMatch(/^pagerless-js\//);
    expect(init.keepalive).toBeUndefined();
  });

  it("sendAllNow: what fails to leave goes back in the queue (the page was only hidden)", async () => {
    const f = respond(503);
    const { t } = make(f);
    t.enqueue(ev(1));
    t.enqueue(ev(2));
    t.sendAllNow();
    expect(t.queued).toBe(0);
    await new Promise((r) => setTimeout(r, 0));
    expect(f).toHaveBeenCalledTimes(1);
    expect(t.queued).toBe(2);
  });
});

describe("unref", () => {
  it("unrefs Deno's numeric timers through Deno.unrefTimer, Node's through .unref()", async () => {
    const { unref } = await import("./transport.js");
    const unrefTimer = vi.fn();
    vi.stubGlobal("Deno", { unrefTimer });
    unref(42);
    expect(unrefTimer).toHaveBeenCalledWith(42);
    vi.unstubAllGlobals();
    const t = { unref: vi.fn() };
    unref(t);
    expect(t.unref).toHaveBeenCalled();
  });
});
