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

/**
 * A scenario fixture answers any input of a known shape, not one exact input. Live local runs
 * (make e2e) produce inputs with fresh ids, rates and times, so an exact-key fixture can never
 * match them; a scenario says "a payments floor right after a deploy, with these error types".
 * Used only after an exact-key miss, and only in replay mode.
 */
export const ScenarioMatch = z.object({
  floor: z.string().nullable().optional(),
  /** Every listed type must appear among the input's sample types. */
  sampleTypes: z.array(z.string()).optional(),
  /** True: the input must carry a recent deploy (decide) or at least one deploy (diagnose). */
  recentDeploy: z.boolean().optional(),
});
export type ScenarioMatch = z.infer<typeof ScenarioMatch>;

export const ReplayEntry = z.discriminatedUnion("kind", [
  z.object({
    key: z.string().length(64),
    kind: z.literal("model"),
    purpose: z.string(),
    model: z.string(),
    note: z.string().optional(),
    input: z.unknown(),
    match: ScenarioMatch.optional(),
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

  /** The first scenario fixture (entries with `match`) for this purpose and model that fits `input`. */
  scenario(kind: ReplayKind, purpose: string, model: string, input: unknown): ReplayEntry | undefined {
    for (const e of this.byKey.values()) {
      if (e.kind !== kind || e.purpose !== purpose || e.model !== model) continue;
      if ("match" in e && e.match && scenarioFits(e.match, input)) return e;
    }
    return undefined;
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
    const e = this.store.get(req.replayKey) ?? this.store.scenario("model", req.purpose, req.model, req.replayInput);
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

const ScenarioInput = z.looseObject({
  floor: z.string().nullable().optional(),
  samples: z.array(z.looseObject({ type: z.string() })).optional(),
  recentDeploy: z.unknown().optional(),
  deploys: z.array(z.unknown()).optional(),
});

export function scenarioFits(m: ScenarioMatch, input: unknown): boolean {
  const parsed = ScenarioInput.safeParse(input);
  if (!parsed.success) return false;
  const i = parsed.data;
  if (m.floor !== undefined && (i.floor ?? null) !== m.floor) return false;
  if (m.sampleTypes) {
    const types = new Set((i.samples ?? []).map((x) => x.type));
    if (!m.sampleTypes.every((t) => types.has(t))) return false;
  }
  if (m.recentDeploy) {
    const deployed = (i.recentDeploy !== undefined && i.recentDeploy !== null) || (i.deploys?.length ?? 0) > 0;
    if (!deployed) return false;
  }
  return true;
}
