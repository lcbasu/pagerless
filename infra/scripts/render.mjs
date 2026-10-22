// Turns each package's local wrangler config into the config for a deployed environment.
// Pure: no I/O. Inputs are the package's own wrangler.jsonc (local dev values), Terraform outputs and
// infra/.env.<env>. Names, ids and hosts come from Terraform, never typed by hand (infra/README.html).

/** JSONC → JSON: drops // and /* *\/ comments and trailing commas, never inside strings. */
export function parseJsonc(text) {
  let out = "";
  let i = 0;
  let inStr = false;
  while (i < text.length) {
    const c = text[i];
    const n = text[i + 1];
    if (inStr) {
      out += c;
      if (c === "\\") {
        out += n ?? "";
        i += 2;
        continue;
      }
      if (c === '"') inStr = false;
      i++;
    } else if (c === '"') {
      inStr = true;
      out += c;
      i++;
    } else if (c === "/" && n === "/") {
      while (i < text.length && text[i] !== "\n") i++;
    } else if (c === "/" && n === "*") {
      i += 2;
      while (i < text.length && !(text[i] === "*" && text[i + 1] === "/")) i++;
      i += 2;
    } else {
      out += c;
      i++;
    }
  }
  return JSON.parse(out.replace(/,(\s*[}\]])/g, "$1"));
}

/** The services this script deploys, in a valid first-deploy order (see deployPlan). */
export const SERVICES = ["core", "deliver", "ingest", "api", "web", "watchdog"];

/** Package directory of each service, relative to the repo root. */
export const PACKAGE_DIR = {
  api: "cloud/api",
  core: "cloud/core",
  deliver: "cloud/deliver",
  ingest: "cloud/ingest",
  watchdog: "cloud/watchdog",
  web: "apps/web",
};

/**
 * @param {object} ctx
 * @param {"prod"|"staging"} ctx.env
 * @param {Record<string,string>} ctx.names       Terraform worker_names (api, core, …)
 * @param {string} ctx.kvKeysId                   Terraform kv_keys_namespace_id
 * @param {string} ctx.ingestQueue                Terraform ingest_queue_name
 * @param {string} ctx.ingestDlq                  Terraform ingest_dlq_name
 * @param {string} ctx.auditBucket                Terraform audit_bucket_names.global
 * @param {string} ctx.webHost                    public host of the web Worker (the one origin)
 * @param {string} ctx.watchdogHost               public host of the watchdog Worker
 * @param {boolean} ctx.workersDev                mirrors Terraform workers_dev_enabled
 * @param {Record<string,string>} ctx.inputs      non-secret values from infra/.env.<env>
 */
export function hosts(ctx) {
  return { origin: `https://${ctx.webHost}`, rpId: ctx.webHost };
}

/** Workflow name for a binding in this environment: pl-<env>-<suffix of the local name>. */
function workflowName(ctx, localName) {
  return `pl-${ctx.env}-${localName.replace(/^pl-/, "")}`;
}

/**
 * The deployed config for one service. `opts.withoutServices` drops service bindings to Workers that
 * may not exist yet (first deploy of core, before deliver exists); the next pass adds them.
 */
