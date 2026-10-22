import type { Action, Channel, FloorKind, Person, PolicyMode, PolicyPreset, Problem } from "@pagerless/schema";
import type { PlanInfo, Project } from "../api";
import type { Tone } from "../components/Lcd";
import { lcdDuration, lcdText, type ProblemPhase } from "./format";

/**
 * What the pager shows on each screen: the single most important thing on that screen, in two LCD
 * lines. One pure function per screen (screen data → lines + light), so every screen is testable.
 */
export type PagerView = { lines: string[]; tone: Tone };

/** Characters per line on the small pager (22 fit at 20px VT323; one is left for the cursor). */
export const LCD_MAX = 21;

/** Upper-case LCD text cut at a word boundary so it fits one line. */
export function fitLine(s: string, max = LCD_MAX): string {
  const t = lcdText(s).replace(/\s+/g, " ").trim();
  if (t.length <= max) return t;
  const cut = t.slice(0, max + 1).lastIndexOf(" ");
  return (cut > 0 ? t.slice(0, cut) : t.slice(0, max)).replace(/[ ,.:-]+$/, "");
}

const view = (a: string, b: string | null, tone: Tone): PagerView => ({
  lines: b === null ? [fitLine(a)] : [fitLine(a), fitLine(b)],
  tone,
});

const FLOOR_LCD: Record<FloorKind, string> = {
  payments_failing: "PAYMENTS FAILING",
  app_silent: "APP WENT QUIET",
  crash_loop: "APP KEEPS CRASHING",
  http_5xx: "PAGES FAILING",
};

/** "Payments stopped working" with the payments floor → "PAYMENTS FAILING"; else the title, cut to fit. */
export function problemShort(p: Problem): string {
  return p.decision.floor ? FLOOR_LCD[p.decision.floor] : fitLine(p.title);
}

/** "Undo the 3:08 update" → "UNDO 3:08 UPDATE?" */
export function askLine(title: string): string {
  const short = lcdText(title)
    .replace(/\b(THE|A|AN|YOUR)\b/g, "")
    .replace(/\s+/g, " ")
    .trim();
  return `${fitLine(short, LCD_MAX - 1)}?`;
}

const plural = (n: number, one: string, many = `${one}S`) => `${n} ${n === 1 ? one : many}`;

// ------------------------------------------------------------------ Home

export function homePager(n: { needsYou: number; fixedToday: number }): PagerView {
  return n.needsYou > 0
    ? view(`${n.needsYou} NEEDS YOU`, `${n.fixedToday} FIXED TODAY`, "red")
    : view("ALL GOOD", `${n.fixedToday} FIXED TODAY`, "green");
}

// ------------------------------------------------------------------ Problems

const DAY_MS = 86_400_000;

export function problemsPager(problems: Problem[], nowMs: number): PagerView {
  const open = problems.filter((p) => p.state === "open").length;
  const busy = problems.filter((p) => p.state === "fixing" || p.state === "acked").length;
  const startOfDay = new Date(nowMs).setHours(0, 0, 0, 0);
  const fixed = problems.filter((p) => p.state === "resolved" && p.resolvedAt !== null);
  const today = fixed.filter((p) => (p.resolvedAt ?? 0) >= startOfDay).length;
  const week = fixed.filter((p) => (p.resolvedAt ?? 0) >= nowMs - 7 * DAY_MS).length;
  const second = today > 0 ? `${today} FIXED TODAY` : `${week} FIXED THIS WEEK`;
  if (open > 0) return view(`${open} NEEDS YOU`, second, "red");
  if (busy > 0) return view(`${busy} BEING FIXED`, second, "amber");
  return view("NOTHING OPEN", second, "green");
}

// ------------------------------------------------------------------ Problem detail

export function problemPager(n: {
  problem: Problem;
  phase: ProblemPhase;
  waiting: Action | null;
  running: Action | null;
  /** Fixed screen only: the person's time from page to yes, when a person said yes. */
  spentMs: number | null;
}): PagerView {
  const { problem, phase } = n;
  const what = problemShort(problem);
  switch (phase) {
    case "needs_you":
      return view(n.waiting ? askLine(n.waiting.title) : "NEEDS YOU", what, "red");
    case "on_it":
      return view("YOU TOOK IT", what, "amber");
    case "fixing":
      return view(n.running?.state === "verifying" ? "CHECKING THE FIX" : "FIXING NOW", what, "amber");
    case "watching":
      return view("HELPER WATCHING", what, "amber");
    case "fixed": {
      const fixedIn = (problem.resolvedAt ?? problem.lastSeenAt) - problem.openedAt;
      return view(
        `FIXED IN ${lcdDuration(fixedIn)}`,
        n.spentMs === null ? null : `YOU SPENT ${lcdDuration(n.spentMs)}`,
        "green",
      );
    }
  }
}

// ------------------------------------------------------------------ Apps

/** "Maya's Shop" → "MAYAS SHOP" */
const appName = (p: Project) => fitLine(p.name, 12);

