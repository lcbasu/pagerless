import type { ProblemRate } from "@pagerless/schema";

/** Trailing window the live rate is measured over. */
export const VERIFY_WINDOW_S = 60;
/** Recovered must hold on this many checks in a row. */
export const VERIFY_STABLE_CHECKS = 2;
/** Up to 25% above the usual rate counts as normal noise. */
export const VERIFY_TOLERANCE = 1.25;

export const VerifyBounds = { minTimeoutS: 10, maxTimeoutS: 120, defaultTimeoutS: 60, pollMs: 10_000 } as const;

/** With no known baseline, recovered means no new events in the window. */
export function isRecovered(perMinute: number, baselinePerMinute: number | null): boolean {
  if (baselinePerMinute === null) return perMinute === 0;
  return perMinute <= baselinePerMinute * VERIFY_TOLERANCE;
}

export type WatchDeps = {
  rate: () => Promise<ProblemRate>;
  baselinePerMinute: number | null;
  now: () => number;
  sleep: (ms: number) => Promise<void>;
  pollMs: number;
  timeoutS: number;
};

export type WatchResult = { recovered: boolean; checks: number; last: ProblemRate };

/**
 * Polls the rate until it is back to normal on `VERIFY_STABLE_CHECKS` checks in a row, or the
 * timeout passes. Bounded: never sleeps past the deadline, never more than timeout/poll + 1 checks.
 */
export async function watchRecovery(d: WatchDeps): Promise<WatchResult> {
  const deadline = d.now() + d.timeoutS * 1000;
  const maxChecks = Math.floor((d.timeoutS * 1000) / d.pollMs) + 1;
  let stable = 0;
  let checks = 0;
  for (;;) {
    const last = await d.rate();
    checks += 1;
    stable = isRecovered(last.perMinute, d.baselinePerMinute) ? stable + 1 : 0;
    if (stable >= VERIFY_STABLE_CHECKS) return { recovered: true, checks, last };
    if (checks >= maxChecks || d.now() + d.pollMs > deadline) return { recovered: false, checks, last };
    await d.sleep(d.pollMs);
  }
}
