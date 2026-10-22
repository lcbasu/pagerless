#!/usr/bin/env node
// Deploys Pagerless to Cloudflare with the operator's own `wrangler login` (P-2b): no API token, no
// Terraform state credentials, no secrets file. Safe to rerun: it creates what is missing and
// redeploys the rest.
//
//   make deploy-prod             create pl-prod-* resources if missing, deploy every Worker, the web
//                                app and the marketing site, generate platform secrets once, smoke-test
//                                the public origins, tell IndexNow which marketing pages changed
//   make prod-secrets            (in your own terminal) type the third-party keys into wrangler prompts
//   WATCHDOG=1 make deploy-prod  also deploy the watchdog (needs its secrets; see README)
import { execFileSync, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { customDomains, deployPlan, namesFor, PACKAGE_DIR, parseJsonc, renderConfig, SECRETS } from "./render.mjs";

const ROOT = resolve(fileURLToPath(import.meta.url), "../../..");
const envName = process.argv[2] ?? "prod";
const cfg = JSON.parse(readFileSync(join(ROOT, "infra", `${envName}.json`), "utf8"));
const withWatchdog = process.env.WATCHDOG === "1";
const names = namesFor(cfg.env);
const prefix = `pl-${cfg.env}`;

function fail(msg) {
  console.error(`\n✗ ${msg}`);
  process.exit(1);
}
const step = (msg) => console.log(`\n▸ ${msg}`);
const wenv = { ...process.env, CLOUDFLARE_ACCOUNT_ID: cfg.accountId };
delete wenv.CLOUDFLARE_API_TOKEN; // always the operator's own wrangler login

/** wrangler from cloud/core's install (same version everywhere); `cwd` for package-relative paths. */
function wrangler(args, { cwd = join(ROOT, "cloud/core"), capture = false, input } = {}) {
  const r = spawnSync("pnpm", ["exec", "wrangler", ...args], {
    cwd,
    env: wenv,
    encoding: "utf8",
    input,
    stdio: capture || input !== undefined ? ["pipe", "pipe", "pipe"] : "inherit",
  });
  if (r.status !== 0) {
    if (capture) process.stderr.write(r.stderr ?? "");
    fail(`wrangler ${args.slice(0, 3).join(" ")} failed`);
  }
  return r.stdout ?? "";
}

// ---------------------------------------------------------------- who

step("Checking the wrangler login");
const who = wrangler(["whoami"], { capture: true });
if (!who.includes(cfg.accountId)) fail(`wrangler is not logged in to account ${cfg.accountId}. Run: npx wrangler login`);

// ---------------------------------------------------------------- resources (idempotent)

step("Resources: KV, queues, audit bucket");
const kvList = JSON.parse(wrangler(["kv", "namespace", "list"], { capture: true }).replace(/^[^[]*/, ""));
let kv = kvList.find((n) => n.title === `${prefix}-keys`);
if (!kv) {
  wrangler(["kv", "namespace", "create", `${prefix}-keys`], { capture: true });
  kv = JSON.parse(wrangler(["kv", "namespace", "list"], { capture: true }).replace(/^[^[]*/, "")).find((n) => n.title === `${prefix}-keys`);
  if (!kv) fail(`KV namespace ${prefix}-keys was not created`);
  console.log(`  + KV ${prefix}-keys`);
} else console.log(`  = KV ${prefix}-keys`);

const queues = wrangler(["queues", "list"], { capture: true });
for (const [q, secs] of [
  [`${prefix}-ingest-events`, cfg.ingestQueueRetentionSeconds],
  [`${prefix}-ingest-events-dlq`, cfg.dlqRetentionSeconds],
]) {
  if (new RegExp(`\\s${q}\\s`).test(queues)) console.log(`  = queue ${q}`);
  else {
    wrangler(["queues", "create", q, "--message-retention-period-secs", String(secs)], { capture: true });
    console.log(`  + queue ${q}`);
  }
}

const audit = `${prefix}-audit`;
const buckets = wrangler(["r2", "bucket", "list"], { capture: true });
if (new RegExp(`name:\\s+${audit}\\s`).test(`${buckets}\n`)) console.log(`  = R2 ${audit}`);
else {
  wrangler(["r2", "bucket", "create", audit], { capture: true });
  // Lifecycle: drop stale multipart uploads after a day; move old entries to Infrequent Access.
  wrangler(["r2", "bucket", "lifecycle", "add", audit, "abort-stale-multipart", "", "--abort-multipart-days", "1", "-y"], { capture: true });
  wrangler(["r2", "bucket", "lifecycle", "add", audit, "infrequent-access", "", "--ia-transition-days", String(cfg.auditIaAfterDays), "-y"], { capture: true });
  // WORM: the hash-chained audit log can't be deleted or rewritten inside the window, by anyone.
  wrangler(["r2", "bucket", "lock", "add", audit, "audit-worm", "", "--retention-days", String(cfg.auditLockDays), "-y"], { capture: true });
  console.log(`  + R2 ${audit} (lifecycle; ${cfg.auditLockDays}-day lock)`);
}

// ---------------------------------------------------------------- configs

const domains = customDomains(cfg);
const webHost = cfg.hosts?.app ?? `${names.web}.${cfg.workersSubdomain}.workers.dev`;
const ctx = {
  domain: cfg.domain,
  domains,
  env: cfg.env,
  names,
  kvKeysId: kv.id,
  ingestQueue: `${prefix}-ingest-events`,
  ingestDlq: `${prefix}-ingest-events-dlq`,
  auditBucket: audit,
  webHost,
  watchdogHost: `${names.watchdog}.${cfg.workersSubdomain}.workers.dev`,
  workersDev: true,
  inputs: { EMAIL_FROM: cfg.emailFrom, APNS_BUNDLE_ID: cfg.apnsBundleId },
};

function writeConfig(svc, opts) {
  const dir = join(ROOT, PACKAGE_DIR[svc]);
  const base = parseJsonc(readFileSync(join(dir, "wrangler.jsonc"), "utf8"));
  const file = `wrangler.${cfg.env}.generated.json`;
  writeFileSync(join(dir, file), `${JSON.stringify(renderConfig(svc, base, ctx, opts), null, 2)}\n`);
  return file;
}

// ---------------------------------------------------------------- generated secrets

const secretNames = (worker) => JSON.parse(wrangler(["secret", "list", "--name", worker, "--format", "json"], { capture: true }) || "[]").map((s) => s.name);

/** Keychain backup: the master key must outlive any Worker; losing it orphans every customer secret. */
function keychainSave(account, value) {
  spawnSync("security", ["add-generic-password", "-U", "-s", `pagerless-${cfg.env}`, "-a", account, "-w", value], { stdio: "ignore" });
}

function ensureGenerated(svc) {
  const want = (SECRETS[svc] ?? []).filter((s) => s.by === "generated");
  if (want.length === 0) return;
  const have = new Set(secretNames(names[svc]));
  const fresh = {};
  for (const s of want) if (!have.has(s.name)) fresh[s.name] = randomBytes(s.bytes).toString(s.name === "SECRETS_MASTER_KEY" ? "base64" : "base64url");
  if (Object.keys(fresh).length === 0) return console.log(`  = generated secrets on ${names[svc]}`);
  const dir = mkdtempSync(join(tmpdir(), "pl-secrets-"));
  try {
    writeFileSync(join(dir, "s.json"), JSON.stringify(fresh), { mode: 0o600 });
    wrangler(["secret", "bulk", join(dir, "s.json"), "--name", names[svc]], { capture: true });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  for (const [k, v] of Object.entries(fresh)) keychainSave(`${names[svc]}/${k}`, v);
  console.log(`  + ${Object.keys(fresh).join(", ")} on ${names[svc]} (backup: Keychain "pagerless-${cfg.env}")`);
}

// ---------------------------------------------------------------- build + deploy

step("Building the web app and the marketing site");
execFileSync("pnpm", ["--filter", "@pagerless/web", "build"], { cwd: ROOT, stdio: ["ignore", "ignore", "inherit"] });
execFileSync("pnpm", ["--filter", "@pagerless/site", "build"], { cwd: ROOT, stdio: ["ignore", "inherit", "inherit"] });
const indexnow = (cmd) => spawnSync(process.execPath, [join(ROOT, "apps/site/scripts/indexnow.mjs"), cmd], { cwd: ROOT, stdio: "inherit" });
if (cfg.domain) indexnow("snapshot"); // the live sitemap, before this deploy replaces it

const done = new Set();
for (const { service, withoutServices } of deployPlan({ withWatchdog })) {
  step(`Deploying ${names[service]}${withoutServices ? " (first pass, before deliver exists)" : ""}`);
  const file = writeConfig(service, { withoutServices });
  wrangler(["deploy", "-c", file], { cwd: join(ROOT, PACKAGE_DIR[service]) });
  if (!done.has(service)) {
    ensureGenerated(service);
    done.add(service);
  }
}

// ---------------------------------------------------------------- smoke test

step(`Smoke test https://${webHost}`);
/** New custom domains need a minute or two for DNS and certificates, so each check retries ~2 minutes. */
async function check(url, ok, label, init) {
  const full = url.startsWith("https://") ? url : `https://${webHost}${url}`;
  for (let i = 0; i < 40; i++) {
    const r = await fetch(full, init).catch(() => null);
    if (r && ok(r)) return console.log(`  ✓ ${label}`);
    await new Promise((res) => setTimeout(res, 3000));
  }
  fail(`smoke test failed: ${label}`);
}
await check("/health", (r) => r.status === 200, "api answers through the web origin (/health)");
await check("/", (r) => r.status === 200 && (r.headers.get("content-type") ?? "").includes("text/html"), "web app is served (/)");
await check("/home", (r) => r.status === 200, "app routes fall back to the app (/home)");
await check("/v1/me", (r) => r.status === 401, "signed-out /v1/me is refused (401)");
if (cfg.hosts?.events)
  await check(`https://${cfg.hosts.events}/v1/events`, (r) => r.status === 401, `${cfg.hosts.events} takes events (no key: 401)`, {
    method: "POST",
    body: "{}",
  });
if (cfg.domain) {
  const site = `https://${cfg.domain}`;
  await check(`${site}/`, (r) => r.status === 200 && (r.headers.get("content-type") ?? "").includes("text/html"), `${cfg.domain} serves the marketing site`);
  await check(`${site}/pricing`, (r) => r.status === 200, `${cfg.domain}/pricing is prerendered`);
  await check(`${site}/llms.txt`, (r) => r.status === 200, `${cfg.domain}/llms.txt`);
  await check(`${site}/nope-404`, (r) => r.status === 404, `${cfg.domain} answers unknown pages with 404`);
  await check(
    `${site}/login`,
    (r) => r.status === 301 && r.headers.get("location") === `https://${webHost}/login`,
    `${cfg.domain}/login moves to ${webHost}`,
    { redirect: "manual" },
  );
  indexnow("submit");
}

// ---------------------------------------------------------------- what you still have to type

const todo = [];
for (const [svc, list] of Object.entries(SECRETS)) {
  if (svc === "watchdog" && !withWatchdog) continue;
  const have = new Set(secretNames(names[svc]));
  for (const s of list) if (s.by === "you" && !have.has(s.name)) todo.push(`${names[svc]} ${s.name}: ${s.note}`);
}
console.log(`\n✓ Pagerless ${cfg.env} is live: https://${webHost}`);
console.log(`  Apps send to: ${cfg.hosts?.events ? `https://${cfg.hosts.events}/v1/events (the SDK default)` : `https://${webHost}/ingest/v1/events (PAGERLESS_ENDPOINT)`}`);
if (todo.length) console.log(`\n  Not set yet (run \`make prod-secrets\` in your terminal):\n    ${todo.join("\n    ")}`);
