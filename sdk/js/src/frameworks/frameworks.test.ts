import { afterEach, describe, expect, it, vi } from "vitest";

// The real framework packages are the app's own (optional peers): stand-ins with the same shape.
vi.mock("@nestjs/core", () => ({
  BaseExceptionFilter: class {
    applicationRef: unknown;
    constructor(applicationRef?: unknown) {
      this.applicationRef = applicationRef;
    }
    catch(exception: unknown, host: unknown): void {
      (globalThis as { __nestBase?: unknown[] }).__nestBase?.push([exception, host]);
    }
  },
}));

import { getClient, init, resetForTests } from "../global.js";
import { fakeIngest } from "../test-helpers.js";
import type { OutgoingEvent } from "../types.js";
import { default as astroIntegration, onRequest as astroOnRequest } from "./astro.js";
import { isServerError, pathOnly, report, statusOf } from "./core.js";
import { pagerlessErrorHandler } from "./express.js";
import { pagerlessFastify } from "./fastify.js";
import { pagerlessMiddleware } from "./hono.js";
import { pagerlessKoa } from "./koa.js";
import { PagerlessExceptionFilter, usePagerless } from "./nestjs.js";
import { onRequestError, register } from "./next.js";
import { nuxtAppPlugin, pagerlessNitro } from "./nuxt.js";
import { handleError as reactRouterHandleError } from "./react-router.js";
import { handleError as remixHandleError } from "./remix.js";
import { handleErrorWithPagerless, handleError as svelteHandleError } from "./sveltekit.js";
import { pagerlessTrpcOnError, trpcOnError } from "./trpc.js";

const KEY = "pl_test_abcdefgh1234";

function start(o: { timers?: boolean } = {}): ReturnType<typeof fakeIngest> {
  const ingest = fakeIngest();
  init({
    key: KEY,
    endpoint: "http://ingest.invalid/ingest/v1/events",
    service: "shop",
    timers: o.timers ?? false,
    heartbeat: false,
    deployMarker: false,
    fetch: ingest.fetch,
    envSource: {},
  });
  return ingest;
}

async function errors(ingest: ReturnType<typeof fakeIngest>): Promise<OutgoingEvent[]> {
  await getClient()?.flush();
  return ingest.events().filter((e) => e.type === "error");
}

afterEach(() => {
  resetForTests();
  vi.restoreAllMocks();
});

describe("core", () => {
  it("reads the status an error carries, from every framework's shape", () => {
    expect(statusOf({ statusCode: 404 })).toBe(404);
    expect(statusOf({ status: 503 })).toBe(503);
    expect(statusOf({ getStatus: () => 400 })).toBe(400);
    expect(statusOf(new Error("x"))).toBeUndefined();
    expect(statusOf({ status: "500" })).toBeUndefined();
    expect(isServerError(undefined)).toBe(true);
    expect(isServerError(499)).toBe(false);
    expect(pathOnly("/orders/42?token=abc#x")).toBe("/orders/42");
  });

  it("reports once per error object, sends at once without timers, and hands the send to waitUntil", async () => {
    const ingest = start();
    const waits: Promise<unknown>[] = [];
    const err = new Error("db down");
    report(err, { framework: "x", route: "GET /a", waitUntil: (p) => waits.push(p) });
    report(err, { framework: "y" });
    expect(waits).toHaveLength(1);
    await Promise.all(waits);
    expect(ingest.events().filter((e) => e.type === "error")).toHaveLength(1);
    expect(ingest.events()[0]?.tags).toMatchObject({ framework: "x", handled: "no" });
  });

  it("starts from Workers-style env bindings when nothing is running", async () => {
    const ingest = fakeIngest();
    vi.stubGlobal("fetch", ingest.fetch);
    report(new Error("boom"), { framework: "hono", env: { PAGERLESS_KEY: KEY, PAGERLESS_SERVICE: "edge" } });
    expect(getClient()?.config.service).toBe("edge");
    vi.unstubAllGlobals();
  });

  it("is a no-op without a key, and never throws on hostile input", () => {
    const hostile = new Proxy(
      {},
      {
        get() {
          throw new Error("trap");
        },
      },
    );
    expect(() => report(hostile, { framework: "x", env: hostile })).not.toThrow();
    expect(report(new Error("x"), { framework: "x" })).toBeUndefined();
  });
});

