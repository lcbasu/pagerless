import type { ActionState, AlertSettings, ChannelKind, Decision, Level } from "@pagerless/schema";

/**
 * Plain words for the per-problem timeline (problem_events). Entries are written at the source, in
 * the same transaction as the state change, so the problem screen never has to read the audit log.
 */

export const TIMELINE_TEXT_MAX = 300;
export const TIMELINE_DEFAULT_LIMIT = 100;
export const TIMELINE_MAX_LIMIT = 500;

/** What always wakes someone (the floor signals); these stay in `wakeFor` whatever is saved. */
export const FLOOR_WAKE_FOR: readonly string[] = ["Payments down", "App down", "App keeps crashing", "Server errors"];

export const DEFAULT_ALERT_SETTINGS: AlertSettings = {
  quietHours: null,
  wakeFor: [...FLOOR_WAKE_FOR],
  morningSummary: null,
};

/** Floors first, then the rest in the order given, without duplicates (case-insensitive). */
export function withFloors(wakeFor: readonly string[]): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const w of [...FLOOR_WAKE_FOR, ...wakeFor]) {
    const t = w.trim();
    const k = t.toLowerCase();
    if (t && !seen.has(k)) {
      seen.add(k);
      out.push(t);
    }
  }
  return out.slice(0, 20);
}

const CHANNEL_WORDS: Record<ChannelKind, string> = {
  push_ios: "iPhone push",
  push_android: "Android push",
  web: "browser alert",
  slack: "Slack",
  telegram: "Telegram",
  email: "email",
  webhook: "webhook",
  call: "phone call",
};

export function channelWords(kind: ChannelKind): string {
  return CHANNEL_WORDS[kind];
}

/** "Paged Maya by iPhone push", "Called Maya", "Couldn't reach Maya by Slack". */
export function deliveryText(name: string, kind: ChannelKind, ok: boolean): string {
  if (!ok) return `Couldn't reach ${name} by ${channelWords(kind)}`;
  return kind === "call" ? `Called ${name}` : `Paged ${name} by ${channelWords(kind)}`;
}

/**
 * Event-count milestones (10, 100, 1,000 …) crossed when a problem grows from `before` to `after`.
 * Returns the count to report, or null when no milestone was crossed. Keeps "grouped N errors" to a
 * handful of timeline entries however noisy the problem is.
 */
export function groupedMilestone(before: number, after: number): number | null {
  if (after < 10 || after <= before) return null;
  const tier = (n: number) => (n < 10 ? 0 : Math.floor(Math.log10(n)));
  return tier(after) > tier(before) ? after : null;
}

export function groupedText(n: number): string {
  return `Grouped ${n.toLocaleString("en-US")} errors into this problem`;
}

export function decidedText(d: Decision): string {
  const how: Record<Level, string> = {
    wake: "This needs someone now",
    tell: "Worth a look, not urgent",
    log: "Logged; nobody needs to look",
  };
  return `${how[d.level]} (${d.reason})`;
}

/** Plain words for an action reaching `state`; null for states with no entry of their own. */
export function actionStateText(state: ActionState, title: string, result?: { ok: boolean } | null): string | null {
  switch (state) {
    case "running":
      return `Started: ${title}`;
    case "verifying":
      return `Done: ${title}. Watching the errors`;
    case "done":
      // ok:false on done: the change was made but verify could not confirm it (no traffic, #11).
      return result?.ok === false ? `Done: ${title}. Couldn't confirm it worked` : `Verified: ${title} worked`;
    case "failed":
      return `Didn't work: ${title}`;
    case "reverted":
      return `Put back: ${title}`;
    default:
      return null;
  }
}

export const HOT_ACTION_STATES: ReadonlySet<ActionState> = new Set<ActionState>(["failed", "reverted"]);

export function proposedText(title: string, state: ActionState): string {
  if (state === "approved") return `Fix proposed: ${title} (your rules let it run on its own)`;
  if (state === "refused") return `Fix proposed: ${title} (your rules don't allow it)`;
  return `Fix proposed: ${title} (waiting for a yes)`;
}

/** Whole days between two instants, never negative. */
export function wholeDays(fromMs: number, toMs: number): number {
  return Math.max(0, Math.floor((toMs - fromMs) / 86_400_000));
}

export function clip(text: string, max = TIMELINE_TEXT_MAX): string {
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}
