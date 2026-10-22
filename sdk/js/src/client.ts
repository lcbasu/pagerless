import { type Config, sdkTags } from "./config.js";
import { fingerprint, fingerprintOf, normalizeRoute } from "./fingerprint.js";
import { Grouper, HttpStats, type RouteSummary, type Template, type WindowCount } from "./grouping.js";
import { stableId } from "./hash.js";
import { type ScrubOptions, scrubString, scrubTags } from "./scrub.js";
import { Transport, unref } from "./transport.js";
import type { CaptureContext, EventInput, OutgoingEvent, Severity, Tags } from "./types.js";

export interface ClientDeps {
  fetch: typeof fetch;
  now: () => number;
  random: () => number;
  /** Event ids. Default: crypto.randomUUID, else hex from `random`. */
  id?: () => string;
  /** Persisted queues (browser extensions): byte cap and a change hook; see TransportOptions. */
  maxQueueBytes?: number;
  onQueueChange?: () => void;
  /**
   * Report the drop count as tag `dropped` on the next error or custom event (for clients without
   * heartbeats, which otherwise carry it). Default false.
   */
  droppedOnEvents?: boolean;
}

export interface HttpRecord {
  method: string;
  path: string;
  status: number;
  durationMs: number;
}

export interface OutboundRecord {
  method: string;
  host: string;
  status?: number;
  /** Error code or name for network failures (ECONNREFUSED, UND_ERR_CONNECT_TIMEOUT, AbortError). */
  code?: string;
  message?: string;
}

export interface ClientStats {
  queued: number;
  dropped: number;
  sent: number;
  patterns: number;
  transport: "ok" | "backoff" | "disabled";
}

const LIMITS = { message: 2000, stack: 16000, type: 200, title: 200, tagKey: 64, tagValue: 256, tags: 32 } as const;

/**
 * Errors captured within this long of the client starting carry tags.phase = "startup" (unless the
 * app set its own phase). Pagerless counts repeated startup errors across restarts as a crash loop.
 * Same window as the Go SDK (startupWindow).
 */
export const STARTUP_WINDOW_MS = 30_000;

/** Well-known API hosts → a plain dependency name for alerts ("Stripe is failing"). */
const DEPENDENCIES: readonly [RegExp, string][] = [
  [/(^|\.)stripe\.com$/, "stripe"],
  [/(^|\.)openai\.com$/, "openai"],
  [/(^|\.)anthropic\.com$/, "anthropic"],
  [/(^|\.)supabase\.(co|com|in)$/, "supabase"],
  [/(^|\.)neon\.tech$/, "neon"],
  [/(^|\.)upstash\.io$/, "upstash"],
  [/(^|\.)planetscale\.com$/, "planetscale"],
  [/(^|\.)turso\.io$/, "turso"],
  [/(^|\.)resend\.com$/, "resend"],
  [/(^|\.)sendgrid\.(com|net)$/, "sendgrid"],
  [/(^|\.)twilio\.com$/, "twilio"],
  [/(^|\.)paypal\.com$/, "paypal"],
  [/(^|\.)googleapis\.com$/, "google"],
  [/(^|\.)amazonaws\.com$/, "aws"],
  [/(^|\.)clerk\.(com|dev|accounts\.dev)$/, "clerk"],
  [/(^|\.)github\.com$/, "github"],
];

export function dependencyOf(host: string): string | undefined {
  const h = host.toLowerCase().replace(/:\d+$/, "");
  for (const [re, name] of DEPENDENCIES) if (re.test(h)) return name;
  return undefined;
}

function round1(n: number): number {
  return Math.round(n * 10) / 10;
}

function cut(s: string, max: number): string {
  return s.length > max ? s.slice(0, max) : s;
}

function safeString(value: unknown): string {
  try {
    if (typeof value === "string") return value;
    if (value === undefined) return "undefined";
    const json = JSON.stringify(value);
    return json === undefined ? String(value) : json;
  } catch {
    try {
      return String(value);
    } catch {
      return "[unprintable]";
    }
  }
}

export interface ErrorParts {
  type: string;
  message: string;
  stack?: string;
}

