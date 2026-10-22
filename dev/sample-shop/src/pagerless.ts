import { createHash, randomBytes } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import type { Logger } from "@pagerless/dev-kit";
import { Ingest, IngestBatch, type IngestEvent } from "@pagerless/schema";

/**
 * Thin wrapper over the `pagerless` SDK (sdk/js). The shop does what a customer does:
 * `import "pagerless/auto"`. Until sdk/js lands, a minimal local reporter speaks the same
 * wire format (IngestBatch → Ingest.localEventsUrl, Bearer PAGERLESS_KEY), so the rest of the
 * stack can be exercised today. When the SDK appears it is picked up with no change here.
 */

export type ErrorContext = { route: string; status: number; release: string };

export interface Reporter {
  readonly mode: "sdk" | "local" | "off";
  captureError(err: Error, ctx: ErrorContext): void;
  flush(): Promise<void>;
  stop(): Promise<void>;
}

type Importer = (specifier: string) => Promise<Record<string, unknown>>;

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");

function isNotFound(e: unknown): boolean {
  const code = (e as { code?: string } | null)?.code;
  return code === "ERR_MODULE_NOT_FOUND" || code === "ERR_PACKAGE_PATH_NOT_EXPORTED" || code === "MODULE_NOT_FOUND";
}

/** Resolves `pagerless/<sub>` from the shop's deps, else straight from sdk/js in this repo. */
async function importSdk(
  sub: "auto" | "",
  importer: Importer,
  repoRoot: string,
): Promise<Record<string, unknown> | null> {
  const bare = sub ? `pagerless/${sub}` : "pagerless";
  try {
    return await importer(bare);
  } catch (e) {
    if (!isNotFound(e)) throw e; // The SDK exists but crashed while loading: that is a real bug, surface it.
  }
  const pkgPath = resolve(repoRoot, "sdk/js/package.json");
  if (!existsSync(pkgPath)) return null;
  const pkg = JSON.parse(readFileSync(pkgPath, "utf8")) as { name?: string; exports?: Record<string, unknown> };
  if (pkg.name !== "pagerless") return null;
  const entry = pickExport(pkg.exports?.[sub ? `./${sub}` : "."]);
  if (!entry) return null;
  return importer(pathToFileURL(resolve(dirname(pkgPath), entry)).href);
}

function pickExport(e: unknown): string | null {
  if (typeof e === "string") return e;
  if (e && typeof e === "object") {
    const o = e as Record<string, unknown>;
    // Node conditions first: sdk/js lists the edge build (no flush timer) under the plain "import" key.
    for (const k of ["node", "import", "default"]) {
      const v = pickExport(o[k]);
      if (v) return v;
    }
  }
  return null;
}

export type ReporterConfig = {
  key: string | null;
  endpoint: string;
  service: string;
  env: string;
  fetch: typeof fetch;
  now: () => number;
  log: Logger;
  windowMs?: number;
  heartbeatMs?: number;
  importer?: Importer;
  repoRoot?: string;
};

export async function createReporter(cfg: ReporterConfig): Promise<Reporter> {
  const importer = cfg.importer ?? ((s: string) => import(s) as Promise<Record<string, unknown>>);
  const auto = await importSdk("auto", importer, cfg.repoRoot ?? REPO_ROOT);
  if (auto) {
    const main = (await importSdk("", importer, cfg.repoRoot ?? REPO_ROOT)) ?? {};
    const capture = ["captureError", "captureException", "capture"]
      .map((n) => main[n] ?? auto[n])
      .find((f): f is (err: Error, ctx?: unknown) => unknown => typeof f === "function");
    const flush = [main.flush, auto.flush].find((f): f is () => Promise<void> => typeof f === "function");
    cfg.log(`pagerless SDK loaded (pagerless/auto)${capture ? "" : "; relying on its auto-instrumentation"}`);
    return {
      mode: "sdk",
      captureError: (err, ctx) => {
        capture?.(err, { route: ctx.route, status: ctx.status, release: ctx.release });
      },
      flush: async () => {
        await flush?.();
      },
      stop: async () => {
        await flush?.();
      },
    };
  }
  if (!cfg.key) {
    cfg.log("WARN PAGERLESS_KEY is not set (run the seed); error reporting is OFF");
    return { mode: "off", captureError: () => {}, flush: async () => {}, stop: async () => {} };
  }
  cfg.log(`pagerless SDK not built yet; using the local reporter → ${cfg.endpoint}`);
  return new LocalReporter({ ...cfg, key: cfg.key });
}

