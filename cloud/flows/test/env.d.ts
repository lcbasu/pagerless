import type { DigestParams, EscalateParams, FixParams } from "@pagerless/schema";
import type { FakeAccount, FakeHost } from "./worker.js";

declare global {
  namespace Cloudflare {
    interface Env {
      ACCOUNT: DurableObjectNamespace<FakeAccount>;
      HOST: DurableObjectNamespace<FakeHost>;
      ESCALATE: Workflow<EscalateParams>;
      FIX: Workflow<FixParams>;
      DIGEST: Workflow<DigestParams>;
    }
  }
}
