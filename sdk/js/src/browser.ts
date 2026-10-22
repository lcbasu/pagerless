/**
 * `pagerless/browser`: errors from web pages (React dashboards, single-page apps). Opt-in: call
 * `init({ key })` once; a page has no environment variables to start from.
 *
 * It reports uncaught errors and unhandled promise rejections from `window`, grouped like everywhere
 * else, and sends what it has when the page is hidden. The page behaves exactly as before: nothing
 * is prevented, nothing is patched. It sends no heartbeats and no deploy markers (a closed tab is
 * not an outage, and every page load is not a deploy).
 */
import type { Client } from "./client.js";
import { capture, close, event, flush, getClient, init as initClient } from "./global.js";
import type { CaptureContext, PagerlessOptions } from "./types.js";

export * from "./api.js";

export interface BrowserOptions extends PagerlessOptions {
  /** Listen for window errors and unhandled rejections. Default true. */
  instrument?: boolean;
}

/** The parts of `window` the SDK uses; injectable for tests. */
export interface BrowserTarget {
  addEventListener(type: string, listener: (event: Event) => void): void;
  removeEventListener(type: string, listener: (event: Event) => void): void;
  location?: { pathname?: string };
  document?: {
    visibilityState?: string;
    addEventListener(type: string, listener: (event: Event) => void): void;
    removeEventListener(type: string, listener: (event: Event) => void): void;
  };
}

const INSTALLED = Symbol.for("pagerless.browserInstalled");

/** Errors thrown inside browser extensions land on the page's window too; they are not the app's. */
const EXTENSION_URL = /^(chrome|moz|safari(-web)?|ms-browser)-extension:\/\//;
const EXTENSION_IN_FRAME = /(^|[\s(@])(chrome|moz|safari(-web)?|ms-browser)-extension:\/\//;

/** Starts Pagerless in the browser and, unless `instrument: false`, listens for page errors. */
export function init(options: BrowserOptions = {}): Client | undefined {
  const { instrument, ...rest } = options;
  const client = initClient({ heartbeat: false, deployMarker: false, timers: true, ...rest });
  if (client && instrument !== false) installBrowser();
  return client;
}

interface ErrorEventLike {
  error?: unknown;
  message?: unknown;
  filename?: unknown;
  lineno?: unknown;
  colno?: unknown;
}

/** What an `error` event reports, or undefined when there is nothing the app can act on. */
export function errorFromEvent(ev: ErrorEventLike): unknown {
  const filename = typeof ev.filename === "string" ? ev.filename : "";
  if (EXTENSION_URL.test(filename)) return undefined;
  if (ev.error !== undefined && ev.error !== null) {
    const stack = (ev.error as { stack?: unknown }).stack;
    // The top frame with a URL decides: an app error passing through an extension stays reported.
    if (typeof stack === "string" && EXTENSION_IN_FRAME.test(stack.split("\n").find((l) => l.includes("://")) ?? "")) {
      return undefined;
    }
    return ev.error;
  }
  const message = typeof ev.message === "string" ? ev.message : "";
  // "Script error." is a cross-origin script hiding its details: no message, no stack, nothing to fix
  // here. Serving the script with CORS (crossorigin attribute) turns these into real reports.
  if (!message || message === "Script error." || message === "Script error") return undefined;
  const where = filename ? `\n    at ${filename}:${String(ev.lineno ?? 0)}:${String(ev.colno ?? 0)}` : "";
  return { name: "Error", message, stack: `Error: ${message}${where}` };
}

/**
 * Listens for page errors on `target` (default: `window`). Installed once per page; returns a
 * function that removes the listeners (for tests and hot reload).
 */
export function installBrowser(target?: BrowserTarget): () => void {
  try {
    const win = target ?? (globalThis as { window?: BrowserTarget }).window;
    if (!win || typeof win.addEventListener !== "function") return () => undefined;
    const marked = win as unknown as Record<symbol, unknown>;
    if (marked[INSTALLED]) return () => undefined;
    marked[INSTALLED] = true;

    const reported = new WeakSet<object>();
    const report = (err: unknown, origin: string): void => {
      try {
        if (typeof err === "object" && err !== null) {
          if (reported.has(err)) return;
          reported.add(err);
        }
        const ctx: CaptureContext = { tags: { handled: "no", origin } };
        const path = win.location?.pathname;
        if (path) ctx.route = path;
        getClient()?.capture(err, ctx);
      } catch {
        // Never throw from a page error listener.
      }
    };

    const onError = (ev: Event): void => {
      const err = errorFromEvent(ev as unknown as ErrorEventLike);
      if (err !== undefined) report(err, "window.error");
    };
    const onRejection = (ev: Event): void => {
      report((ev as unknown as { reason?: unknown }).reason, "unhandledrejection");
    };
    // Send now when the page may be going away; keepalive lets the request outlive it.
    const sendNow = (): void => {
      try {
        const c = getClient();
        if (!c) return;
        c.tick(true);
        void c.flush();
      } catch {
        // nothing to do
      }
    };
    const onVisibility = (): void => {
      if (win.document?.visibilityState === "hidden") sendNow();
    };

    win.addEventListener("error", onError);
    win.addEventListener("unhandledrejection", onRejection);
    win.addEventListener("pagehide", sendNow);
    win.document?.addEventListener("visibilitychange", onVisibility);

    return () => {
      win.removeEventListener("error", onError);
      win.removeEventListener("unhandledrejection", onRejection);
      win.removeEventListener("pagehide", sendNow);
      win.document?.removeEventListener("visibilitychange", onVisibility);
      delete marked[INSTALLED];
    };
  } catch {
    return () => undefined;
  }
}

const pagerless: {
  init: typeof init;
  capture: typeof capture;
  event: typeof event;
  flush: typeof flush;
  close: typeof close;
} = { init, capture, event, flush, close };

export default pagerless;
