// node --test infra/scripts
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { customDomains, deployPlan, namesFor, PACKAGE_DIR, parseJsonc, renderConfig, SECRETS, SERVICES } from "./render.mjs";

const ROOT = resolve(fileURLToPath(import.meta.url), "../../..");
const base = (svc) => parseJsonc(readFileSync(resolve(ROOT, PACKAGE_DIR[svc], "wrangler.jsonc"), "utf8"));

const ctx = {
  env: "prod",
  names: namesFor("prod"),
  kvKeysId: "0123456789abcdef0123456789abcdef",
  ingestQueue: "pl-prod-ingest-events",
  ingestDlq: "pl-prod-ingest-events-dlq",
  auditBucket: "pl-prod-audit",
  webHost: "pl-prod-web.lokesh.workers.dev",
  watchdogHost: "pl-prod-watchdog.lokesh.workers.dev",
  workersDev: true,
  inputs: { APNS_KEY_ID: "K", APNS_TEAM_ID: "T", APNS_BUNDLE_ID: "dev.pagerless.app", EMAIL_FROM: "P <a@b.c>", ONCALL_PHONE: "+15555550100" },
};

test("parseJsonc keeps // inside strings (URLs) and drops comments and trailing commas", () => {
  assert.deepEqual(parseJsonc('{ // c\n "u": "http://x/y", /* b */ "a": [1,2,], }'), { u: "http://x/y", a: [1, 2] });
});

test("every package config parses and renders with only Terraform names, never a local one", () => {
  for (const svc of SERVICES) {
    const out = JSON.stringify(renderConfig(svc, base(svc), ctx));
    assert.doesNotMatch(out, /localhost|pl-keys-local|"pl-(api|core|deliver|ingest|web|site|audit|ingest-events)"/, svc);
    assert.doesNotMatch(out, /pagerless\.dev/, `${svc}: stale codename host`);
    assert.match(out, new RegExp(`"name":"pl-prod-${svc}"`), svc);
  }
});

test("one public origin: api, core passkeys and deliver links all use the web host", () => {
  const api = renderConfig("api", base("api"), ctx);
  assert.equal(api.vars.RP_ID, "pl-prod-web.lokesh.workers.dev");
  assert.equal(api.vars.API_ORIGIN, "https://pl-prod-web.lokesh.workers.dev");
  assert.equal(api.vars.WEB_ORIGINS, "https://pl-prod-web.lokesh.workers.dev");
  const core = renderConfig("core", base("core"), ctx);
  assert.equal(core.vars.WEBAUTHN_RP_ID, api.vars.RP_ID);
  assert.equal(core.vars.APP_URL, api.vars.API_ORIGIN);
  assert.equal(core.vars.ESCALATE_STEP_S, "300", "real pacing, not the 5 s local step");
  assert.equal(renderConfig("deliver", base("deliver"), ctx).vars.API_BASE_URL, api.vars.API_ORIGIN);
  assert.deepEqual(renderConfig("web", base("web"), ctx).services, [{ binding: "API", service: "pl-prod-api" }]);
});

test("bindings point at this environment's resources", () => {
  const core = renderConfig("core", base("core"), ctx);
  assert.deepEqual(core.queues.consumers.map((q) => [q.queue, q.dead_letter_queue]), [["pl-prod-ingest-events", "pl-prod-ingest-events-dlq"]]);
  assert.equal(core.r2_buckets[0].bucket_name, "pl-prod-audit");
  assert.deepEqual(core.workflows.map((w) => w.name), ["pl-prod-escalate", "pl-prod-fix", "pl-prod-digest", "pl-prod-channel-check"]);
  assert.equal(core.env, undefined);
  const api = renderConfig("api", base("api"), ctx);
  assert.equal(api.durable_objects.bindings.find((b) => b.name === "ACCOUNT").script_name, "pl-prod-core");
  assert.equal(api.durable_objects.bindings.find((b) => b.name === "DIRECTORY").script_name, undefined);
  assert.equal(api.kv_namespaces[0].id, ctx.kvKeysId);
  assert.equal(renderConfig("ingest", base("ingest"), ctx).queues.producers[0].queue, "pl-prod-ingest-events");
});

