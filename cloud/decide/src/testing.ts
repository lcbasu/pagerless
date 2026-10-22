import type { ModelCaller, ModelReply, ModelRequest } from "./ai.js";
import type { JevAnswer, JevClient, JevRequest } from "./jev.js";

/** Test doubles shared by the package's tests. Not exported from index. */

export function reply(text: unknown, over: Partial<ModelReply> = {}): ModelReply {
  return {
    model: "claude-opus-5-5",
    stopReason: "end_turn",
    refusalCategory: null,
    text: typeof text === "string" ? text : JSON.stringify(text),
    inputTokens: 10,
    outputTokens: 5,
    ...over,
  };
}

export class FakeCaller implements ModelCaller {
  readonly requests: ModelRequest[] = [];
  constructor(private readonly respond: (req: ModelRequest) => ModelReply | Error) {}

  async call(req: ModelRequest): Promise<ModelReply> {
    this.requests.push(req);
    const r = this.respond(req);
    if (r instanceof Error) throw r;
    return r;
  }

  models(): string[] {
    return this.requests.map((r) => r.model);
  }
}

export class FakeJev implements JevClient {
  readonly requests: JevRequest[] = [];
  constructor(private readonly respond: () => JevAnswer | Error) {}

  async classify(req: JevRequest): Promise<JevAnswer> {
    this.requests.push(req);
    const r = this.respond();
    if (r instanceof Error) throw r;
    return r;
  }
}
