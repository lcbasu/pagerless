import { ActionKind, ALWAYS_NEVER, type DiagnoseInput, Diagnosis, type Helper } from "@pagerless/schema";
import { z } from "zod";
import { type ModelCaller, readJson, readText } from "./ai.js";
import { Models, Timeouts } from "./config.js";
import { DecideInputSchema } from "./decider.js";
import { errorSummary } from "./errors.js";
import type { Meter } from "./meter.js";
import {
  DIAGNOSE_SYSTEM,
  diagnoseSchema,
  localTimeOf,
  renderDiagnoseUser,
  SUMMARIZE_SYSTEM,
  untrustedBlock,
} from "./prompts.js";
import { replayKey } from "./replay.js";

export const DiagnoseInputSchema = DecideInputSchema.extend({
  deploys: z
    .array(
      z.object({ release: z.string().max(100), at: z.number().int(), diffSummary: z.string().max(8000).optional() }),
    )
    .max(20),
  allowedKinds: z.array(ActionKind),
}) satisfies z.ZodType<DiagnoseInput>;

/** What the model returns (before we stamp `model` and sanitise the plan). */
const ModelDiagnosis = z.object({
  what: z.string().min(1),
  why: z.string().min(1),
  plan: z.array(
    z.object({
      kind: z.string(),
      title: z.string().min(1),
      params: z.record(z.string(), z.unknown()),
    }),
  ),
  confidence: z.number().min(0).max(1),
});

export type HelperLog = {
  problemKey: string;
  step: "diagnose" | "summarize";
  ok: boolean;
  model: string | null;
  confidence: number | null;
  planKinds: string[];
  dropped: string[];
  detail?: string;
  ms: number;
};

export type HelperDeps = {
  caller: ModelCaller;
  meter: Meter;
  now: () => number;
  log: (entry: HelperLog) => void;
  /** IANA zone for "the 3:08 update". Unknown (null): no clock times, "the latest update". */
  timeZone?: string | null;
};

const MAX_PLAN = 3;

/**
 * Claude Opus 5.5 helper. diagnose(): effort high, structured output, plan limited to
 * allowedKinds (schema enum + re-check here). summarize(): effort low, plain words.
 * Failures return a safe diagnosis (no plan, confidence 0) whose `why` says what happened,
 * so the caller tells a human instead of acting.
 */
export class ClaudeHelper implements Helper {
  constructor(private readonly deps: HelperDeps) {}

  async diagnose(raw: DiagnoseInput): Promise<Diagnosis> {
    const started = this.deps.now();
    const problemKey = typeof raw?.problemKey === "string" ? raw.problemKey.slice(0, 200) : "?";
    const base = { problemKey, step: "diagnose" as const };
    let input: DiagnoseInput;
    try {
      input = DiagnoseInputSchema.parse(raw);
    } catch (e) {
      this.deps.log({
        ...base,
        ok: false,
        model: null,
        confidence: null,
        planKinds: [],
        dropped: [],
        detail: errorSummary(e),
        ms: 0,
      });
      return unavailable("The problem details were incomplete, so the helper couldn't look into it.");
    }

    try {
      if ((await this.deps.meter.remaining()) <= 0) {
        this.deps.log({
          ...base,
          ok: false,
          model: null,
          confidence: null,
          planKinds: [],
          dropped: [],
          detail: "allowance used",
          ms: 0,
        });
        return unavailable("Helper allowance used for this month, so it didn't look into this one.");
      }
    } catch (e) {
      this.deps.log({
        ...base,
        ok: false,
        model: null,
        confidence: null,
        planKinds: [],
        dropped: [],
        detail: errorSummary(e),
        ms: 0,
      });
      return unavailable("Couldn't check the helper allowance, so it didn't look into this one.");
    }

    try {
      const reply = await this.deps.caller.call({
        purpose: "diagnose",
        model: Models.claude,
        effort: "high",
        system: DIAGNOSE_SYSTEM,
        user: renderDiagnoseUser(input, this.deps.now(), this.deps.timeZone ?? null),
        schema: diagnoseSchema(input.allowedKinds),
        maxTokens: 16_000,
        timeoutMs: Timeouts.diagnoseMs,
        replayKey: await replayKey("model", "diagnose", Models.claude, input),
        replayInput: input,
      });
      await this.safeCharge({ model: reply.model, inputTokens: reply.inputTokens, outputTokens: reply.outputTokens });
      const out = fillPlaceholders(readJson(reply, ModelDiagnosis), input, this.deps.timeZone ?? null);
      const { plan, dropped } = sanitizePlan(out.plan, input.allowedKinds);
      const diagnosis = Diagnosis.parse({
        what: out.what.slice(0, 500),
        why: out.why.slice(0, 1000),
        plan,
        confidence: out.confidence,
        model: reply.model.slice(0, 60),
      });
      this.deps.log({
        ...base,
        ok: true,
        model: diagnosis.model,
        confidence: diagnosis.confidence,
        planKinds: diagnosis.plan.map((p) => p.kind),
        dropped,
        ms: this.deps.now() - started,
      });
      return diagnosis;
    } catch (e) {
      this.deps.log({
        ...base,
        ok: false,
        model: Models.claude,
        confidence: null,
        planKinds: [],
        dropped: [],
        detail: errorSummary(e),
        ms: this.deps.now() - started,
      });
      return unavailable("The helper couldn't work out the cause this time.");
    }
  }

