import type { DigestParams, EscalateParams, FixParams, QueueMessage } from "@pagerless/schema";
import type { AccountDO } from "../src/account.js";
import type { FakeDeliver } from "./worker.js";

declare global {
  namespace Cloudflare {
    interface Env {
      ACCOUNT: DurableObjectNamespace<AccountDO>;
      ESCALATE: Workflow<EscalateParams>;
      FIX: Workflow<FixParams>;
      DIGEST: Workflow<DigestParams>;
      AUDIT: R2Bucket;
      DELIVER: Service<FakeDeliver>;
      INGEST_QUEUE: Queue<QueueMessage>;
    }
  }
}
