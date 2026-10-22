#!/usr/bin/env node
// Run this yourself, in your own terminal: `make prod-secrets`. For every third-party key a deployed
// Worker still lacks, wrangler asks you for it (hidden input) and stores it as a Worker secret. Keys
// go from your keyboard to Cloudflare: never into a file, this repo, a log or a chat.
//   make prod-secrets ALL=1     ask again for every key, even the ones already set (rotation)
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline/promises";
import { fileURLToPath } from "node:url";
import { namesFor, SECRETS } from "./render.mjs";

const ROOT = resolve(fileURLToPath(import.meta.url), "../../..");
const cfg = JSON.parse(readFileSync(join(ROOT, "infra", `${process.argv[2] ?? "prod"}.json`), "utf8"));
const names = namesFor(cfg.env);
const all = process.env.ALL === "1";
const withWatchdog = process.env.WATCHDOG === "1";
const env = { ...process.env, CLOUDFLARE_ACCOUNT_ID: cfg.accountId };
delete env.CLOUDFLARE_API_TOKEN;
const cwd = join(ROOT, "cloud/core");

const w = (args, opts = {}) => spawnSync("pnpm", ["exec", "wrangler", ...args], { cwd, env, encoding: "utf8", ...opts });
const have = (worker) => {
  const r = w(["secret", "list", "--name", worker, "--format", "json"], { stdio: ["ignore", "pipe", "ignore"] });
  return r.status === 0 ? new Set(JSON.parse(r.stdout || "[]").map((s) => s.name)) : null;
};

const rl = createInterface({ input: process.stdin, output: process.stdout });
for (const [svc, list] of Object.entries(SECRETS)) {
  if (svc === "watchdog" && !withWatchdog) continue;
  const worker = names[svc];
  const set = have(worker);
  if (!set) {
    console.log(`\n${worker} isn't deployed yet: run make deploy-prod first.`);
    continue;
  }
  for (const s of list.filter((x) => x.by === "you" && (all || !set.has(x.name)))) {
    console.log(`\n${worker} · ${s.name} — ${s.note}`);
    const skip = (await rl.question("  Set it now? [Y/n] ")).trim().toLowerCase() === "n";
    if (skip) continue;
    if (s.file) {
      const raw = (await rl.question("  Path to the file: ")).trim().replace(/^~(?=\/)/, homedir());
      if (!existsSync(raw)) {
        console.log("  No file there; skipped.");
        continue;
      }
      const r = w(["secret", "put", s.name, "--name", worker], { input: readFileSync(raw, "utf8"), stdio: ["pipe", "inherit", "inherit"] });
      console.log(r.status === 0 ? "  ✓ stored" : "  ✗ failed");
    } else {
      rl.pause();
      // wrangler asks for the value itself, hidden, straight from your terminal.
      const r = w(["secret", "put", s.name, "--name", worker], { stdio: "inherit" });
      rl.resume();
      console.log(r.status === 0 ? "  ✓ stored" : "  ✗ failed");
    }
  }
}
rl.close();
console.log("\nDone. Secrets take effect on the Workers' next request; no redeploy needed.");
