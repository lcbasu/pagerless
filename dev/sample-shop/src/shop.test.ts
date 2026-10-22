import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { seededRandom } from "@pagerless/dev-kit";
import { IngestBatch } from "@pagerless/schema";
import { describe, expect, it } from "vitest";
import { buildApp } from "./app.js";
import { loadEnvLocal } from "./env.js";
import { LiveWatcher } from "./live.js";
import { createReporter, fingerprintOf, LocalReporter, type Reporter } from "./pagerless.js";
import { BUGGY_FAILURE_RATE, charge } from "./payment.js";
import { runTraffic } from "./traffic.js";

describe("charge", () => {
  it("fails ~40% of card payments on a buggy build, with a Stripe-like error", () => {
    const rand = seededRandom(42);
    let failed = 0;
    const N = 20_000;
    for (let i = 0; i < N; i++) {
      const r = charge({ amount: 2400, buggy: true }, rand, () => "ch_1");
      if (!r.ok) {
        failed++;
        expect(r.status).toBe(502);
        expect(r.error.message).toBe("parameter_missing: payment_method_options");
      }
    }
    expect(Math.abs(failed / N - BUGGY_FAILURE_RATE)).toBeLessThan(0.015);
  });

  it("never fails on a good build", () => {
    const rand = seededRandom(1);
    for (let i = 0; i < 5000; i++) expect(charge({ amount: 1, buggy: false }, rand, () => "x").ok).toBe(true);
  });
});

function hostFetch(state: { buggy: boolean; label: string; down?: boolean }) {
  let calls = 0;
  const f = (async () => {
    calls++;
    if (state.down) throw new Error("ECONNREFUSED");
    return Response.json({
      projectId: "prj_mayasshop",
      id: `dpl_${state.label}`,
      label: state.label,
      buggy: state.buggy,
    });
  }) as unknown as typeof fetch;
  return { f, calls: () => calls };
}

function captureReporter() {
  const captured: Array<{ name: string; status: number; release: string }> = [];
  const r: Reporter = {
    mode: "local",
    captureError: (err, ctx) => captured.push({ name: err.name, status: ctx.status, release: ctx.release }),
    flush: async () => {},
    stop: async () => {},
  };
  return { r, captured };
}

function shop(host: { buggy: boolean; label: string; down?: boolean }, clock = { t: 0 }) {
  const { f } = hostFetch(host);
  const live = new LiveWatcher({ hostUrl: "http://h", projectId: null, fetch: f, now: () => clock.t, log: () => {} });
  const rep = captureReporter();
  let n = 0;
  const { router } = buildApp({
    live,
    reporter: rep.r,
    rand: seededRandom(7),
    orderId: () => String(++n),
    now: () => clock.t,
    log: () => {},
  });
  const post = (path: string, body: unknown) =>
    router.handle({
      method: "POST",
      path,
      query: new URLSearchParams(),
      headers: {},
      rawBody: JSON.stringify(body),
      url: `http://shop${path}`,
    });
  const get = (path: string) => {
    const u = new URL(path, "http://shop");
    return router.handle({
      method: "GET",
      path: u.pathname,
      query: u.searchParams,
      headers: {},
      rawBody: "",
      url: u.href,
    });
  };
  return { post, get, captured: rep.captured };
}

describe("POST /checkout", () => {
  it("v1: every checkout succeeds", async () => {
    const s = shop({ buggy: false, label: "v1" });
    for (let i = 0; i < 200; i++) expect((await s.post("/checkout", { productId: "candle" })).status).toBe(200);
    expect(s.captured).toHaveLength(0);
  });

  it("buggy v2: ~40% answer 502 and each failure is reported with the release", async () => {
    const s = shop({ buggy: true, label: "v2" });
    let failed = 0;
    for (let i = 0; i < 2000; i++) {
      const r = await s.post("/checkout", {});
      if (r.status === 502) {
        failed++;
        expect(r.body).toMatchObject({ error: { code: "parameter_missing", param: "payment_method_options" } });
      } else expect(r.status).toBe(200);
    }
    expect(failed / 2000).toBeGreaterThan(0.35);
    expect(failed / 2000).toBeLessThan(0.45);
    expect(s.captured).toHaveLength(failed);
    expect(s.captured[0]).toEqual({ name: "StripeInvalidRequestError", status: 502, release: "v2" });
    const stats = (await s.get("/stats?windowS=60")).body as { failed: number; byRelease: Record<string, unknown> };
    expect(stats.failed).toBe(failed);
    expect(stats.byRelease).toHaveProperty("v2");
  });

  it("rejects unknown products and answers 503 when the host has never been reachable", async () => {
    expect((await shop({ buggy: false, label: "v1" }).post("/checkout", { productId: "car" })).status).toBe(400);
    expect((await shop({ buggy: false, label: "v1", down: true }).post("/checkout", {})).status).toBe(503);
  });

  it("follows a rollback once the cache expires", async () => {
    const host = { buggy: true, label: "v2" };
    const clock = { t: 0 };
    const s = shop(host, clock);
    await s.post("/checkout", {});
    host.buggy = false;
    host.label = "v1";
    clock.t = 1500;
    for (let i = 0; i < 100; i++) expect((await s.post("/checkout", {})).status).toBe(200);
  });
});

