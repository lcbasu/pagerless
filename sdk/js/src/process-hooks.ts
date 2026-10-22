import { alreadyReported, getClient } from "./global.js";

/**
 * Process hooks for runtimes with a Node-style `process` (Node, Bun, Electron's main process). No
 * `node:` imports here, so the platform-neutral build can use it on Bun. Every hook is written to leave the app's behaviour exactly as it was:
 * - uncaught exceptions still print and exit with code 1 (after up to 2 s to send the report);
 * - unhandled rejections still follow --unhandled-rejections (default: crash like an uncaught error);
 * - SIGTERM/SIGINT still terminate the process unless the app has its own handler;
 * - HTTP and outbound calls are observed through diagnostics_channel, never patched.
 */

const CRASH_FLUSH_MS = 2000;

type Proc = NodeJS.Process;

export function proc(): Proc | undefined {
  const p = (globalThis as { process?: Proc }).process;
  return p && typeof p.on === "function" ? p : undefined;
}

const markReported = alreadyReported;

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

export interface ProcessHookOptions {
  /**
   * What an uncaught error does once reported. "exit" (default) keeps Node's behaviour: print and
   * exit 1. "log" prints and keeps running: Electron's main process, where the default is a dialog
   * and the app stays up.
   */
  crash?: "exit" | "log";
}

/** Exported for tests (driven with a fake process). */
export function installProcessHooks(p: Proc, options: ProcessHookOptions = {}): void {
  let crashing = false;

  const onUncaught = (err: unknown, origin?: string): void => {
    // Someone else handles it when they listen too: their listener decides whether the process lives.
    const alone = p.listenerCount("uncaughtException") <= 1 && !crashing;
    const exits = alone && options.crash !== "log";
    try {
      if (!markReported(err)) {
        // exit: "1" marks a process exit; Pagerless counts repeated exits across restarts as a crash loop.
        const tags: Record<string, string> = { handled: "no", origin: origin ?? "uncaughtException" };
        getClient()?.capture(err, { tags: exits ? { ...tags, exit: "1" } : tags });
      }
    } catch {
      // never throw from here
    }
    if (!alone) return;
    if (!exits) {
      try {
        console.error(err);
      } catch {
        // stderr gone
      }
      return;
    }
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
      if (!markReported(reason))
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