/** Reads type/message/stack defensively: getters and proxies on thrown values may throw. */
export function describeError(err: unknown): ErrorParts {
  if (err !== null && typeof err === "object") {
    const e = err as { name?: unknown; message?: unknown; stack?: unknown; cause?: unknown; constructor?: unknown };
    const message = typeof e.message === "string" ? e.message : undefined;
    const stack = typeof e.stack === "string" ? e.stack : undefined;
    if (message !== undefined || stack !== undefined) {
      let type = typeof e.name === "string" && e.name ? e.name : "Error";
      if (type === "Error") {
        const ctor = e.constructor as { name?: unknown } | undefined;
        if (typeof ctor?.name === "string" && ctor.name && ctor.name !== "Object") type = ctor.name;
      }
      let fullStack = stack;
      if (e.cause !== undefined && e.cause !== null) {
        const cause = describeError(e.cause);
        fullStack = `${stack ?? ""}\nCaused by: ${cause.stack ?? `${cause.type}: ${cause.message}`}`;
      }
      return { type, message: message ?? "", ...(fullStack !== undefined ? { stack: fullStack } : {}) };
    }
  }
  return { type: "NonError", message: safeString(err) };
}

function defaultId(random: () => number): () => string {
  const c = (globalThis as { crypto?: { randomUUID?: () => string } }).crypto;
  if (c && typeof c.randomUUID === "function") {
    const uuid = c.randomUUID.bind(c);
    return () => uuid();
  }
  return () => {
    let s = "";
    for (let i = 0; i < 4; i++)
      s += Math.floor(random() * 0x100000000)
        .toString(16)
        .padStart(8, "0");
    return s;
  };
}

/**
 * The SDK core: platform-neutral. Every public method is wrapped so that nothing it does can throw
 * into the caller; internal problems go to `console.warn` only with `debug: true`.
 */
export class Client {
  readonly config: Config;
  private readonly deps: ClientDeps;
  private readonly transport: Transport;
  private readonly grouper: Grouper;
  private readonly http: HttpStats;
  private readonly scrubOpts: ScrubOptions;
  private readonly baseTags: Tags;
  private readonly nextId: () => string;
  private readonly ingestHost: string;
  private readonly startedAt: number;
  private lastHeartbeat: number;
  private interval: ReturnType<typeof setInterval> | undefined;
  private soon: ReturnType<typeof setTimeout> | undefined;
  private closed = false;
  private warned = new Set<string>();

  constructor(config: Config, deps: ClientDeps) {
    this.config = config;
    this.deps = deps;
    const start = deps.now();
    this.startedAt = start;
    this.scrubOpts = { allow: config.allow, patterns: config.scrubPatterns };
    this.baseTags = { ...sdkTags(config.runtime), ...(scrubTags(config.tags, this.scrubOpts) ?? {}) };
    this.nextId = deps.id ?? defaultId(deps.random);
    this.grouper = new Grouper(config.maxPatterns, config.windowMs, start);
    this.http = new HttpStats(config.maxRoutes, config.windowMs, start);
    this.lastHeartbeat = start;
    let host = "";
    try {
      host = new URL(config.url).host;
    } catch {
      // resolveConfig always produces a valid URL; keep "" if not.
    }
    this.ingestHost = host;
    this.transport = new Transport({
      url: config.url,
      key: config.key,
      fetch: deps.fetch,
      now: deps.now,
      random: deps.random,
      maxQueue: config.maxQueue,
      timeoutMs: config.timeoutMs,
      warn: (m) => this.warn(m),
      browser: config.runtime === "browser" || config.runtime === "extension",
      ...(deps.maxQueueBytes !== undefined ? { maxBytes: deps.maxQueueBytes } : {}),
      ...(deps.onQueueChange ? { onChange: deps.onQueueChange } : {}),
    });
  }

