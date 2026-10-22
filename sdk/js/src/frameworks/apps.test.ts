import { EventEmitter } from "node:events";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("react", () => ({
  Component: class {
    props: unknown;
    state: unknown;
    constructor(props: unknown) {
      this.props = props;
    }
    setState(s: object): void {
      this.state = { ...(this.state as object), ...s };
    }
  },
}));

import { getClient, init as initGlobal, resetForTests } from "../global.js";
import { installDenoHooks, wrapBunServe, wrapDenoServe } from "../runtimes.js";
import { fakeIngest } from "../test-helpers.js";
import { init as initElectron, watchApp } from "./electron.js";
import { init as initRenderer } from "./electron-renderer.js";
import { componentOf, PagerlessErrorBoundary, reactErrorHandler } from "./react.js";
import { init as initRN, installReactNative } from "./react-native.js";

const KEY = "pl_test_abcdefgh1234";
const ENDPOINT = "http://ingest.invalid/ingest/v1/events";
const tick = () => new Promise((r) => setTimeout(r, 10));

afterEach(() => {
  resetForTests();
  vi.restoreAllMocks();
  for (const k of ["pagerless.reactNativeInstalled", "pagerless.nodeInstalled"])
    delete (globalThis as Record<symbol, unknown>)[Symbol.for(k)];
});

describe("Electron", () => {
  it("main: release from the app version, no heartbeat or deploy marker, crashed renderers reported", async () => {
    const ingest = fakeIngest();
    const app = Object.assign(new EventEmitter(), { getVersion: () => "3.4.1" });
    // installNode is process-wide; keep it off the test runner's own process.
    (globalThis as Record<symbol, unknown>)[Symbol.for("pagerless.nodeInstalled")] = true;
    const c = initElectron({ key: KEY, endpoint: ENDPOINT, fetch: ingest.fetch, timers: false, envSource: {}, app });
    expect(c?.config.release).toBe("3.4.1");
    app.emit("render-process-gone", {}, {}, { reason: "crashed", exitCode: 139 });
    app.emit("render-process-gone", {}, {}, { reason: "clean-exit", exitCode: 0 });
    app.emit("child-process-gone", {}, { type: "GPU", reason: "oom" });
    await getClient()?.flush();
    const evs = ingest.events();
    expect(evs.some((e) => e.type === "heartbeat" || e.type === "deploy")).toBe(false);
    expect(evs.filter((e) => e.type === "custom").map((e) => [e.title, e.tags?.process, e.release])).toEqual([
      ["Renderer process crashed", "renderer_process", "3.4.1"],
      ["GPU process stopped (oom)", "gpu_process", "3.4.1"],
    ]);
  });

  it("before-quit sends what is queued", async () => {
    const ingest = fakeIngest();
    initGlobal({
      key: KEY,
      endpoint: ENDPOINT,
      fetch: ingest.fetch,
      timers: false,
      envSource: {},
      heartbeat: false,
      deployMarker: false,
    });
    const app = new EventEmitter();
    watchApp(app);
    getClient()?.capture(new Error("main failed"));
    app.emit("before-quit");
    await tick();
    expect(ingest.events().filter((e) => e.type === "error")).toHaveLength(1);
  });

  it("renderer: the browser SDK tagged process=renderer", () => {
    const c = initRenderer({
      key: KEY,
      endpoint: ENDPOINT,
      fetch: fakeIngest().fetch,
      instrument: false,
      envSource: {},
    });
    expect(c?.config.tags.process).toBe("renderer");
  });
});

