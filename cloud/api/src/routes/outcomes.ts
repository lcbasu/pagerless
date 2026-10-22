import type { AccountApi, OutcomeCounts, Problem, WeekStats } from "@pagerless/schema";
import { type Ctx, upstream } from "../context.js";

/** AccountDO caps a list at 200; resolved problems older than the newest 200 are not counted. */
const RESOLVED_SCAN = 200;

/** Problems opened in [fromMs, toMs) and resolved, counted like WeekStats (by when they opened). */
export function resolvedIn(resolved: Problem[], fromMs: number, toMs: number): number {
  return resolved.filter((p) => p.state === "resolved" && p.openedAt >= fromMs && p.openedAt < toMs).length;
}

/**
 * The counts every client shows, with one meaning (bug #18). `resolved` never reads lower than
 * `fixedByHelper` (a subset of it), even when the resolved list was capped.
 */
export function outcomes(stats: WeekStats, resolved: number): OutcomeCounts {
  return {
    resolved: Math.max(resolved, stats.fixedByHelper),
    fixedByHelper: stats.fixedByHelper,
    neededYou: stats.neededYou,
  };
}

export function loadResolved(c: Ctx, acc: Pick<AccountApi, "listProblems">): Promise<Problem[]> {
  return upstream(c, "load fixed problems", () => acc.listProblems({ state: "resolved", limit: RESOLVED_SCAN }));
}