  /** Plain-words rewrite for notifications (effort low). Falls back to the title on any failure. */
  async summarize(input: { problemKey: string; title: string; facts: string[] }): Promise<string> {
    const started = this.deps.now();
    const base = { problemKey: input.problemKey.slice(0, 200), step: "summarize" as const, planKinds: [], dropped: [] };
    try {
      if ((await this.deps.meter.remaining()) <= 0) return input.title;
      const reply = await this.deps.caller.call({
        purpose: "summarize",
        model: Models.claude,
        effort: "low",
        system: SUMMARIZE_SYSTEM,
        user: `Problem: ${JSON.stringify(input.title)}\n${untrustedBlock("facts", input.facts)}`,
        schema: null,
        maxTokens: 1_000,
        timeoutMs: Timeouts.summarizeMs,
        replayKey: await replayKey("model", "summarize", Models.claude, input),
        replayInput: input,
      });
      await this.safeCharge({ model: reply.model, inputTokens: reply.inputTokens, outputTokens: reply.outputTokens });
      const text = readText(reply).trim().slice(0, 280);
      this.deps.log({ ...base, ok: true, model: reply.model, confidence: null, ms: this.deps.now() - started });
      return text || input.title;
    } catch (e) {
      this.deps.log({
        ...base,
        ok: false,
        model: Models.claude,
        confidence: null,
        detail: errorSummary(e),
        ms: this.deps.now() - started,
      });
      return input.title;
    }
  }

  private async safeCharge(u: Parameters<Meter["charge"]>[0]): Promise<void> {
    try {
      await this.deps.meter.charge(u);
    } catch (e) {
      this.deps.log({
        problemKey: "-",
        step: "diagnose",
        ok: false,
        model: u.model,
        confidence: null,
        planKinds: [],
        dropped: [],
        detail: `charge: ${errorSummary(e)}`,
        ms: 0,
      });
    }
  }
}

/**
 * Keep only allowed, never-forbidden kinds; drop null params; cap length. Untrusted text can
 * steer the model, but it cannot widen what the plan may contain.
 */
export function sanitizePlan(
  plan: Array<{ kind: string; title: string; params: Record<string, unknown> }>,
  allowedKinds: readonly ActionKind[],
): { plan: Diagnosis["plan"]; dropped: string[] } {
  const allowed = new Set(allowedKinds.filter((k) => !ALWAYS_NEVER.includes(k)));
  const kept: Diagnosis["plan"] = [];
  const dropped: string[] = [];
  for (const step of plan) {
    const kind = ActionKind.safeParse(step.kind);
    if (!kind.success || !allowed.has(kind.data) || kept.length >= MAX_PLAN) {
      dropped.push(String(step.kind).slice(0, 40));
      continue;
    }
    const params: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(step.params)) if (v !== null && v !== undefined) params[k] = v;
    kept.push({ kind: kind.data, title: step.title.slice(0, 200), params });
  }
  return { plan: kept, dropped };
}

/** Placeholder in replay fixtures for the latest deploy's local time ("3:08"). Live answers never carry it. */
export const DEPLOY_TIME = "{deployTime}";

/**
 * "3:08" for the newest deploy in the input, in the account's time zone; null when there is no
 * deploy or no known zone (a UTC clock time would read as the wrong local time).
 */
export function deployTimeOf(input: DiagnoseInput, timeZone: string | null): string | null {
  const times = [...input.deploys.map((d) => d.at), ...(input.recentDeploy ? [input.recentDeploy.at] : [])];
  if (times.length === 0) return null;
  const text = localTimeOf(Math.max(...times), timeZone);
  return text === null ? null : text.replace(/\s?(am|pm)$/, "");
}

/** "the 4:32 update", "the 4:32 pm update": a clock time the model wrote for an update. */
const UPDATE_CLOCK = /\bthe \d{1,2}:\d{2}(?:\s?[ap]\.?m\.?)?(?:\s?UTC)? update\b/gi;

/**
 * Fills {deployTime} in a (replayed) answer with the real deploy time, so a fixture recorded for a
 * 3:08 deploy never tells the user "the 3:08 update" about a different one (#9).
 */
export function fillPlaceholders<T extends { what: string; why: string; plan: Array<{ title: string }> }>(
  out: T,
  input: DiagnoseInput,
  timeZone: string | null,
): T {
  const time = deployTimeOf(input, timeZone);
  // No known zone: also drop any clock time the model wrote itself (it can only be UTC).
  const fill = (s: string) =>
    time === null
      ? s
          .replaceAll(`the ${DEPLOY_TIME} update`, "the latest update")
          .replaceAll(DEPLOY_TIME, "latest")
          .replace(UPDATE_CLOCK, "the latest update")
      : s.replaceAll(DEPLOY_TIME, time);
  return {
    ...out,
    what: fill(out.what),
    why: fill(out.why),
    plan: out.plan.map((p) => ({ ...p, title: fill(p.title) })),
  };
}

function unavailable(why: string): Diagnosis {
  return { what: "The helper couldn't diagnose this problem.", why, plan: [], confidence: 0, model: "none" };
}
