/**
 * pnpm --filter @pagerless/seed seed
 * Needs the local stack (make dev): api :8787, Mailpit :8025, fake-host :3200.
 * Writes dev/.env.local (shop + e2e) and cloud/watchdog/.dev.vars (CANARY_INGEST_KEY).
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { sleep } from "@pagerless/dev-kit";
import { DEV_ACCOUNT_SID, DEV_AUTH_TOKEN, DEV_FROM_NUMBER } from "@pagerless/fake-twilio/dev-account";
import { Ingest } from "@pagerless/schema";
import { ApiError, PagerlessApi, type Session } from "./api.js";
import { readEnv, upsertEnvFile } from "./envfile.js";
import { waitForSignInToken } from "./mailpit.js";
import { DEV_IOS_DEVICE_TOKEN, type SeedConfig, seed } from "./seed.js";
import { cachedSignIn, type SessionStore } from "./session-cache.js";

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
  pushBridgeDeviceToken: env.SEED_IOS_DEVICE_TOKEN ?? DEV_IOS_DEVICE_TOKEN,
  canary: { ackUrl: `${watchdog.PUBLIC_URL ?? "http://localhost:8790"}/canary/ack`, ackSecret },
  // This machine's zone (honours TZ=…), so the local demo says "the 10:02 update" in your time.
  timeZone: env.SEED_TIME_ZONE ?? Intl.DateTimeFormat().resolvedOptions().timeZone,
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
// Sessions are reused across seed runs (git-ignored dev/.data, 0600): the api rate-limits sign-in links.
const SESSIONS = resolve(ROOT, "dev/.data/seed-sessions.json");
const sessionStore: SessionStore = {
  read: () => (existsSync(SESSIONS) ? (JSON.parse(readFileSync(SESSIONS, "utf8")) as Record<string, Session>) : {}),
  write: (all) => {
    mkdirSync(dirname(SESSIONS), { recursive: true });
    writeFileSync(SESSIONS, JSON.stringify(all), { mode: 0o600 });
  },
};
const sessionValid = async (s: Session): Promise<boolean> => {
  try {
    await api.as(s).request("GET", "/v1/me");
    return true;
  } catch (e) {
    if (e instanceof ApiError && (e.status === 401 || e.status === 403)) return false;
    throw e;
  }
};

const result = await seed(cfg, {
  api,
  signIn: (email) =>
    cachedSignIn(email, {
      store: sessionStore,
      valid: sessionValid,
      signIn: async (addr) => {
        const since = Date.now();
        await api.startEmailLink(addr);
        const token = await waitForSignInToken({ baseUrl: mailpitUrl, fetch, now: Date.now, sleep }, addr, since);
        return api.verifyEmailLink(token);
      },
    }),
  fakeHost: { reset: () => control("/_control/reset"), setWebhook: (hook) => control("/_control/webhook", hook) },
  log,
});

upsertEnvFile(ENV_LOCAL, result.shopEnv);
upsertEnvFile(WATCHDOG_VARS, result.watchdogVars, WATCHDOG_EXAMPLE);
log(`wrote ${ENV_LOCAL} and ${WATCHDOG_VARS} (restart the shop and watchdog to pick up new keys)`);