describe("Next.js", () => {
  it("onRequestError reports app-router render errors with the route pattern and router kind", async () => {
    const ingest = start();
    await onRequestError(
      Object.assign(new Error("Cannot read properties of undefined"), { digest: "123" }),
      { path: "/blog/hello?x=1", method: "GET", headers: {} },
      {
        routerKind: "App Router",
        routePath: "/blog/[slug]",
        routeType: "render",
        renderSource: "react-server-components",
      },
    );
    const [e] = await errors(ingest);
    expect(e?.route).toBe("GET /blog/[slug]");
    expect(e?.tags).toMatchObject({ framework: "next", router: "app", route_type: "render" });
  });

  it("pages router: falls back to the request path without its query", async () => {
    const ingest = start();
    await onRequestError(
      new Error("x"),
      { path: "/api/orders/42?k=v", method: "post" },
      { routerKind: "Pages Router" },
    );
    const [e] = await errors(ingest);
    expect(e?.route).toBe("POST /api/orders/:id");
    expect(e?.tags?.router).toBe("pages");
  });

  it("skips redirect() and notFound(), which Next throws on purpose", async () => {
    const ingest = start();
    await onRequestError(Object.assign(new Error("NEXT_REDIRECT"), { digest: "NEXT_REDIRECT;replace;/login;307;" }));
    await onRequestError(
      Object.assign(new Error("NEXT_HTTP_ERROR_FALLBACK;404"), { digest: "NEXT_HTTP_ERROR_FALLBACK;404" }),
    );
    expect(await errors(ingest)).toEqual([]);
  });

  it("register starts from PAGERLESS_KEY; edge runtime gets no timers", async () => {
    vi.stubEnv("PAGERLESS_KEY", KEY);
    vi.stubEnv("NEXT_RUNTIME", "edge");
    await register();
    expect(getClient()?.config.timers).toBe(false);
    vi.unstubAllEnvs();
  });
});

describe("Nuxt (Nitro)", () => {
  function nitro() {
    const hooks: Record<string, (...a: unknown[]) => unknown> = {};
    return { hooks: { hook: (n: string, fn: (...a: unknown[]) => unknown) => (hooks[n] = fn) }, fire: hooks };
  }

  it("reports 5xx from the error hook with the matched route, skips 4xx, keeps the send alive", async () => {
    const ingest = start();
    const app = nitro();
    pagerlessNitro(app);
    const waits: Promise<unknown>[] = [];
    const event = {
      method: "GET",
      path: "/api/orders/9?x=1",
      context: { matchedRoute: { path: "/api/orders/:id" } },
      waitUntil: (p: Promise<unknown>) => waits.push(p),
    };
    app.fire.error?.(Object.assign(new Error("not found"), { statusCode: 404 }), { event });
    app.fire.error?.(new Error("db timeout"), { event });
    expect(waits).toHaveLength(1);
    const errs = await errors(ingest);
    expect(errs.map((e) => [e.error?.message, e.route, e.tags?.framework])).toEqual([
      ["db timeout", "GET /api/orders/:id", "nuxt"],
    ]);
  });

  it("app plugin reports Vue errors", async () => {
    const ingest = start();
    const hooks: Record<string, (...a: unknown[]) => unknown> = {};
    nuxtAppPlugin({ hook: (n: string, fn: (...a: unknown[]) => unknown) => (hooks[n] = fn) });
    hooks["vue:error"]?.(new Error("render failed"), {}, "setup function");
    const [e] = await errors(ingest);
    expect(e?.tags).toMatchObject({ framework: "nuxt", vue_info: "setup function" });
  });
});

describe("SvelteKit", () => {
  it("handleError reports unexpected errors with the route id, not 404s", async () => {
    const ingest = start();
    const event = { request: { method: "GET" }, url: { pathname: "/shop/42" }, route: { id: "/shop/[id]" } };
    svelteHandleError({ error: new Error("Not found: /x"), event, status: 404, message: "Not Found" });
    expect(
      svelteHandleError({ error: new Error("load failed"), event, status: 500, message: "Internal Error" }),
    ).toBeUndefined();
    const errs = await errors(ingest);
    expect(errs.map((e) => [e.error?.message, e.route])).toEqual([["load failed", "GET /shop/[id]"]]);
  });

  it("wraps your handler: reports, then returns what yours returns; uses the Cloudflare platform", async () => {
    const ingest = start();
    const waits: Promise<unknown>[] = [];
    const h = handleErrorWithPagerless(() => ({ message: "Sorry", code: "E1" }));
    const out = h({
      error: new Error("x"),
      event: { platform: { context: { waitUntil: (p: Promise<unknown>) => waits.push(p) } } },
    });
    expect(out).toEqual({ message: "Sorry", code: "E1" });
    expect(waits).toHaveLength(1);
    expect(await errors(ingest)).toHaveLength(1);
  });
});

