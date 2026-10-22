import type {
  AccountAlertsApi,
  AccountApi,
  AccountCheckInsApi,
  AccountConnectionsApi,
  AccountPasskeysApi,
  AccountProblemsApi,
  AccountSecretsApi,
  AccountSettingsApi,
  AccountStatusApi,
  AgentLoopApi,
  DeliverApi,
} from "@pagerless/schema";
import { platformRandom, type Random } from "./crypto.js";
import { type DirectoryDO, directoryName } from "./directory.js";

/** Bindings and vars from wrangler.jsonc, plus secrets set with `wrangler secret put`. */
export interface Env {
  ACCOUNT: DurableObjectNamespace;
  DIRECTORY: DurableObjectNamespace<DirectoryDO>;
  DELIVER: Fetcher;
  /** pl-ingest, forwarded under /ingest/* so local dev needs one URL (Ingest.localEventsUrl). */
  INGEST: Fetcher;
  KEYS: KVNamespace;
  /** Workers Rate Limiting for /mcp, keyed by API token id. */
  MCP_RATE_LIMIT?: RateLimit;
  /** WebAuthn relying party id: "localhost" in dev, the apex domain in prod. */
  RP_ID: string;
  RP_NAME: string;
  /** Public origin of this API, e.g. http://localhost:8787. */
  API_ORIGIN: string;
  /** Comma-separated web app origins allowed for CORS, cookies and WebAuthn. */
  WEB_ORIGINS: string;
  /** "dev" relaxes nothing security-relevant; it only labels logs and emails. */
  ENVIRONMENT: string;
  GOOGLE_CLIENT_ID?: string;
  GOOGLE_CLIENT_SECRET?: string;
  GITHUB_CLIENT_ID?: string;
  GITHUB_CLIENT_SECRET?: string;
  /** `connect` integrations, off until each lands: SNS endpoint for CloudWatch alarms, "1" for check-ins. */
  CLI_ALARM_INTAKE_URL?: string;
  CLI_CHECKINS?: string;
  /** S3 URL of the CloudFormation template for the AWS undo role, and the principal it trusts. */
  AWS_ROLE_TEMPLATE_URL?: string;
  AWS_ROLE_PRINCIPAL_ARN?: string;
}

export type DirectoryApi = Pick<DirectoryDO, Exclude<keyof DirectoryDO, keyof DurableObject>>;

/** Everything AccountDO (pl-core) exposes over RPC. */
export type AccountStub = AccountApi &
  AccountPasskeysApi &
  AgentLoopApi &
  AccountSecretsApi &
  AccountConnectionsApi &
  AccountProblemsApi &
  AccountAlertsApi &
  AccountSettingsApi &
  AccountStatusApi &
  AccountCheckInsApi;

export type Config = {
  rpId: string;
  rpName: string;
  apiOrigin: string;
  webOrigins: string[];
  /** The origin users land on after sign-in (first of webOrigins). */
  webOrigin: string;
  google: { clientId: string; clientSecret: string } | null;
  github: { clientId: string; clientSecret: string } | null;
  /** What `npx pagerless connect` may set up on this server (null / false: not yet). */
  cli: {
    alarmIntakeUrl: string | null;
    checkins: boolean;
    awsRole: { templateUrl: string; principalArn: string } | null;
  };
};

/** Everything a route touches that has side effects. Tests swap these. */
export type Deps = {
  config: Config;
  account(accountId: string): AccountStub;
  ingest: Fetcher;
  directory: DirectoryApi;
  deliver: DeliverApi;
  keys: KVNamespace;
  fetch: typeof fetch;
  now: () => number;
  random: Random;
};

export function configFromEnv(env: Env): Config {
  const webOrigins = env.WEB_ORIGINS.split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  const pair = (id?: string, secret?: string) => (id && secret ? { clientId: id, clientSecret: secret } : null);
  return {
    rpId: env.RP_ID,
    rpName: env.RP_NAME,
    apiOrigin: env.API_ORIGIN.replace(/\/$/, ""),
    webOrigins,
    webOrigin: webOrigins[0] ?? env.API_ORIGIN,
    google: pair(env.GOOGLE_CLIENT_ID, env.GOOGLE_CLIENT_SECRET),
    github: pair(env.GITHUB_CLIENT_ID, env.GITHUB_CLIENT_SECRET),
    cli: {
      alarmIntakeUrl: env.CLI_ALARM_INTAKE_URL || null,
      checkins: env.CLI_CHECKINS === "1",
      awsRole:
        env.AWS_ROLE_TEMPLATE_URL && env.AWS_ROLE_PRINCIPAL_ARN
          ? { templateUrl: env.AWS_ROLE_TEMPLATE_URL, principalArn: env.AWS_ROLE_PRINCIPAL_ARN }
          : null,
    },
  };
}

export function depsFromEnv(env: Env): Deps {
  return {
    config: configFromEnv(env),
    // RPC stubs are typed loosely by workers-types; AccountDO (pl-core) implements AccountApi.
    account: (accountId) => env.ACCOUNT.get(env.ACCOUNT.idFromName(accountId)) as unknown as AccountStub,
    directory: env.DIRECTORY.get(env.DIRECTORY.idFromName(directoryName())) as unknown as DirectoryApi,
    // pl-deliver's default entrypoint implements DeliverApi over RPC.
    deliver: env.DELIVER as unknown as DeliverApi,
    ingest: env.INGEST,
    keys: env.KEYS,
    fetch: (input, init) => fetch(input, init),
    now: () => Date.now(),
    random: platformRandom,
  };
}
