import type {
  ChannelCheckParams,
  DeliverApi,
  DigestParams,
  EscalateParams,
  FixParams,
  QueueMessage,
} from "@pagerless/schema";
import type { AccountDO } from "./account.js";

/** Bindings for pl-core. Names match `Bindings` in @pagerless/schema and wrangler.jsonc. */
export interface Env {
  ACCOUNT: DurableObjectNamespace<AccountDO>;
  ESCALATE: Workflow<EscalateParams>;
  FIX: Workflow<FixParams>;
  DIGEST?: Workflow<DigestParams>;
  CHANNEL_CHECK?: Workflow<ChannelCheckParams>;
  /** pl-audit bucket: nightly JSONL copies of each account's audit chain. */
  AUDIT: R2Bucket;
  /** pl-deliver: used for agent questions (askHuman). Optional so core runs without it locally. */
  DELIVER?: Service<DeliverApi & Rpc.WorkerEntrypointBranded>;
  INGEST_QUEUE?: Queue<QueueMessage>;
  /** WebAuthn relying party ID, e.g. "pagerless.dev". */
  WEBAUTHN_RP_ID?: string;
  /** Comma-separated allowed WebAuthn origins, e.g. "https://app.pagerless.dev". */
  WEBAUTHN_ORIGINS?: string;
  /** Base URL for deep links in deliveries. */
  APP_URL?: string;
  /** Seconds without a heartbeat before "app_silent" fires (default 300). */
  HEARTBEAT_SILENT_S?: string;
  /** Seconds an approval challenge stays valid (default Timing.approvalTtlS). */
  APPROVAL_TTL_S?: string;
  /** Helper AI allowance per account per month, in micro-dollars (D-8). */
  AI_MONTHLY_ALLOWANCE_MICRO_USD?: string;
  /** AI mode for @pagerless/decide: unset/"replay" (default), "live" or "record". */
  AI?: string;
  ANTHROPIC_API_KEY?: string;
  JEV_API_KEY?: string;
  JEV_BASE_URL?: string;
  /** 32 bytes, base64. Wraps each account's data key for customer secrets. */
  SECRETS_MASTER_KEY?: string;
  /** Used by the flows bound in this Worker. */
  ESCALATE_STEP_S?: string;
  VERIFY_WINDOW_S?: string;
  PL_CONNECTIONS?: string;
}
