import { type DecideInput, type Decider, type Decision, FloorKind, Level } from "@pagerless/schema";
import { z } from "zod";
import { type ModelCaller, readJson } from "./ai.js";
import { Models, Thresholds, Timeouts } from "./config.js";
import { errorSummary } from "./errors.js";
import type { JevAnswer, JevClient } from "./jev.js";
import type { Meter } from "./meter.js";
import { DECIDE_SCHEMA, DECIDE_SYSTEM, renderDecideUser, renderJevState } from "./prompts.js";
import { replayKey } from "./replay.js";
import {
  baselineDecision,
  classifyBaseline,
  floorDecision,
  guardUnsure,
  isHighImpact,
  rulesDecision,
} from "./signals.js";

/** Runtime validation of the DecideInput contract type (it crosses a process boundary). */
export const DecideInputSchema = z.object({
  problemKey: z.string().min(1).max(200),
  title: z.string().max(200),
  floor: FloorKind.nullable(),
  rate: z.object({ now: z.number().nonnegative(), baseline: z.number().nonnegative().nullable() }),
  recentDeploy: z.object({ release: z.string().max(100), at: z.number().int() }).nullable(),
  samples: z
    .array(
      z.object({ type: z.string().max(200), message: z.string().max(2000), route: z.string().max(300).optional() }),
    )
    .max(20),
}) satisfies z.ZodType<DecideInput>;

const ModelDecision = z.object({
  level: Level,
  confidence: z.number().min(0).max(1),
  reason: z.string().min(1),
});

export type StageName = "floor" | "baseline" | "allowance" | "jev" | "claude" | "haiku" | "rules";
export type StageOutcome = { stage: StageName; outcome: "decided" | "skipped" | "passed" | "failed"; detail?: string };

/** One structured line per decision. No sample text, no secrets. */
export type DecisionLog = {
  problemKey: string;
  level: Decision["level"];
  confidence: number;
  decidedBy: Decision["decidedBy"];
  reason: string;
  trail: StageOutcome[];
  ms: number;
};

export type DeciderDeps = {
  caller: ModelCaller;
  /** null when Jev is not configured: the cascade goes straight to Claude. */
  jev: JevClient | null;
  meter: Meter;
  now: () => number;
  log: (entry: DecisionLog) => void;
  /** Used to show update times in plain words to the model. Unknown (null): no clock times. */
  timeZone?: string | null;
};

export class CascadeDecider implements Decider {
  constructor(private readonly deps: DeciderDeps) {}

  async decide(raw: DecideInput): Promise<Decision> {
    const started = this.deps.now();
    const trail: StageOutcome[] = [];
    let decision: Decision;
    try {
      decision = await this.cascade(raw, trail);
    } catch (e) {
      // Last line of defence: anything unexpected makes us louder, never quieter.
      trail.push({ stage: "rules", outcome: "decided", detail: errorSummary(e) });
      decision = raw?.floor
        ? floorDecision(raw.floor)
        : rulesDecision("Something went wrong deciding, so telling you.");
    }
    this.deps.log({
      problemKey: typeof raw?.problemKey === "string" ? raw.problemKey.slice(0, 200) : "?",
      level: decision.level,
      confidence: decision.confidence,
      decidedBy: decision.decidedBy,
      reason: decision.reason,
      trail,
      ms: this.deps.now() - started,
    });
    return decision;
  }

