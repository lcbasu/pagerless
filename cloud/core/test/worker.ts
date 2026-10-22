import { WorkerEntrypoint } from "cloudflare:workers";
import type { DeliveryRequest, DeliveryResult } from "@pagerless/schema";

/** Test worker: everything pl-core exports, plus a fake DELIVER entrypoint that records sends. */
export * from "../src/index.js";
export { default } from "../src/index.js";

export const sent: DeliveryRequest[] = [];

export class FakeDeliver extends WorkerEntrypoint {
  async send(req: DeliveryRequest): Promise<DeliveryResult> {
    sent.push(req);
    return { ok: true, providerId: `fake_${sent.length}`, at: Date.now() };
  }

  async sentCount(): Promise<number> {
    return sent.length;
  }
}
