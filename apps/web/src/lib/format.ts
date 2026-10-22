import type { ActionKind, Problem } from "@pagerless/schema";

/** "3:09 am" */
export function clock(ms: number): string {
  const d = new Date(ms);
  const h = d.getHours();
  const m = d.getMinutes().toString().padStart(2, "0");
  return `${h % 12 === 0 ? 12 : h % 12}:${m} ${h < 12 ? "am" : "pm"}`;
}

/** "3:09" (timeline column, no am/pm) */
export function shortClock(ms: number): string {
  const d = new Date(ms);
  const h = d.getHours();
  return `${h % 12 === 0 ? 12 : h % 12}:${d.getMinutes().toString().padStart(2, "0")}`;
}

const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"] as const;

/** "Wed 7:40 pm" */
export function dayClock(ms: number): string {
  return `${DAYS[new Date(ms).getDay()]} ${clock(ms)}`;
}

export function greeting(nowMs: number): string {
  const h = new Date(nowMs).getHours();
  if (h < 5) return "Hello";
  if (h < 12) return "Good morning";
  if (h < 18) return "Good afternoon";
  return "Good evening";
}

/**
 * The line under the home greeting, from the same numbers as the stats (bug #4): never
 * "you haven't been needed" in a week where the stats say you were.
 */
export function homeLine(n: { needsYouNow: number; neededYouThisWeek: number; upDays: number | null }): string {
  if (n.needsYouNow > 0) return "Something needs a yes from you. Everything else is handled.";
  if (n.neededYouThisWeek > 0) {
    const times = n.neededYouThisWeek === 1 ? "once" : `${n.neededYouThisWeek} times`;
    return `Nothing needs you now. You were needed ${times} this week.`;
  }
  return n.upDays !== null && n.upDays >= 7
    ? "Your apps have been up all week. You haven't been needed."
    : "Your apps are up. You haven't been needed.";
}

/** "6 MIN", "45 SEC", "2 HR" for the LCD. */
export function lcdDuration(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `${s} SEC`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m} MIN`;
  return `${Math.floor(m / 60)} HR`;
}

/** Text for the LCD: upper case, ASCII only, so VT323 renders every character. */
export function lcdText(s: string): string {
  return s
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .replace(/['’]/g, "")
    .toUpperCase()
    .replace(/[^A-Z0-9 .,:>!?\-_/[\]]/g, "");
}

/** "Maya's Shop" → "MAYAS-SHOP" */
export function lcdSlug(s: string): string {
  return lcdText(s).trim().replace(/\s+/g, "-");
}

/** Plain words for each kind of fix, used in rules and prompts. */
export const KIND_LABEL: Record<ActionKind, string> = {
  restart: "Restart something that's stuck",
  add_capacity: "Add capacity when the app is busy",
  undo_update: "Undo an update",
  open_pr: "Write a proper fix for review",
  pause: "Pause the app",
  email_customers: "Email customers",
  data_change: "Change or delete saved data",
  custom: "Anything else",
};

/** "ask before undoing an update" */
export const KIND_VERB: Record<ActionKind, string> = {
  restart: "restarting something",
  add_capacity: "adding capacity",
  undo_update: "undoing an update",
  open_pr: "writing a fix",
  pause: "pausing the app",
  email_customers: "emailing customers",
  data_change: "changing saved data",
  custom: "doing anything else",
};

export type ProblemPhase = "needs_you" | "on_it" | "fixing" | "fixed" | "watching";

/** Which screen state a problem is in, from the person's point of view. */
export function problemPhase(problem: Problem, waitingForYes: boolean): ProblemPhase {
  if (problem.state === "resolved") return "fixed";
  if (problem.state === "fixing") return "fixing";
  if (problem.state === "acked") return "on_it";
  return waitingForYes ? "needs_you" : "watching";
}
