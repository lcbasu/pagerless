/**
 * `pagerless/extension`: errors from browser extensions (Chrome, Edge, Firefox; Manifest V3).
 * Call `init({ key })` at the top of each part of the extension that should report:
 *
 *   background service worker  uncaught errors and unhandled rejections on `self`; owns the queue,
 *                              kept in storage.local so a worker stopped mid-send loses nothing
 *   content scripts            only this extension's own errors (the page's errors are not ours);
 *                              events go to the background by message (no page CSP, no host
 *                              permission), and never carry the page's URL
 *   extension pages            popup, options, side panel: window errors, with the page's own path;
 *                              by message too, or sent directly when there is no background
 *
 * Use a client key (pl_pub_…): anyone can read a key out of an installed extension.
 */
import { Client } from "./client.js";
import { resolveConfig } from "./config.js";
import { alreadyReported, capture, close, event, flush, getClient, platformFetch, setClient } from "./global.js";
import { scrubString } from "./scrub.js";
import type { CaptureContext, OutgoingEvent, PagerlessOptions, Tags } from "./types.js";

export * from "./api.js";

export type ExtensionContext = "background" | "content" | "page";

/** A chrome.events.Event, reduced to what the SDK uses. */
interface ApiEvent<A extends unknown[]> {
  addListener(listener: (...args: A) => unknown): void;
  removeListener?(listener: (...args: A) => unknown): void;
}

export interface ExtensionMessageSender {
  id?: string | undefined;
}

/** The parts of `chrome` / `browser` the SDK uses; injectable for tests. */
export interface ExtensionApi {
  runtime: {
    id?: string | undefined;
    getManifest(): { name?: string; version?: string };
    getURL?(path: string): string;
    sendMessage(message: unknown): Promise<unknown>;
    onMessage?: ApiEvent<[unknown, ExtensionMessageSender, (response?: unknown) => void]>;
    onStartup?: ApiEvent<[]>;
  };
  storage?: {
    local: {
      get(keys: string[]): Promise<Record<string, unknown>>;
      set(items: Record<string, unknown>): Promise<void>;
      remove?(keys: string | string[]): Promise<void>;
    };
    onChanged?: ApiEvent<[Record<string, { newValue?: unknown }>, string]>;
  };
  /** Present only with the "alarms" permission. */
  alarms?: {
    create(name: string, info: { periodInMinutes: number }): unknown;
    clear(name: string): unknown;
    onAlarm: ApiEvent<[{ name: string }]>;
  };
  extension?: { getBackgroundPage?(): unknown };
  i18n?: { getMessage(name: string): string };
}

/** `self` in the service worker, `window` elsewhere; injectable for tests. */
export interface ExtensionTarget {
  addEventListener(type: string, listener: (event: Event) => void): void;
  removeEventListener(type: string, listener: (event: Event) => void): void;
  location?: { protocol?: string; pathname?: string };
  document?: unknown;
  navigator?: NavigatorLike;
}

interface NavigatorLike {
  userAgent?: string;
  userAgentData?: { brands?: { brand: string; version: string }[] };
}

export interface ExtensionOptions extends PagerlessOptions {
  /** Which part of the extension this is. Default: detected (no document = background). */
  context?: ExtensionContext;
  /** Listen for uncaught errors and unhandled rejections. Default true. */
  instrument?: boolean;
  /** Injected for tests. Default: `globalThis.browser ?? globalThis.chrome`. */
  api?: ExtensionApi;
  /** Injected for tests. Default: `globalThis`. */
  target?: ExtensionTarget;
}