describe("Astro", () => {
  it("middleware reports what next() throws, re-throws it unchanged, passes responses through", async () => {
    const ingest = start();
    const ctx = { request: { method: "GET" }, url: { pathname: "/p/1" }, routePattern: "/p/[id]" };
    const res = { status: 200 };
    await expect(astroOnRequest(ctx, async () => res)).resolves.toBe(res);
    const err = new Error("frontmatter failed");
    await expect(astroOnRequest(ctx, async () => Promise.reject(err))).rejects.toBe(err);
    const [e] = await errors(ingest);
    expect([e?.route, e?.tags?.framework]).toEqual(["GET /p/[id]", "astro"]);
  });

  it("the integration adds the middleware first", () => {
    const add = vi.fn();
    astroIntegration().hooks["astro:config:setup"]?.({ addMiddleware: add });
    expect(add).toHaveBeenCalledWith({ entrypoint: "pagerless/astro", order: "pre" });
  });
});

describe("Remix / React Router", () => {
  const request = (signal = { aborted: false }) => ({ method: "POST", url: "https://shop.dev/orders/42?x=1", signal });

  it("reports loader/action errors with the path, tagged by framework", async () => {
    const ingest = start();
    remixHandleError(new Error("loader failed"), { request: request() });
    reactRouterHandleError(new TypeError("action failed"), { request: request() });
    const errs = await errors(ingest);
    expect(errs.map((e) => [e.route, e.tags?.framework])).toEqual([
      ["POST /orders/:id", "remix"],
      ["POST /orders/:id", "react-router"],
    ]);
  });

  it("skips aborted requests and thrown 4xx responses", async () => {
    const ingest = start();
    reactRouterHandleError(new Error("aborted"), { request: request({ aborted: true }) });
    reactRouterHandleError({ status: 404, statusText: "Not Found" }, { request: request() });
    expect(await errors(ingest)).toEqual([]);
  });
});

describe("NestJS", () => {
  const base: unknown[] = [];
  (globalThis as { __nestBase?: unknown[] }).__nestBase = base;
  const http = (req: unknown) => ({ getType: () => "http", switchToHttp: () => ({ getRequest: () => req }) });

  it("reports 5xx and unknown errors with the route pattern, then lets Nest answer as before", async () => {
    const ingest = start();
    base.length = 0;
    const f = new PagerlessExceptionFilter();
    const req = { method: "GET", url: "/orders/42", route: { path: "/orders/:id" } };
    const boom = new Error("db down");
    f.catch(boom, http(req) as never);
    f.catch(Object.assign(new Error("Not Found"), { getStatus: () => 404 }), http(req) as never);
    expect(base).toHaveLength(2);
    const errs = await errors(ingest);
    expect(errs.map((e) => [e.error?.message, e.route, e.tags?.framework])).toEqual([
      ["db down", "GET /orders/:id", "nestjs"],
    ]);
  });

  it("outside HTTP (GraphQL) reports and re-throws, as Nest does", async () => {
    const ingest = start();
    const err = new Error("resolver failed");
    expect(() => new PagerlessExceptionFilter().catch(err, { getType: () => "graphql" } as never)).toThrow(err);
    const [e] = await errors(ingest);
    expect(e?.tags?.context).toBe("graphql");
  });

  it("usePagerless registers the filter with the app's HTTP adapter", () => {
    const filters: unknown[] = [];
    const adapter = { name: "express" };
    usePagerless({ useGlobalFilters: (...f: unknown[]) => filters.push(...f), getHttpAdapter: () => adapter });
    expect(filters[0]).toBeInstanceOf(PagerlessExceptionFilter);
    expect((filters[0] as { applicationRef: unknown }).applicationRef).toBe(adapter);
  });
});

