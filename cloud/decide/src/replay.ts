import { z } from "zod";
import type { ModelCaller, ModelReply, ModelRequest } from "./ai.js";
import { PROMPT_VERSION } from "./config.js";
import { ReplayMissError } from "./errors.js";
import { canonicalJson, sha256Hex } from "./hash.js";
import { JevAnswer, type JevClient, type JevRequest } from "./jev.js";

/**
 * AI=replay: deterministic answers keyed by a hash of the logical input (not the rendered
 * prompt), stored as JSON in fixtures/. AI=record: call live, then hand each entry to a sink
 * that writes it (a dev script, or a test). Fixtures store the raw reply (stop_reason + text),
 * so replayed answers go through the same refusal checks and zod validation as live ones.
 *
 * Fixtures may contain sample text. Record only against dev or seeded data, never production.
 */

export type ReplayKind = "model" | "jev";

export const ModelReplySchema = z.object({
  model: z.string(),
  stopReason: z.string().nullable(),
  refusalCategory: z.string().nullable().default(null),
  text: z.string(),
  inputTokens: z.number().int().nonnegative().default(0),
  outputTokens: z.number().int().nonnegative().default(0),
});

export const ReplayEntry = z.discriminatedUnion("kind", [
  z.object({
    key: z.string().length(64),
    kind: z.literal("model"),
    purpose: z.string(),
    model: z.string(),
    note: z.string().optional(),
    input: z.unknown(),
    reply: ModelReplySchema,
  }),
  z.object({
    key: z.string().length(64),
    kind: z.literal("jev"),
    purpose: z.string(),
    model: z.string(),
    note: z.string().optional(),
    input: z.unknown(),
    reply: JevAnswer,
  }),
]);
export type ReplayEntry = z.infer<typeof ReplayEntry>;

export const ReplayFile = z.object({ entries: z.array(ReplayEntry) });

export async function replayKey(kind: ReplayKind, purpose: string, model: string, input: unknown): Promise<string> {
  return sha256Hex(canonicalJson({ v: PROMPT_VERSION, kind, purpose, model, input }));
}

export class ReplayStore {
  private readonly byKey = new Map<string, ReplayEntry>();

  constructor(entries: ReplayEntry[] = []) {
    for (const e of entries) this.byKey.set(e.key, e);
  }

  static fromJson(json: unknown): ReplayStore {
    return new ReplayStore(ReplayFile.parse(json).entries);
  }

  get(key: string): ReplayEntry | undefined {
    return this.byKey.get(key);
  }

  put(entry: ReplayEntry): void {
    this.byKey.set(entry.key, entry);
  }

  /** Stable order so recorded files diff cleanly. */
  toJSON(): z.infer<typeof ReplayFile> {
    return { entries: [...this.byKey.values()].sort((a, b) => a.key.localeCompare(b.key)) };
  }
}

export class ReplayCaller implements ModelCaller {
  constructor(private readonly store: ReplayStore) {}

  async call(req: ModelRequest): Promise<ModelReply> {
    const e = this.store.get(req.replayKey);
    if (e?.kind !== "model") throw new ReplayMissError(req.replayKey);
    return e.reply;
  }
}

export class ReplayJev implements JevClient {
  constructor(private readonly store: ReplayStore) {}

  async classify(req: JevRequest): Promise<JevAnswer> {
    const e = this.store.get(req.replayKey);
    if (e?.kind !== "jev") throw new ReplayMissError(req.replayKey);
    return e.reply;
  }
}

export type RecordSink = (entry: ReplayEntry) => void | Promise<void>;

/** AI=record: wraps live clients and hands every reply, with its logical input, to the sink. */
export class Recorder {
  constructor(private readonly sink: RecordSink) {}

  caller(live: ModelCaller): ModelCaller {
    return {
      call: async (req) => {
        const reply = await live.call(req);
        await this.sink({
          key: req.replayKey,
          kind: "model",
          purpose: req.purpose,
          model: req.model,
          input: req.replayInput,
          reply,
        });
        return reply;
      },
    };
  }

  jev(live: JevClient, model: string): JevClient {
    return {
      classify: async (req) => {
        const reply = await live.classify(req);
        await this.sink({ key: req.replayKey, kind: "jev", purpose: "decide", model, input: req.replayInput, reply });
        return reply;
      },
    };
  }
}
