import { spawn } from "node:child_process";

/**
 * `npx pagerless connect` runs the repo's own node_modules copy when there is one, and connect itself
 * installs one. Without this, a repo stays on the version it first connected with. So connect asks
 * npm for the newest version and hands over to it. Best effort: offline or slow, it just carries on.
 */

const LATEST = "https://registry.npmjs.org/pagerless/latest";
/** Set on the handed-over run, so it never hands over again. */
export const NO_UPDATE = "PAGERLESS_NO_UPDATE";

/** a < b for x.y.z versions; anything else (a pre-release, garbage) is never newer. */
export function isNewer(latest: string, current: string): boolean {
  const re = /^(\d+)\.(\d+)\.(\d+)$/;
  const x = re.exec(latest);
  const y = re.exec(current);
  if (!x || !y) return false;
  for (let i = 1; i <= 3; i++) if (Number(x[i]) !== Number(y[i])) return Number(x[i]) > Number(y[i]);
  return false;
}

/** The newest published version, or null when npm doesn't answer in time. */
export async function latestVersion(f: typeof fetch, timeoutMs = 1500): Promise<string | null> {
  try {
    const r = await f(LATEST, { signal: AbortSignal.timeout(timeoutMs) });
    if (!r.ok) return null;
    const body: unknown = await r.json();
    const v = typeof body === "object" && body !== null ? (body as { version?: unknown }).version : null;
    return typeof v === "string" ? v : null;
  } catch {
    // Not an alert path: no answer means run the version we have.
    return null;
  }
}

/** Runs `npx pagerless@<version> <argv>` in this terminal and returns its exit code. */
export function handOver(version: string, argv: string[]): Promise<number> {
  return new Promise((done) => {
    const child = spawn("npx", ["--yes", `pagerless@${version}`, ...argv], {
      stdio: "inherit",
      env: { ...process.env, [NO_UPDATE]: "1" },
      shell: process.platform === "win32",
    });
    child.on("error", () => done(-1));
    child.on("exit", (code) => done(code ?? 1));
  });
}
