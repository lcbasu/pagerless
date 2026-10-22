import type { AllowRule } from "./scrub.js";
import type { OutgoingEvent, PagerlessOptions, Tags } from "./types.js";
import { SDK_NAME, SDK_VERSION } from "./version.js";

/** Copied from `Ingest` in @pagerless/schema (dev-only dependency); a test keeps them equal. */
export const INGEST_BASE_URL = "https://events.pagerless.dev";
export const INGEST_PATH = "/v1/events";
export const DEFAULT_EVENTS_URL: string = `${INGEST_BASE_URL}${INGEST_PATH}`;
export const LOCAL_EVENTS_URL = "http://localhost:8787/ingest/v1/events";

export type Runtime =
  | "node"
  | "workerd"
  | "edge-light"
  | "deno"
  | "bun"
  | "electron"
  | "react-native"
  | "browser"
  /** Browser extensions (set by `pagerless/extension`, never detected). */
  | "extension"
  | "unknown";

export interface Config {
  key: string;
  url: string;
  service: string;
  environment: string;
  release: string | undefined;
  tags: Tags;
  windowMs: number;
  heartbeatMs: number;
  heartbeat: boolean;
  maxPatterns: number;
  maxRoutes: number;
  maxQueue: number;
  allow: readonly AllowRule[];
  scrubPatterns: readonly RegExp[];
  beforeSend: ((event: OutgoingEvent) => OutgoingEvent | null) | undefined;
  debug: boolean;
  deployMarker: boolean;
  timers: boolean;
  timeoutMs: number;
  runtime: Runtime;
}

type EnvSource = Record<string, unknown>;

function processEnv(): EnvSource | undefined {
  try {
    const p = (globalThis as { process?: { env?: EnvSource } }).process;
    return p?.env;
  } catch {
    return undefined;
  }
}

export function readEnv(name: string, source?: EnvSource): string | undefined {
  try {
    const fromSource = source?.[name];
    if (typeof fromSource === "string" && fromSource !== "") return fromSource;
    const fromProcess = processEnv()?.[name];
    if (typeof fromProcess === "string" && fromProcess !== "") return fromProcess;
  } catch {
    // A hostile or proxied env object must never break the app.
  }
  return undefined;
}

function firstEnv(names: readonly string[], source?: EnvSource): string | undefined {
  for (const n of names) {
    const v = readEnv(n, source);
    if (v) return v;
  }
  return undefined;
}

/** Commit or deployment id, from the host's own variables. */
export const RELEASE_VARS: readonly string[] = [
  "PAGERLESS_RELEASE",
  "VERCEL_GIT_COMMIT_SHA",
  "RAILWAY_GIT_COMMIT_SHA",
  "RAILWAY_DEPLOYMENT_ID",
  "RENDER_GIT_COMMIT",
  "HEROKU_SLUG_COMMIT",
  "HEROKU_RELEASE_VERSION",
  "CF_PAGES_COMMIT_SHA",
  "WORKERS_CI_COMMIT_SHA",
  "COMMIT_REF",
  "FLY_IMAGE_REF",
  "K_REVISION",
  "SOURCE_VERSION",
  "GITHUB_SHA",
  "COMMIT_SHA",
];

const SERVICE_VARS: readonly string[] = [
  "PAGERLESS_SERVICE",
  "RAILWAY_SERVICE_NAME",
  "RENDER_SERVICE_NAME",
  "K_SERVICE",
  "FLY_APP_NAME",
  "HEROKU_APP_NAME",
  "npm_package_name",
];

const ENV_VARS: readonly string[] = ["PAGERLESS_ENV", "VERCEL_ENV", "RAILWAY_ENVIRONMENT_NAME", "NODE_ENV"];

export function detectRuntime(): Runtime {
  try {
    const g = globalThis as {
      EdgeRuntime?: unknown;
      Deno?: unknown;
      Bun?: unknown;
      navigator?: { userAgent?: string; product?: string };
      process?: { versions?: { node?: string; electron?: string }; type?: string };
      window?: unknown;
    };
    if (typeof g.EdgeRuntime === "string") return "edge-light";
    if (g.navigator?.userAgent === "Cloudflare-Workers") return "workerd";
    if (g.Deno !== undefined) return "deno";
    if (g.Bun !== undefined) return "bun";
    if (g.navigator?.product === "ReactNative") return "react-native";
    // Electron's main process (a renderer with node integration reports itself as "renderer").
    if (typeof g.process?.versions?.electron === "string" && g.process.type === "browser") return "electron";
    if (typeof g.process?.versions?.node === "string") return "node";
    if (g.window !== undefined) return "browser";
  } catch {
    // fall through
  }
  return "unknown";
}

/** PAGERLESS_ENDPOINT is the full events URL; a bare origin is forgiven and gets the events path. */
export function ingestUrl(endpoint: string): string {
  const trimmed = endpoint.trim();
  try {
    const u = new URL(trimmed);
    if (u.pathname === "/" || u.pathname === "") return `${u.origin}${INGEST_PATH}`;
    return u.toString();
  } catch {
    return DEFAULT_EVENTS_URL;
  }
}

function positive(n: number | undefined, fallback: number, max = Number.MAX_SAFE_INTEGER): number {
  return typeof n === "number" && Number.isFinite(n) && n > 0 ? Math.min(Math.floor(n), max) : fallback;
}

/** Returns null when the SDK should stay off (no key, or disabled). */
export function resolveConfig(options: PagerlessOptions = {}): Config | null {
  const src = options.envSource;
  if (options.enabled === false || readEnv("PAGERLESS_DISABLED", src) === "1") return null;
  const key = options.key ?? readEnv("PAGERLESS_KEY", src);
  if (!key) return null;
  const runtime = detectRuntime();
  const serverRuntime = runtime === "node" || runtime === "bun" || runtime === "deno" || runtime === "electron";
  return {
    key,
    url: ingestUrl(options.endpoint ?? readEnv("PAGERLESS_ENDPOINT", src) ?? DEFAULT_EVENTS_URL),
    service: (options.service ?? firstEnv(SERVICE_VARS, src) ?? "app").slice(0, 100),
    environment: (options.environment ?? firstEnv(ENV_VARS, src) ?? "production").slice(0, 40),
    release: (options.release ?? firstEnv(RELEASE_VARS, src))?.slice(0, 100),
    tags: { ...options.tags },
    windowMs: positive(options.windowMs, 10_000, 3_600_000),
    heartbeatMs: positive(options.heartbeatMs, 60_000),
    heartbeat: options.heartbeat ?? true,
    maxPatterns: positive(options.maxPatterns, 1000),
    maxRoutes: positive(options.maxRoutes, 200),
    maxQueue: positive(options.maxQueue, 1000),
    allow: options.allow ?? [],
    scrubPatterns: options.scrubPatterns ?? [],
    beforeSend: options.beforeSend,
    debug: options.debug ?? readEnv("PAGERLESS_DEBUG", src) === "1",
    deployMarker: options.deployMarker ?? true,
    timers: options.timers ?? serverRuntime,
    timeoutMs: positive(options.timeoutMs, 5000),
    runtime,
  };
}

export function sdkTags(runtime: Runtime): Tags {
  if (runtime === "extension") return { sdk: `${SDK_NAME}/${SDK_VERSION} (extension)`, runtime };
  return { sdk: `${SDK_NAME}/${SDK_VERSION}`, runtime };
}
