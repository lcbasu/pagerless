import type { ChannelTestRequest, DeliveryRequest, DeliveryResult } from "@pagerless/schema";
import type { FakeAccount } from "./worker.js";

declare global {
  namespace Cloudflare {
    interface Env {
      ACCOUNT: DurableObjectNamespace<FakeAccount>;
      /** The real pl-deliver entrypoint over a service binding (RPC). */
      DELIVER: Fetcher & {
        send(req: DeliveryRequest): Promise<DeliveryResult>;
        testChannel(req: ChannelTestRequest): Promise<DeliveryResult>;
      };
    }
  }
}
