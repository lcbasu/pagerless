import { detectRuntime } from "./config.js";
import { instrumentGlobalFetch } from "./edge.js";
import { alreadyReported, getClient } from "./global.js";
import { installProcessHooks, proc } from "./process-hooks.js";

/**
 * Bun and Deno, from the platform-neutral build (no `node:` imports). Bun has Node's `process`
 * events, so it gets the same process hooks as Node; Deno raises `error` and `unhandledrejection`
 * on globalThis. Both get failing outbound fetches (their fetch is their own, not undici), and
 * `Bun.serve` / `Deno.serve` handlers are wrapped: those servers answer a thrown error with a 500
 * themselves, so no process hook would see it. The handler's result and errors are unchanged.
 */

const INSTALLED = Symbol.for("pagerless.runtimeInstalled");
const CRASH_FLUSH_MS = 2000;

interface DenoEvent {
  error?: unknown;
  reason?: unknown;
  defaultPrevented?: boolean;
  preventDefault(): void;
}

/** The parts of Deno's globalThis this uses; injectable for tests. */
export interface DenoTarget {
  addEventListener(type: string, listener: (event: DenoEvent) => void): void;
  Deno?: { exit(code: number): void };
}

/**
 * Deno: an uncaught error or unhandled rejection is reported, then (unless the app's own listener
 * already prevented it) printed and the process exits 1 after up to 2 s to send: what Deno does,
 * just late enough for the report to leave.
 */
export function installDenoHooks(g: DenoTarget): void {
  let crashing = false;
  const onFatal = (err: unknown, origin: string, ev: DenoEvent): void => {
    try {
      if (!alreadyReported(err)) getClient()?.capture(err, { tags: { handled: "no", origin, exit: "1" } });
    } catch {
      // never throw from here
    }
    if (ev.defaultPrevented || crashing) return;
    crashing = true;
    ev.preventDefault();
    try {
      console.error(err);
    } catch {
      // stderr gone; still exit.
    }
    let exited = false;
    const exit = (): void => {
      if (exited) return;
      exited = true;
      g.Deno?.exit(1);
    };
    setTimeout(exit, CRASH_FLUSH_MS + 200);
    const c = getClient();
    if (c) c.close(CRASH_FLUSH_MS).then(exit, exit);
    else exit();
  };
  g.addEventListener("error", (ev) => onFatal(ev.error, "error", ev));
  g.addEventListener("unhandledrejection", (ev) => onFatal(ev.reason, "unhandledrejection", ev));
  // Fires when the event loop is empty (Deno's beforeExit): send what is left, at most twice.
  let exitFlushes = 0;
  g.addEventListener("beforeunload", () => {
    const c = getClient();
    if (!c || exitFlushes >= 2) return;
    exitFlushes++;
    c.tick(true);
    if (c.stats.queued > 0) void c.flush(CRASH_FLUSH_MS, true);
  });
}

type Handler = (this: unknown, req: Request, ...rest: unknown[]) => unknown;

function now(): number {
  const perf = (globalThis as { performance?: { now(): number } }).performance;
  return perf ? perf.now() : Date.now();
}

/** A request handler that reports what it throws (and re-throws) and records status and latency. */
export function wrapHandler<H extends Handler>(handler: H): H {
  const wrapped = async function (this: unknown, req: Request, ...rest: unknown[]): Promise<unknown> {
    const started = now();
    let method = "GET";
    let path = "/";
    try {
      method = req.method;
      path = new URL(req.url).pathname;
    } catch {
      // not a Request we can read
    }
    try {
      const res = await handler.call(this, req, ...rest);
      const status = typeof Response !== "undefined" && res instanceof Response ? res.status : 200;
      getClient()?.recordHttp({ method, path, status, durationMs: now() - started });
      return res;
    } catch (err) {
      const c = getClient();
      if (c && !alreadyReported(err)) c.capture(err, { route: `${method} ${path}`, status: 500 });
      c?.recordHttp({ method, path, status: 500, durationMs: now() - started });
      throw err;
    }
  };
  return wrapped as unknown as H;
}

type ServeFn = (...args: unknown[]) => unknown;

/** `Bun.serve({ fetch })`: the fetch option is wrapped. */
export function wrapBunServe(serve: ServeFn): ServeFn {
  return function (this: unknown, ...args: unknown[]): unknown {
    const o = args[0] as { fetch?: unknown } | undefined;
    if (o && typeof o === "object" && typeof o.fetch === "function") {
      args[0] = { ...o, fetch: wrapHandler(o.fetch as Handler) };
    }
    return serve.apply(this, args);
  };
}

/** `Deno.serve(handler)`, `Deno.serve(options, handler)` and `Deno.serve({ handler })`. */
export function wrapDenoServe(serve: ServeFn): ServeFn {
  return function (this: unknown, ...args: unknown[]): unknown {
    const i = args.findIndex((a) => typeof a === "function");
    if (i >= 0) args[i] = wrapHandler(args[i] as Handler);
    else {
      const o = args[0] as { handler?: unknown } | undefined;
      if (o && typeof o === "object" && typeof o.handler === "function") {
        args[0] = { ...o, handler: wrapHandler(o.handler as Handler) };
      }
    }
    return serve.apply(this, args);
  };
}

function patchServe(holder: unknown, wrap: (s: ServeFn) => ServeFn): void {
  try {
    const h = holder as { serve?: unknown } | undefined;
    if (h && typeof h.serve === "function") h.serve = wrap(h.serve as ServeFn);
  } catch {
    // A frozen Bun / Deno namespace: no server reporting, everything else still works.
  }
}

/** Installs the Bun or Deno hooks once; does nothing on any other runtime. */
export function installRuntimeHooks(): void {
  try {
    const runtime = detectRuntime();
    if (runtime !== "bun" && runtime !== "deno") return;
    const g = globalThis as unknown as Record<symbol, unknown>;
    if (g[INSTALLED]) return;
    g[INSTALLED] = true;
    const glob = globalThis as { Bun?: unknown; Deno?: unknown };
    if (runtime === "bun") {
      const p = proc();
      if (p) installProcessHooks(p);
      patchServe(glob.Bun, wrapBunServe);
    } else {
      installDenoHooks(globalThis as unknown as DenoTarget);
      patchServe(glob.Deno, wrapDenoServe);
    }
    instrumentGlobalFetch();
  } catch {
    // Never break startup.
  }
}
