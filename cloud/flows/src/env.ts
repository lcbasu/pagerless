import type { WorkflowStep, WorkflowStepConfig } from "cloudflare:workers";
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
  /**
   * Tests only: replaces every step's retry delay (ms, constant backoff). disableSleeps covers
   * step.sleep, not retry backoff, which otherwise waits in real time (3 s per failed send).
   */
  FLOWS_RETRY_DELAY_MS?: string;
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

/**
 * The step API with every retry delay replaced by FLOWS_RETRY_DELAY_MS, when set (tests). Unset in
 * production: the step is returned as is.
 */
export function withRetryDelay(env: FlowsEnv, step: WorkflowStep): WorkflowStep {
  const raw = env.FLOWS_RETRY_DELAY_MS;
  const ms = raw === undefined || raw.trim() === "" ? Number.NaN : Number(raw);
  if (!Number.isFinite(ms) || ms < 0) return step;
  const fast = (c: WorkflowStepConfig): WorkflowStepConfig =>
    c.retries ? { ...c, retries: { ...c.retries, delay: ms, backoff: "constant" } } : c;
  const doStep = (name: string, a: unknown, b?: unknown) =>
    typeof a === "function"
      ? (step.do as (n: string, f: unknown) => Promise<unknown>)(name, a)
      : (step.do as (n: string, c: WorkflowStepConfig, f: unknown) => Promise<unknown>)(
          name,
          fast(a as WorkflowStepConfig),
          b,
        );
  // A plain object, not a Proxy: the step is an RPC stub, so unknown properties become remote calls.
  const wrapped = {
    do: doStep,
    sleep: (name: string, d: Parameters<WorkflowStep["sleep"]>[1]) => step.sleep(name, d),
    sleepUntil: (name: string, t: Parameters<WorkflowStep["sleepUntil"]>[1]) => step.sleepUntil(name, t),
    waitForEvent: (name: string, o: Parameters<WorkflowStep["waitForEvent"]>[1]) => step.waitForEvent(name, o),
  };
  // Safe: same methods and signatures as WorkflowStep; only `do`'s retry config is rewritten.
  return wrapped as unknown as WorkflowStep;
}
