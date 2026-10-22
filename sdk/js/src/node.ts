import * as dc from "node:diagnostics_channel";
import { getClient } from "./global.js";
import { installProcessHooks, type ProcessHookOptions, proc } from "./process-hooks.js";

/**
 * Node integrations: the process hooks (process-hooks.ts) plus HTTP server status and latency and
 * failing outbound calls, observed through diagnostics_channel, never patched.
 */

export { installProcessHooks, type RejectionMode, rejectionMode } from "./process-hooks.js";

const INSTALLED = Symbol.for("pagerless.nodeInstalled");

function now(): number {
  const perf = (globalThis as { performance?: { now(): number } }).performance;
  return perf ? perf.now() : Date.now();
}

type Sub = (message: unknown) => void;

function subscribe(name: string, fn: Sub): void {
  try {
    const safe: Sub = (m) => {
      try {
        fn(m);
      } catch {
        // A diagnostics subscriber that throws would surface in the app; swallow inside the SDK only.
      }
    };
    if (typeof dc.subscribe === "function") dc.subscribe(name, safe);
    else dc.channel(name).subscribe(safe);
  } catch {
    // Channel not available on this Node version.
  }
}

interface ServerReq {
  method?: string;
  url?: string;
  originalUrl?: string;
  baseUrl?: string;
  route?: { path?: unknown };
}

/** Express/Connect set req.route after matching: use the pattern, not the raw path. */
function routePath(req: ServerReq): string {
  const pattern = req.route?.path;
  if (typeof pattern === "string") return `${req.baseUrl ?? ""}${pattern}` || "/";
  return req.originalUrl ?? req.url ?? "/";
}

function installHttpServer(): void {
  const started = new WeakMap<object, number>();
  subscribe("http.server.request.start", (m) => {
    const { response } = m as { response?: object };
    if (response) started.set(response, now());
  });
  subscribe("http.server.response.finish", (m) => {
    const { request, response } = m as { request?: ServerReq; response?: { statusCode?: number } & object };
    if (!request || !response) return;
    const t0 = started.get(response);
    started.delete(response);
    getClient()?.recordHttp({
      method: request.method ?? "GET",
      path: routePath(request),
      status: response.statusCode ?? 200,
      durationMs: t0 === undefined ? 0 : now() - t0,
    });
  });
}

interface UndiciReq {
  origin?: unknown;
  method?: unknown;
}

function hostOf(origin: unknown): string {
  if (typeof origin !== "string") {
    if (origin && typeof origin === "object" && "host" in origin) return String((origin as { host: unknown }).host);
    return "";
  }
  try {
    return new URL(origin).host;
  } catch {
    return "";
  }
}

function errorCode(err: unknown): { code?: string; message?: string } {
  const e = err as { code?: unknown; name?: unknown; message?: unknown } | null;
  const code = typeof e?.code === "string" ? e.code : typeof e?.name === "string" ? e.name : undefined;
  return { ...(code ? { code } : {}), ...(typeof e?.message === "string" ? { message: e.message } : {}) };
}

interface HttpClientReq {
  host?: string;
  method?: string;
  getHeader?: (name: string) => unknown;
}

/** Host header includes a non-default port, matching undici's origin host ("api.x.dev:8443"). */
function clientHost(req: HttpClientReq): string {
  const h = typeof req.getHeader === "function" ? req.getHeader("host") : undefined;
  return typeof h === "string" && h ? h : (req.host ?? "");
}

function installOutbound(): void {
  // fetch (undici): Stripe/OpenAI/Anthropic SDKs on modern Node, and plain fetch calls.
  subscribe("undici:request:headers", (m) => {
    const { request, response } = m as { request?: UndiciReq; response?: { statusCode?: number } };
    const status = response?.statusCode;
    if (!request || status === undefined || (status < 500 && status !== 429)) return;
    getClient()?.recordOutbound({ host: hostOf(request.origin), method: String(request.method ?? "GET"), status });
  });
  subscribe("undici:request:error", (m) => {
    const { request, error } = m as { request?: UndiciReq; error?: unknown };
    if (!request) return;
    getClient()?.recordOutbound({
      host: hostOf(request.origin),
      method: String(request.method ?? "GET"),
      ...errorCode(error),
    });
  });
  // node:http clients: axios, got, stripe-node's default http client.
  subscribe("http.client.response.finish", (m) => {
    const { request, response } = m as {
      request?: HttpClientReq;
      response?: { statusCode?: number };
    };
    const status = response?.statusCode;
    if (!request || status === undefined || (status < 500 && status !== 429)) return;
    getClient()?.recordOutbound({ host: clientHost(request), method: request.method ?? "GET", status });
  });
  subscribe("http.client.request.error", (m) => {
    const { request, error } = m as { request?: HttpClientReq; error?: unknown };
    if (!request) return;
    getClient()?.recordOutbound({ host: clientHost(request), method: request.method ?? "GET", ...errorCode(error) });
  });
}

/** Installs process, HTTP server and outbound hooks once per process. */
export function installNode(options: ProcessHookOptions = {}): void {
  try {
    const p = proc();
    if (!p) return;
    const g = globalThis as Record<symbol, unknown>;
    if (g[INSTALLED]) return;
    g[INSTALLED] = true;
    installProcessHooks(p, options);
    installHttpServer();
    installOutbound();
  } catch {
    // Never break startup.
  }
}
