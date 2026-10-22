import {
  type ActionKind,
  type Channel,
  type FloorKind,
  isDeliverableKind,
  type Level,
  type Person,
  type QuietHours,
  type WeekStats,
} from "@pagerless/schema";

/** Pure helpers for the flows: who to reach, on which channel, and what to say. */

/** Problem fields the flows need. A plain object so it can be a step result. */
export type ProblemView = {
  id: string;
  state: "open" | "acked" | "fixing" | "resolved";
  level: Level;
  title: string;
  /** Plain-words "what broke", from the diagnosis when there is one. */
  what: string | null;
  /** The floor signal (payments etc.), if any: never played down in alert copy. */
  floor: FloorKind | null;
};

/** Escalation stops as soon as a human or the helper owns the problem. */
export const isHandled = (p: ProblemView | null): boolean => p === null || p.state !== "open";

/** People in escalation order (0 first, then 1 ...). Ties break on id so runs are deterministic. */
export function escalationOrder(people: Person[]): Person[] {
  return [...people].sort((a, b) => a.order - b.order || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

/**
 * Channels for one person at this level. Shared channels (no person: Slack, webhook) go with the
 * first person only, so a team channel hears about it once. Order: phone push first, then the rest.
 * Kinds deliver can't send (e.g. `web`) are skipped: sending them would only record a failure (#7).
 */
export function channelsFor(
  channels: Channel[],
  person: Person,
  level: Level,
  opts: { includeShared: boolean; calls: boolean },
): Channel[] {
  const rank: Record<Channel["kind"], number> = {
    push_ios: 0,
    push_android: 0,
    web: 1,
    slack: 2,
    telegram: 2,
    webhook: 3,
    email: 4,
    call: 5,
  };
  return channels
    .filter((c) => isDeliverableKind(c.kind))
    .filter((c) => c.personId === person.id || (opts.includeShared && c.personId === null))
    .filter((c) => c.levels.includes(level))
    .filter((c) => (opts.calls ? c.kind === "call" : c.kind !== "call"))
    .sort((a, b) => rank[a.kind] - rank[b.kind] || (a.id < b.id ? -1 : 1));
}

const HHMM = /^([01]?\d|2[0-3]):([0-5]\d)$/;

function minutesOf(hhmm: string | undefined): number | null {
  const m = hhmm ? HHMM.exec(hhmm.trim()) : null;
  return m ? Number(m[1]) * 60 + Number(m[2]) : null;
}

function localMinutes(nowMs: number, tz: string): number {
  let parts: Intl.DateTimeFormatPart[];
  try {
    parts = new Intl.DateTimeFormat("en-GB", {
      timeZone: tz,
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    }).formatToParts(new Date(nowMs));
  } catch {
    // Unknown time zone: fall back to UTC rather than dropping quiet hours silently.
    return localMinutes(nowMs, "UTC");
  }
  const h = Number(parts.find((p) => p.type === "hour")?.value ?? 0);
  const m = Number(parts.find((p) => p.type === "minute")?.value ?? 0);
  return h * 60 + m;
}

/**
 * Quiet hours from channel config (`quietStart`, `quietEnd` as "HH:MM", optional `tz`, default UTC).
 * Returns the epoch ms when quiet hours end if `nowMs` falls inside them, else null.
 * Only "tell" respects quiet hours; "wake" always goes through.
 */
export function quietUntil(config: Record<string, string>, nowMs: number): number | null {
  const start = minutesOf(config.quietStart);
  const end = minutesOf(config.quietEnd);
  if (start === null || end === null || start === end) return null;
  const now = localMinutes(nowMs, config.tz?.trim() || "UTC");
  const inside = start < end ? now >= start && now < end : now >= start || now < end;
  if (!inside) return null;
  const minutesLeft = (end - now + 1440) % 1440;
  const startOfMinute = nowMs - (nowMs % 60_000);
  return startOfMinute + minutesLeft * 60_000;
}

/**
 * The quiet-hours config for one channel: the channel's own `quietStart`/`quietEnd` (and `tz`) win;
 * otherwise the account's quiet hours apply; otherwise none.
 */
export function quietConfig(config: Record<string, string>, account: QuietHours | null): Record<string, string> {
  if (config.quietStart !== undefined || config.quietEnd !== undefined) return config;
  if (!account) return config;
  return { ...config, quietStart: account.start, quietEnd: account.end, tz: account.tz };
}

export function plainDuration(totalS: number): string {
  const s = Math.max(0, Math.round(totalS));
  if (s < 60) return `${s} second${s === 1 ? "" : "s"}`;
  if (s < 3600) {
    const m = Math.round(s / 60);
    return `${m} min`;
  }
  const h = Math.floor(s / 3600);
  const m = Math.round((s % 3600) / 60);
  return m === 0 ? `${h} h` : `${h} h ${m} min`;
}

const fallbackWhat = "Something in your app is failing.";

/** Plain words per floor signal, for when there is no real diagnosis yet. */
export const FLOOR_WHAT: Readonly<Record<FloorKind, string>> = {
  payments_failing: "People can't pay right now.",
  http_5xx: "Many requests to your app are failing.",
  crash_loop: "Your app keeps crashing when it starts.",
  app_silent: "Your app has stopped checking in.",
};

/** What broke: the helper's diagnosis, else the floor's plain words, else a generic line. */
const whatOf = (p: ProblemView): string => p.what ?? (p.floor ? FLOOR_WHAT[p.floor] : fallbackWhat);

export type Message = { title: string; body: string };

export const messages = {
  wakePush(p: ProblemView, nextCallS: number): Message {
    return {
      title: p.title,
      body: `${whatOf(p)} Tap "I'm on it" to stop the alerts. We'll call you in ${plainDuration(nextCallS)} if no one does.`,
    };
  },
  /** Call bodies are only the message: deliver speaks the intro, the title and "Press 1" itself (#8). */
  wakeCall(p: ProblemView): Message {
    return { title: p.title, body: whatOf(p) };
  },
  backupPush(p: ProblemView, missed: Person[]): Message {
    const names = missed.map((m) => m.name).join(" and ");
    return {
      title: p.title,
      body: `${names || "The first person"} hasn't answered. ${whatOf(p)} Tap "I'm on it" to take over.`,
    };
  },
  backupCall(p: ProblemView, missed: Person[]): Message {
    const names = missed.map((m) => m.name).join(" and ");
    return { title: p.title, body: `${names || "The first person"} hasn't answered. ${whatOf(p)}` };
  },
  /**
   * A push that carries Approve / Take over: the body names the fix and the two choices, never
   * 'Tap "I'm on it"' (#21). `missed`: people who didn't answer before this one.
   */
  pendingFix(p: ProblemView, actionTitle: string, missed: Person[]): Message {
    const names = missed.map((m) => m.name).join(" and ");
    const lead = names ? `${names} hasn't answered. ` : "";
    const t = actionTitle.trim().replace(/\.+$/, "");
    const fix = t ? `${t.charAt(0).toLowerCase()}${t.slice(1)}` : "make a fix";
    return { title: p.title, body: `${lead}${whatOf(p)} Your helper wants to ${fix}. Approve it, or take over.` };
  },
  tell(p: ProblemView): Message {
    // A floor signal (payments etc.) is never played down, even at tell level (#19).
    if (p.floor) return { title: p.title, body: `${whatOf(p)} Take a look as soon as you can.` };
    return { title: p.title, body: `${whatOf(p)} No need to drop everything; take a look when you can.` };
  },
  digest(s: WeekStats): Message {
    const lines = [
      `Your helper fixed ${s.fixedByHelper} problem${s.fixedByHelper === 1 ? "" : "s"}.`,
      `You were needed ${s.neededYou} time${s.neededYou === 1 ? "" : "s"}, for ${plainDuration(s.humanSeconds)} in all.`,
      `${s.told} more ${s.told === 1 ? "was" : "were"} worth a look but didn't need you right away.`,
    ];
    return { title: "Your week with Pagerless", body: lines.join("\n") };
  },
};

/** What to tell a human when the host can't do a fix through its API. */
export function guidedFix(kind: ActionKind, hostId: string | null): string {
  const host = hostId ? `your host (${hostId})` : "your host";
  switch (kind) {
    case "undo_update":
      return `We can't undo updates on ${host} for you. Open its dashboard, find the last update that worked, and make it live again.`;
    case "restart":
      return `We can't restart your app on ${host} for you. Open its dashboard and restart or redeploy the app.`;
    case "add_capacity":
      return `We can't add capacity on ${host} for you. Open its dashboard and add more instances or a bigger size.`;
    default:
      return "We can't do this one for you. Open the problem in Pagerless for the steps.";
  }
}
