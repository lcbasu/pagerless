import Anthropic from "@anthropic-ai/sdk";
import type { z } from "zod";
import { FALLBACK_BETA, Models } from "./config.js";
import { ModelUnavailableError, OutputInvalidError, RefusalError, TruncatedError } from "./errors.js";

/**
 * One model call, described independently of the transport so live, replay and record modes
 * share every line of parsing and validation.
 */
export type ModelRequest = {
  purpose: "decide" | "diagnose" | "summarize";
  model: string;
  /** `output_config.effort`; null for models that don't take it (Haiku 4.5). */
  effort: "low" | "medium" | "high" | null;
  /** Stable system prompt (cached). Never contains per-request data. */
  system: string;
  /** Per-request content, with untrusted data in delimited blocks. */
  user: string;
  /** JSON schema for `output_config.format`; null for plain text. */
  schema: Record<string, unknown> | null;
  maxTokens: number;
  timeoutMs: number;
  /** Hash of the logical input (see replay.ts). Used only by replay and record. */
  replayKey: string;
  /** The logical input behind `replayKey`, stored by the recorder. Never sent to the API. */
  replayInput: unknown;
};

export type ModelReply = {
  /** The model that produced the final answer (may differ after a server-side fallback). */
  model: string;
  stopReason: string | null;
  refusalCategory: string | null;
  text: string;
  inputTokens: number;
  outputTokens: number;
};

export interface ModelCaller {
  call(req: ModelRequest): Promise<ModelReply>;
}

/**
 * Check stop_reason before touching content, then parse and validate. Shared by every mode so
 * a replayed refusal behaves exactly like a live one.
 */
export function readJson<T>(reply: ModelReply, schema: z.ZodType<T>): T {
  if (reply.stopReason === "refusal") throw new RefusalError(reply.model, reply.refusalCategory);
  if (reply.stopReason === "max_tokens") throw new TruncatedError(reply.model);
  let raw: unknown;
  try {
    raw = JSON.parse(reply.text);
  } catch (e) {
    throw new OutputInvalidError(`${reply.model} returned non-JSON output`, { cause: e });
  }
  const parsed = schema.safeParse(raw);
  if (!parsed.success) {
    throw new OutputInvalidError(`${reply.model} output failed validation: ${parsed.error.message.slice(0, 200)}`);
  }
  return parsed.data;
}

export function readText(reply: ModelReply): string {
  if (reply.stopReason === "refusal") throw new RefusalError(reply.model, reply.refusalCategory);
  if (reply.stopReason === "max_tokens") throw new TruncatedError(reply.model);
  return reply.text;
}

/** Opus-tier models: adaptive thinking, effort, server-side refusal fallbacks. */
function isOpusTier(model: string): boolean {
  return model === Models.claude;
}

/** Builds the Messages API params for a request. Pure, exported for tests. */
export function buildParams(req: ModelRequest): Anthropic.Beta.MessageCreateParamsNonStreaming {
  const outputConfig: Anthropic.Beta.BetaOutputConfig = {};
  if (req.effort && isOpusTier(req.model)) outputConfig.effort = req.effort;
  if (req.schema) outputConfig.format = { type: "json_schema", schema: req.schema };

  const params: Anthropic.Beta.MessageCreateParamsNonStreaming = {
    model: req.model,
    max_tokens: req.maxTokens,
    // Top-level automatic caching: caches the stable system prompt prefix.
    cache_control: { type: "ephemeral" },
    system: req.system,
    messages: [{ role: "user", content: req.user }],
  };
  if (Object.keys(outputConfig).length > 0) params.output_config = outputConfig;
  if (isOpusTier(req.model)) {
    params.thinking = { type: "adaptive" };
    params.betas = [FALLBACK_BETA];
    params.fallbacks = "default";
  }
  return params;
}

/**
 * Live caller over the official SDK. The SDK is fetch-based and lists Cloudflare Workers as a
 * supported runtime (README "Requirements"), so no raw HTTP is needed.
 */
export class AnthropicCaller implements ModelCaller {
  private readonly client: Anthropic;

  constructor(opts: { apiKey: string; fetch?: typeof fetch; maxRetries?: number }) {
    this.client = new Anthropic({
      apiKey: opts.apiKey,
      maxRetries: opts.maxRetries ?? 1,
      ...(opts.fetch ? { fetch: opts.fetch } : {}),
    });
  }

  async call(req: ModelRequest): Promise<ModelReply> {
    let msg: Anthropic.Beta.BetaMessage;
    try {
      msg = await this.client.beta.messages.create(buildParams(req), { timeout: req.timeoutMs });
    } catch (e) {
      if (e instanceof Anthropic.APIError) {
        throw new ModelUnavailableError(`${req.model} API error ${e.status ?? "connection"}`, { cause: e });
      }
      throw new ModelUnavailableError(`${req.model} call failed`, { cause: e });
    }
    const text = msg.content
      .filter((b): b is Anthropic.Beta.BetaTextBlock => b.type === "text")
      .map((b) => b.text)
      .join("");
    return {
      model: msg.model,
      stopReason: msg.stop_reason,
      refusalCategory: msg.stop_details?.category ?? null,
      text,
      inputTokens: msg.usage.input_tokens + (msg.usage.cache_read_input_tokens ?? 0),
      outputTokens: msg.usage.output_tokens,
    };
  }
}