describe("React Native / Expo", () => {
  function errorUtils() {
    let handler: ((e: unknown, fatal?: boolean) => void) | undefined;
    const previous = vi.fn();
    return {
      previous,
      eu: { getGlobalHandler: () => previous, setGlobalHandler: (h: typeof handler) => (handler = h) },
      fire: (e: unknown, fatal?: boolean) => handler?.(e, fatal),
    };
  }

  it("reports JS errors and still calls React Native's own handler", async () => {
    const ingest = fakeIngest();
    const u = errorUtils();
    initRN({ key: KEY, endpoint: ENDPOINT, fetch: ingest.fetch, envSource: {}, timers: false, errorUtils: u.eu });
    const err = new Error("undefined is not a function");
    u.fire(err, false);
    expect(u.previous).toHaveBeenCalledWith(err, false);
    await getClient()?.flush();
    expect(ingest.events().filter((e) => e.type === "error")[0]?.tags?.origin).toBe("ErrorUtils");
  });

  it("a fatal error is sent before React Native's handler ends the app", async () => {
    const ingest = fakeIngest();
    const u = errorUtils();
    initRN({ key: KEY, endpoint: ENDPOINT, fetch: ingest.fetch, envSource: {}, timers: false, errorUtils: u.eu });
    u.fire(new Error("fatal"), true);
    expect(u.previous).not.toHaveBeenCalled();
    await tick();
    expect(u.previous).toHaveBeenCalledTimes(1);
    expect(ingest.events().find((e) => e.type === "error")?.tags?.fatal).toBe("1");
  });

  it("tracks unhandled rejections through Hermes and keeps React Native's warning", async () => {
    const ingest = fakeIngest();
    let onUnhandled: ((id: number, e: unknown) => void) | undefined;
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    initRN({
      key: KEY,
      endpoint: ENDPOINT,
      fetch: ingest.fetch,
      envSource: {},
      timers: false,
      errorUtils: errorUtils().eu,
      hermes: { enablePromiseRejectionTracker: (o) => (onUnhandled = o.onUnhandled) },
    });
    onUnhandled?.(1, new Error("rejected"));
    expect(warn).toHaveBeenCalled();
    await getClient()?.flush();
    expect(ingest.events().find((e) => e.type === "error")?.tags?.origin).toBe("unhandledrejection");
  });

  it("offline: events wait in memory and go out when the app goes to the background", async () => {
    let online = false;
    const ingest = fakeIngest(() => (online ? 202 : new Response(null, { status: 503 })));
    let onChange: ((s: string) => void) | undefined;
    initRN({
      key: KEY,
      endpoint: ENDPOINT,
      fetch: ingest.fetch,
      envSource: {},
      timers: false,
      errorUtils: errorUtils().eu,
      AppState: { addEventListener: (_t, l) => (onChange = l) },
    });
    getClient()?.capture(new Error("while offline"));
    expect(await getClient()?.flush()).toBe(false);
    expect(getClient()?.stats.queued).toBeGreaterThan(0);
    online = true;
    onChange?.("background");
    await tick();
    expect(getClient()?.stats.queued).toBe(0);
  });

  it("without a key: nothing installed", () => {
    const u = errorUtils();
    expect(initRN({ envSource: {}, errorUtils: u.eu })).toBeUndefined();
    installReactNative({}); // no ErrorUtils on this global: a no-op
  });
});

describe("React", () => {
  it("componentOf reads the failing component", () => {
    expect(componentOf("\n    at OrderList (http://x/app.js:1:2)\n    at App")).toBe("OrderList");
    expect(componentOf("\n    in Checkout\n    in App")).toBeUndefined();
    expect(componentOf(undefined)).toBeUndefined();
  });

  it("the error boundary reports once, renders the fallback, and resets", async () => {
    const ingest = fakeIngest();
    initGlobal({
      key: KEY,
      endpoint: ENDPOINT,
      fetch: ingest.fetch,
      timers: false,
      envSource: {},
      heartbeat: false,
      deployMarker: false,
    });
    const onError = vi.fn();
    const b = new PagerlessErrorBoundary({
      children: "app",
      fallback: ({ reset }: { reset: () => void }) => ({ reset }),
      onError,
    });
    expect(b.render()).toBe("app");
    const err = new Error("render failed");
    b.state = PagerlessErrorBoundary.getDerivedStateFromError(err);
    b.componentDidCatch(err, { componentStack: "\n    at Cart (x)" });
    expect(onError).toHaveBeenCalled();
    const out = b.render() as { reset: () => void };
    out.reset();
    expect(b.render()).toBe("app");
    await getClient()?.flush();
    const e = ingest.events().find((x) => x.type === "error");
    expect(e?.tags).toMatchObject({ framework: "react", component: "Cart", origin: "error-boundary" });
  });

  it("reactErrorHandler reports and calls yours", () => {
    const mine = vi.fn();
    reactErrorHandler(mine)(new Error("x"), { componentStack: "" });
    expect(mine).toHaveBeenCalled();
  });
});

