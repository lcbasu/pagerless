import type { Client } from "../client.js";
import { close, getClient, init as initClient } from "../global.js";
import { installNode } from "../node.js";
import type { PagerlessOptions } from "../types.js";

/**
 * `pagerless/electron`, in the main process:
 *
 *   import { app } from "electron";
 *   import { init as initPagerless } from "pagerless/electron";
 *   initPagerless({ app });
 *
 * Reports uncaught errors and rejections in the main process (printed, and the app keeps running,
 * as Electron does by default, minus its dialog), renderer and child processes that crash, and
 * failing outbound calls; sends what is left before quitting. No heartbeats or deploy markers: a
 * closed app is not an outage. Renderers use "pagerless/electron/renderer".
 */

interface GoneDetails {
  reason?: string;
  exitCode?: number;
  type?: string;
  name?: string;
}

/** The parts of Electron's `app` this uses. */
export interface ElectronAppLike {
  on(event: string, listener: (...args: unknown[]) => void): unknown;
  getVersion?: () => string;
  getName?: () => string;
}

export interface ElectronOptions extends PagerlessOptions {
  /** Electron's `app`: crashed renderers and child processes are reported, and the release is its version. */
  app?: ElectronAppLike;
}

/** Exit reasons that are not crashes. */
const CLEAN = new Set(["clean-exit", "killed"]);

export function watchApp(app: ElectronAppLike): void {
  const gone = (what: string, details: GoneDetails | undefined): void => {
    const reason = details?.reason ?? "unknown";
    if (CLEAN.has(reason)) return;
    getClient()?.event({
      title: `${what} ${reason === "crashed" ? "crashed" : `stopped (${reason})`}`,
      severity: "tell",
      tags: {
        process: what.toLowerCase().replace(/\s+/g, "_"),
        reason,
        ...(details?.exitCode !== undefined ? { exit_code: String(details.exitCode) } : {}),
      },
    });
  };
  app.on("render-process-gone", ((_event: unknown, _contents: unknown, details?: GoneDetails) =>
    gone("Renderer process", details)) as (...args: unknown[]) => void);
  app.on("child-process-gone", ((_event: unknown, details?: GoneDetails) =>
    gone(details?.name ?? `${details?.type ?? "Child"} process`, details)) as (...args: unknown[]) => void);
  // Electron quits without waiting on promises; send what is queued as it starts to.
  app.on("before-quit", (() => void close(1500)) as (...args: unknown[]) => void);
}

export function init(options: ElectronOptions = {}): Client | undefined {
  const { app, ...rest } = options;
  let release = rest.release;
  try {
    release ??= app?.getVersion?.();
  } catch {
    release = undefined;
  }
  const client = initClient({
    heartbeat: false,
    deployMarker: false,
    ...rest,
    ...(release ? { release } : {}),
    tags: { process: "main", ...rest.tags },
  });
  if (!client) return undefined;
  installNode({ crash: "log" });
  try {
    if (app) watchApp(app);
  } catch {
    // An unexpected app shape leaves it as it was.
  }
  return client;
}

export default init;
