import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

export default defineConfig({
  plugins: [
    cloudflareTest({
      wrangler: { configPath: "./wrangler.jsonc" },
      miniflare: {
        // Test-only values; none are real secrets.
        bindings: {
          INGEST_URL: "https://ingest.test/v1/events",
          PUBLIC_URL: "https://watchdog.test",
          TWILIO_BASE_URL: "https://twilio.test",
          TWILIO_ACCOUNT_SID: "ACwatchdoglocal",
          TWILIO_FROM: "+15005550006",
          ONCALL_PHONE: "+15555550100",
          ONCALL_EMAIL: "oncall@pagerless.test",
          RESEND_FROM: "Pagerless Watchdog <watchdog@pagerless.test>",
          CANARY_INGEST_KEY: "pl_canary_test_key",
          CANARY_ACK_SECRET: "test-canary-ack-secret-0123456789",
          OPERATOR_ACK_TOKEN: "test-operator-token-0123456789",
          TWILIO_AUTH_TOKEN: "test-twilio-token",
          RESEND_BASE_URL: "https://resend.test",
          RESEND_API_KEY: "re_test_key",
        },
      },
    }),
  ],
});