export function appsPager(projects: Project[]): PagerView {
  const down = projects.filter((p) => p.state === "down");
  const up = projects.filter((p) => p.state === "up").length;
  const waiting = projects.filter((p) => p.state === "waiting");
  const paused = projects.filter((p) => p.state === "paused").length;
  const tally = [`${up} UP`, paused > 0 ? `${paused} PAUSED` : "", waiting.length > 0 ? `${waiting.length} NEW` : ""]
    .filter(Boolean)
    .join(", ");
  if (projects.length === 0) return view("NO APPS YET", "ADD ONE", "off");
  const first = down[0];
  if (first) return view(down.length > 1 ? `${down.length} APPS DOWN` : `${appName(first)} DOWN`, tally, "red");
  const w = waiting[0];
  if (w && up === 0) return view(`${appName(w)}: WAITING`, tally, "amber");
  // Paused apps are paused on purpose; everything else is up.
  const only = projects.length === 1 ? projects[0] : undefined;
  return view(only ? `${appName(only)}: UP` : "ALL APPS UP", tally, "green");
}

// ------------------------------------------------------------------ Helper rules

const PRESET_LCD: Record<PolicyPreset, string> = { careful: "CAREFUL", balanced: "BALANCED", handsoff: "HANDS-OFF" };

export function rulesPager(modes: PolicyMode[], preset: PolicyPreset | null): PagerView {
  const count = (m: PolicyMode) => modes.filter((x) => x === m).length;
  return view(
    `HELPER: ${preset ? PRESET_LCD[preset] : "CUSTOM"}`,
    `${count("alone")} ALONE, ${count("ask")} ASK`,
    "green",
  );
}

export function setupHelperPager(preset: PolicyPreset): PagerView {
  const second = { careful: "ASKS BEFORE ANY FIX", balanced: "SMALL FIXES ALONE", handsoff: "FIXES, TELLS AFTER" }[
    preset
  ];
  return view(PRESET_LCD[preset], second, "green");
}

// ------------------------------------------------------------------ People

export function peoplePager(people: Person[]): PagerView {
  const [first, next] = [...people].sort((a, b) => a.order - b.order);
  if (!first) return view("NOBODY ON CALL", "ADD SOMEONE", "red");
  return next
    ? view(`${first.name} ON CALL`, `${next.name} NEXT`, "green")
    : view(`${first.name} ON CALL`, "NO BACKUP YET", "amber");
}

// ------------------------------------------------------------------ Alerts

export const CHANNEL_NAME: Record<Channel["kind"], string> = {
  push_ios: "Phone",
  push_android: "Phone",
  web: "Browser",
  slack: "Slack",
  telegram: "Telegram",
  email: "Email",
  webhook: "Webhook",
  call: "Call",
};

export function alertsPager(channels: Channel[], nowMs: number): PagerView {
  const on = channels.filter((c) => c.levels.length > 0);
  if (on.length === 0) return view("NO ALERTS ON", "TURN ONE ON", "red");
  const failed = on.filter((c) => c.lastTestOk === false);
  const first = failed[0];
  if (first)
    return view(
      failed.length > 1 ? `${failed.length} CHANNELS FAILING` : `${CHANNEL_NAME[first.kind]} FAILING`,
      "FIX IT NOW",
      "red",
    );
  const tested = on.filter((c) => c.lastTestAt !== null);
  if (tested.length < on.length) return view(`${plural(on.length, "CHANNEL")} ON`, "NOT TESTED YET", "amber");
  const latest = Math.max(...tested.map((c) => c.lastTestAt ?? 0));
  const today = new Date(latest).toDateString() === new Date(nowMs).toDateString();
  const day = new Date(latest).toLocaleDateString("en-GB", { day: "numeric", month: "short" });
  return view("ALL CHANNELS OK", today ? "TESTED TODAY" : `TESTED ${day}`, "green");
}

// ------------------------------------------------------------------ Plan

export function planPager(p: PlanInfo): PagerView {
  const people = p.people.limit === null ? `${p.people.used}` : `${p.people.used}/${p.people.limit}`;
  const apps = p.limits.apps === null ? `${p.apps}` : `${p.apps}/${p.limits.apps}`;
  const full =
    (p.people.limit !== null && p.people.used >= p.people.limit) || (p.limits.apps !== null && p.apps >= p.limits.apps);
  return view(
    `${p.plan === "free" ? "FREE" : "TEAM"} PLAN${full ? ": FULL" : ""}`,
    `${people} PEOPLE, ${apps} APPS`,
    full ? "amber" : "green",
  );
}

// ------------------------------------------------------------------ Weekly

/** The report is the one screen with a third line: how long the week cost you. */
export function weeklyPager(w: { fixedByHelper: number; neededYou: number; secondsSpent: number }): PagerView {
  if (w.neededYou === 0) return view(`HELPER FIXED ${w.fixedByHelper}`, "0 WAKE-UPS", "green");
  const v = view(`HELPER FIXED ${w.fixedByHelper}`, `NEEDED YOU ${w.neededYou}X`, "amber");
  return { ...v, lines: [...v.lines, fitLine(`SPENT ${lcdDuration(w.secondsSpent * 1000)}`)] };
}

// ------------------------------------------------------------------ Setup: connect

export function connectPager(n: { online: boolean; name: string | null }): PagerView {
  return n.online
    ? view(fitLine(n.name ?? "YOUR APP").replace(/\s+/g, "-"), "IS ONLINE", "green")
    : view("WAITING FOR", "YOUR APP", "amber");
}
