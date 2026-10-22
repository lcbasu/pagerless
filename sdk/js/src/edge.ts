import type { Client } from "./client.js";
import { getClient, init, ORIGINAL_FETCH } from "./global.js";
import type { PagerlessOptions } from "./types.js";

/**
 * Edge runtimes (Cloudflare Workers, Vercel Edge) have no process-wide error hooks and no timers
 * that outlive a request, so the handler is wrapped: errors are captured and re-thrown unchanged,
 * request status/latency recorded, windows ticked lazily, and the send handed to waitUntil.
 */

interface WaitUntilCtx {
  waitUntil(promise: Promise<unknown>): void;
}

type AnyFn = (...args: never[]) => unknown;

function hasWaitUntil(x: unknown): x is WaitUntilCtx {
  return typeof x === "object" && x !== null && typeof (x as { waitUntil?: unknown }).waitUntil === "function";
}

/** Vercel's request context (what @vercel/functions' waitUntil reads), when present. */
function vercelWaitUntil(): WaitUntilCtx | undefined {
  try {
    const holder = (globalThis as Record<symbol, unknown>)[Symbol.for("@vercel/request-context")] as
      | { get?: () => unknown }
      | undefined;
    const ctx = holder?.get?.();
    return hasWaitUntil(ctx) ? ctx : undefined;
  } catch {
    return undefined;
  }
}

function findWaitUntil(args: readonly unknown[]): WaitUntilCtx | undefined {
  for (let i = args.length - 1; i >= 0; i--) {
    if (hasWaitUntil(args[i])) return args[i] as WaitUntilCtx;
  }
  return vercelWaitUntil();
}

function isRequest(x: unknown): x is Request {
  return typeof Request !== "undefined" && x instanceof Request;
}

function isEnvObject(x: unknown): x is Record<string, unknown> {
  return typeof x === "object" && x !== null && !hasWaitUntil(x) && !isRequest(x);
}

