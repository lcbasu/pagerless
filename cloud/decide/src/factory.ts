import bundledFixtures from "../fixtures/replay.json";
import { AnthropicCaller, type ModelCaller } from "./ai.js";
import { Models } from "./config.js";
import { CascadeDecider, consoleDecisionLog, type DecisionLog } from "./decider.js";
import { ConfigError } from "./errors.js";
import { ClaudeHelper, type HelperLog } from "./helper.js";
import { HttpJevClient, type JevClient } from "./jev.js";
import type { Meter } from "./meter.js";
import { Recorder, type RecordSink, ReplayCaller, ReplayJev, ReplayStore } from "./replay.js";

export type AiMode = "live" | "replay" | "record";

/** AI env var. Unset means replay: tests and local dev never call a paid API by accident. */
export function parseAiMode(value: string | undefined): AiMode {
  if (value === undefined || value === "") return "replay";
  if (value === "live" || value === "replay" || value === "record") return value;
  throw new ConfigError(`AI must be live, replay or record (got "${value.slice(0, 20)}")`);
}

/** Secrets come from Worker bindings, never from code. */
export type AiEnv = {
  AI?: string;
  ANTHROPIC_API_KEY?: string;
  JEV_API_KEY?: string;
  JEV_BASE_URL?: string;
};

let bundled: ReplayStore | null = null;
/** The fixtures shipped in this package (fixtures/replay.json), parsed once. */
export function bundledReplayStore(): ReplayStore {
  bundled ??= ReplayStore.fromJson(bundledFixtures);
  return bundled;
}

export type AiClients = { mode: AiMode; caller: ModelCaller; jev: JevClient | null };

export function createAiClients(
  env: AiEnv,
  opts: { fetch?: typeof fetch; store?: ReplayStore; sink?: RecordSink } = {},
): AiClients {
  const mode = parseAiMode(env.AI);
  if (mode === "replay") {
    const store = opts.store ?? bundledReplayStore();
    return { mode, caller: new ReplayCaller(store), jev: new ReplayJev(store) };
  }
  if (!env.ANTHROPIC_API_KEY) throw new ConfigError(`AI=${mode} needs ANTHROPIC_API_KEY`);
  const doFetch = opts.fetch ?? globalThis.fetch.bind(globalThis);
  const caller: ModelCaller = new AnthropicCaller({ apiKey: env.ANTHROPIC_API_KEY, fetch: doFetch });
  const jev: JevClient | null = env.JEV_API_KEY
    ? new HttpJevClient({
        apiKey: env.JEV_API_KEY,
        fetch: doFetch,
        ...(env.JEV_BASE_URL ? { baseUrl: env.JEV_BASE_URL } : {}),
      })
    : null;
  if (mode === "live") return { mode, caller, jev };
  const recorder = new Recorder(opts.sink ?? consoleSink);
  return { mode, caller: recorder.caller(caller), jev: jev ? recorder.jev(jev, Models.jev) : null };
}

/** Default record sink: one JSON line per entry; a dev script collects them into replay.json. */
const consoleSink: RecordSink = (entry) => {
  console.log(JSON.stringify({ msg: "replay-record", entry }));
};

export type CreateDecideOptions = {
  meter: Meter;
  now?: () => number;
  timeZone?: string | null;
  fetch?: typeof fetch;
  store?: ReplayStore;
  sink?: RecordSink;
  log?: { decision?: (e: DecisionLog) => void; helper?: (e: HelperLog) => void };
};

/** One call for core/flows: a Decider and a Helper wired for the AI mode in `env`. */
export function createDecide(env: AiEnv, opts: CreateDecideOptions) {
  const ai = createAiClients(env, opts);
  const now = opts.now ?? Date.now;
  const tz = opts.timeZone ?? null;
  const decider = new CascadeDecider({
    caller: ai.caller,
    jev: ai.jev,
    meter: opts.meter,
    now,
    timeZone: tz,
    log: opts.log?.decision ?? consoleDecisionLog,
  });
  const helper = new ClaudeHelper({
    caller: ai.caller,
    meter: opts.meter,
    now,
    timeZone: tz,
    log: opts.log?.helper ?? ((e) => console.log(JSON.stringify({ msg: "helper", ...e }))),
  });
  return { mode: ai.mode, decider, helper };
}