  /** First heartbeat, a deploy marker when the release is known, and timers when the runtime allows. */
  start(): void {
    this.guard("start", () => {
      if (this.config.heartbeat) this.push(this.heartbeat());
      const release = this.config.release;
      if (this.config.deployMarker && release) {
        const deploy = this.build({ type: "deploy", title: `Deployed ${release}` });
        deploy.id = stableId("dep_", this.config.service, this.config.environment, release);
        this.push(deploy);
      }
      if (this.config.timers) {
        this.interval = setInterval(() => this.tick(), Math.min(this.config.windowMs, 1000));
        unref(this.interval);
      }
      this.scheduleFlush();
    });
  }

  /** True when `host` is our own ingest host (instrumentation must never report its own sends). */
  isIngestHost(host: string): boolean {
    return host === this.ingestHost;
  }

  capture(error: unknown, context: CaptureContext = {}): string | undefined {
    return this.guard("capture", () => {
      const parts = describeError(error);
      const route = normalizeRoute(context.route);
      const message = scrubString(parts.message, this.scrubOpts);
      const stack = parts.stack !== undefined ? scrubString(parts.stack, this.scrubOpts) : undefined;
      const type = cut(scrubString(parts.type, this.scrubOpts), LIMITS.type);
      const fp = context.fingerprint ?? fingerprint({ type, stack, message, route });
      const tags = scrubTags(context.tags, this.scrubOpts);
      const startup = tags?.phase === undefined && this.deps.now() - this.startedAt < STARTUP_WINDOW_MS;
      // Startup errors are grouped apart from the same error later on, so their phase tag stays true.
      this.record(startup ? `${fp}\u0000startup` : fp, {
        type: "error",
        fingerprint: fp,
        route,
        status: context.status,
        error: { type, message, ...(stack !== undefined ? { stack } : {}) },
        tags: startup ? { ...tags, phase: "startup" } : tags,
      });
      return fp;
    });
  }

  event(input: EventInput): string | undefined {
    return this.guard("event", () => {
      const title = scrubString(String(input.title ?? ""), this.scrubOpts) || "Untitled event";
      const route = normalizeRoute(input.route);
      const severity: Severity =
        input.severity === "wake" || input.severity === "log" || input.severity === "tell" ? input.severity : "tell";
      const fp = input.fingerprint ?? fingerprintOf("custom", title, severity, route);
      this.record(fp, {
        type: "custom",
        fingerprint: fp,
        title: cut(title, LIMITS.title),
        severity,
        route,
        tags: scrubTags(input.tags, this.scrubOpts),
      });
      return fp;
    });
  }

  /**
   * One finished inbound request. Requests are only counted (route + status, latency) and sent as
   * one metric per window, like the Go SDK; thrown exceptions are reported separately as errors.
   */
  recordHttp(r: HttpRecord): void {
    this.guard("recordHttp", () => {
      const method = cut(r.method.toUpperCase(), 10);
      const path = normalizeRoute(scrubString(r.path, this.scrubOpts)) ?? "/";
      const status = r.status >= 100 && r.status <= 599 ? Math.floor(r.status) : 500;
      this.http.record(cut(`${method} ${path}`, 300), status, r.durationMs);
    });
  }

  /** A failed call to another service: network error, 5xx or 429. */
  recordOutbound(r: OutboundRecord): void {
    this.guard("recordOutbound", () => {
      const host = r.host.toLowerCase();
      if (!host || this.isIngestHost(host)) return;
      const status = r.status !== undefined && r.status >= 100 && r.status <= 599 ? r.status : undefined;
      if (status !== undefined && status < 500 && status !== 429) return;
      const method = cut(r.method.toUpperCase(), 10);
      const what = status !== undefined ? `returned ${status}` : `failed${r.code ? ` (${r.code})` : ""}`;
      const detail = r.message ? `: ${scrubString(r.message, this.scrubOpts)}` : "";
      const dependency = dependencyOf(host);
      const fp = fingerprintOf("outbound", host, status ?? r.code ?? "error");
      this.record(fp, {
        type: "error",
        fingerprint: fp,
        status,
        error: {
          type: status !== undefined ? `HTTP ${status}` : cut(r.code ?? "FetchError", LIMITS.type),
          message: `${method} ${host} ${what}${detail}`,
        },
        tags: { kind: "outbound", peer: host, method, ...(dependency ? { dependency } : {}) },
      });
    });
  }

