import type { Client } from "../client.js";
import { alreadyReported, ensureClient, getClient, init } from "../global.js";
import { installRuntimeHooks } from "../runtimes.js";
import type { Tags } from "../types.js";

/**
 * What every framework integration shares: find (or start) the client, report an error the
 * framework caught, and make sure it is sent where there are no timers (edge runtimes) by handing
 * the send to the platform's waitUntil. Nothing here throws into the framework.
 */

export interface FrameworkReport {
  /** "next", "nuxt", "sveltekit"…: tags.framework on the event. */
  framework: string;
  /** "GET /orders/[id]": the route pattern when the framework knows it, else method + path. */
  route?: string | undefined;
  status?: number | undefined;
  tags?: Tags | undefined;
  /** Workers-style env bindings, to start the client from when nothing started it yet. */
  env?: unknown;
  /** The platform's waitUntil, so the send outlives the response on edge runtimes. */
  waitUntil?: ((p: Promise<unknown>) => void) | undefined;
}

/** The running client, or one started from `env` (Workers bindings) or the environment. */
export function started(env?: unknown): Client | undefined {
  try {
    let c = getClient();
    if (
      !c &&
      env !== null &&
      typeof env === "object" &&
      typeof (env as { PAGERLESS_KEY?: unknown }).PAGERLESS_KEY === "string"
    ) {
      c = init({ envSource: env as Record<string, unknown> });
    }
    c ??= ensureClient();
    if (c) installRuntimeHooks();
    return c;
  } catch {
    return undefined;
  }
}

/** HTTP status an error carries (h3, Hono, Nest, Koa, http-errors, SvelteKit, Remix responses). */
export function statusOf(err: unknown): number | undefined {
  try {
    if (err === null || typeof err !== "object") return undefined;
    const e = err as { status?: unknown; statusCode?: unknown; getStatus?: unknown };
    const s =
      typeof e.getStatus === "function"
        ? (e.getStatus as () => unknown)()
        : typeof e.statusCode === "number"
          ? e.statusCode
          : e.status;
    return typeof s === "number" && s >= 100 && s <= 599 ? s : undefined;
  } catch {
    return undefined;
  }
}

/** 4xx are the caller's problem (not found, bad input): not reported. Unknown means a crash. */
export function isServerError(status: number | undefined): boolean {
  return status === undefined || status >= 500;
}

/** "/orders/42?x=1" → "/orders/42". */
export function pathOnly(path: string | undefined): string | undefined {
  if (typeof path !== "string" || !path) return undefined;
  const q = path.search(/[?#]/);
  return q < 0 ? path : path.slice(0, q) || "/";
}

export function routeOf(method: unknown, path: string | undefined): string | undefined {
  const p = pathOnly(path);
  if (!p) return undefined;
  return typeof method === "string" && method ? `${method.toUpperCase()} ${p}` : p;
}

/** Calls `fn` and returns its result, or undefined if it (or a getter in it) throws. */
export function attempt<T>(fn: () => T): T | undefined {
  try {
    return fn();
  } catch {
    return undefined;
  }
}

/**
 * Reports an error a framework caught. Returns its fingerprint, or undefined when it was not sent
 * (Pagerless off, a 4xx, or already reported by another hook). Never throws.
 */
export function report(err: unknown, r: FrameworkReport): string | undefined {
  try {
    if (!isServerError(r.status ?? statusOf(err))) return undefined;
    const client = started(r.env);
    if (!client || alreadyReported(err)) return undefined;
    const fp = client.capture(err, {
      route: r.route,
      status: r.status,
      tags: { handled: "no", framework: r.framework, ...r.tags },
    });
    sendSoon(client, r.waitUntil);
    return fp;
  } catch {
    return undefined;
  }
}

/** Without timers (edge runtimes) nothing sends later on its own: send now, kept alive by waitUntil. */
export function sendSoon(client: Client, waitUntil?: (p: Promise<unknown>) => void): Promise<boolean> {
  try {
    if (client.config.timers) return Promise.resolve(true);
    client.tick();
    const p = client.flush();
    if (waitUntil) attempt(() => waitUntil(p));
    return p;
  } catch {
    return Promise.resolve(false);
  }
}

/** A `waitUntil` found on an object, bound to it; getters that throw (Hono without a ctx) mean none. */
export function waitUntilOf(holder: unknown): ((p: Promise<unknown>) => void) | undefined {
  return attempt(() => {
    const w = (holder as { waitUntil?: unknown } | null | undefined)?.waitUntil;
    return typeof w === "function"
      ? (p: Promise<unknown>) => (w as (p: Promise<unknown>) => void).call(holder, p)
      : undefined;
  });
}
