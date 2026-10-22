import { describe, expect, it } from "vitest";
import { z } from "zod";
import { AnthropicCaller, buildParams, type ModelRequest, readJson } from "./ai.js";
import { ModelUnavailableError, OutputInvalidError, RefusalError, TruncatedError } from "./errors.js";
import { reply } from "./testing.js";

const req: ModelRequest = {
  purpose: "diagnose",
  model: "claude-opus-5-5",
  effort: "high",
  system: "SYSTEM",
  user: "USER",
  schema: { type: "object" },
  maxTokens: 1000,
  timeoutMs: 5000,
  replayKey: "k",
  replayInput: { secret: "never sent" },
};

describe("buildParams", () => {
  it("Opus 5.5: adaptive thinking, effort, structured output, fallbacks default, top-level cache", () => {
    const p = buildParams(req);
    expect(p).toMatchObject({
      model: "claude-opus-5-5",
      thinking: { type: "adaptive" },
      output_config: { effort: "high", format: { type: "json_schema", schema: { type: "object" } } },
      betas: ["server-side-fallback-2026-07-01"],
      fallbacks: "default",
      cache_control: { type: "ephemeral" },
      system: "SYSTEM",
    });
    expect(JSON.stringify(p)).not.toContain("never sent");
  });

  it("Haiku 4.5: no effort, thinking or fallbacks (unsupported there)", () => {
    const p = buildParams({ ...req, model: "claude-haiku-4-5", effort: "low" });
    expect(p.thinking).toBeUndefined();
    expect(p.fallbacks).toBeUndefined();
    expect(p.betas).toBeUndefined();
    expect(p.output_config).toEqual({ format: { type: "json_schema", schema: { type: "object" } } });
  });
});

describe("readJson", () => {
  const S = z.object({ a: z.number() });
  it("checks stop_reason before reading content", () => {
    expect(() => readJson(reply({ a: 1 }, { stopReason: "refusal", refusalCategory: "bio" }), S)).toThrow(RefusalError);
    expect(() => readJson(reply({ a: 1 }, { stopReason: "max_tokens" }), S)).toThrow(TruncatedError);
  });
  it("validates", () => {
    expect(readJson(reply({ a: 1 }), S)).toEqual({ a: 1 });
    expect(() => readJson(reply({ a: "x" }), S)).toThrow(OutputInvalidError);
    expect(() => readJson(reply("nope"), S)).toThrow(OutputInvalidError);
  });
});

describe("AnthropicCaller (SDK over an injected fetch)", () => {
  function fakeFetch(status: number, body: unknown) {
    const calls: Array<{ url: string; headers: Headers; body: Record<string, unknown> }> = [];
    const f: typeof fetch = async (input, init) => {
      const r = new Request(input, init);
      calls.push({ url: r.url, headers: r.headers, body: (await r.json()) as Record<string, unknown> });
      return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
    };
    return { f, calls };
  }

  const message = (over: Record<string, unknown> = {}) => ({
    id: "msg_1",
    type: "message",
    role: "assistant",
    model: "claude-opus-5-5",
    content: [
      { type: "thinking", thinking: "", signature: "s" },
      { type: "text", text: '{"a":1}' },
    ],
    stop_reason: "end_turn",
    stop_details: null,
    usage: { input_tokens: 100, output_tokens: 20, cache_read_input_tokens: 900 },
    ...over,
  });

  it("sends the beta fallback header and body, returns text and usage", async () => {
    const { f, calls } = fakeFetch(200, message());
    const out = await new AnthropicCaller({ apiKey: "test-key", fetch: f, maxRetries: 0 }).call(req);
    expect(out).toMatchObject({ model: "claude-opus-5-5", stopReason: "end_turn", text: '{"a":1}', inputTokens: 1000 });
    expect(calls[0]?.url).toContain("/v1/messages?beta=true");
    expect(calls[0]?.headers.get("anthropic-beta")).toContain("server-side-fallback-2026-07-01");
    expect(calls[0]?.body).toMatchObject({ fallbacks: "default", thinking: { type: "adaptive" } });
    expect(calls[0]?.body.betas).toBeUndefined();
  });

  it("surfaces refusal stop_reason and category", async () => {
    const { f } = fakeFetch(
      200,
      message({
        content: [],
        stop_reason: "refusal",
        stop_details: { type: "refusal", category: "cyber", explanation: null },
      }),
    );
    const out = await new AnthropicCaller({ apiKey: "k", fetch: f, maxRetries: 0 }).call(req);
    expect(out).toMatchObject({ stopReason: "refusal", refusalCategory: "cyber" });
    expect(() => readJson(out, z.object({}))).toThrow(RefusalError);
  });

  it("wraps API errors as ModelUnavailableError", async () => {
    const { f } = fakeFetch(529, { type: "error", error: { type: "overloaded_error", message: "busy" } });
    await expect(new AnthropicCaller({ apiKey: "k", fetch: f, maxRetries: 0 }).call(req)).rejects.toBeInstanceOf(
      ModelUnavailableError,
    );
  });
});
