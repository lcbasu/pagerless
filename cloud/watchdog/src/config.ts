import { Ingest } from "@pagerless/schema";
import { z } from "zod";

/**
 * Worker environment. Secrets (keys, tokens) arrive via `wrangler secret put` in prod and
 * `.dev.vars` locally; they are only ever read here and passed to the code that needs them.
 */
export interface Env {
  WATCHDOG: DurableObjectNamespace<import("./watchdog-do.js").WatchdogDO>;

  /** Ingest events URL the canary is sent to. Defaults to the public prod URL from the schema. */
  INGEST_URL?: string;
  /** Ingest key of the dedicated canary project. Secret. */
  CANARY_INGEST_KEY: string;
  /** Shared secret the canary account's webhook channel signs acks with. Secret. */
  CANARY_ACK_SECRET: string;
  /** Previous ack secret, accepted during a rotation. Secret. */
  CANARY_ACK_SECRET_PREVIOUS?: string;

  ACK_TIMEOUT_S?: string;
  REPAGE_BASE_S?: string;
  REPAGE_MAX_S?: string;
  /** DO location hint, kept away from the region core runs in (D-5). */
  WATCHDOG_LOCATION_HINT?: string;

  ONCALL_PHONE: string;
  ONCALL_EMAIL?: string;
  /** This Worker's public base URL; Twilio posts the "press 1" answer back to it. */
  PUBLIC_URL: string;
  /** Bearer token for POST /outage/ack (operator acknowledges from a link or script). Secret. */
  OPERATOR_ACK_TOKEN?: string;

  TWILIO_BASE_URL?: string;
  TWILIO_ACCOUNT_SID: string;
  TWILIO_AUTH_TOKEN: string;
  TWILIO_FROM: string;

  RESEND_BASE_URL?: string;
  RESEND_API_KEY?: string;
  RESEND_FROM?: string;
}

const seconds = (def: number) => z.coerce.number().int().positive().max(86_400).default(def);
const e164 = z.string().regex(/^\+[1-9]\d{6,14}$/, "must be an E.164 phone number");
const nonEmpty = z.string().min(1);

const ConfigSchema = z
  .object({
    INGEST_URL: z.url().default(`${Ingest.baseUrl}${Ingest.eventsPath}`),
    CANARY_INGEST_KEY: nonEmpty,
    CANARY_ACK_SECRET: z.string().min(16, "must be at least 16 characters"),
    CANARY_ACK_SECRET_PREVIOUS: z.string().min(16, "must be at least 16 characters").optional(),
    ACK_TIMEOUT_S: seconds(60),
    REPAGE_BASE_S: seconds(300),
    REPAGE_MAX_S: seconds(3600),
    WATCHDOG_LOCATION_HINT: z.enum(["wnam", "enam", "sam", "weur", "eeur", "apac", "oc", "afr", "me"]).default("weur"),
    ONCALL_PHONE: e164,
    ONCALL_EMAIL: z.email().optional(),
    PUBLIC_URL: z.url(),
    OPERATOR_ACK_TOKEN: z.string().min(16).optional(),
    TWILIO_BASE_URL: z.url().default("https://api.twilio.com"),
    TWILIO_ACCOUNT_SID: nonEmpty,
    TWILIO_AUTH_TOKEN: nonEmpty,
    TWILIO_FROM: e164,
    RESEND_BASE_URL: z.url().default("https://api.resend.com"),
    RESEND_API_KEY: nonEmpty.optional(),
    RESEND_FROM: z.string().min(3).optional(),
  })
  .refine((c) => c.REPAGE_MAX_S >= c.REPAGE_BASE_S, { message: "REPAGE_MAX_S must be >= REPAGE_BASE_S" });

export type Config = {
  ingestUrl: string;
  canaryIngestKey: string;
  /** Current first, then the previous one during a rotation. */
  canaryAckSecrets: string[];
  ackTimeoutMs: number;
  repageBaseMs: number;
  repageMaxMs: number;
  locationHint: DurableObjectLocationHint;
  oncallPhone: string;
  oncallEmail: string | null;
  publicUrl: string;
  operatorAckToken: string | null;
  twilio: { baseUrl: string; accountSid: string; authToken: string; from: string };
  /** Null when email backup is not configured (local dev has no Resend). */
  resend: { baseUrl: string; apiKey: string; from: string } | null;
};

export class ConfigError extends Error {
  constructor(public readonly fields: string[]) {
    // Field names only: values may be secrets.
    super(`watchdog config invalid: ${fields.join(", ")}`);
    this.name = "ConfigError";
  }
}

const trimSlash = (u: string) => u.replace(/\/+$/, "");

export function loadConfig(env: Partial<Record<keyof Env, unknown>>): Config {
  // Empty strings mean "unset" (wrangler vars cannot be omitted per environment).
  const raw = Object.fromEntries(Object.entries(env).filter(([, v]) => v !== "" && typeof v !== "object"));
  const r = ConfigSchema.safeParse(raw);
  if (!r.success) {
    throw new ConfigError(r.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`));
  }
  const c = r.data;
  return {
    ingestUrl: c.INGEST_URL,
    canaryIngestKey: c.CANARY_INGEST_KEY,
    canaryAckSecrets: [c.CANARY_ACK_SECRET, ...(c.CANARY_ACK_SECRET_PREVIOUS ? [c.CANARY_ACK_SECRET_PREVIOUS] : [])],
    ackTimeoutMs: c.ACK_TIMEOUT_S * 1000,
    repageBaseMs: c.REPAGE_BASE_S * 1000,
    repageMaxMs: c.REPAGE_MAX_S * 1000,
    locationHint: c.WATCHDOG_LOCATION_HINT,
    oncallPhone: c.ONCALL_PHONE,
    oncallEmail: c.ONCALL_EMAIL ?? null,
    publicUrl: trimSlash(c.PUBLIC_URL),
    operatorAckToken: c.OPERATOR_ACK_TOKEN ?? null,
    twilio: {
      baseUrl: trimSlash(c.TWILIO_BASE_URL),
      accountSid: c.TWILIO_ACCOUNT_SID,
      authToken: c.TWILIO_AUTH_TOKEN,
      from: c.TWILIO_FROM,
    },
    resend:
      c.RESEND_API_KEY && c.RESEND_FROM && c.ONCALL_EMAIL
        ? { baseUrl: trimSlash(c.RESEND_BASE_URL), apiKey: c.RESEND_API_KEY, from: c.RESEND_FROM }
        : null,
  };
}
