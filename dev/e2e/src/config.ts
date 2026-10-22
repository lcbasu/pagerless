import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Timing } from "@pagerless/schema";

/**
 * Where every local piece lives and how fast the dev stack runs. Defaults match scripts/dev.sh and
 * cloud/core/wrangler.jsonc (ESCALATE_STEP_S 5, VERIFY_WINDOW_S 30 locally). Override with env.
 */

export const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
export const ENV_LOCAL = resolve(REPO_ROOT, "dev/.env.local");
/** Git-ignored scratch for this package (cached session). */
export const DATA_DIR = resolve(REPO_ROOT, "dev/e2e/.data");

const env = process.env;
const num = (name: string, fallback: number): number => {
  const raw = env[name];
  if (raw === undefined || raw === "") return fallback;
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0) throw new Error(`${name} must be a positive number, got "${raw}"`);
  return n;
};

export const urls = {
  api: env.PAGERLESS_API_URL ?? "http://localhost:8787",
  shop: env.SAMPLE_SHOP_URL ?? "http://localhost:3100",
  fakeHost: env.FAKE_HOST_URL ?? "http://localhost:3200",
  fakeTwilio: env.FAKE_TWILIO_URL ?? "http://localhost:3300",
  pushBridge: env.PUSH_BRIDGE_URL ?? "http://localhost:3400",
  web: env.WEB_URL ?? "http://localhost:5180",
  mailpit: env.MAILPIT_URL ?? "http://localhost:8025",
  watchdog: env.WATCHDOG_URL ?? "http://localhost:8790",
} as const;

export const timing = {
  /** Must equal ESCALATE_STEP_S in cloud/core/wrangler.jsonc (local). */
  escalateStepS: num("ESCALATE_STEP_S", 5),
  /** Must equal VERIFY_WINDOW_S in cloud/core/wrangler.jsonc (local). */
  verifyWindowS: num("VERIFY_WINDOW_S", 30),
  /** Plan: "one problem opens within 30 s". */
  problemOpenS: 30,
  /** Checkouts per second while the night plays. 40% fail on v2, so ~1,000 errors in ~25 s. */
  trafficRate: num("E2E_TRAFFIC_RATE", 100),
  approvalTtlS: Timing.approvalTtlS,
} as const;

/** Maya and Sam as dev/seed creates them. */
export const people = {
  maya: { email: "maya@mayasshop.com", phone: "+15555550101" },
  sam: { email: "sam@mayasshop.com", phone: "+15555550102" },
} as const;

export const fakeHostProjectId = env.FAKE_HOST_PROJECT_ID ?? "prj_mayasshop";
