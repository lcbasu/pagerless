import {
  Channel,
  type ChannelKind,
  type ChannelTestRequest,
  type DeliverApi,
  type DeliveryRequest,
  type DeliveryResult,
  Level,
  Person,
} from "@pagerless/schema";
import { z } from "zod";
import type { Adapter, AdapterContext, Logger } from "./adapter.js";
import { DeliveryError } from "./adapter.js";
import { apnsAdapter } from "./adapters/apns.js";
import { callAdapter } from "./adapters/call.js";
import { emailAdapter } from "./adapters/email.js";
import { fcmAdapter } from "./adapters/fcm.js";
import { slackAdapter } from "./adapters/slack.js";
import { telegramAdapter } from "./adapters/telegram.js";
import { webhookAdapter } from "./adapters/webhook.js";
import { bodyForButtons, TEST_PROBLEM_ID, testCopy } from "./copy.js";
import type { DeliverEnv } from "./env.js";
import { platformSecretsFor } from "./resolver.js";
import { ScopedSecrets, SecretError, type SecretResolver, SecretUnavailableError } from "./secrets.js";
import { TokenCache } from "./tokens.js";

export const adapters: Partial<Record<ChannelKind, Adapter>> = {
  push_ios: apnsAdapter,
  push_android: fcmAdapter,
  slack: slackAdapter,
  telegram: telegramAdapter,
  email: emailAdapter,
  webhook: webhookAdapter,
  call: callAdapter,
};

/** Runtime check of a DeliveryRequest arriving over RPC. Channel and Person use the wire schemas. */
const DeliveryRequestSchema = z.object({
  accountId: z.string().min(1).max(64),
  problemId: z.string().min(1).max(64),
  level: Level,
  person: Person,
  channel: Channel,
  title: z.string().min(1).max(500),
  body: z.string().max(20000),
  buttons: z.array(z.enum(["approve", "ack", "open", "take_over"])).max(4),
  actionId: z.string().max(64).optional(),
  deepLink: z.string().url().max(2000),
});

const ChannelTestRequestSchema = z.object({
  channel: Channel,
  person: Person,
  accountId: z.string().min(1).max(64).optional(),
});

export type DelivererDeps = {
  env: DeliverEnv;
  /**
   * Customer secrets (channel config references). A factory receives the account id (null for a
   * channel test without one); the Worker resolves only through that account's AccountDO.
   */
  secrets: SecretResolver | ((accountId: string | null) => SecretResolver);
  /** Pagerless's own provider keys (`secret:<name>:platform`). Defaults to env. */
  platformSecrets?: SecretResolver;
  fetch?: typeof fetch;
  now?: () => number;
  randomId?: () => string;
  tokens?: TokenCache;
  log?: Logger;
  timeoutMs?: number;
};

const defaultLog: Logger = (event, fields) => console.log(JSON.stringify({ event, ...fields }));

/**
 * DeliverApi implementation. Never throws for a delivery failure: every outcome is a DeliveryResult
 * with plain-words error text, so the Escalate workflow can move to the next channel.
 */
export class Deliverer implements DeliverApi {
  private readonly fetchFn: typeof fetch;
  private readonly now: () => number;
  private readonly randomId: () => string;
  private readonly tokens: TokenCache;
  private readonly log: Logger;
  private readonly timeoutMs: number;

  constructor(private readonly deps: DelivererDeps) {
    this.fetchFn = deps.fetch ?? ((input, init) => fetch(input, init));
    this.now = deps.now ?? Date.now;
    this.randomId = deps.randomId ?? (() => crypto.randomUUID().replace(/-/g, ""));
    this.tokens = deps.tokens ?? new TokenCache();
    this.log = deps.log ?? defaultLog;
    this.timeoutMs = deps.timeoutMs ?? 10_000;
  }

  async send(input: DeliveryRequest): Promise<DeliveryResult> {
    const parsed = DeliveryRequestSchema.safeParse(input);
    if (!parsed.success) {
      const path = parsed.error.issues[0]?.path.join(".") ?? "request";
      this.log("deliver.invalid", { field: path });
      return { ok: false, error: `The alert was malformed (${path}). This is our bug, not yours.`, at: this.now() };
    }
    return this.dispatch(parsed.data, parsed.data.accountId);
  }

  async testChannel(input: ChannelTestRequest): Promise<DeliveryResult> {
    const parsed = ChannelTestRequestSchema.safeParse(input);
    if (!parsed.success) {
      const path = parsed.error.issues[0]?.path.join(".") || "request";
      this.log("deliver.invalid", { field: path });
      return {
        ok: false,
        error: `The channel test was malformed (${path}). This is our bug, not yours.`,
        at: this.now(),
      };
    }
    const { channel, person, accountId } = parsed.data;
    const copy = testCopy(channel.kind);
    const account = accountId ?? null;
    return this.dispatch(
      {
        accountId: account ?? "test",
        problemId: TEST_PROBLEM_ID,
        level: "tell",
        person,
        channel,
        title: copy.title,
        body: copy.body,
        buttons: [],
        deepLink: this.deps.env.API_BASE_URL ?? "https://pagerless.dev",
      },
      account,
    );
  }

  /** @deprecated Library-only shim for DeliverApi.test; pl-deliver exposes testChannel over RPC. */
  async test(channel: Channel, person: Person, accountId?: string): Promise<DeliveryResult> {
    return this.testChannel({ channel, person, accountId });
  }

  private async dispatch(req: DeliveryRequest, secretsAccount: string | null): Promise<DeliveryResult> {
    const started = this.now();
    const d = this.deps.secrets;
    const secrets = new ScopedSecrets(
      typeof d === "function" ? d(secretsAccount) : d,
      this.deps.platformSecrets ?? platformSecretsFor(this.deps.env),
    );
    const base = { channelId: req.channel.id, kind: req.channel.kind, problemId: req.problemId, level: req.level };
    const adapter = adapters[req.channel.kind];
    if (!adapter) {
      this.log("deliver.unsupported", base);
      return { ok: false, error: `Pagerless cannot send ${req.channel.kind} alerts yet.`, at: started };
    }
    const ctx: AdapterContext = {
      env: this.deps.env,
      fetch: this.fetchFn,
      now: this.now,
      randomId: this.randomId,
      secrets,
      tokens: this.tokens,
      timeoutMs: this.timeoutMs,
    };
    try {
      // The body must match the buttons (#21): no "Tap I'm on it" on an Approve / Take over alert.
      const out = await adapter.send({ ...req, body: bodyForButtons(req.body, req.buttons) }, ctx);
      this.log("deliver.ok", { ...base, ms: this.now() - started });
      return out.providerId ? { ok: true, providerId: out.providerId, at: this.now() } : { ok: true, at: this.now() };
    } catch (e) {
      const { message, retryable, status } = toPlainError(e);
      const error = secrets.scrub(message);
      const errorType = e instanceof Error ? e.name : typeof e;
      this.log("deliver.failed", { ...base, ms: this.now() - started, status, retryable, errorType, error });
      return { ok: false, error, at: this.now() };
    }
  }
}

function toPlainError(e: unknown): { message: string; retryable: boolean; status: number | null } {
  if (e instanceof DeliveryError) return { message: e.message, retryable: e.retryable, status: e.status };
  if (e instanceof SecretError) {
    return { message: e.message, retryable: e instanceof SecretUnavailableError, status: null };
  }
  // Unknown errors are our bugs; never echo their text (it may hold request data).
  return {
    message: "Pagerless hit an unexpected error sending this alert. This is our bug, not yours.",
    retryable: true,
    status: null,
  };
}
