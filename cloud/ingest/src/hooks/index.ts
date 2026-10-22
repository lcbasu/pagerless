import type { HookSource } from "@pagerless/schema";
import { mapAzure, mapDatadog, mapNewRelic } from "./apm.js";
import type { HookInput, HookResult, Secrets, Verdict } from "./common.js";
import { mapGcp } from "./gcp.js";
import { mapGeneric, mapGitHub, verifyGeneric, verifyGitHub } from "./generic.js";
import { mapStripe, verifyStripe } from "./payments.js";
import { mapAlertmanager, mapGrafana, verifyGrafana } from "./prometheus.js";
import { mapSentry, verifySentry } from "./sentry.js";
import { mapBetterStack, mapCheckly, mapPingdom, mapUptimeRobot, verifyCheckly } from "./uptime.js";

export type { HookInput, HookResult, Secrets, Verdict } from "./common.js";

/** What arrived, for signature checks: the exact body text and headers. */
export type Delivery = { headers: Headers; raw: string; now: number };

type Hook = {
  map: (input: HookInput) => Promise<HookResult>;
  /** Absent: the tool does not sign; the key in the URL is the proof. */
  verify?: (d: Delivery, secrets: Secrets) => Promise<Verdict>;
};

/** One adapter per HookSource. Pub/Sub OIDC (gcp) is checked in app.ts: it needs outbound fetch. */
export const HOOKS: Record<HookSource, Hook> = {
  alertmanager: { map: mapAlertmanager },
  grafana: { map: mapGrafana, verify: (d, s) => verifyGrafana(d.headers, d.raw, s) },
  datadog: { map: mapDatadog },
  newrelic: { map: mapNewRelic },
  gcp: { map: mapGcp },
  azure: { map: mapAzure },
  sentry: { map: mapSentry, verify: (d, s) => verifySentry(d.headers, d.raw, s) },
  betterstack: { map: mapBetterStack },
  uptimerobot: { map: mapUptimeRobot },
  pingdom: { map: mapPingdom },
  checkly: { map: mapCheckly, verify: (d, s) => verifyCheckly(d.headers, d.raw, s) },
  stripe: { map: mapStripe, verify: (d, s) => verifyStripe(d.headers, d.raw, s, d.now) },
  github: { map: mapGitHub, verify: (d, s) => verifyGitHub(d.headers, d.raw, s) },
  generic: { map: mapGeneric, verify: (d, s) => verifyGeneric(d.headers, d.raw, s) },
};
