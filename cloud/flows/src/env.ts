import { getConnector } from "@pagerless/connectors";
import {
  type AccountAlertsApi,
  type AccountApi,
  type AccountEscalationApi,
  type AccountProblemsApi,
  type AccountProjectNamesApi,
  type AccountTrafficApi,
  type Connector,
  type DeliverApi,
  type DigestParams,
  type EscalateParams,
  Timing,
} from "@pagerless/schema";
import { type Credentials, envCredentials } from "./credentials.js";

/**
 * Bindings the flows need. cloud/core binds these classes and passes its own env, which must
 * provide ACCOUNT (AccountDO namespace) and DELIVER (service binding to cloud/deliver).
 */
export interface FlowsEnv {
  ACCOUNT: DurableObjectNamespace;
  DELIVER: DeliverApi;
  /** Needed by Fix to restart escalation after a failed or reverted fix. */
  ESCALATE?: Workflow<EscalateParams>;
  DIGEST?: Workflow<DigestParams>;
  /** Seconds between escalation steps (push → call → backup). 5 in dev, 300 in prod. */
  ESCALATE_STEP_S?: string;
  /** Seconds Fix watches the error rate before calling a fix good. */
  VERIFY_WINDOW_S?: string;
  /** Base URL for deep links in alerts. */
  APP_URL?: string;
  /** Secret: JSON map { connectionId: accessToken }. See credentials.ts. */
  PL_CONNECTIONS?: string;
}

/** What the flows call on AccountDO: AccountApi plus traffic (verify), the delivery report and alert settings. */
export type FlowAccount = AccountApi &
  AccountEscalationApi &
  AccountTrafficApi &
  Pick<AccountProblemsApi, "recordDelivery" | "listActions"> &
  Pick<AccountAlertsApi, "getAlertSettings"> &
  Pick<AccountProjectNamesApi, "projectName">;

/** Everything with a side effect, injectable so tests are deterministic. */
export type FlowDeps = {
  account: (env: FlowsEnv, accountId: string) => FlowAccount;
  deliver: (env: FlowsEnv) => DeliverApi;
  getConnector: (hostId: string) => Connector | undefined;
  credentials: (env: FlowsEnv) => Credentials;
  fetch: typeof fetch;
  now: () => number;
};

/**
 * Default AccountDO addressing: one DO per account, named by the account ID.
 * The RPC stub exposes the AccountApi methods; the cast is the RPC boundary.
 */
export function accountStub(env: FlowsEnv, accountId: string): FlowAccount {
  const ns = env.ACCOUNT;
  return ns.get(ns.idFromName(accountId)) as unknown as FlowAccount;
}

export const defaultDeps: FlowDeps = {
  account: accountStub,
  deliver: (env) => env.DELIVER,
  getConnector,
  credentials: envCredentials,
  fetch: (input, init) => fetch(input, init),
  now: () => Date.now(),
};

/** Positive integer seconds from an env string, else the default. Bad config never disables a timer. */
export function seconds(raw: string | undefined, fallback: number): number {
  if (raw === undefined || raw.trim() === "") return fallback;
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : fallback;
}

export const escalateStepS = (env: FlowsEnv) => seconds(env.ESCALATE_STEP_S, Timing.escalateStepS);
export const verifyWindowS = (env: FlowsEnv) => seconds(env.VERIFY_WINDOW_S, Timing.verifyWindowS);

export const appUrl = (env: FlowsEnv) => (env.APP_URL ?? "https://pagerless.app").replace(/\/+$/, "");

export function errorText(e: unknown): string {
  return e instanceof Error ? `${e.name}: ${e.message}` : String(e);
}

/** Releases an RPC result (e.g. a WorkflowInstance handle) we don't keep. */
export function release(x: unknown): void {
  const dispose = (x as { [Symbol.dispose]?: () => void } | null)?.[Symbol.dispose];
  if (typeof dispose === "function") dispose.call(x);
}