function isClass(fn: unknown): boolean {
  try {
    return typeof fn === "function" && /^class[\s{]/.test(Function.prototype.toString.call(fn));
  } catch {
    return false;
  }
}

function clientFor(options: PagerlessOptions, env: Record<string, unknown> | undefined): Client | undefined {
  const existing = getClient();
  if (existing) return existing;
  return init({ timers: false, ...options, ...(env ? { envSource: env } : {}) });
}

function sendLater(client: Client | undefined, ctx: WaitUntilCtx | undefined): void {
  if (!client) return;
  try {
    client.tick();
    const p = client.flush();
    if (ctx) ctx.waitUntil(p);
  } catch {
    // waitUntil can throw after the response is committed in some runtimes; nothing to do.
  }
}

function pathOf(req: unknown): { method: string; path: string } | undefined {
  try {
    if (isRequest(req)) return { method: req.method, path: new URL(req.url).pathname };
  } catch {
    // Not a Request we can read.
  }
  return undefined;
}

/** Cloudflare Pages Functions pass one `context`: `{ request, env, waitUntil, next, ... }`. */
interface PagesContext {
  request: Request;
  env?: unknown;
}

function pagesContext(x: unknown): PagesContext | undefined {
  return hasWaitUntil(x) && isRequest((x as { request?: unknown }).request)
    ? (x as unknown as PagesContext)
    : undefined;
}

function wrapFetch<F extends AnyFn>(fn: F, options: PagerlessOptions, envFromArgs: boolean): F {
  const wrapped = async function (this: unknown, ...args: Parameters<F>): Promise<unknown> {
    const started = Date.now();
    const pages = envFromArgs ? undefined : pagesContext(args[0]);
    const env = envFromArgs && isEnvObject(args[1]) ? args[1] : isEnvObject(pages?.env) ? pages.env : undefined;
    let client: Client | undefined;
    try {
      client = clientFor(options, env);
    } catch {
      client = undefined;
    }
    const ctx = findWaitUntil(args);
    const req = pathOf(pages ? pages.request : args[0]);
    try {
      const res = await fn.apply(this, args);
      if (client && req) {
        const status = typeof Response !== "undefined" && res instanceof Response ? res.status : 200;
        client.recordHttp({ method: req.method, path: req.path, status, durationMs: Date.now() - started });
      }
      return res;
    } catch (err) {
      if (client) {
        client.capture(err, { route: req ? `${req.method} ${req.path}` : undefined, status: 500 });
        if (req)
          client.recordHttp({ method: req.method, path: req.path, status: 500, durationMs: Date.now() - started });
      }
      throw err;
    } finally {
      sendLater(client, ctx);
    }
  };
  return wrapped as unknown as F;
}

/** Workers `scheduled`, `queue`, `email` and friends: capture errors and flush, never change results. */
function wrapOther<F extends AnyFn>(fn: F, name: string, options: PagerlessOptions): F {
  const wrapped = async function (this: unknown, ...args: Parameters<F>): Promise<unknown> {
    const env = isEnvObject(args[1]) ? args[1] : undefined;
    let client: Client | undefined;
    try {
      client = clientFor(options, env);
    } catch {
      client = undefined;
    }
    try {
      return await fn.apply(this, args);
    } catch (err) {
      client?.capture(err, { route: `(${name})` });
      throw err;
    } finally {
      sendLater(client, findWaitUntil(args));
    }
  };
  return wrapped as unknown as F;
}

/**
 * Wraps an edge handler. Accepts a Workers module (`{ fetch, scheduled, queue }`) or a plain
 * `(request, context) => Response` function (Vercel Edge, Next.js route handlers).
 * The handler's behaviour is unchanged: same return value, same thrown errors.
 */
export function withPagerless<H>(handler: H, options: PagerlessOptions = {}): H {
  try {
    // Classes (WorkerEntrypoint, Durable Objects) cannot be called; leave them untouched.
    if (isClass(handler)) return handler;
    if (typeof handler === "function") {
      return wrapFetch(handler as unknown as AnyFn, options, false) as unknown as H;
    }
    if (typeof handler === "object" && handler !== null) {
      const out: Record<string, unknown> = Object.create(Object.getPrototypeOf(handler) as object | null);
      for (const [key, value] of Object.entries(handler as Record<string, unknown>)) {
        if (typeof value !== "function") {
          out[key] = value;
        } else if (key === "fetch") {
          out[key] = wrapFetch((value as AnyFn).bind(handler), options, true);
        } else if (key === "scheduled" || key === "queue" || key === "email" || key === "trace" || key === "tail") {
          out[key] = wrapOther((value as AnyFn).bind(handler), key, options);
        } else {
          out[key] = value;
        }
      }
      return out as H;
    }
  } catch {
    // Fall through: an unwrappable handler is returned as-is rather than breaking the app.
  }
  return handler;
}

export interface FetchInstrumentOptions {
  /** Whose `fetch` to wrap. Default globalThis. */
  target?: { fetch?: typeof fetch };
  /** Return true for a network failure that is not worth reporting (browser: aborted, offline). */
  ignore?: (err: unknown) => boolean;
}

/**
 * Wraps the global fetch so calls to other services that fail (network error, 5xx, 429) are
 * reported. Our own sends use the original fetch. Installed once; safe to call again. Returns a
 * function that puts the original back (tests, hot reload).
 */
export function instrumentGlobalFetch(options: FetchInstrumentOptions = {}): () => void {
  try {
    const g = options.target ?? (globalThis as { fetch?: typeof fetch });
    const original = g.fetch;
    if (typeof original !== "function" || (original as unknown as Record<symbol, unknown>)[ORIGINAL_FETCH]) {
      return () => undefined;
    }
    const ignore = options.ignore;
    const wrapped = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
      let host = "";
      let method = "GET";
      try {
        const req = isRequest(input) ? input : undefined;
        const base = (globalThis as { location?: { href?: string } }).location?.href;
        const url = new URL(req ? req.url : String(input), base);
        host = url.host;
        method = init?.method ?? req?.method ?? "GET";
      } catch {
        host = "";
      }
      try {
        const res = await original(input, init);
        if (host && (res.status >= 500 || res.status === 429)) {
          getClient()?.recordOutbound({ host, method, status: res.status });
        }
        return res;
      } catch (err) {
        if (host && !ignore?.(err)) {
          const e = err as { name?: unknown; message?: unknown };
          getClient()?.recordOutbound({
            host,
            method,
            code: typeof e?.name === "string" ? e.name : "FetchError",
            message: typeof e?.message === "string" ? e.message : undefined,
          });
        }
        throw err;
      }
    };
    Object.defineProperty(wrapped, ORIGINAL_FETCH, { value: original });
    g.fetch = wrapped as typeof fetch;
    return () => {
      if (g.fetch === (wrapped as typeof fetch)) g.fetch = original;
    };
  } catch {
    // A frozen global fetch just means no outbound reporting.
    return () => undefined;
  }
}
