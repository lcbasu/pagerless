import { WorkflowEntrypoint, type WorkflowEvent, type WorkflowStep } from "cloudflare:workers";
import type { DigestParams, EscalateParams, FixParams } from "@pagerless/schema";
import { type DigestResult, runDigest } from "./digest.js";
import { defaultDeps, type FlowDeps, type FlowsEnv } from "./env.js";
import { type EscalateResult, runEscalate } from "./escalate.js";
import { type FixResult, runFix } from "./fix.js";

export { type Credentials, envCredentials, MissingCredentials } from "./credentials.js";
export { type DigestResult, digestTargets } from "./digest.js";
export { accountStub, defaultDeps, type FlowDeps, type FlowsEnv } from "./env.js";
export type { EscalateOutcome, EscalateResult, SendRecord } from "./escalate.js";
export type { FixOutcome, FixResult } from "./fix.js";
export { guidedFix, quietUntil } from "./plan.js";

type DepsInput = Partial<FlowDeps> | ((env: FlowsEnv) => Partial<FlowDeps>);

/**
 * Builds the three Workflow classes with injected side effects. Production uses the defaults
 * (exported below); tests and dev can swap the connector registry, clock, fetch or credentials.
 */
export function createFlows(input: DepsInput = {}) {
  const resolve = (env: FlowsEnv): FlowDeps => ({
    ...defaultDeps,
    ...(typeof input === "function" ? input(env) : input),
  });

  class EscalateWorkflow extends WorkflowEntrypoint<FlowsEnv, EscalateParams> {
    override run(event: Readonly<WorkflowEvent<EscalateParams>>, step: WorkflowStep): Promise<EscalateResult> {
      return runEscalate(this.env, resolve(this.env), event, step);
    }
  }

  class FixWorkflow extends WorkflowEntrypoint<FlowsEnv, FixParams> {
    override run(event: Readonly<WorkflowEvent<FixParams>>, step: WorkflowStep): Promise<FixResult> {
      return runFix(this.env, resolve(this.env), event, step);
    }
  }

  class DigestWorkflow extends WorkflowEntrypoint<FlowsEnv, DigestParams> {
    override run(event: Readonly<WorkflowEvent<DigestParams>>, step: WorkflowStep): Promise<DigestResult> {
      return runDigest(this.env, resolve(this.env), event, step);
    }
  }

  return { EscalateWorkflow, FixWorkflow, DigestWorkflow };
}

/** Bound by cloud/core: `workflows: [{ binding: "ESCALATE", class_name: "EscalateWorkflow" }, ...]`. */
export const { EscalateWorkflow, FixWorkflow, DigestWorkflow } = createFlows();
