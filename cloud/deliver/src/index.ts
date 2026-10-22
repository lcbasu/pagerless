import { WorkerEntrypoint } from "cloudflare:workers";
import type { Channel, DeliverApi, DeliveryRequest, DeliveryResult, Person } from "@pagerless/schema";
import { Deliverer } from "./deliver.js";
import type { DeliverEnv } from "./env.js";
import { EnvSecretResolver } from "./secrets.js";
import { TokenCache } from "./tokens.js";

/** Isolate-wide: APNs JWTs and FCM access tokens are reused across requests. */
const tokens = new TokenCache();

/**
 * DeliverApi has a `test(channel, person)` method, and workers-types declares
 * `WorkerEntrypoint.test(controller)` for workerd's test runner. The runtime class must be
 * WorkerEntrypoint for RPC, and `test` is not a reserved RPC name
 * (developers.cloudflare.com/workers/runtime-apis/rpc/reserved-methods), so only the type is
 * narrowed here to drop the conflicting declaration.
 */
const RpcEntrypoint = WorkerEntrypoint as unknown as new (
  ctx: ExecutionContext,
  env: DeliverEnv,
) => { readonly ctx: ExecutionContext; readonly env: DeliverEnv };

/**
 * pl-deliver. Reached only through the DELIVER service binding (RPC); it has no public routes.
 *   const r = await env.DELIVER.send(req)
 */
export default class DeliverEntrypoint extends RpcEntrypoint implements DeliverApi {
  private deliverer(): Deliverer {
    return new Deliverer({
      env: this.env,
      secrets: new EnvSecretResolver(this.env as unknown as Record<string, unknown>),
      tokens,
    });
  }

  async send(req: DeliveryRequest): Promise<DeliveryResult> {
    return this.deliverer().send(req);
  }

  async test(channel: Channel, person: Person): Promise<DeliveryResult> {
    return this.deliverer().test(channel, person);
  }

  async fetch(): Promise<Response> {
    return new Response("Not found", { status: 404 });
  }
}