/** Storage keys and limits (spec: 200 events and 512 KB, oldest dropped first). */
const QUEUE_KEY = "pagerless.queue";
const ENABLED_KEY = "pagerless.enabled";
const ALARM = "pagerless.flush";
const MAX_EVENTS = 200;
const MAX_BYTES = 512 * 1024;
/** Content scripts cannot persist; what waits for the background is capped lower. */
const CONTENT_MAX_EVENTS = 50;
const PERSIST_DELAY_MS = 100;
const RELAY = "__pagerless";
const MAX_RELAY_EVENTS = 500;
const SERVER_KEY = /^pl_(live|test)_/;
const EXTENSION_PROTOCOL = /^(chrome|moz|safari-web|ms-browser)-extension:$/;
const WEB_URL = /\bhttps?:\/\/[^\s"'<>()]+/gi;

interface State {
  api: ExtensionApi;
  target: ExtensionTarget | undefined;
  context: ExtensionContext;
  options: ExtensionOptions;
  client: Client | undefined;
  enabled: boolean;
  /** Background: the stored queue was read (writes before that would overwrite it). */
  restored: boolean;
  dead: boolean;
  ready: Promise<void>;
  persistTimer: ReturnType<typeof setTimeout> | undefined;
  alarmSet: boolean;
  teardown: (() => void)[];
}

let state: State | undefined;
let warnedServerKey = false;

function detectApi(): ExtensionApi | undefined {
  const g = globalThis as { browser?: ExtensionApi; chrome?: ExtensionApi };
  if (g.browser?.runtime?.id) return g.browser;
  if (g.chrome?.runtime?.id) return g.chrome;
  return undefined;
}

export function detectContext(api: ExtensionApi, target: ExtensionTarget | undefined): ExtensionContext {
  if (!target || target.document === undefined) return "background";
  if (EXTENSION_PROTOCOL.test(target.location?.protocol ?? "")) {
    try {
      // Firefox runs MV3 backgrounds as event pages, which have a window.
      if (api.extension?.getBackgroundPage?.() === target) return "background";
    } catch {
      // not available here
    }
    return "page";
  }
  return "content";
}

/** "Chrome 141", "Edge 141", "Firefox 141": coarse, from client hints or the user agent. */
export function browserName(nav: NavigatorLike | undefined): string | undefined {
  try {
    const brands = nav?.userAgentData?.brands;
    if (Array.isArray(brands)) {
      const names: [string, string][] = [
        ["Microsoft Edge", "Edge"],
        ["Opera", "Opera"],
        ["Brave", "Brave"],
        ["Google Chrome", "Chrome"],
        ["Chromium", "Chromium"],
      ];
      for (const [brand, name] of names) {
        const hit = brands.find((b) => b.brand === brand);
        if (hit) return `${name} ${String(hit.version).split(".")[0] ?? ""}`.trim();
      }
    }
    const ua = nav?.userAgent ?? "";
    const rules: [RegExp, string][] = [
      [/Firefox\/(\d+)/, "Firefox"],
      [/Edg\/(\d+)/, "Edge"],
      [/OPR\/(\d+)/, "Opera"],
      [/Chrome\/(\d+)/, "Chrome"],
      [/Version\/(\d+)[^ ]* .*Safari\//, "Safari"],
    ];
    for (const [re, name] of rules) {
      const m = re.exec(ua);
      if (m) return `${name} ${m[1] ?? ""}`.trim();
    }
  } catch {
    // hostile navigator
  }
  return undefined;
}

function manifestOf(api: ExtensionApi): { name?: string; version?: string } {
  try {
    return api.runtime.getManifest() ?? {};
  } catch {
    return {};
  }
}

function defaultService(api: ExtensionApi, name: string | undefined): string {
  let n = name ?? "";
  const msg = /^__MSG_(\w+)__$/.exec(n);
  if (msg) {
    try {
      n = api.i18n?.getMessage(msg[1] ?? "") ?? "";
    } catch {
      n = "";
    }
  }
  n = scrubString(n.trim()).slice(0, 100);
  return n || "extension";
}

/** This extension's own URL prefix: chrome-extension://<id>/ (Firefox: moz-extension://<uuid>/). */
function extensionBase(api: ExtensionApi): string {
  try {
    const u = api.runtime.getURL?.("");
    if (u) return u;
  } catch {
    // fall through
  }
  return `chrome-extension://${api.runtime.id ?? ""}/`;
}

/** A stack frame line: V8 "    at fn (url:1:2)", Firefox/Safari "fn@url:1:2" (not the message line). */
const FRAME = /^\s+at\s|^\S*@/;

/** The first stack frame with a URL decides whose error it is. */
function stackIsOurs(err: unknown, base: string): boolean {
  try {
    const stack = (err as { stack?: unknown } | null)?.stack;
    if (typeof stack !== "string") return false;
    const top = stack.split("\n").find((l) => FRAME.test(l) && l.includes("://"));
    return top?.includes(base) === true;
  } catch {
    return false;
  }
}

interface ErrorEventLike {
  error?: unknown;
  message?: unknown;
  filename?: unknown;
  lineno?: unknown;
  colno?: unknown;
}

/**
 * What an `error` event reports, or undefined when it is not ours. In a content script only errors
 * from this extension's files count; the page's own errors land on the same window.
 */
export function errorFromExtensionEvent(ev: ErrorEventLike, context: ExtensionContext, base: string): unknown {
  const filename = typeof ev.filename === "string" ? ev.filename : "";
  const hasError = ev.error !== undefined && ev.error !== null;
  if (context === "content" && !filename.startsWith(base) && !(hasError && stackIsOurs(ev.error, base))) {
    return undefined;
  }
  if (hasError) return ev.error;
  const message = typeof ev.message === "string" ? ev.message : "";
  if (!message || message === "Script error." || message === "Script error") return undefined;
  const where = filename ? `\n    at ${filename}:${String(ev.lineno ?? 0)}:${String(ev.colno ?? 0)}` : "";
  return { name: "Error", message, stack: `Error: ${message}${where}` };
}

function cut(s: string, max: number): string {
  return s.length > max ? s.slice(0, max) : s;
}

function str(v: unknown, max: number): string | undefined {
  return typeof v === "string" ? cut(v, max) : undefined;
}

function int(v: unknown, min: number, max: number): number | undefined {
  return typeof v === "number" && Number.isFinite(v) && v >= min && v <= max ? Math.floor(v) : undefined;
}

/**
 * Checks one event that came from outside this context (a content script's message, or storage) and
 * rebuilds it from known fields only, truncated to the wire limits. Undefined when it is not an event
 * this SDK would send. (Text was scrubbed where the event was built: this extension, this SDK.)
 */
export function checkEvent(raw: unknown): OutgoingEvent | undefined {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return undefined;
  const r = raw as Record<string, unknown>;
  if (r.v !== 1) return undefined;
  if (r.type !== "error" && r.type !== "custom" && r.type !== "metric") return undefined;
  const id = typeof r.id === "string" && /^[A-Za-z0-9_-]{8,64}$/.test(r.id) ? r.id : undefined;
  const ts = int(r.ts, 0, 8.64e15);
  const service = str(r.service, 100);
  const env = str(r.env, 40);
  if (!id || ts === undefined || !service || !env) return undefined;
  const ev: OutgoingEvent = { v: 1, id, type: r.type, ts, service, env, count: int(r.count, 1, 1e9) ?? 1 };
  const release = str(r.release, 100);
  if (release) ev.release = release;
  const fp = str(r.fingerprint, 128);
  if (fp) ev.fingerprint = fp;
  const windowS = int(r.window_s, 1, 3600);
  if (windowS !== undefined) ev.window_s = windowS;
  const status = int(r.status, 100, 599);
  if (status !== undefined) ev.status = status;
  if (typeof r.error === "object" && r.error !== null) {
    const e = r.error as Record<string, unknown>;
    const type = str(e.type, 200);
    const message = str(e.message, 2000) ?? "";
    if (type) {
      const stack = str(e.stack, 16000);
      ev.error = { type, message, ...(stack !== undefined ? { stack } : {}) };
    }
  }
  if (typeof r.metric === "object" && r.metric !== null) {
    const m = r.metric as Record<string, unknown>;
    const name = str(m.name, 100);
    if (name && typeof m.value === "number" && Number.isFinite(m.value)) {
      const unit = str(m.unit, 20);
      ev.metric = { name, value: m.value, ...(unit ? { unit } : {}) };
    }
  }
  if (r.severity === "wake" || r.severity === "tell") ev.severity = "tell";
  else if (r.severity === "log") ev.severity = "log";
  const title = str(r.title, 200);
  if (title) ev.title = title;
  if (typeof r.tags === "object" && r.tags !== null && !Array.isArray(r.tags)) {
    const tags: Tags = {};
    let n = 0;
    for (const [k, v] of Object.entries(r.tags as Record<string, unknown>)) {
      if (typeof v !== "string" || !k || k.length > 64) continue;
      if (n++ >= 50) break;
      tags[k] = cut(v, 256);
    }
    if (n > 0) ev.tags = tags;
  }
  // A content script's events never carry the page's address.
  const route = ev.tags?.["extension.context"] === "content" ? undefined : str(r.route, 300);
  if (route) ev.route = route;
  return ev;
}

/** A relayed batch: at most 500 events and 512 KB; anything malformed in it is left out. */
export function checkBatch(raw: unknown): OutgoingEvent[] | undefined {
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > MAX_RELAY_EVENTS) return undefined;
  let size = 0;
  try {
    size = JSON.stringify(raw).length;
  } catch {
    return undefined;
  }
  if (size > MAX_BYTES) return undefined;
  const out: OutgoingEvent[] = [];
  for (const r of raw) {
    const ev = checkEvent(r);
    if (ev) out.push(ev);
  }
  return out;
}

function withoutPageUrls(ev: OutgoingEvent): OutgoingEvent {
  const strip = (s: string): string => s.replace(WEB_URL, "[url]");
  const out: OutgoingEvent = { ...ev };
  delete out.route;
  if (out.error) {
    out.error = {
      type: out.error.type,
      message: strip(out.error.message),
      ...(out.error.stack !== undefined ? { stack: strip(out.error.stack) } : {}),
    };
  }
  if (out.title) out.title = strip(out.title);
  if (out.tags) out.tags = Object.fromEntries(Object.entries(out.tags).map(([k, v]) => [k, strip(v)]));
  return out;
}

/** The app's beforeSend first, then the SDK's rules: no "wake" from a device, no page URLs. */
function finalize(
  context: ExtensionContext,
  user: PagerlessOptions["beforeSend"],
): (ev: OutgoingEvent) => OutgoingEvent | null {
  return (ev) => {
    let out: OutgoingEvent | null = ev;
    if (user) {
      try {
        out = user(ev);
      } catch {
        out = ev;
      }
    }
    if (!out) return null;
    if (out.severity === "wake") out = { ...out, severity: "tell" };
    return context === "content" ? withoutPageUrls(out) : out;
  };
}

function status(code: number): Response {
  return new Response(null, { status: code });
}

function isAnswer(v: unknown): v is { ok: boolean } {
  return typeof v === "object" && v !== null && (v as Record<string, unknown>)[RELAY] === 1;
}

/** The background's fetch: waits for the stored queue and the opt-out flag before anything leaves. */
function gatedFetch(st: State, direct: typeof fetch | undefined): typeof fetch {
  return (async (input: RequestInfo | URL, init?: RequestInit) => {
    await st.ready;
    // Turned off: nothing leaves; answering "done" lets the queue forget it.
    if (!st.enabled) return status(204);
    if (!direct) return status(503);
    return direct(input, init);
  }) as typeof fetch;
}

/**
 * Content scripts and extension pages hand their batches to the background by message. With no
 * background listening, a page sends directly; a content script keeps them (503: retried, capped).
 */
function relayFetch(st: State, fallback: typeof fetch | undefined): typeof fetch {
  return (async (input: RequestInfo | URL, init?: RequestInit) => {
    await st.ready;
    if (!st.enabled) return status(204);
    let events: unknown;
    try {
      events = (JSON.parse(typeof init?.body === "string" ? init.body : "") as { events?: unknown }).events;
    } catch {
      return status(400);
    }
    try {
      const answer = await st.api.runtime.sendMessage({ [RELAY]: 1, events });
      if (isAnswer(answer)) return status(answer.ok ? 202 : 400);
    } catch {
      // No background listening (or this content script outlived an extension update).
    }
    return fallback ? fallback(input, init) : status(503);
  }) as typeof fetch;
}

function swallow(p: unknown): void {
  if (p && typeof (p as Promise<unknown>).then === "function") (p as Promise<unknown>).then(undefined, () => undefined);
}

function updateAlarm(st: State, pending: boolean): void {
  const alarms = st.api.alarms;
  if (!alarms || st.dead) return;
  try {
    if (pending && !st.alarmSet) {
      swallow(alarms.create(ALARM, { periodInMinutes: 1 }));
      st.alarmSet = true;
    } else if (!pending && st.alarmSet) {
      swallow(alarms.clear(ALARM));
      st.alarmSet = false;
    }
  } catch {
    // alarms unavailable
  }
}

async function persistNow(st: State): Promise<void> {
  const local = st.api.storage?.local;
  const client = st.client;
  if (!local || !client || !st.restored || !st.enabled || st.dead) return;
  try {
    const events = client.queueSnapshot();
    await local.set({ [QUEUE_KEY]: { v: 1, events, dropped: client.stats.dropped } });
    updateAlarm(st, events.length > 0);
  } catch {
    // Storage full or gone: the in-memory queue still sends.
  }
}

function schedulePersist(st: State): void {
  if (st.persistTimer !== undefined || st.dead) return;
  st.persistTimer = setTimeout(() => {
    st.persistTimer = undefined;
    void persistNow(st);
  }, PERSIST_DELAY_MS);
}

function forgetStored(api: ExtensionApi): void {
  try {
    const local = api.storage?.local;
    if (local?.remove) swallow(local.remove(QUEUE_KEY));
    else if (local) swallow(local.set({ [QUEUE_KEY]: { v: 1, events: [], dropped: 0 } }));
    swallow(api.alarms?.clear(ALARM));
  } catch {
    // nothing to forget
  }
}

/** Opt-out: the client stops, its queue is emptied and the stored copy goes. */
function turnOff(st: State): void {
  st.enabled = false;
  const client = st.client;
  if (client) {
    client.discard();
    if (getClient() === client) setClient(undefined);
  }
  if (st.context === "background") forgetStored(st.api);
}

async function boot(st: State, done: () => void): Promise<void> {
  const local = st.api.storage?.local;
  try {
    if (local) {
      const keys = st.context === "background" ? [QUEUE_KEY, ENABLED_KEY] : [ENABLED_KEY];
      const got = await local.get(keys);
      if (got?.[ENABLED_KEY] === false) st.enabled = false;
      const saved = got?.[QUEUE_KEY] as { events?: unknown; dropped?: unknown } | undefined;
      if (st.enabled && st.context === "background" && saved && Array.isArray(saved.events)) {
        const events = saved.events.map((e) => checkEvent(e)).filter((e): e is OutgoingEvent => !!e);
        st.client?.restoreQueue(events, int(saved.dropped, 0, 1e9) ?? 0);
      }
    }
  } catch {
    // No storage: start empty and on.
  }
  st.restored = true;
  done();
  if (st.dead) return;
  if (!st.enabled) {
    turnOff(st);
    return;
  }
  if (st.context === "background") {
    await persistNow(st);
    updateAlarm(st, (st.client?.stats.queued ?? 0) > 0);
    void st.client?.flush();
  }
}

function report(st: State, err: unknown, mechanism: string): void {
  try {
    if (!st.enabled || st.dead || alreadyReported(err)) return;
    const ctx: CaptureContext = { tags: { handled: "no", mechanism } };
    if (st.context === "page") {
      const path = st.target?.location?.pathname;
      if (path) ctx.route = path;
    }
    st.client?.capture(err, ctx);
  } catch {
    // Never throw from an error listener.
  }
}

function on<A extends unknown[]>(st: State, ev: ApiEvent<A> | undefined, listener: (...args: A) => unknown): void {
  if (!ev || typeof ev.addListener !== "function") return;
  ev.addListener(listener);
  st.teardown.push(() => ev.removeListener?.(listener));
}

function install(st: State, instrument: boolean): void {
  const { api, target } = st;
  if (instrument && target && typeof target.addEventListener === "function") {
    const base = extensionBase(api);
    const onError = (ev: Event): void => {
      const err = errorFromExtensionEvent(ev as unknown as ErrorEventLike, st.context, base);
      if (err !== undefined) report(st, err, "uncaught");
    };
    const onRejection = (ev: Event): void => {
      const reason = (ev as unknown as { reason?: unknown }).reason;
      if (st.context === "content" && !stackIsOurs(reason, base)) return;
      report(st, reason, "unhandledrejection");
    };
    // A popup closes without warning: hand everything to the background at once.
    const onHide = (): void => {
      if (st.enabled && !st.dead) st.client?.sendAllNow();
    };
    target.addEventListener("error", onError);
    target.addEventListener("unhandledrejection", onRejection);
    if (st.context !== "background") target.addEventListener("pagehide", onHide);
    st.teardown.push(() => {
      target.removeEventListener("error", onError);
      target.removeEventListener("unhandledrejection", onRejection);
      target.removeEventListener("pagehide", onHide);
    });
  }

  on(st, api.storage?.onChanged, (changes, area) => {
    try {
      if (area !== "local" || !changes || !(ENABLED_KEY in changes)) return;
      const value = changes[ENABLED_KEY]?.newValue;
      if (value === false && st.enabled) turnOff(st);
      else if (value !== false && !st.enabled && !st.dead) init(st.options);
    } catch {
      // ignore
    }
  });

  if (st.context !== "background") return;

  on(st, api.runtime.onMessage, (message, sender, sendResponse) => {
    if (typeof message !== "object" || message === null || (message as Record<string, unknown>)[RELAY] !== 1) {
      return undefined; // not ours: another listener answers
    }
    try {
      const own = !!api.runtime.id && sender?.id === api.runtime.id;
      const events = own ? checkBatch((message as { events?: unknown }).events) : undefined;
      if (events && st.enabled && !st.dead) st.client?.forward(events);
      // Turned off counts as accepted: the sender must not fall back to sending it itself.
      sendResponse({ [RELAY]: 1, ok: events !== undefined || (own && !st.enabled) });
    } catch {
      // never throw into the extension
    }
    return undefined;
  });
  on(st, api.alarms?.onAlarm, (alarm) => {
    if (alarm?.name !== ALARM || !st.enabled || st.dead) return;
    st.client?.tick();
    void st.client?.flush();
  });
  on(st, api.runtime.onStartup, () => {
    if (st.enabled && !st.dead) void st.client?.flush();
  });
}

function teardown(): State | undefined {
  const prev = state;
  state = undefined;
  if (!prev) return undefined;
  prev.dead = true;
  if (prev.persistTimer !== undefined) clearTimeout(prev.persistTimer);
  for (const t of prev.teardown) {
    try {
      t();
    } catch {
      // already gone
    }
  }
  return prev;
}

function warnServerKey(key: string): void {
  if (warnedServerKey || !SERVER_KEY.test(key)) return;
  warnedServerKey = true;
  try {
    console.warn(
      "[pagerless] This is a server key. Apps on people's devices should use a client key (pl_pub_…): Settings → Ingest keys → New client key.",
    );
  } catch {
    // console gone
  }
}

/**
 * Starts Pagerless in this part of the extension. Without a key, outside an extension, or after
 * `setEnabled(false)`, nothing is reported. Calling it again replaces the running client.
 */
export function init(options: ExtensionOptions = {}): Client | undefined {
  try {
    const prev = teardown();
    const api = options.api ?? detectApi();
    if (!api?.runtime) return undefined;
    const target = options.target ?? (globalThis as unknown as ExtensionTarget);
    const context = options.context ?? detectContext(api, target);
    const { context: _c, instrument, api: _a, target: _t, beforeSend, ...rest } = options;
    const manifest = manifestOf(api);
    const tags: Tags = { "extension.context": context };
    if (manifest.version) tags["app.version"] = manifest.version;
    const browser = browserName(target?.navigator ?? (globalThis as { navigator?: NavigatorLike }).navigator);
    if (browser) tags.browser = browser;
    const config = resolveConfig({
      heartbeat: false,
      deployMarker: false,
      timers: true,
      maxQueue: context === "content" ? CONTENT_MAX_EVENTS : MAX_EVENTS,
      ...rest,
      service: rest.service ?? defaultService(api, manifest.name),
      release: rest.release ?? manifest.version,
      tags: { ...tags, ...rest.tags },
      beforeSend: finalize(context, beforeSend),
    });
    if (!config) {
      if (prev?.client && getClient() === prev.client) setClient(undefined);
      return undefined;
    }
    config.runtime = "extension";
    warnServerKey(config.key);

    let done: () => void = () => undefined;
    const st: State = {
      api,
      target,
      context,
      options,
      client: undefined,
      enabled: true,
      restored: false,
      dead: false,
      ready: new Promise<void>((resolve) => (done = resolve)),
      persistTimer: undefined,
      alarmSet: true, // unknown after a restart: the first check clears a leftover alarm
      teardown: [],
    };
    const direct = options.fetch ?? platformFetch();
    const background = context === "background";
    const client = new Client(config, {
      fetch: background ? gatedFetch(st, direct) : relayFetch(st, context === "page" ? direct : undefined),
      now: options.now ?? (() => Date.now()),
      random: options.random ?? Math.random,
      droppedOnEvents: true,
      ...(background ? { maxQueueBytes: MAX_BYTES, onQueueChange: () => schedulePersist(st) } : {}),
    });
    st.client = client;
    state = st;
    if (prev?.client) {
      // Same context, started again: what the old client still holds moves over.
      client.restoreQueue(prev.client.queueSnapshot());
      prev.client.discard();
    }
    setClient(client);
    client.start();
    install(st, instrument !== false);
    void boot(st, done);
    return client;
  } catch {
    return undefined;
  }
}

/**
 * Turns reporting off (or back on) for this install, remembered in storage.local. Off: nothing is
 * captured or sent and the waiting events are deleted, in every part of the extension.
 */
export async function setEnabled(enabled: boolean): Promise<void> {
  try {
    const st = state;
    const api = st?.api ?? detectApi();
    if (!enabled) {
      if (st) turnOff(st);
      if (api) forgetStored(api);
      await api?.storage?.local.set({ [ENABLED_KEY]: false });
      return;
    }
    await api?.storage?.local.set({ [ENABLED_KEY]: true });
    // (The storage change listener may have started it again already.)
    if (st && state === st && !st.enabled) init(st.options);
  } catch {
    // never throw into the extension
  }
}

/** False after `setEnabled(false)` (in any part of the extension). */
export async function isEnabled(): Promise<boolean> {
  try {
    const api = state?.api ?? detectApi();
    const got = await api?.storage?.local.get([ENABLED_KEY]);
    return got?.[ENABLED_KEY] !== false;
  } catch {
    return true;
  }
}

const pagerless: {
  init: typeof init;
  capture: typeof capture;
  event: typeof event;
  flush: typeof flush;
  close: typeof close;
  setEnabled: typeof setEnabled;
  isEnabled: typeof isEnabled;
} = { init, capture, event, flush, close, setEnabled, isEnabled };

export default pagerless;