describe("Hono", () => {
  it("reads c.error after the handler, starts from c.env, and keeps the send alive with executionCtx", async () => {
    const ingest = fakeIngest();
    vi.stubGlobal("fetch", ingest.fetch);
    const waits: Promise<unknown>[] = [];
    const mw = pagerlessMiddleware();
    const c = {
      error: new Error("handler failed"),
      env: { PAGERLESS_KEY: KEY, PAGERLESS_ENDPOINT: "http://ingest.invalid/ingest/v1/events" },
      executionCtx: { waitUntil: (p: Promise<unknown>) => waits.push(p) },
      req: { method: "GET", path: "/users/7" },
    };
    await mw(c, async () => undefined);
    await Promise.all(waits);
    await getClient()?.flush(); // Node test runtime has timers; on Workers the waitUntil send is the one
    const e = ingest.events().find((x) => x.type === "error");
    expect([e?.route, e?.tags?.framework]).toEqual(["GET /users/:id", "hono"]);
    vi.unstubAllGlobals();
  });

  it("no error, or an executionCtx getter that throws (Node), is fine", async () => {
    const ingest = start();
    const mw = pagerlessMiddleware();
    await mw({ req: { method: "GET", path: "/" } }, async () => undefined);
    const c = {
      error: new Error("x"),
      req: { method: "GET", path: "/" },
      get executionCtx(): unknown {
        throw new Error("This context has no ExecutionContext");
      },
    };
    await mw(c, async () => undefined);
    expect(await errors(ingest)).toHaveLength(1);
  });
});

describe("Express / Fastify / Koa", () => {
  it("Express: a 4-argument error handler that reports and passes the error on unchanged", async () => {
    const ingest = start();
    const h = pagerlessErrorHandler();
    expect(h.length).toBe(4);
    const next = vi.fn();
    const err = new Error("route failed");
    h(err, { method: "GET", baseUrl: "/api", route: { path: "/orders/:id" }, originalUrl: "/api/orders/1" }, {}, next);
    h(Object.assign(new Error("bad"), { status: 400 }), { method: "GET", url: "/" }, {}, next);
    expect(next).toHaveBeenNthCalledWith(1, err);
    const errs = await errors(ingest);
    expect(errs.map((e) => e.route)).toEqual(["GET /api/orders/:id"]);
  });

  it("Fastify: an onError hook, route pattern from routeOptions, 4xx skipped", async () => {
    const ingest = start();
    let hook: ((req: unknown, reply: unknown, err: unknown) => Promise<void>) | undefined;
    const app = {
      addHook: (name: string, fn: typeof hook) => {
        if (name === "onError") hook = fn;
      },
    };
    expect(pagerlessFastify(app as never)).toBe(app);
    await hook?.({ method: "PUT", url: "/items/3", routeOptions: { url: "/items/:id" } }, {}, new Error("x"));
    await hook?.({ method: "PUT", url: "/items/3" }, {}, Object.assign(new Error("v"), { statusCode: 400 }));
    expect((await errors(ingest)).map((e) => e.route)).toEqual(["PUT /items/:id"]);
  });

  it("Koa: first middleware, reports and re-throws", async () => {
    const ingest = start();
    const err = new Error("koa route failed");
    await expect(
      pagerlessKoa()({ method: "GET", path: "/k/1", _matchedRoute: "/k/:id" }, async () => Promise.reject(err)),
    ).rejects.toBe(err);
    expect((await errors(ingest)).map((e) => e.route)).toEqual(["GET /k/:id"]);
  });
});

describe("tRPC", () => {
  it("reports INTERNAL_SERVER_ERROR with its cause; client errors are not reported", async () => {
    const ingest = start();
    const cause = new Error("stripe timeout");
    pagerlessTrpcOnError({
      error: Object.assign(new Error("wrapped"), { code: "INTERNAL_SERVER_ERROR", cause }),
      type: "mutation",
      path: "order.pay",
    });
    pagerlessTrpcOnError({
      error: Object.assign(new Error("nope"), { code: "UNAUTHORIZED" }),
      type: "query",
      path: "me",
    });
    const errs = await errors(ingest);
    expect(errs.map((e) => [e.error?.message, e.route, e.tags?.trpc_type])).toEqual([
      ["stripe timeout", "trpc order.pay", "mutation"],
    ]);
  });

  it("trpcOnError calls your handler too", () => {
    const mine = vi.fn();
    const opts = { error: { code: "BAD_REQUEST" }, path: "x" };
    trpcOnError(mine)(opts);
    expect(mine).toHaveBeenCalledWith(opts);
  });
});
