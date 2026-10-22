import type { TimelineItem } from "@pagerless/schema";

/**
 * Pure checks for bugs a live walkthrough found that the scenario could not see (22 Oct 2026).
 * Kept here, unit-tested, so each e2e step stays a few lines and its failure message says exactly
 * what came back.
 */

/**
 * The sign-in link in an email: the web page `${web}/auth/verify?token=…` (new) or the api page
 * `${api}/v1/auth/email/verify?token=…` (old). Returns the full URL, or null. Only links on one of
 * `origins` count, so a stray link in the footer is never followed.
 */
export function signInLink(text: string, origins: readonly string[]): string | null {
  const re = /https?:\/\/[^\s"'<>)]+/g;
  for (const m of text.matchAll(re)) {
    const raw = m[0].replace(/&amp;/g, "&").replace(/[.,;]+$/, "");
    let u: URL;
    try {
      u = new URL(raw);
    } catch {
      continue;
    }
    if (!origins.includes(u.origin)) continue;
    if (!/\/(auth\/verify|v1\/auth\/email\/verify)\/?$/.test(u.pathname)) continue;
    if (!u.searchParams.get("token")) continue;
    return u.toString();
  }
  return null;
}

/** Normalised sentences of one spoken line (lower case, single spaced, no end punctuation). */
export function sentences(text: string): string[] {
  return text
    .split(/(?<=[.!?])\s+/)
    .map((s) =>
      s
        .toLowerCase()
        .replace(/\s+/g, " ")
        .replace(/[.!?]+$/, "")
        .trim(),
    )
    .filter((s) => s.length > 0);
}

/**
 * Sentences said twice inside one <Say> (bug #8: "This is Pagerless. This is Pagerless. Payments
 * are failing. Payments are failing."). Each entry of fake-twilio's `said` is one <Say>; the TwiML
 * deliberately says the whole line twice (before and after a pause), so repeats ACROSS entries are
 * fine and only repeats WITHIN an entry count.
 */
export function repeatedSentences(said: readonly string[]): string[] {
  const out: string[] = [];
  for (const line of said) {
    const seen = new Set<string>();
    for (const s of sentences(line)) {
      if (seen.has(s) && !out.includes(s)) out.push(s);
      seen.add(s);
    }
  }
  return out;
}

/** Bug #7: "Couldn't reach Maya by browser alert" on every problem (no browser was ever subscribed). */
export function browserAlertFailures(timeline: readonly TimelineItem[]): TimelineItem[] {
  return timeline.filter(
    (t) => /couldn.?t reach|could not reach|failed/i.test(t.text) && /browser alert/i.test(t.text),
  );
}

/** Bug #11: with no traffic after a fix, the timeline must say the fix could not be confirmed. */
export function saysCouldNotConfirm(timeline: readonly TimelineItem[]): boolean {
  return timeline.some((t) => /couldn.?t confirm|could not confirm|can.?t confirm|cannot confirm/i.test(t.text));
}

/** The time-of-day greeting apps/web shows for a local hour (apps/web/src/lib/format.ts). */
export function greetingFor(hour: number): string {
  if (hour < 5) return "Hello";
  if (hour < 12) return "Good morning";
  if (hour < 18) return "Good afternoon";
  return "Good evening";
}