test("first deploy: core goes out once without services, then again with them; web after api", () => {
  const plan = deployPlan({ withWatchdog: false }).map((p) => `${p.service}${p.withoutServices ? "-" : ""}`);
  assert.deepEqual(plan, ["core-", "deliver", "ingest", "api", "core", "web", "site"]);
  assert.equal(renderConfig("core", base("core"), ctx, { withoutServices: true }).services, undefined);
});

test("secrets: every one is generated or typed by the operator, and none is also a plain var", () => {
  for (const [svc, list] of Object.entries(SECRETS)) {
    const vars = renderConfig(svc, base(svc), { ...ctx, inputs: {} }).vars ?? {};
    for (const s of list) {
      assert.ok(s.by === "generated" || s.by === "you", `${svc}.${s.name}`);
      assert.ok(!(s.name in vars), `${svc}.${s.name} would clash with a var of the same name`);
    }
  }
  assert.ok(SECRETS.core.some((s) => s.name === "SECRETS_MASTER_KEY" && s.by === "generated" && s.bytes === 32));
});

test("only the web app, the marketing site and the watchdog are public on workers.dev", () => {
  for (const svc of SERVICES)
    assert.equal(renderConfig(svc, base(svc), ctx).workers_dev, ["web", "site", "watchdog"].includes(svc), svc);
});

test("with pagerless.dev: app on web, the bare domain on site, events on ingest, passkeys on the domain, no workers.dev", () => {
  const cfg = { domain: "pagerless.dev", hosts: { app: "app.pagerless.dev", events: "events.pagerless.dev" } };
  const d = { ...ctx, domain: cfg.domain, domains: customDomains(cfg), webHost: cfg.hosts.app };
  const web = renderConfig("web", base("web"), d);
  assert.deepEqual(web.routes, [{ pattern: "app.pagerless.dev", custom_domain: true }]);
  assert.equal(web.workers_dev, false);
  const site = renderConfig("site", base("site"), d);
  assert.deepEqual(site.routes, [{ pattern: "pagerless.dev", custom_domain: true }]);
  assert.equal(site.workers_dev, false);
  assert.equal(web.vars.APP_ORIGIN, "https://app.pagerless.dev");
  const ingest = renderConfig("ingest", base("ingest"), d);
  assert.deepEqual(ingest.routes, [{ pattern: "events.pagerless.dev", custom_domain: true }]);
  const api = renderConfig("api", base("api"), d);
  assert.equal(api.vars.RP_ID, "pagerless.dev");
  assert.equal(api.vars.API_ORIGIN, "https://app.pagerless.dev");
  assert.equal(renderConfig("core", base("core"), d).vars.WEBAUTHN_RP_ID, "pagerless.dev");
  assert.equal(renderConfig("api", base("api"), d).routes, undefined, "the api has no public address of its own");
});

test("the web Worker runs before static assets, or api paths and the app-host redirect never run", () => {
  assert.equal(renderConfig("web", base("web"), ctx).assets.run_worker_first, true);
});

test("the marketing site is static assets only: no script, no bindings, no vars, a real 404 page", () => {
  const site = renderConfig("site", base("site"), ctx);
  assert.equal(site.name, "pl-prod-site");
  assert.equal(site.main, undefined);
  for (const k of ["services", "vars", "durable_objects", "kv_namespaces", "queues", "r2_buckets"]) assert.equal(site[k], undefined, k);
  assert.equal(site.assets.directory, "./dist");
  assert.equal(site.assets.not_found_handling, "404-page");
  assert.equal(SECRETS.site, undefined);
});