  /** Closes elapsed windows (grouped counts, latency summaries) and sends a heartbeat when due. */
  tick(force = false): void {
    this.guard("tick", () => {
      const now = this.deps.now();
      const counts = this.grouper.tick(now, force);
      for (const c of counts) this.push(this.fromWindow(c));
      for (const s of this.http.tick(now, force)) this.push(this.fromRoute(s));
      if (this.config.heartbeat && now - this.lastHeartbeat >= this.config.heartbeatMs) {
        this.lastHeartbeat = now;
        this.push(this.heartbeat());
      }
      if (this.config.timers && this.transport.queued > 0) void this.transport.flush();
    });
  }

  /** Sends everything queued. Resolves true when delivered, false on failure or timeout. Never rejects. */
  flush(timeoutMs: number = this.config.timeoutMs, force = false): Promise<boolean> {
    try {
      return this.transport.flush(timeoutMs, force).catch(() => false);
    } catch {
      return Promise.resolve(false);
    }
  }

  /**
   * The page or app is going away (pagehide, app to background): closes the open windows and starts
   * sending everything now, in requests that outlive the page. Returns at once; never throws.
   */
  sendAllNow(): void {
    this.guard("sendAllNow", () => {
      this.tick(true);
      this.transport.sendAllNow();
    });
  }

  /** Reports the current window and sends it; then stops timers. Safe to call more than once. */
  close(timeoutMs = 2000): Promise<boolean> {
    try {
      if (!this.closed) {
        this.closed = true;
        if (this.interval !== undefined) clearInterval(this.interval);
        if (this.soon !== undefined) clearTimeout(this.soon);
        this.tick(true);
      }
      return this.flush(timeoutMs, true);
    } catch {
      return Promise.resolve(false);
    }
  }

  /** Everything waiting to send, for a persisted copy. */
  queueSnapshot(): OutgoingEvent[] {
    return this.transport.snapshot();
  }

  /** Puts events saved by an earlier run back in the queue (see Transport.restore). Never throws. */
  restoreQueue(events: readonly OutgoingEvent[], dropped = 0): void {
    this.guard("restoreQueue", () => this.transport.restore(events, dropped));
  }

  /**
   * Queues events that were already built, scrubbed and checked elsewhere (an extension's content
   * script hands its events to the background). They skip grouping and beforeSend. Never throws.
   */
  forward(events: readonly OutgoingEvent[]): void {
    this.guard("forward", () => {
      for (const ev of events) this.transport.enqueue(ev);
      this.scheduleFlush();
    });
  }

  /** Turns this client off without sending anything: timers stop and the queue is emptied. */
  discard(): void {
    this.guard("discard", () => {
      this.closed = true;
      if (this.interval !== undefined) clearInterval(this.interval);
      if (this.soon !== undefined) clearTimeout(this.soon);
      this.transport.clear();
    });
  }

  get stats(): ClientStats {
    return {
      queued: this.transport.queued,
      dropped: this.transport.dropped,
      sent: this.transport.sentCount,
      patterns: this.grouper.size,
      transport: this.transport.state,
    };
  }

  /** `key` groups repeats in-process: the fingerprint, plus the phase for startup errors. */
  private record(key: string, template: Template): void {
    const { sendNow, evicted } = this.grouper.record(key, template);
    for (const c of evicted) this.push(this.fromWindow(c));
    if (sendNow) {
      this.push(this.build({ ...template, tags: { ...template.tags, rate: "new" } }));
      this.scheduleFlush();
    }
  }

  private fromWindow(c: WindowCount): OutgoingEvent {
    const { template } = c;
    // The stack went with the first report; repeats carry type + latest message only, unless this
    // pattern was never reported before (over the new-pattern budget).
    const error =
      template.error && c.rate !== "new"
        ? { type: template.error.type, message: template.error.message }
        : template.error;
    return this.build(
      { ...template, error, tags: { ...template.tags, rate: c.rate, prev_count: String(c.prev) } },
      c.count,
      c.windowMs,
    );
  }

