#!/usr/bin/env node
// Deploys Pagerless to a Cloudflare environment, end to end, from code (P-2: Terraform + wrangler).
//
//   make deploy-prod-plan     terraform plan for prod; prints what would change, saves the plan
//   make deploy-prod          applies that saved plan, then deploys every Worker, secrets and the web
//                             app, then smoke-tests the public origin
//   make deploy-prod WATCHDOG=1   also deploys the watchdog (needs CANARY_INGEST_KEY, see README)
//
// Inputs: infra/.env.<env> (git-ignored; template infra/<env>.env.example). Values are passed to child
// processes through the environment or a 0600 temp file that is deleted at once; nothing is printed.
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { deployPlan, PACKAGE_DIR, parseJsonc, renderConfig, secretsFor } from "./render.mjs";

const ROOT = resolve(fileURLToPath(import.meta.url), "../../..");
const INFRA = join(ROOT, "infra");
const [envName, mode = "apply"] = process.argv.slice(2);
const withWatchdog = process.env.WATCHDOG === "1";
const tfEnv = envName === "prod" || envName === "staging" ? envName : fail("usage: deploy.mjs <prod|staging> <plan|apply>");
const PLAN_FILE = join(INFRA, "envs", tfEnv, `${tfEnv}.tfplan`);

function fail(msg) {
  console.error(`\n✗ ${msg}`);
  process.exit(1);
}
const step = (msg) => console.log(`\n▸ ${msg}`);

// ---------------------------------------------------------------- inputs

function readEnvFile(path) {
  if (!existsSync(path)) fail(`${path} is missing. Copy infra/${tfEnv}.env.example to it and fill it in.`);
  const out = {};
  for (const raw of readFileSync(path, "utf8").split("\n")) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const eq = line.indexOf("=");
    if (eq < 0) continue;
    out[line.slice(0, eq).trim()] = line.slice(eq + 1).trim().replace(/^"(.*)"$/, "$1");
  }
  return out;
}

const inputs = readEnvFile(join(INFRA, `.env.${tfEnv}`));
for (const k of ["CLOUDFLARE_API_TOKEN", "CLOUDFLARE_ACCOUNT_ID"]) if (!inputs[k]) fail(`${k} is empty in infra/.env.${tfEnv}`);
const accountId = inputs.CLOUDFLARE_ACCOUNT_ID;
const missing = ["ANTHROPIC_API_KEY", "RESEND_API_KEY", "APNS_KEY_ID", "APNS_TEAM_ID", "APNS_PRIVATE_KEY_FILE"].filter((k) => !inputs[k]);
if (missing.length) console.warn(`! Not set, so those features stay off until they are: ${missing.join(", ")}`);

// ---------------------------------------------------------------- terraform

const tfBaseEnv = {
  ...process.env,
  CLOUDFLARE_API_TOKEN: inputs.CLOUDFLARE_API_TOKEN,
  CLOUDFLARE_ACCOUNT_ID: accountId,
  TF_VAR_account_id: accountId,
  TF_IN_AUTOMATION: "1",
  // No custom domain yet (task 12): the environment is reachable on workers.dev.
  TF_VAR_workers_dev_enabled: "true",
};

function tf(dir, args, env = tfBaseEnv, opts = {}) {
  const r = spawnSync("terraform", [`-chdir=${dir}`, ...args], { env, stdio: opts.capture ? ["ignore", "pipe", "inherit"] : "inherit", encoding: "utf8" });
  if (r.status !== 0) fail(`terraform ${args[0]} in ${dir} failed`);
  return r.stdout;
}
const tfOutputs = (dir, env) => JSON.parse(tf(dir, ["output", "-json"], env, { capture: true }));

function stateEnv() {
  const boot = join(INFRA, "bootstrap");
  if (!existsSync(join(boot, "terraform.tfstate"))) {
    step("Bootstrap: Terraform state buckets and their scoped credentials (once per account)");
    tf(boot, ["init", "-input=false"]);
    tf(boot, ["apply", "-input=false", "-auto-approve"]);
    console.log("  Keep infra/bootstrap/terraform.tfstate in your password manager: it holds the state credentials.");
  }
  const o = tfOutputs(boot);
  const id = o.state_access_key_id?.value?.[tfEnv];
  const secret = o.state_secret_access_key?.value?.[tfEnv];
  if (!id || !secret) fail("bootstrap outputs have no state credential for this environment");
  return { ...tfBaseEnv, AWS_ACCESS_KEY_ID: id, AWS_SECRET_ACCESS_KEY: secret };
}

const envDir = join(INFRA, "envs", tfEnv);

if (mode === "plan") {
  const env = stateEnv();
  step(`terraform plan (${tfEnv})`);
  tf(envDir, ["init", "-input=false", "-reconfigure", `-backend-config=endpoint=https://${accountId}.r2.cloudflarestorage.com`], env);
  tf(envDir, ["plan", "-input=false", `-out=${tfEnv}.tfplan`], env);
  console.log(`\nReview the plan above, then: make deploy-${tfEnv}`);
  process.exit(0);
}

if (mode !== "apply") fail(`unknown mode ${mode}`);
const env = stateEnv();
if (existsSync(PLAN_FILE)) {
  step(`terraform apply (the reviewed plan ${tfEnv}.tfplan)`);
  tf(envDir, ["init", "-input=false", "-reconfigure", `-backend-config=endpoint=https://${accountId}.r2.cloudflarestorage.com`], env);
  tf(envDir, ["apply", "-input=false", `${tfEnv}.tfplan`], env);
  rmSync(PLAN_FILE);
} else {
  step("No saved plan: infra unchanged, deploying code only (run make deploy-<env>-plan first to change infra)");
  tf(envDir, ["init", "-input=false", "-reconfigure", `-backend-config=endpoint=https://${accountId}.r2.cloudflarestorage.com`], env);
}
const out = tfOutputs(envDir, env);
const deployToken = out.deploy_token?.value ?? fail("terraform output deploy_token is empty");
const generated = out.platform_secrets?.value ?? fail("terraform output platform_secrets is empty");

