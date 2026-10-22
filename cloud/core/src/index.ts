import type { Env } from "./env.js";
import { accountTarget, consume } from "./queue.js";

// The Workflow classes live in @pagerless/flows; core binds them (wrangler.jsonc) so they share its env.
export { ChannelCheckWorkflow, DigestWorkflow, EscalateWorkflow, FixWorkflow } from "@pagerless/flows";
export { AccountDO, PASSKEY_REQUIRED } from "./account.js";
export type { Env } from "./env.js";

export default {
  async fetch(): Promise<Response> {
    // pl-core has no public routes: api and the flows reach AccountDO over its binding.
    return new Response("Not found", { status: 404 });
  },

  async queue(batch: MessageBatch<unknown>, env: Env): Promise<void> {
    await consume(batch, accountTarget(env));
  },
} satisfies ExportedHandler<Env>;
