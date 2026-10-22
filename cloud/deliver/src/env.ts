import type { AccountNamespace } from "./secrets.js";

/**
 * Worker configuration. Top-level wrangler vars are the local-dev values; env.staging and
 * env.production override them. Provider keys (APNs .p8, FCM service account, Resend) are ours
 * and live in Worker secrets. Customer credentials (Twilio, Slack, Telegram, webhook signing
 * secrets) are referenced from channel config and resolved through a SecretResolver.
 */
export type DeliverEnv = {
  /** AccountDO namespace (script pl-core); resolves customer secret references via resolveSecret. */
  ACCOUNT?: AccountNamespace;

  /** "prod" talks to APNs/FCM. "dev-bridge" POSTs pushes to DEV_PUSH_BRIDGE_URL (dev/push-bridge). */
  PUSH_MODE?: string;
  DEV_PUSH_BRIDGE_URL?: string;

  APNS_KEY_ID?: string;
  APNS_TEAM_ID?: string;
  /** Contents of the AuthKey_XXXX.p8 file (PKCS#8 PEM). Secret. */
  APNS_PRIVATE_KEY?: string;
  APNS_BUNDLE_ID?: string;
  /** "production" or "sandbox". A channel's config.apnsEnv overrides it (debug builds use sandbox). */
  APNS_ENV?: string;
  /**
   * Optional relay that speaks HTTP/2 to Apple, receiving the exact APNs request (path + headers + body).
   * Deployed Workers reach APNs directly; local workerd on macOS cannot (workerd#4841).
   */
  APNS_RELAY_URL?: string;

  /** Google service account JSON (client_email, private_key, project_id). Secret. */
  FCM_SERVICE_ACCOUNT?: string;
  FCM_PROJECT_ID?: string;

  /** "resend" (prod) or "mailpit" (local). */
  EMAIL_MODE?: string;
  RESEND_API_KEY?: string;
  MAILPIT_URL?: string;
  /** e.g. "Pagerless <alerts@pagerless.dev>". */
  EMAIL_FROM?: string;

  /** Default https://api.twilio.com. Local: dev/fake-twilio at http://localhost:3300. */
  TWILIO_BASE_URL?: string;
  SLACK_BASE_URL?: string;
  TELEGRAM_BASE_URL?: string;
  /** Public base of cloud/api; Twilio key-press callbacks are sent here. */
  API_BASE_URL?: string;
  /** "1" allows http:// webhook URLs (local dev only). */
  ALLOW_INSECURE_URLS?: string;
};

export type PushMode = "prod" | "dev-bridge";
export type EmailMode = "resend" | "mailpit";

export function pushMode(env: DeliverEnv): PushMode {
  return env.PUSH_MODE === "dev-bridge" ? "dev-bridge" : "prod";
}

export function emailMode(env: DeliverEnv): EmailMode {
  return env.EMAIL_MODE === "mailpit" ? "mailpit" : "resend";
}
