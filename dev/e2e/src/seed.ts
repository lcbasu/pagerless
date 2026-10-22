import { spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { parseEnv } from "node:util";
import { ENV_LOCAL, REPO_ROOT } from "./config.js";

/** Runs the real dev seed (`pnpm --filter @pagerless/seed seed`) and returns its exit code and output. */
export function runSeed(timeoutMs = 120_000): Promise<{ code: number | null; output: string }> {
  return new Promise((resolveP, reject) => {
    const child = spawn("pnpm", ["--silent", "--filter", "@pagerless/seed", "seed"], {
      cwd: REPO_ROOT,
      env: process.env,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let output = "";
    child.stdout.on("data", (b: Buffer) => {
      output += b.toString();
    });
    child.stderr.on("data", (b: Buffer) => {
      output += b.toString();
    });
    const timer = setTimeout(() => {
      child.kill("SIGTERM");
      reject(new Error(`seed did not finish within ${timeoutMs / 1000}s:\n${output}`));
    }, timeoutMs);
    child.on("error", (e) => {
      clearTimeout(timer);
      reject(e);
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      resolveP({ code, output });
    });
  });
}

export type SeededEnv = {
  projectId: string;
  connectionId: string;
  mayaPersonId: string;
  samPersonId: string;
  /** The shop's ingest key (Bearer for /ingest/v1/events). */
  ingestKey: string;
};

/** What the seed wrote to dev/.env.local for the shop and for this harness. */
export function readSeededEnv(path = ENV_LOCAL): SeededEnv {
  if (!existsSync(path)) throw new Error(`${path} is missing: the seed has not run`);
  const e = parseEnv(readFileSync(path, "utf8"));
  const need = (k: string): string => {
    const v = e[k];
    if (!v) throw new Error(`${k} missing from ${path} (dev/seed writes it)`);
    return v;
  };
  return {
    projectId: need("PAGERLESS_PROJECT_ID"),
    connectionId: need("SEED_CONNECTION_ID"),
    mayaPersonId: need("SEED_MAYA_PERSON_ID"),
    samPersonId: need("SEED_SAM_PERSON_ID"),
    ingestKey: need("PAGERLESS_KEY"),
  };
}
