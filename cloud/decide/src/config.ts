/** Models and thresholds for the decide cascade and the helper. */

export const Models = {
  /** Helper and the high-stakes decide step (D-7). */
  claude: "claude-opus-5-5",
  /** Decide-only fallback when Claude errors. */
  haiku: "claude-haiku-4-5",
  /** TypeSafe Jev model id (unverified, see jev.ts). */
  jev: "jev-latest",
} as const;

/** Beta header for server-side refusal fallbacks in the `"default"` form. */
export const FALLBACK_BETA = "server-side-fallback-2026-07-01";

export const Thresholds = {
  /** Jev answers below this go to Claude. Also: any non-floor "log" below this becomes "tell". */
  confident: 0.85,
  /** Baseline: now / baseline at or above this is a clear spike. */
  spikeRatio: 10,
  /** Baseline: now / baseline at or below this is clearly normal. */
  normalRatio: 1.5,
  /** Impact is high when the rate is at least this many times baseline. */
  highImpactRatio: 3,
  /** Impact is high when a deploy landed within this window. */
  recentDeployMs: 30 * 60 * 1000,
} as const;

/** Per-call timeouts. Slow means unsure, and unsure means tell. */
export const Timeouts = {
  jevMs: 1_500,
  claudeDecideMs: 20_000,
  haikuDecideMs: 8_000,
  diagnoseMs: 120_000,
  summarizeMs: 15_000,
} as const;

/**
 * Bump when prompts or output schemas change in a way that should invalidate recorded
 * replay fixtures. Part of every replay key.
 */
export const PROMPT_VERSION = 1;
