import { WorkerEntrypoint } from "cloudflare:workers";
import type { ChannelTestRequest, DeliverApi, DeliveryRequest, DeliveryResult } from "@pagerless/schema";
import { Deliverer } from "./deliver.js";
import type { DeliverEnv } from "./env.js";
import { customerSecretsFor } from "./resolver.js";
import { TokenCache } from "./tokens.js";

/** Isolate-wide: APNs JWTs and FCM access tokens are reused across requests. */
const tokens = new TokenCache();

/**
 * pl-deliver. Reached only through the DELIVER service binding (RPC); it has no public routes.
 *   const r = await env.DELIVER.send(req)
 *   const t = await env.DELIVER.testChannel({ channel, person, accountId })
 * There is deliberately no `test` method: workerd reserves that name for its test handler, and RPC
 * calls to it only deliver the first argument (DeliverApi.test is deprecated for that reason).
 */
export default class DeliverEntrypoint extends WorkerEntrypoint<DeliverEnv> implements Omit<DeliverApi, "test"> {
  private deliverer(): Deliverer {
    return new Deliverer({ env: this.env, secrets: (accountId) => customerSecretsFor(this.env, accountId), tokens });
  }

  async send(req: DeliveryRequest): Promise<DeliveryResult> {
    return this.deliverer().send(req);
  }

  async testChannel(req: ChannelTestRequest): Promise<DeliveryResult> {
    return this.deliverer().testChannel(req);
  }

  override async fetch(): Promise<Response> {
    return new Response("Not found", { status: 404 });
  }
}