  private async cascade(raw: DecideInput, trail: StageOutcome[]): Promise<Decision> {
    // 1. Floor. Checked before validation so a malformed input can never demote a floor signal.
    const floor = FloorKind.safeParse(raw?.floor);
    if (floor.success) {
      trail.push({ stage: "floor", outcome: "decided" });
      return floorDecision(floor.data);
    }
    const input = DecideInputSchema.parse(raw);

    // 2. Baseline.
    const fromBaseline = baselineDecision(classifyBaseline(input.rate));
    if (fromBaseline) {
      trail.push({ stage: "baseline", outcome: "decided" });
      return fromBaseline;
    }
    trail.push({ stage: "baseline", outcome: "passed" });

    // 3. Allowance.
    let remaining: number;
    try {
      remaining = await this.deps.meter.remaining();
    } catch (e) {
      trail.push({ stage: "allowance", outcome: "failed", detail: errorSummary(e) });
      return rulesDecision("Couldn't check the helper allowance, so telling you.");
    }
    if (remaining <= 0) {
      trail.push({ stage: "allowance", outcome: "decided" });
      return rulesDecision("Helper allowance used for this month, so telling you.");
    }

    const now = this.deps.now();
    const tz = this.deps.timeZone ?? null;
    const highImpact = isHighImpact(input, now);

    // 4. Jev.
    let jevAnswer: JevAnswer | null = null;
    if (this.deps.jev) {
      try {
        jevAnswer = await this.deps.jev.classify({
          state: renderJevState(input, now, tz),
          replayKey: await replayKey("jev", "decide", Models.jev, input),
          replayInput: input,
          timeoutMs: Timeouts.jevMs,
        });
        await this.charge({ model: jevAnswer.model, inputTokens: jevAnswer.inputTokens, outputTokens: 0 }, trail);
        if (jevAnswer.confidence >= Thresholds.confident && !highImpact) {
          trail.push({ stage: "jev", outcome: "decided" });
          return guardUnsure(jevDecision(jevAnswer));
        }
        trail.push({
          stage: "jev",
          outcome: "passed",
          detail: highImpact ? "high impact" : `confidence ${jevAnswer.confidence.toFixed(2)}`,
        });
      } catch (e) {
        trail.push({ stage: "jev", outcome: "failed", detail: errorSummary(e) });
      }
    } else {
      trail.push({ stage: "jev", outcome: "skipped", detail: "not configured" });
    }

    // 5. Claude, then 6. Haiku.
    for (const [stage, model, timeoutMs] of [
      ["claude", Models.claude, Timeouts.claudeDecideMs],
      ["haiku", Models.haiku, Timeouts.haikuDecideMs],
    ] as const) {
      try {
        const reply = await this.deps.caller.call({
          purpose: "decide",
          model,
          effort: "low",
          system: DECIDE_SYSTEM,
          user: renderDecideUser(input, now, tz),
          schema: DECIDE_SCHEMA,
          maxTokens: 2_000,
          timeoutMs,
          replayKey: await replayKey("model", "decide", model, input),
          replayInput: input,
        });
        await this.charge(
          { model: reply.model, inputTokens: reply.inputTokens, outputTokens: reply.outputTokens },
          trail,
        );
        const out = readJson(reply, ModelDecision);
        trail.push({ stage, outcome: "decided" });
        return guardUnsure({
          level: out.level,
          confidence: out.confidence,
          decidedBy: stage,
          reason: out.reason.slice(0, 500),
          floor: null,
        });
      } catch (e) {
        trail.push({ stage, outcome: "failed", detail: errorSummary(e) });
      }
    }

    // 7. Claude and Haiku down: Jev decides alone (still guarded: unsure log becomes tell).
    if (jevAnswer) {
      trail.push({ stage: "jev", outcome: "decided", detail: "fallback" });
      return guardUnsure(jevDecision(jevAnswer));
    }

    // 8. Rules: all AI down. Tell, never log.
    trail.push({ stage: "rules", outcome: "decided" });
    return rulesDecision("The helper AI is unavailable right now, so telling you.");
  }

  /** Metering failures are logged in the trail but never block a decision. */
  private async charge(usage: Parameters<Meter["charge"]>[0], trail: StageOutcome[]): Promise<void> {
    try {
      await this.deps.meter.charge(usage);
    } catch (e) {
      trail.push({ stage: "allowance", outcome: "failed", detail: `charge: ${errorSummary(e)}` });
    }
  }
}

function jevDecision(a: JevAnswer): Decision {
  const words: Record<Decision["level"], string> = {
    wake: "Looks urgent.",
    tell: "Worth a look today.",
    log: "Looks like known noise.",
  };
  return { level: a.level, confidence: a.confidence, decidedBy: "jev", reason: words[a.level], floor: null };
}

/** Default structured logger. */
export function consoleDecisionLog(entry: DecisionLog): void {
  console.log(JSON.stringify({ msg: "decide", ...entry }));
}