export function renderConfig(service, base, ctx, opts = {}) {
  const { origin, rpId } = hosts(ctx);
  const c = structuredClone(base);
  delete c.env;
  delete c.dev;
  c.name = ctx.names[service];
  c.workers_dev = ctx.workersDev;
  c.preview_urls = ctx.workersDev;
  c.observability = { enabled: true };

  const doBinding = (b) => (b.script_name ? { ...b, script_name: ctx.names.core } : b);
  if (c.durable_objects) c.durable_objects = { bindings: c.durable_objects.bindings.map(doBinding) };
  if (c.kv_namespaces) c.kv_namespaces = c.kv_namespaces.map((k) => (k.binding === "KEYS" ? { ...k, id: ctx.kvKeysId } : k));
  if (c.services) {
    const local = { "pl-deliver": "deliver", "pl-ingest": "ingest", "pl-api": "api", "pl-core": "core" };
    c.services = opts.withoutServices
      ? undefined
      : c.services.map((s) => {
          const key = local[s.service];
          if (!key) throw new Error(`${service}: unknown service binding target ${s.service}`);
          return { ...s, service: ctx.names[key] };
        });
    if (!c.services) delete c.services;
  }
  if (c.queues?.producers) c.queues.producers = c.queues.producers.map((q) => ({ ...q, queue: ctx.ingestQueue }));
  if (c.queues?.consumers)
    c.queues.consumers = c.queues.consumers.map((q) => ({ ...q, queue: ctx.ingestQueue, dead_letter_queue: ctx.ingestDlq }));
  if (c.r2_buckets) c.r2_buckets = c.r2_buckets.map((b) => (b.binding === "AUDIT" ? { ...b, bucket_name: ctx.auditBucket } : b));
  if (c.workflows) c.workflows = c.workflows.map((w) => ({ ...w, name: workflowName(ctx, w.name) }));

  const i = ctx.inputs;
  const vars = {
    api: {
      ...c.vars,
      RP_ID: rpId,
      API_ORIGIN: origin,
      WEB_ORIGINS: origin,
      ENVIRONMENT: ctx.env,
    },
    core: {
      ...c.vars,
      WEBAUTHN_RP_ID: rpId,
      WEBAUTHN_ORIGINS: origin,
      APP_URL: origin,
      // Real-world pacing: a person gets 5 minutes to answer before the next step.
      ESCALATE_STEP_S: "300",
      VERIFY_WINDOW_S: "300",
      AI: "live",
    },
    deliver: {
      ...c.vars,
      PUSH_MODE: "prod",
      APNS_ENV: "production",
      EMAIL_MODE: "resend",
      APNS_KEY_ID: i.APNS_KEY_ID,
      APNS_TEAM_ID: i.APNS_TEAM_ID,
      APNS_BUNDLE_ID: i.APNS_BUNDLE_ID,
      EMAIL_FROM: i.EMAIL_FROM,
      API_BASE_URL: origin,
    },
    ingest: c.vars,
    web: c.vars,
    watchdog: {
      ...c.vars,
      PUBLIC_URL: `https://${ctx.watchdogHost}`,
      INGEST_URL: `${origin}/ingest/v1/events`,
      TWILIO_ACCOUNT_SID: i.WATCHDOG_TWILIO_ACCOUNT_SID,
      TWILIO_FROM: i.WATCHDOG_TWILIO_FROM,
      ONCALL_PHONE: i.ONCALL_PHONE,
      ONCALL_EMAIL: i.ONCALL_EMAIL,
      RESEND_FROM: i.EMAIL_FROM,
    },
  }[service];
  if (vars && Object.keys(vars).length > 0) c.vars = dropEmpty(vars);
  else delete c.vars;
  return c;
}

function dropEmpty(o) {
  return Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined && v !== ""));
}

/**
 * Worker secrets per service: name → value. Values come from Terraform's generated platform secrets
 * and from infra/.env.<env>; an empty value is left out (that feature then fails loudly at use).
 */
export function secretsFor(service, gen, i, apnsPrivateKey) {
  const all = {
    core: { SECRETS_MASTER_KEY: gen.SECRETS_MASTER_KEY, ANTHROPIC_API_KEY: i.ANTHROPIC_API_KEY },
    deliver: { SECRET_RESEND_API_KEY_PLATFORM: i.RESEND_API_KEY, SECRET_APNS_PRIVATE_KEY_PLATFORM: apnsPrivateKey },
    watchdog: {
      CANARY_ACK_SECRET: gen.CANARY_ACK_SECRET,
      OPERATOR_ACK_TOKEN: gen.OPERATOR_ACK_TOKEN,
      TWILIO_AUTH_TOKEN: i.WATCHDOG_TWILIO_AUTH_TOKEN,
      RESEND_API_KEY: i.RESEND_API_KEY,
      CANARY_INGEST_KEY: i.CANARY_INGEST_KEY,
    },
  }[service];
  return all ? dropEmpty(all) : {};
}

/**
 * Deploy passes. Core and deliver bind each other (core → DELIVER service, deliver → AccountDO in
 * core), so on a first deploy core goes out without its service binding, then deliver, ingest and api,
 * then core again with every binding, then web (needs api). `withWatchdog` adds the watchdog last.
 */
export function deployPlan({ withWatchdog }) {
  const plan = [
    { service: "core", withoutServices: true },
    { service: "deliver" },
    { service: "ingest" },
    { service: "api" },
    { service: "core" },
    { service: "web" },
  ];
  if (withWatchdog) plan.push({ service: "watchdog" });
  return plan;
}
