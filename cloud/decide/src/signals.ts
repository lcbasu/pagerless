import type { DecideInput, Decision, FloorKind } from "@pagerless/schema";
import { Thresholds } from "./config.js";

/** Pure, deterministic stages of the cascade: floor, baseline, impact, rules. */

const FLOOR_WORDS: Record<FloorKind, string> = {
  app_silent: "Your app stopped sending anything",
  crash_loop: "Your app keeps crashing and restarting",
  http_5xx: "Your app is returning server errors",
  payments_failing: "Payments are failing",
};

/** Floor signals are never demoted: always wake, confidence 1. */
export function floorDecision(floor: FloorKind): Decision {
  return { level: "wake", confidence: 1, decidedBy: "floor", reason: `${FLOOR_WORDS[floor]}. Always urgent.`, floor };
}

/** EWMA update for the per-pattern baseline core keeps. alpha in (0, 1]. */
export function ewma(prev: number | null, sample: number, alpha = 0.2): number {
  if (prev === null) return sample;
  return alpha * sample + (1 - alpha) * prev;
}

export type BaselineVerdict =
  | { kind: "spike"; ratio: number }
  | { kind: "normal"; ratio: number }
  | { kind: "unclear"; ratio: number | null };

export function classifyBaseline(rate: DecideInput["rate"]): BaselineVerdict {
  const { now, baseline } = rate;
  if (baseline === null || baseline <= 0 || !Number.isFinite(baseline) || !Number.isFinite(now)) {
    return { kind: "unclear", ratio: null };
  }
  const ratio = now / baseline;
  if (ratio >= Thresholds.spikeRatio) return { kind: "spike", ratio };
  if (ratio <= Thresholds.normalRatio) return { kind: "normal", ratio };
  return { kind: "unclear", ratio };
}

export function baselineDecision(v: BaselineVerdict): Decision | null {
  if (v.kind === "spike") {
    return {
      level: "wake",
      confidence: 0.9,
      decidedBy: "baseline",
      reason: `Errors jumped to ${Math.round(v.ratio)} times the usual rate.`,
      floor: null,
    };
  }
  if (v.kind === "normal") {
    return {
      level: "log",
      confidence: 0.9,
      decidedBy: "baseline",
      reason: "Same rate as usual for this problem. Recorded, no one notified.",
      floor: null,
    };
  }
  return null;
}

const SENSITIVE_ROUTE = /pay|checkout|card|billing|login|sign-?in|sign-?up|auth/i;

/** High impact sends even confident Jev answers to Claude. */
export function isHighImpact(input: DecideInput, now: number): boolean {
  if (input.recentDeploy && now - input.recentDeploy.at <= Thresholds.recentDeployMs) return true;
  const v = classifyBaseline(input.rate);
  if (v.ratio !== null && v.ratio >= Thresholds.highImpactRatio) return true;
  return input.samples.some((s) => (s.route ? SENSITIVE_ROUTE.test(s.route) : false));
}

/** Last deterministic stage. Rules never return "log": with no model to ask, we tell. */
export function rulesDecision(why: string): Decision {
  return { level: "tell", confidence: 0.5, decidedBy: "rules", reason: why.slice(0, 500), floor: null };
}

/** "Unsure" means tell, never log. Applied to every model answer. */
export function guardUnsure(d: Decision): Decision {
  if (d.level === "log" && d.confidence < Thresholds.confident) {
    return { ...d, level: "tell", reason: `${d.reason} Not sure enough to stay quiet, so telling you.`.slice(0, 500) };
  }
  return d;
}
