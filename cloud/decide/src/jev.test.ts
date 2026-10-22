import { describe, expect, it } from "vitest";
import { ModelUnavailableError, OutputInvalidError } from "./errors.js";
import { HttpJevClient } from "./jev.js";

const req = { state: "STATE", replayKey: "k", replayInput: { secret: "x" }, timeoutMs: 1000 };

function client(status: number, body: unknown) {
  const calls: Array<{ url: string; init: RequestInit | undefined }> = [];
  const f: typeof fetch = async (input, init) => {
    calls.push({ url: String(input), init });
    return new Response(typeof body === "string" ? body : JSON.stringify(body), { status });
  };
  return { jev: new HttpJevClient({ apiKey: "jev-key", fetch: f }), calls };
}

describe("HttpJevClient (unverified API shape)", () => {
  it("posts a choice question and maps the answer", async () => {
    const { jev, calls } = client(200, {
      model: "jev-1.13.0",
      answers: { level: { type: "choice", choice: "tell", probabilities: {}, confidence: 0.81 } },
      usage: { input_tokens: 300, output_tokens: 4 },
    });
    expect(await jev.classify(req)).toEqual({ level: "tell", confidence: 0.81, model: "jev-1.13.0", inputTokens: 300 });
    expect(calls[0]?.url).toBe("https://api.typesafe.ai/v1/systemone");
    const body = JSON.parse(String(calls[0]?.init?.body));
    expect(body).toMatchObject({ model: "jev-latest", state: "STATE", questions: { level: { type: "choice" } } });
    expect(Object.keys(body.questions.level.criteria)).toEqual(["wake", "tell", "log"]);
    expect(JSON.stringify(body)).not.toContain("secret");
  });

  it("errors are typed", async () => {
    await expect(client(529, {}).jev.classify(req)).rejects.toBeInstanceOf(ModelUnavailableError);
    await expect(client(200, "nope").jev.classify(req)).rejects.toBeInstanceOf(OutputInvalidError);
    await expect(client(200, { model: "m", answers: {} }).jev.classify(req)).rejects.toBeInstanceOf(OutputInvalidError);
    await expect(
      client(200, { model: "m", answers: { level: { choice: "panic", confidence: 0.9 } } }).jev.classify(req),
    ).rejects.toBeInstanceOf(OutputInvalidError);
  });
});