describe("LiveWatcher", () => {
  it("caches for the TTL and keeps the last answer when the host blips", async () => {
    const host = { buggy: false, label: "v1", down: false };
    const h = hostFetch(host);
    const clock = { t: 0 };
    const w = new LiveWatcher({ hostUrl: "http://h", projectId: "p", fetch: h.f, now: () => clock.t, log: () => {} });
    await Promise.all([w.get(), w.get(), w.get()]);
    expect(h.calls()).toBe(1);
    host.down = true;
    clock.t = 5000;
    expect((await w.get()).label).toBe("v1");
  });
});

describe("pagerless wrapper", () => {
  const notFound = async (s: string) => {
    throw Object.assign(new Error(`Cannot find package '${s}'`), { code: "ERR_MODULE_NOT_FOUND" });
  };

  it("uses the SDK when pagerless/auto resolves", async () => {
    const seen: unknown[] = [];
    const importer = async (s: string) => {
      if (s === "pagerless/auto") return {};
      if (s === "pagerless") return { captureException: (e: Error) => seen.push(e.message) };
      return notFound(s);
    };
    const r = await createReporter({
      key: "k",
      endpoint: "http://i",
      service: "s",
      env: "e",
      fetch,
      now: () => 0,
      log: () => {},
      importer,
      repoRoot: "/nonexistent",
    });
    expect(r.mode).toBe("sdk");
    r.captureError(new Error("boom"), { route: "/", status: 500, release: "v2" });
    expect(seen).toEqual(["boom"]);
  });

  it("finds sdk/js in the repo by its package exports when the shop has no dependency on it yet", async () => {
    const root = mkdtempSync(join(tmpdir(), "pl-shop-"));
    mkdirSync(join(root, "sdk/js/src"), { recursive: true });
    writeFileSync(
      join(root, "sdk/js/package.json"),
      JSON.stringify({ name: "pagerless", exports: { "./auto": { types: "./x.d.ts", import: "./src/auto.ts" } } }),
    );
    const imported: string[] = [];
    const importer = async (s: string) => {
      if (s.startsWith("file:")) {
        imported.push(s);
        return {};
      }
      return notFound(s);
    };
    const r = await createReporter({
      key: "k",
      endpoint: "http://i",
      service: "s",
      env: "e",
      fetch,
      now: () => 0,
      log: () => {},
      importer,
      repoRoot: root,
    });
    expect(r.mode).toBe("sdk");
    expect(imported[0]).toMatch(/sdk\/js\/src\/auto\.ts$/);
  });

  it("picks the Node build of sdk/js (node.import), not the edge build listed under import", async () => {
    // sdk/js exports "./auto" as { workerd, …, node: { import }, import }; the edge build has no flush timer,
    // so the shop would capture errors and never send them.
    const root = mkdtempSync(join(tmpdir(), "pl-shop-"));
    mkdirSync(join(root, "sdk/js"), { recursive: true });
    writeFileSync(
      join(root, "sdk/js/package.json"),
      JSON.stringify({
        name: "pagerless",
        exports: {
          "./auto": {
            workerd: { default: "./dist/auto.js" },
            node: { import: { types: "./dist/auto-node.d.ts", default: "./dist/auto-node.js" } },
            import: { types: "./dist/auto.d.ts", default: "./dist/auto.js" },
          },
        },
      }),
    );
    const imported: string[] = [];
    const importer = async (s: string) => {
      if (s.startsWith("file:")) {
        imported.push(s);
        return {};
      }
      return notFound(s);
    };
    await createReporter({
      key: "k",
      endpoint: "http://i",
      service: "s",
      env: "e",
      fetch,
      now: () => 0,
      log: () => {},
      importer,
      repoRoot: root,
    });
    expect(imported[0]).toMatch(/sdk\/js\/dist\/auto-node\.js$/);
  });

  it("surfaces an SDK that crashes while loading instead of silently falling back", async () => {
    const importer = async () => {
      throw new TypeError("bug inside the SDK");
    };
    await expect(
      createReporter({
        key: "k",
        endpoint: "http://i",
        service: "s",
        env: "e",
        fetch,
        now: () => 0,
        log: () => {},
        importer,
        repoRoot: "/x",
      }),
    ).rejects.toThrow("bug inside the SDK");
  });

  it("without the SDK and without a key, reporting is off (and says so)", async () => {
    const logs: string[] = [];
    const r = await createReporter({
      key: null,
      endpoint: "http://i",
      service: "s",
      env: "e",
      fetch,
      now: () => 0,
      log: (m) => logs.push(m),
      importer: notFound,
      repoRoot: "/x",
    });
    expect(r.mode).toBe("off");
    expect(logs.join()).toMatch(/OFF/);
  });
});

