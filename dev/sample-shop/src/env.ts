import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseEnv } from "node:util";

/** dev/.env.local, written by the seed (ingest key etc.). Git-ignored. */
export const ENV_LOCAL = resolve(dirname(fileURLToPath(import.meta.url)), "../../.env.local");

/** Loads KEY=VALUE pairs without overriding anything already set in the environment. */
export function loadEnvLocal(path = ENV_LOCAL, env: NodeJS.ProcessEnv = process.env): string[] {
  if (!existsSync(path)) return [];
  const parsed = parseEnv(readFileSync(path, "utf8"));
  const loaded: string[] = [];
  for (const [k, v] of Object.entries(parsed)) {
    if (env[k] === undefined && v !== undefined) {
      env[k] = v;
      loaded.push(k);
    }
  }
  return loaded;
}