const MAX_PENDING = 5000;

/** Window-aggregated reporter matching what pagerless/auto sends: one event per fingerprint per window. */
export class LocalReporter implements Reporter {
  readonly mode = "local" as const;
  private window = new Map<string, IngestEvent>();
  private pending: IngestEvent[] = [];
  private readonly timers: NodeJS.Timeout[] = [];
  private sending: Promise<void> = Promise.resolve();

  constructor(private readonly cfg: ReporterConfig & { key: string }) {
    const w = cfg.windowMs ?? 1000;
    if (w > 0) this.timers.push(setInterval(() => void this.flush(), w).unref());
    const hb = cfg.heartbeatMs ?? 30_000;
    if (hb > 0) this.timers.push(setInterval(() => this.heartbeat(), hb).unref());
  }

  captureError(err: Error, ctx: ErrorContext): void {
    const fingerprint = fingerprintOf(err.name, ctx.route);
    const existing = this.window.get(fingerprint);
    if (existing) {
      existing.count += 1;
      return;
    }
    this.window.set(fingerprint, {
      ...this.base("error"),
      release: ctx.release,
      fingerprint,
      route: ctx.route,
      status: ctx.status,
      count: 1,
      window_s: Math.max(1, Math.round((this.cfg.windowMs ?? 1000) / 1000)),
      error: { type: err.name, message: err.message.slice(0, 2000) },
    });
  }

  heartbeat(): void {
    this.pending.push({ ...this.base("heartbeat"), count: 1 });
  }

  /** Moves the current window into the send queue and sends it. Failed sends stay queued (bounded). */
  flush(): Promise<void> {
    this.pending.push(...this.window.values());
    this.window = new Map();
    if (this.pending.length > MAX_PENDING) {
      const dropped = this.pending.length - MAX_PENDING;
      this.pending.splice(0, dropped);
      this.cfg.log("ERROR ingest backlog full; dropped oldest events", { dropped });
    }
    this.sending = this.sending.then(() => this.send());
    return this.sending;
  }

  async stop(): Promise<void> {
    for (const t of this.timers) clearInterval(t);
    await this.flush();
  }

  private async send(): Promise<void> {
    while (this.pending.length > 0) {
      const events = this.pending.slice(0, 500);
      const batch = IngestBatch.parse({ events });
      try {
        const res = await this.cfg.fetch(this.cfg.endpoint, {
          method: "POST",
          headers: { "content-type": "application/json", authorization: `Bearer ${this.cfg.key}` },
          body: JSON.stringify(batch),
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
      } catch (e) {
        this.cfg.log("ERROR could not send events to Pagerless ingest; will retry", {
          endpoint: this.cfg.endpoint,
          events: events.length,
          error: e instanceof Error ? e.message : String(e),
        });
        return;
      }
      this.pending.splice(0, events.length);
    }
  }

  private base(type: IngestEvent["type"]) {
    return {
      v: 1 as const,
      id: randomBytes(12).toString("hex"),
      type,
      ts: this.cfg.now(),
      service: this.cfg.service,
      env: this.cfg.env,
    };
  }
}

export function fingerprintOf(errorType: string, route: string): string {
  return createHash("sha256").update(`${errorType}\n${route}`).digest("hex").slice(0, 32);
}

export const DEFAULT_ENDPOINT = Ingest.localEventsUrl;
