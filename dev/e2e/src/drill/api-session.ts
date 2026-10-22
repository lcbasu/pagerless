import { execFile, spawn } from "node:child_process";
import { existsSync, mkdirSync, openSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { promisify } from "node:util";
import { DATA_DIR, REPO_ROOT, urls } from "../config.js";
import { waitFor } from "../poll.js";

/**
 * Drills need to break the api session (wrangler dev: api + ingest + core + deliver on :8787) on
 * purpose: freeze it ("core down"), or restart it with core pointed at a dead AI. Everything here
 * is undone by the drill's afterAll; a restarted session runs detached with its log in
 * dev/e2e/.data/api-session.log (make dev's own api piece is the one it replaces).
 */

const run = promisify(execFile);
const port = Number(new URL(urls.api).port);
export const CORE_DEV_VARS = resolve(REPO_ROOT, "cloud/core/.dev.vars");
const MARK_START = "# >>> make drill (removed when the drill ends)";
const MARK_END = "# <<< make drill";

/** Pids listening on the api port (the workerd running every worker of the session). */
export async function listenerPids(): Promise<number[]> {
  try {
    const { stdout } = await run("lsof", ["-t", "-nP", `-iTCP:${port}`, "-sTCP:LISTEN"]);
    return stdout
      .split("\n")
      .map((s) => Number(s.trim()))
      .filter((n) => Number.isInteger(n) && n > 0);
  } catch {
    return []; // lsof exits 1 when nothing listens
  }
}

async function parentOf(pid: number): Promise<{ ppid: number; command: string } | null> {
  try {
    const { stdout } = await run("ps", ["-o", "ppid=,command=", "-p", String(pid)]);
    const m = /^\s*(\d+)\s+(.*)$/.exec(stdout.trim());
    return m?.[1] && m[2] !== undefined ? { ppid: Number(m[1]), command: m[2] } : null;
  } catch {
    return null;
  }
}

/** The `wrangler dev` process that owns a listener, found by walking up the parent chain. */
async function wranglerOf(pid: number): Promise<number | null> {
  let cur = pid;
  for (let i = 0; i < 8 && cur > 1; i++) {
    const info = await parentOf(cur);
    if (!info) return null;
    if (/wrangler(\.js)? dev\b/.test(info.command) || /bin\/wrangler\.js dev/.test(info.command)) return cur;
    cur = info.ppid;
  }
  return null;
}

/** SIGSTOP / SIGCONT the session: it stops answering but keeps its sockets, like a hung region. */
export async function freeze(): Promise<number[]> {
  const pids = await listenerPids();
  if (pids.length === 0) throw new Error(`nothing listens on :${port}; is make dev running?`);
  for (const p of pids) process.kill(p, "SIGSTOP");
  return pids;
}
export function thaw(pids: number[]): void {
  for (const p of pids) {
    try {
      process.kill(p, "SIGCONT");
    } catch {
      // already gone
    }
  }
}

export async function stopSession(): Promise<void> {
  const pids = await listenerPids();
  for (const p of pids) {
    const owner = (await wranglerOf(p)) ?? p;
    try {
      process.kill(owner, "SIGINT");
    } catch {
      // already gone
    }
  }
  await waitFor(listenerPids, (l) => l.length === 0, { what: `:${port} to be free`, timeoutMs: 30_000 });
}

export async function startSession(): Promise<void> {
  mkdirSync(DATA_DIR, { recursive: true });
  const log = openSync(resolve(DATA_DIR, "api-session.log"), "a");
  const child = spawn("pnpm", ["--silent", "--filter", "@pagerless/api", "dev"], {
    cwd: REPO_ROOT,
    detached: true,
    stdio: ["ignore", log, log],
    env: process.env,
  });
  child.unref();
  await waitFor(
    async () => (await fetch(`${urls.api}/health`, { signal: AbortSignal.timeout(2000) })).ok,
    (ok) => ok,
    { what: "the api session to answer /health", timeoutMs: 120_000, intervalMs: 1000 },
  );
}

/** Sets extra vars for pl-core (read at session start) inside a marked block of cloud/core/.dev.vars. */
export function setCoreVars(vars: Record<string, string>): void {
  const base = stripDrillBlock(existsSync(CORE_DEV_VARS) ? readFileSync(CORE_DEV_VARS, "utf8") : "");
  const block = [MARK_START, ...Object.entries(vars).map(([k, v]) => `${k}=${v}`), MARK_END].join("\n");
  writeFileSync(CORE_DEV_VARS, `${base.replace(/\n*$/, "\n")}${block}\n`, { mode: 0o600 });
}

export function clearCoreVars(): boolean {
  if (!existsSync(CORE_DEV_VARS)) return false;
  const text = readFileSync(CORE_DEV_VARS, "utf8");
  const clean = stripDrillBlock(text);
  if (clean === text) return false;
  writeFileSync(CORE_DEV_VARS, clean, { mode: 0o600 });
  return true;
}

export function stripDrillBlock(text: string): string {
  const start = text.indexOf(MARK_START);
  if (start < 0) return text;
  const endAt = text.indexOf(MARK_END, start);
  const end = endAt < 0 ? text.length : endAt + MARK_END.length;
  return `${text.slice(0, start)}${text.slice(end).replace(/^\n/, "")}`;
}
