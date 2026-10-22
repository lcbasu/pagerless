import { WorkflowEntrypoint, type WorkflowEvent, type WorkflowStep } from "cloudflare:workers";
import type { ChannelCheckParams, DigestParams, EscalateParams, FixParams } from "@pagerless/schema";
import { type ChannelCheckResult, runChannelCheck } from "./channel-check.js";
import { type DigestResult, runDigest } from "./digest.js";
import { defaultDeps, type FlowDeps, type FlowsEnv, withRetryDelay } from "./env.js";
import { type EscalateResult, runEscalate } from "./escalate.js";
import { type FixResult, runFix } from "./fix.js";

export type { ChannelCheckResult, ChannelNotice, ChannelTest } from "./channel-check.js";
export { type Credentials, envCredentials, MissingCredentials } from "./credentials.js";
export { type DigestResult, digestTargets } from "./digest.js";
export { accountStub, defaultDeps, type FlowDeps, type FlowsEnv } from "./env.js";
export type { EscalateOutcome, EscalateResult, SendRecord } from "./escalate.js";
export type { FixOutcome, FixResult } from "./fix.js";
export { guidedFix, quietConfig, quietUntil } from "./plan.js";

type DepsInput = Partial<FlowDeps> | ((env: FlowsEnv) => Partial<FlowDeps>);

/**
 * Builds the Workflow classes with injected side effects. Production uses the defaults
 * (exported below); tests and dev can swap the connector registry, clock, fetch or credentials.
 */
export function createFlows(input: DepsInput = {}) {
  const resolve = (env: FlowsEnv): FlowDeps => ({
    ...defaultDeps,
    ...(typeof input === "function" ? input(env) : input),
  });

  class EscalateWorkflow extends WorkflowEntrypoint<FlowsEnv, EscalateParams> {
    override run(event: Readonly<WorkflowEvent<EscalateParams>>, step: WorkflowStep): Promise<EscalateResult> {
      return runEscalate(this.env, resolve(this.env), event, withRetryDelay(this.env, step));
    }
  }

  class FixWorkflow extends WorkflowEntrypoint<FlowsEnv, FixParams> {
    override run(event: Readonly<WorkflowEvent<FixParams>>, step: WorkflowStep): Promise<FixResult> {
      return runFix(this.env, resolve(this.env), event, withRetryDelay(this.env, step));
    }
  }

  class DigestWorkflow extends WorkflowEntrypoint<FlowsEnv, DigestParams> {
    override run(event: Readonly<WorkflowEvent<DigestParams>>, step: WorkflowStep): Promise<DigestResult> {
      return runDigest(this.env, resolve(this.env), event, withRetryDelay(this.env, step));
    }
  }

  class ChannelCheckWorkflow extends WorkflowEntrypoint<FlowsEnv, ChannelCheckParams> {
    override run(event: Readonly<WorkflowEvent<ChannelCheckParams>>, step: WorkflowStep): Promise<ChannelCheckResult> {
      return runChannelCheck(this.env, resolve(this.env), event, withRetryDelay(this.env, step));
    }
  }

  return { EscalateWorkflow, FixWorkflow, DigestWorkflow, ChannelCheckWorkflow };
}

/**
 * Bound by cloud/core: `workflows: [{ binding: "ESCALATE", class_name: "EscalateWorkflow" }, FIX,
 * DIGEST, CHANNEL_CHECK]`.
 */
export const { EscalateWorkflow, FixWorkflow, DigestWorkflow, ChannelCheckWorkflow } = createFlows();