  private fromRoute(s: RouteSummary): OutgoingEvent {
    return this.build(
      {
        type: "metric",
        route: s.route,
        status: s.status,
        metric: { name: "http.server.duration", value: round1(s.avgMs), unit: "ms" },
        tags: { max_ms: String(round1(s.maxMs)) },
      },
      s.count,
      s.windowMs,
    );
  }

  /** Heartbeats carry the number of events dropped since the last one (tag "dropped"). */
  private heartbeat(): OutgoingEvent {
    const dropped = this.transport.takeDropped();
    return this.build({ type: "heartbeat", tags: dropped > 0 ? { dropped: String(dropped) } : undefined });
  }

  private build(template: Template, count = 1, windowMs?: number): OutgoingEvent {
    const ev: OutgoingEvent = {
      v: 1,
      id: this.nextId(),
      type: template.type,
      ts: Math.floor(this.deps.now()),
      service: this.config.service,
      env: this.config.environment,
      count: Math.max(1, Math.floor(count)),
    };
    if (this.config.release) ev.release = this.config.release;
    if (template.fingerprint) ev.fingerprint = cut(template.fingerprint, 128);
    if (template.route) ev.route = cut(template.route, 300);
    if (windowMs !== undefined) ev.window_s = Math.min(3600, Math.max(1, Math.round(windowMs / 1000)));
    if (template.status !== undefined && template.status >= 100 && template.status <= 599) {
      ev.status = Math.floor(template.status);
    }
    if (template.error) {
      ev.error = {
        type: cut(template.error.type, LIMITS.type),
        message: cut(template.error.message, LIMITS.message),
        ...(template.error.stack !== undefined ? { stack: cut(template.error.stack, LIMITS.stack) } : {}),
      };
    }
    if (template.metric) {
      ev.metric = {
        name: cut(template.metric.name, 100),
        value: Number.isFinite(template.metric.value) ? template.metric.value : 0,
        ...(template.metric.unit !== undefined ? { unit: cut(template.metric.unit, 20) } : {}),
      };
    }
    if (template.severity) ev.severity = template.severity;
    if (template.title) ev.title = cut(template.title, LIMITS.title);
    ev.tags = this.tags(template.tags);
    return ev;
  }

  private tags(extra: Tags | undefined): Tags {
    const out: Tags = {};
    let n = 0;
    for (const [k, v] of Object.entries({ ...this.baseTags, ...extra })) {
      if (typeof v !== "string" || !k) continue;
      if (n++ >= LIMITS.tags) break;
      out[cut(k, LIMITS.tagKey)] = cut(v, LIMITS.tagValue);
    }
    return out;
  }

  private push(event: OutgoingEvent): void {
    let ev: OutgoingEvent | null = event;
    if (this.config.beforeSend) {
      try {
        ev = this.config.beforeSend(event);
      } catch (err) {
        this.warn(`beforeSend threw; sending the event unchanged: ${String(err)}`);
        ev = event;
      }
    }
    if (!ev) return;
    if (this.deps.droppedOnEvents && (ev.type === "error" || ev.type === "custom") && this.transport.dropped > 0) {
      ev = { ...ev, tags: { ...ev.tags, dropped: String(this.transport.takeDropped()) } };
    }
    this.transport.enqueue(ev);
  }

  private scheduleFlush(): void {
    if (!this.config.timers || this.soon !== undefined || this.closed) return;
    // Coalesce bursts of new patterns into one request.
    this.soon = setTimeout(() => {
      this.soon = undefined;
      void this.transport.flush();
    }, 50);
    unref(this.soon);
  }

  private guard<T>(what: string, fn: () => T): T | undefined {
    try {
      return fn();
    } catch (err) {
      this.warn(`${what} failed: ${err instanceof Error ? err.message : String(err)}`);
      return undefined;
    }
  }

  private warn(message: string): void {
    if (!this.config.debug || this.warned.has(message)) return;
    this.warned.add(message);
    if (this.warned.size > 100) this.warned.clear();
    try {
      console.warn(`[pagerless] ${message}`);
    } catch {
      // console may be unavailable or patched to throw.
    }
  }
}
