import { WorkflowEntrypoint, type WorkflowEvent, type WorkflowStep } from "cloudflare:workers";
import { type Credentials, createFlows, envCredentials, type FixResult, type FlowsEnv } from "@pagerless/flows";
import { type AccountConnectionsApi, accountErrorCode, type FixParams } from "@pagerless/schema";

/**
 * The Workflow classes core binds. Escalate, Digest and ChannelCheck are flows' defaults. Fix gets
 * account-backed credentials: the host token comes from the account's connection (its secretRef,
 * resolved by AccountDO), falling back to env tokens (PL_CONNECTIONS) for local dev.
 */
export function accountCredentials(env: FlowsEnv, accountId: string): Credentials {
  const fallback = envCredentials(env);
  return {
    async accessToken(connectionId) {
      const stub = env.ACCOUNT.get(env.ACCOUNT.idFromName(accountId)) as unknown as AccountConnectionsApi;
      try {
        return await stub.connectionAccessToken(connectionId);
      } catch (err) {
        // Unknown connection or secret: try env (dev); anything else is an outage and must surface.
        if (accountErrorCode(err) !== "not_found") throw err;
        return fallback.accessToken(connectionId);
      }
    },
  };
}

const flows = createFlows();

export const EscalateWorkflow = flows.EscalateWorkflow;
export const DigestWorkflow = flows.DigestWorkflow;
export const ChannelCheckWorkflow = flows.ChannelCheckWorkflow;

/**
 * Fix with credentials scoped to the run's account. flows' Credentials takes only a connection id,
 * so the account comes from the run's params; the inner flows instance is built per run.
 */
export class FixWorkflow extends WorkflowEntrypoint<FlowsEnv, FixParams> {
  override run(event: Readonly<WorkflowEvent<FixParams>>, step: WorkflowStep): Promise<FixResult> {
    const { FixWorkflow: Inner } = createFlows({
      credentials: (env) => accountCredentials(env, event.payload.accountId),
    });
    return new Inner(this.ctx, this.env).run(event, step);
  }
}
