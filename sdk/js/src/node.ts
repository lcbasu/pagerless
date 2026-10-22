import * as dc from "node:diagnostics_channel";
import { getClient } from "./global.js";

/**
 * Node integrations. Every hook is written to leave the app's behaviour exactly as it was:
 * - uncaught exceptions still print and exit with code 1 (after up to 2 s to send the report);
 * - unhandled rejections still follow --unhandled-rejections (default: crash like an uncaught error);
 * - SIGTERM/SIGINT still terminate the process unless the app has its own handler;
 * - HTTP and outbound calls are observed through diagnostics_channel, never patched.
 */

const INSTALLED = Symbol.for("pagerless.nodeInstalled");
const CRASH_FLUSH_MS = 2000;

type Proc = NodeJS.Process;

function proc(): Proc | undefined {
  const p = (globalThis as { process?: Proc }).process;
  return p && typeof p.on === "function" ? p : undefined;
}

const reported = new WeakSet<object>();

function markReported(err: unknown): boolean {
  if (typeof err !== "object" || err === null) return false;
  if (reported.has(err)) return true;
  reported.add(err);
  return false;
}

function now(): number {
  const perf = (globalThis as { performance?: { now(): number } }).performance;
  return perf ? perf.now() : Date.now();
}

export type RejectionMode = "throw" | "strict" | "warn" | "none" | "warn-with-error-code";

export function rejectionMode(execArgv: readonly string[], nodeOptions: string | undefined): RejectionMode {
  const all = [...execArgv, ...(nodeOptions ?? "").split(/\s+/)];
  let mode: RejectionMode = "throw";
  for (const arg of all) {
    const m = /^--unhandled-rejections=(throw|strict|warn|none|warn-with-error-code)$/.exec(arg);
    if (m?.[1]) mode = m[1] as RejectionMode;
  }
  return mode;
}

function crashExit(p: Proc, err: unknown): void {
  try {
    console.error(err);
  } catch {
    // stderr gone; still exit.
  }
  let exited = false;
  const exit = (): void => {
    if (exited) return;
    exited = true;
    p.exit(1);
  };
  // Not unref'd: the process must exit even if the send hangs.
  setTimeout(exit, CRASH_FLUSH_MS + 200);
  const c = getClient();
  if (!c) {
    exit();
    return;
  }
  c.close(CRASH_FLUSH_MS).then(exit, exit);
}

/** Exported for tests (driven with a fake process). */
export function installProcessHooks(p: Proc): void {
  let crashing = false;

  const onUncaught = (err: unknown, origin?: string): void => {
    // Someone else handles it when they listen too: their listener decides whether the process lives.
    const exits = p.listenerCount("uncaughtException") <= 1 && !crashing;
    try {
      if (!markReported(err)) {
        // exit: "1" marks a process exit; Pagerless counts repeated exits across restarts as a crash loop.
        const tags: Record<string, string> = { handled: "no", origin: origin ?? "uncaughtException" };
        getClient()?.capture(err, { tags: exits ? { ...tags, exit: "1" } : tags });
      }
    } catch {
      // never throw from here
    }
    if (!exits) return;
    crashing = true;
    crashExit(p, err);
  };
  p.on("uncaughtException", onUncaught);

  const mode = rejectionMode(p.execArgv ?? [], p.env?.NODE_OPTIONS);
  p.on("unhandledRejection", (reason: unknown) => {
    const alone = p.listenerCount("unhandledRejection") === 1;
    if ((mode === "throw" && alone) || mode === "strict") {
      if (mode === "strict") {
        // Node already raised it as an uncaught exception before emitting this event.
        if (!markReported(reason))
          getClient()?.capture(reason, { tags: { handled: "no", origin: "unhandledRejection" } });
        return;
      }
      // Default mode with no other listener: Node would raise it as an uncaught exception.
      // Re-throw so exactly that happens (our uncaught handler reports it once).
      const err =
        reason instanceof Error
          ? reason
          : Object.assign(
              new Error(
                `This error originated either by throwing inside of an async function without a catch block, or by rejecting a promise which was not handled with .catch(). The promise rejected with the reason "${String(reason)}".`,
              ),
              { code: "ERR_UNHANDLED_REJECTION" },
            );
      getClient()?.capture(reason, { tags: { handled: "no", origin: "unhandledRejection" } });
      markReported(err);
      throw err;
    }
    try {
      if (!markReported(reason))
        getClient()?.capture(reason, { tags: { handled: "no", origin: "unhandledRejection" } });
      if (mode === "warn-with-error-code" && alone) p.exitCode = 1;
    } catch {
      // never throw from here
    }
  });

  for (const sig of ["SIGTERM", "SIGINT"] as const) {
    const onSignal = (): void => {
      const c = getClient();
      const done = c
        ? (() => {
            c.tick(true);
            return c.flush(CRASH_FLUSH_MS, true);
          })()
        : Promise.resolve(true);
      // The app has its own handler: it owns shutdown, we only sent what we had.
      if (p.listenerCount(sig) > 1) return;
      const reraise = (): void => {
        p.removeListener(sig, onSignal);
        p.kill(p.pid, sig);
      };
      done.then(reraise, reraise);
    };
    p.on(sig, onSignal);
  }

  let exitFlushes = 0;
  p.on("beforeExit", () => {
    const c = getClient();
    // beforeExit fires again after our send finishes; cap the attempts so a down endpoint cannot
    // keep the process alive.
    if (!c || exitFlushes >= 2) return;
    exitFlushes++;
    c.tick(true);
    if (c.stats.queued > 0) void c.flush(CRASH_FLUSH_MS, true);
  });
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
export function installNode(): void {
  try {
    const p = proc();
    if (!p) return;
    const g = globalThis as Record<symbol, unknown>;
    if (g[INSTALLED]) return;
    g[INSTALLED] = true;
    installProcessHooks(p);
    installHttpServer();
    installOutbound();
  } catch {
    // Never break startup.
  }
}
