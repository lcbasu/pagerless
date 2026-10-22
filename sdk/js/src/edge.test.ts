import { afterEach, describe, expect, it, vi } from "vitest";
import { instrumentGlobalFetch, withPagerless } from "./edge.js";
import { getClient, ORIGINAL_FETCH, resetForTests } from "./global.js";
import { fakeIngest } from "./test-helpers.js";

function ctx(): { waitUntil: ReturnType<typeof vi.fn>; promises: Promise<unknown>[] } {
  const promises: Promise<unknown>[] = [];
  return {
    promises,
    waitUntil: vi.fn((p: Promise<unknown>) => {
      promises.push(p);
    }),
  };
}

const env = { PAGERLESS_KEY: "pl_test_abcdefgh1234", PAGERLESS_ENDPOINT: "http://localhost:8787/ingest/v1/events" };

afterEach(() => {
  resetForTests();
});

describe("withPagerless (Workers module)", () => {
  it("starts from the handler's env, passes results through and flushes via waitUntil", async () => {
    const ingest = fakeIngest();
    const worker = withPagerless(
      {
        async fetch(req: Request, _env: unknown, _ctx: unknown) {
          return new Response(new URL(req.url).pathname, { status: 201 });
        },
      },
      { fetch: ingest.fetch, service: "edge-shop" },
    );
    const c = ctx();
    const res = await worker.fetch(new Request("https://shop.dev/orders/42"), env, c);
    expect(res.status).toBe(201);
    expect(await res.text()).toBe("/orders/42");
    expect(c.waitUntil).toHaveBeenCalledTimes(1);
    await Promise.all(c.promises);
    expect(ingest.sent[0]?.url).toBe(env.PAGERLESS_ENDPOINT);
    expect(ingest.events()[0]).toMatchObject({ type: "heartbeat", service: "edge-shop" });
    expect(getClient()?.config.timers).toBe(false);
  });

  it("captures a thrown error, rethrows the very same error, and still flushes", async () => {
    const ingest = fakeIngest();
    const failure = new Error("payments down for maya@example.com");
    const worker = withPagerless(
      {
        async fetch(_req: Request, _env: unknown, _ctx: unknown): Promise<Response> {
          throw failure;
        },
      },
      { fetch: ingest.fetch },
    );
    const c = ctx();
    await expect(worker.fetch(new Request("https://shop.dev/api/pay"), env, c)).rejects.toBe(failure);
    await Promise.all(c.promises);
    const err = ingest.events().find((e) => e.type === "error");
    expect(err).toMatchObject({ route: "GET /api/pay", status: 500 });
    expect(err?.error?.message).toBe("payments down for [email]");
  });

  it("wraps scheduled and keeps non-function members and `this`", async () => {
    const ingest = fakeIngest();
    const worker = withPagerless(
      {
        name: "cron",
        async scheduled(_event: unknown, _env: unknown, _ctx: unknown): Promise<void> {
          throw new Error(`job ${this.name} failed`);
        },
      },
      { fetch: ingest.fetch },
    );
    expect(worker.name).toBe("cron");
    const c = ctx();
    await expect(worker.scheduled({}, env, c)).rejects.toThrow("job cron failed");
    await Promise.all(c.promises);
    expect(ingest.events().find((e) => e.type === "error")?.route).toBe("(scheduled)");
  });

  it("leaves classes (WorkerEntrypoint, Durable Objects) untouched", () => {
    class Entry {}
    expect(withPagerless(Entry)).toBe(Entry);
  });

  it("is a no-op pass-through without a key", async () => {
    const worker = withPagerless(
      { fetch: async (_r: Request, _e: unknown, _c: unknown) => new Response("ok") },
      { envSource: {} },
    );
    const res = await worker.fetch(new Request("https://x.dev/"), {}, ctx());
    expect(await res.text()).toBe("ok");
    expect(getClient()).toBeUndefined();
  });
});

describe("withPagerless (function handler, Vercel Edge)", () => {
  it("records status and latency per route and uses the context's waitUntil", async () => {
    const ingest = fakeIngest();
    let t = 0;
    const handler = withPagerless(async (_req: Request, _context: unknown) => new Response("x", { status: 503 }), {
      key: env.PAGERLESS_KEY,
      endpoint: env.PAGERLESS_ENDPOINT,
      fetch: ingest.fetch,
      now: () => t,
      windowMs: 1000,
    });
    const c = ctx();
    expect((await handler(new Request("https://shop.dev/checkout", { method: "POST" }), c)).status).toBe(503);
    t = 2000;
    await handler(new Request("https://shop.dev/checkout", { method: "POST" }), c);
    await Promise.all(c.promises);
    const metric = ingest.events().find((e) => e.type === "metric");
    // Both requests land in the window the second request closes.
    expect(metric).toMatchObject({ route: "POST /checkout", status: 503, count: 2, window_s: 2 });
  });
});

describe("withPagerless (Cloudflare Pages Functions)", () => {
  it("reads the key from context.env, routes by context.request, rethrows and flushes via context.waitUntil", async () => {
    const ingest = fakeIngest();
    const boom = new Error("pages middleware failed");
    const onRequest = withPagerless(
      async (_context: { request: Request; env: unknown }) => {
        throw boom;
      },
      { fetch: ingest.fetch, service: "pages-shop" },
    );
    const c = ctx();
    const context = { request: new Request("https://shop.dev/api/orders/42", { method: "POST" }), env, ...c };
    await expect(onRequest(context)).rejects.toBe(boom);
    expect(c.waitUntil).toHaveBeenCalledTimes(1);
    await Promise.all(c.promises);
    expect(ingest.sent[0]?.url).toBe(env.PAGERLESS_ENDPOINT);
    const err = ingest.events().find((e) => e.type === "error");
    expect(err).toMatchObject({ service: "pages-shop", route: "POST /api/orders/:id", status: 500 });
  });
});

describe("instrumentGlobalFetch", () => {
  it("reports failing outbound calls, rethrows, and keeps the original for our own sends", async () => {
    const ingest = fakeIngest();
    const original = vi.fn(async (input: RequestInfo | URL) => {
      if (String(input).includes("down")) throw new TypeError("fetch failed");
      return new Response(null, { status: String(input).includes("stripe") ? 502 : 200 });
    });
    vi.stubGlobal("fetch", original);
    try {
      instrumentGlobalFetch();
      instrumentGlobalFetch(); // idempotent
      const wrapped = globalThis.fetch as unknown as Record<symbol, unknown>;
      expect(wrapped[ORIGINAL_FETCH]).toBe(original);
      const worker = withPagerless(
        { fetch: async (_r: Request, _e: unknown, _c: unknown) => new Response("ok") },
        { fetch: ingest.fetch },
      );
      await worker.fetch(new Request("https://shop.dev/"), env, ctx());
      expect((await fetch("https://api.stripe.com/v1/charges", { method: "POST" })).status).toBe(502);
      await expect(fetch("https://down.example.com/")).rejects.toThrow("fetch failed");
      expect((await fetch("https://ok.example.com/")).status).toBe(200);
      await getClient()?.flush();
      const errors = ingest.events().filter((e) => e.type === "error");
      expect(errors.map((e) => e.tags?.peer)).toEqual(["api.stripe.com", "down.example.com"]);
      expect(errors[0]?.tags?.dependency).toBe("stripe");
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
