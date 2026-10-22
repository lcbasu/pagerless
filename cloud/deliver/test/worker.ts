import { DurableObject } from "cloudflare:workers";
import { AccountError } from "@pagerless/schema";

export { default } from "../src/index.js";

/** The one customer secret the fake account holds. Not a real credential. */
export const FAKE_REF = "secret:slack_webhook:con_rpc";
export const FAKE_VALUE = "http://insecure.pagerless.test/hook";

/** AccountDO stand-in: records every resolveSecret call, holds one secret. */
export class FakeAccount extends DurableObject {
  async resolveSecret(ref: string): Promise<string> {
    const calls = (await this.ctx.storage.get<string[]>("calls")) ?? [];
    calls.push(ref);
    await this.ctx.storage.put("calls", calls);
    if (ref === FAKE_REF) return FAKE_VALUE;
    throw new AccountError("not_found", "no such secret");
  }

  async calls(): Promise<string[]> {
    return (await this.ctx.storage.get<string[]>("calls")) ?? [];
  }
}