// ---------------------------------------------------------------- workers.dev host

async function workersSubdomain() {
  const r = await fetch(`https://api.cloudflare.com/client/v4/accounts/${accountId}/workers/subdomain`, {
    headers: { authorization: `Bearer ${inputs.CLOUDFLARE_API_TOKEN}` },
  });
  const body = await r.json().catch(() => ({}));
  const sub = body?.result?.subdomain;
  if (!sub) fail("This account has no workers.dev subdomain yet. Open Workers & Pages once in the dashboard to pick one, then rerun.");
  return sub;
}
const sub = await workersSubdomain();
const names = out.worker_names.value;
const ctx = {
  env: tfEnv,
  names,
  kvKeysId: out.kv_keys_namespace_id.value,
  ingestQueue: out.ingest_queue_name.value,
  ingestDlq: out.ingest_dlq_name.value,
  auditBucket: out.audit_bucket_names.value.global,
  webHost: `${names.web}.${sub}.workers.dev`,
  watchdogHost: `${names.watchdog}.${sub}.workers.dev`,
  workersDev: true,
  inputs,
};

// ---------------------------------------------------------------- build + deploy

const expand = (p) => (p?.startsWith("~/") ? join(homedir(), p.slice(2)) : p);
const apnsKey = inputs.APNS_PRIVATE_KEY_FILE && existsSync(expand(inputs.APNS_PRIVATE_KEY_FILE)) ? readFileSync(expand(inputs.APNS_PRIVATE_KEY_FILE), "utf8") : "";
if (inputs.APNS_PRIVATE_KEY_FILE && !apnsKey) fail(`APNS_PRIVATE_KEY_FILE ${inputs.APNS_PRIVATE_KEY_FILE} does not exist`);
if (withWatchdog && !inputs.CANARY_INGEST_KEY) fail("WATCHDOG=1 needs CANARY_INGEST_KEY in the env file (see infra/README.html, Watchdog)");

const wranglerEnv = { ...process.env, CLOUDFLARE_API_TOKEN: deployToken, CLOUDFLARE_ACCOUNT_ID: accountId };

function wrangler(svc, args) {
  const cwd = join(ROOT, PACKAGE_DIR[svc]);
  const r = spawnSync("pnpm", ["exec", "wrangler", ...args], { cwd, env: wranglerEnv, stdio: "inherit" });
  if (r.status !== 0) fail(`wrangler ${args[0]} for ${svc} failed`);
}

function writeConfig(svc, opts) {
  const dir = join(ROOT, PACKAGE_DIR[svc]);
  const base = parseJsonc(readFileSync(join(dir, "wrangler.jsonc"), "utf8"));
  const cfg = renderConfig(svc, base, ctx, opts);
  const file = `wrangler.${tfEnv}.generated.json`;
  writeFileSync(join(dir, file), `${JSON.stringify(cfg, null, 2)}\n`);
  return file;
}

function putSecrets(svc, file) {
  const s = secretsFor(svc, generated, inputs, apnsKey);
  if (Object.keys(s).length === 0) return;
  const dir = mkdtempSync(join(tmpdir(), "pl-secrets-"));
  const path = join(dir, "secrets.json");
  try {
    writeFileSync(path, JSON.stringify(s), { mode: 0o600 });
    wrangler(svc, ["secret", "bulk", path, "-c", file]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

step("Building the web app");
execFileSync("pnpm", ["--filter", "@pagerless/web", "build"], {
  cwd: ROOT,
  stdio: "inherit",
  env: { ...process.env, PAGERLESS_IOS_APP_ID: inputs.APNS_TEAM_ID ? `${inputs.APNS_TEAM_ID}.${inputs.APNS_BUNDLE_ID}` : "" },
});

const secretsDone = new Set();
for (const { service, withoutServices } of deployPlan({ withWatchdog })) {
  step(`Deploying ${names[service]}${withoutServices ? " (first pass, before deliver exists)" : ""}`);
  const file = writeConfig(service, { withoutServices });
  wrangler(service, ["deploy", "-c", file]);
  if (!secretsDone.has(service)) {
    putSecrets(service, file);
    secretsDone.add(service);
  }
}

// ---------------------------------------------------------------- smoke test

step(`Smoke test https://${ctx.webHost}`);
async function check(path, want, label) {
  for (let i = 0; i < 10; i++) {
    const r = await fetch(`https://${ctx.webHost}${path}`).catch(() => null);
    if (r && want(r)) return console.log(`  ✓ ${label}`);
    await new Promise((res) => setTimeout(res, 3000));
  }
  fail(`smoke test failed: ${label}`);
}
await check("/health", (r) => r.status === 200, "api answers through the web origin (/health)");
await check("/", (r) => r.status === 200 && (r.headers.get("content-type") ?? "").includes("text/html"), "web app is served (/)");
await check("/home", (r) => r.status === 200, "app routes fall back to the app (/home)");
await check("/v1/me", (r) => r.status === 401, "signed-out /v1/me is refused (401)");

console.log(`\n✓ Pagerless ${tfEnv} is live: https://${ctx.webHost}`);
console.log(`  Ingest URL for apps (PAGERLESS_ENDPOINT): https://${ctx.webHost}/ingest/v1/events`);