describe("LocalReporter", () => {
  it("aggregates a window into one valid IngestEvent per fingerprint, sent with the bearer key", async () => {
    const sent: Array<{ url: string; auth: string; body: unknown }> = [];
    let fail = true;
    const f = (async (url: string, init: RequestInit) => {
      sent.push({
        url,
        auth: (init.headers as Record<string, string>).authorization ?? "",
        body: JSON.parse(String(init.body)),
      });
      if (fail) return new Response("", { status: 503 });
      return new Response("{}", { status: 202 });
    }) as unknown as typeof fetch;
    const logs: string[] = [];
    const r = new LocalReporter({
      key: "plk_test",
      endpoint: "http://localhost:8787/ingest/v1/events",
      service: "mayas-shop",
      env: "production",
      fetch: f,
      now: () => 1000,
      log: (m) => logs.push(m),
      windowMs: 0,
      heartbeatMs: 0,
    });
    const err = Object.assign(new Error("parameter_missing: payment_method_options"), {
      name: "StripeInvalidRequestError",
    });
    for (let i = 0; i < 1000; i++) r.captureError(err, { route: "POST /checkout", status: 502, release: "v2" });
    await r.flush();
    expect(logs.some((l) => l.startsWith("ERROR"))).toBe(true);
    fail = false;
    await r.flush();
    expect(sent).toHaveLength(2);
    const last = sent[1];
    expect(last?.auth).toBe("Bearer plk_test");
    const batch = IngestBatch.parse(last?.body);
    expect(batch.events).toHaveLength(1);
    expect(batch.events[0]).toMatchObject({
      type: "error",
      count: 1000,
      status: 502,
      release: "v2",
      service: "mayas-shop",
      fingerprint: fingerprintOf("StripeInvalidRequestError", "POST /checkout"),
    });
    await r.stop();
  });
});

describe("loadEnvLocal", () => {
  it("fills unset vars only", () => {
    const p = join(mkdtempSync(join(tmpdir(), "pl-env-")), ".env.local");
    writeFileSync(p, "PAGERLESS_KEY=plk_1\nFAKE_HOST_URL=http://x\n");
    const env: NodeJS.ProcessEnv = { FAKE_HOST_URL: "http://keep" };
    expect(loadEnvLocal(p, env)).toEqual(["PAGERLESS_KEY"]);
    expect(env.FAKE_HOST_URL).toBe("http://keep");
  });
});

describe("runTraffic", () => {
  it("fires an open-loop schedule at the requested rate and tallies outcomes", async () => {
    let t = 0;
    let n = 0;
    const f = (async () => new Response("{}", { status: ++n % 5 === 0 ? 502 : 200 })) as unknown as typeof fetch;
    const stats = await runTraffic({
      url: "http://shop",
      ratePerS: 10,
      durationS: 3,
      fetch: f,
      now: () => t,
      sleep: async (ms) => {
        t += ms;
      },
    });
    expect(stats.sent).toBe(30);
    expect(stats.failed).toBe(6);
    expect(stats.byStatus).toEqual({ 200: 24, 502: 6 });
  });
});
