/**
 * pnpm --filter @pagerless/seed seed
 * Needs the local stack (make dev): api :8787, Mailpit :8025, fake-host :3200.
 * Writes dev/.env.local (shop + e2e) and cloud/watchdog/.dev.vars (CANARY_INGEST_KEY).
 */
import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { sleep } from "@pagerless/dev-kit";
import { DEV_ACCOUNT_SID, DEV_AUTH_TOKEN, DEV_FROM_NUMBER } from "@pagerless/fake-twilio/dev-account";
import { Ingest } from "@pagerless/schema";
import { PagerlessApi } from "./api.js";
import { readEnv, upsertEnvFile } from "./envfile.js";
import { waitForSignInToken } from "./mailpit.js";
import { type SeedConfig, seed } from "./seed.js";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const ENV_LOCAL = resolve(ROOT, "dev/.env.local");
const WATCHDOG_VARS = resolve(ROOT, "cloud/watchdog/.dev.vars");
const WATCHDOG_EXAMPLE = resolve(ROOT, "cloud/watchdog/dev.vars.example");
const log = (m: string) => process.stdout.write(`[seed] ${m}\n`);

const env = process.env;
const watchdog = readEnv(
  existsSync(WATCHDOG_VARS)
    ? readFileSync(WATCHDOG_VARS, "utf8")
    : existsSync(WATCHDOG_EXAMPLE)
      ? readFileSync(WATCHDOG_EXAMPLE, "utf8")
      : "",
);
const ackSecret = watchdog.CANARY_ACK_SECRET;
if (!ackSecret) throw new Error(`CANARY_ACK_SECRET missing: create ${WATCHDOG_VARS} from dev.vars.example`);

const cfg: SeedConfig = {
  apiUrl: env.PAGERLESS_API_URL ?? "http://localhost:8787",
  ingestUrl: env.PAGERLESS_ENDPOINT ?? Ingest.localEventsUrl,
  fakeHost: {
    url: env.FAKE_HOST_URL ?? "http://localhost:3200",
    projectId: env.FAKE_HOST_PROJECT_ID ?? "prj_mayasshop",
    token: env.FAKE_HOST_TOKEN ?? "fake-host-dev-token",
  },
  twilio: {
    accountSid: env.FAKE_TWILIO_ACCOUNT_SID ?? DEV_ACCOUNT_SID,
    authToken: env.FAKE_TWILIO_AUTH_TOKEN ?? DEV_AUTH_TOKEN,
    from: DEV_FROM_NUMBER,
  },
  pushBridgeDeviceToken: env.SEED_IOS_DEVICE_TOKEN ?? "simulator-dev-token",
  canary: { ackUrl: `${watchdog.PUBLIC_URL ?? "http://localhost:8790"}/canary/ack`, ackSecret },
};
const mailpitUrl = env.MAILPIT_URL ?? "http://localhost:8025";

async function waitForApi(timeoutMs = 60_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      await fetch(cfg.apiUrl, { method: "GET" });
      return;
    } catch {
      await sleep(1000);
    }
  }
  throw new Error(`api not reachable at ${cfg.apiUrl} after ${timeoutMs / 1000}s (is make dev running?)`);
}

async function control(path: string, body?: unknown): Promise<void> {
  const res = await fetch(new URL(path, cfg.fakeHost.url), {
    method: "POST",
    headers: { "content-type": "application/json" },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  if (!res.ok) throw new Error(`fake-host ${path} → HTTP ${res.status}: ${await res.text()}`);
}

await waitForApi();
const api = new PagerlessApi(cfg.apiUrl, fetch);
const result = await seed(cfg, {
  api,
  signIn: async (email) => {
    const since = Date.now();
    await api.startEmailLink(email);
    const token = await waitForSignInToken({ baseUrl: mailpitUrl, fetch, now: Date.now, sleep }, email, since);
    return api.verifyEmailLink(token);
  },
  fakeHost: { reset: () => control("/_control/reset"), setWebhook: (hook) => control("/_control/webhook", hook) },
  log,
});

upsertEnvFile(ENV_LOCAL, result.shopEnv);
upsertEnvFile(WATCHDOG_VARS, result.watchdogVars, WATCHDOG_EXAMPLE);
log(`wrote ${ENV_LOCAL} and ${WATCHDOG_VARS} (restart the shop and watchdog to pick up new keys)`);