describe("Deno", () => {
  class FakeDeno extends EventTarget {
    Deno = { exit: vi.fn() };
  }
  function uncaught(type: string, payload: Record<string, unknown>): Event {
    return Object.assign(new Event(type, { cancelable: true }), payload);
  }

  it("uncaught error: reports, prints, sends, then exits 1", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const ingest = fakeIngest();
    initGlobal({
      key: KEY,
      endpoint: ENDPOINT,
      fetch: ingest.fetch,
      timers: false,
      envSource: {},
      heartbeat: false,
      deployMarker: false,
    });
    const g = new FakeDeno();
    installDenoHooks(g as never);
    const ev = uncaught("error", { error: new Error("deno crash") });
    g.dispatchEvent(ev);
    expect(ev.defaultPrevented).toBe(true);
    await tick();
    expect(g.Deno.exit).toHaveBeenCalledWith(1);
    expect(ingest.events().find((e) => e.type === "error")?.tags).toMatchObject({ origin: "error", exit: "1" });
  });

  it("an app listener that already prevented it keeps the process alive", async () => {
    const ingest = fakeIngest();
    initGlobal({
      key: KEY,
      endpoint: ENDPOINT,
      fetch: ingest.fetch,
      timers: false,
      envSource: {},
      heartbeat: false,
      deployMarker: false,
    });
    const g = new FakeDeno();
    g.addEventListener("unhandledrejection", (e) => e.preventDefault());
    installDenoHooks(g as never);
    g.dispatchEvent(uncaught("unhandledrejection", { reason: new Error("handled by app") }));
    await tick();
    expect(g.Deno.exit).not.toHaveBeenCalled();
    await getClient()?.flush();
    expect(ingest.events().filter((e) => e.type === "error")).toHaveLength(1);
  });

  it("beforeunload sends what is left", async () => {
    const ingest = fakeIngest();
    initGlobal({
      key: KEY,
      endpoint: ENDPOINT,
      fetch: ingest.fetch,
      timers: false,
      envSource: {},
      heartbeat: false,
      deployMarker: false,
    });
    const g = new FakeDeno();
    installDenoHooks(g as never);
    getClient()?.event({ title: "job done" });
    g.dispatchEvent(new Event("beforeunload"));
    await tick();
    expect(ingest.events().some((e) => e.type === "custom")).toBe(true);
  });
});

describe("Bun.serve and Deno.serve", () => {
  it("Bun: the fetch handler's errors are reported and re-thrown; statuses recorded; this is the server", async () => {
    const ingest = fakeIngest();
    initGlobal({
      key: KEY,
      endpoint: ENDPOINT,
      fetch: ingest.fetch,
      timers: false,
      envSource: {},
      heartbeat: false,
      deployMarker: false,
    });
    let handler: ((req: Request) => Promise<unknown>) | undefined;
    const server = { port: 3000 };
    const serve = wrapBunServe((o) => {
      const opts = o as { fetch: (req: Request) => Promise<unknown>; port: number };
      handler = (req) => opts.fetch.call(server, req);
      return server;
    });
    const err = new Error("handler failed");
    let self: unknown;
    expect(
      serve({
        port: 3000,
        fetch(this: unknown, req: Request) {
          self = this;
          if (new URL(req.url).pathname === "/boom") throw err;
          return new Response("ok");
        },
      }),
    ).toBe(server);
    if (!handler) throw new Error("Bun.serve was not called");
    expect(((await handler(new Request("http://x/ok"))) as Response).status).toBe(200);
    expect(self).toBe(server);
    await expect(handler(new Request("http://x/boom", { method: "POST" }))).rejects.toBe(err);
    getClient()?.tick(true);
    await getClient()?.flush();
    expect(ingest.events().find((e) => e.type === "error")?.route).toBe("POST /boom");
    expect(
      ingest
        .events()
        .filter((e) => e.type === "metric")
        .map((e) => [e.route, e.status]),
    ).toEqual([
      ["GET /ok", 200],
      ["POST /boom", 500],
    ]);
  });

  it("Deno: handler as the only argument, after options, or inside options", () => {
    const seen: unknown[][] = [];
    const serve = wrapDenoServe((...a) => seen.push(a));
    const h = () => new Response("ok");
    serve(h);
    serve({ port: 8000 }, h);
    serve({ port: 8000, handler: h });
    expect(seen[0]?.[0]).not.toBe(h);
    expect(seen[1]?.[1]).not.toBe(h);
    const opts = seen[2]?.[0] as { handler: unknown; port: number } | undefined;
    expect(opts?.port).toBe(8000);
    expect(opts?.handler).not.toBe(h);
  });
});
