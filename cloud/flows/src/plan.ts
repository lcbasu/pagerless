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
  /** The app's name ("Maya's Shop"), when known. Optional: older runs cached views without it. */
  app?: string | null;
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

/**
 * The helper's fix for this problem. `mode` "ask": it waits for a yes (the default, and what runs
 * that cached the older shapes meant); "helper": the rules let it fix alone and it already started.
 * `kind` is missing on runs that cached the older { id, title } shape.
 */
export type PendingFix = { kind?: ActionKind; title: string; mode?: "ask" | "helper" };

/**
 * Glance limits: a push or email line reads in 2-3 seconds; a call says what broke and what to do
 * in about ten seconds. The tests hold every builder to these.
 */
export const GLANCE = { pushBody: 80, callWords: 30, titlePart: 60, appPart: 40 } as const;

/** Clips by code point, ending with an ellipsis when clipped. */
export function clipText(text: string, max: number): string {
  const chars = Array.from(text);
  if (chars.length <= max) return text;
  return `${chars
    .slice(0, Math.max(0, max - 1))
    .join("")
    .trimEnd()}…`;
}

const len = (s: string) => Array.from(s).length;
const oneLine = (s: string) => s.replace(/\s+/g, " ").trim();

/** "Payments are failing" → "Payments failing", for a title that has to read at a glance. */
export function shortTitle(title: string): string {
  const t = oneLine(title);
  const m = /^((?:[\w'’-]+ ){0,2}[\w'’-]+) (?:are|is) ([a-z]+ing\b.*)$/i.exec(t);
  if (!m?.[1] || !m[2] || /^(it|this|that|there|what)$/i.test(m[1])) return t;
  return `${m[1]} ${m[2]}`;
}

/** Push / email / chat title: "Payments failing · Maya's Shop". */
export function alertTitle(p: ProblemView): string {
  const t = clipText(shortTitle(p.title), GLANCE.titlePart);
  return p.app ? `${t} · ${clipText(oneLine(p.app), GLANCE.appPart)}` : t;
}

/**
 * The update's clock time from a fix title ("Undo the 10:17 update" → "10:17"). Only digits, AM/PM
 * and UTC can come out, so a model-written title can't put words into a call this way.
 */
export function updateTime(fixTitle: string): string | null {
  const m = /\b((?:[01]?\d|2[0-3]):[0-5]\d(?:\s?[AaPp]\.?[Mm]\.?)?(?:\s?UTC)?)\s+update\b/.exec(fixTitle);
  return m?.[1] ? m[1].replace(/\s+/g, " ").replace(/\./g, "").toUpperCase() : null;
}

/** "Maya hasn't answered." / "Maya and Sam haven't answered." */
function missedLead(missed: Person[]): string {
  if (missed.length === 0) return "";
  const names = missed.map((m) => oneLine(m.name)).join(" and ");
  return `${clipText(names, 40)} ${missed.length === 1 ? "hasn't" : "haven't"} answered.`;
}

/**
 * One glanceable line: the optional `lead` and `ask` always stay; the first sentence of `what` is
 * added in front of the ask only if the whole line still fits.
 */
function line(parts: { lead?: string; what?: string; ask: string }): string {
  const lead = parts.lead ?? "";
  const ask = parts.ask;
  const what = parts.what ? (oneLine(parts.what).split(/(?<=[.!?])\s/)[0] ?? "") : "";
  const join = (xs: string[]) => xs.filter(Boolean).join(" ");
  const full = join([lead, what, ask]);
  return clipText(len(full) <= GLANCE.pushBody ? full : join([lead, ask]), GLANCE.pushBody);
}

/** "Since the 10:17 update. Undo it?" or the fix's own title as a question. */
function fixQuestion(fix: PendingFix): string {
  const at = updateTime(fix.title);
  if (fix.kind === "undo_update" && at) return `Since the ${at} update. Undo it?`;
  const t = oneLine(fix.title).replace(/[.?!]+$/, "");
  return t ? `${clipText(`${t.charAt(0).toUpperCase()}${t.slice(1)}`, 50)}?` : "Your helper has a fix. Approve it?";
}

/**
 * What the call says about a waiting fix. Built from the fix's kind only: model text never reaches a
 * call (a call can't be read back or questioned, and the words would be spoken as ours).
 */
function fixSpoken(fix: PendingFix | null): string {
  if (!fix) return "";
  if (fix.mode === "helper") return helperDoing(fix);
  const can: Partial<Record<ActionKind, string>> = {
    undo_update: updateTime(fix.title) ? "undo it" : "undo the update",
    restart: "restart the app",
    add_capacity: "add capacity",
  };
  const verb = fix.kind ? can[fix.kind] : undefined;
  return verb ? `Your helper can ${verb}. Open the app to approve.` : "A fix is waiting for your yes in the app.";
}

/** "Your helper is undoing the 11:16 update." Built from the kind and a clock time only. */
function helperDoing(fix: PendingFix): string {
  const at = updateTime(fix.title);
  const doing: Partial<Record<ActionKind, string>> = {
    undo_update: at ? `undoing the ${at} update` : "undoing the last update",
    restart: "restarting the app",
    add_capacity: "adding capacity",
  };
  return `Your helper is ${(fix.kind && doing[fix.kind]) || "fixing it"}.`;
}

/** Spoken title: "Payments are failing on Maya's Shop since the 10:17 update". */
function spokenTitle(p: ProblemView, fix: PendingFix | null): string {
  const t = clipText(oneLine(p.title).replace(/[.!?]+$/, ""), GLANCE.titlePart);
  const on = p.app ? ` on ${clipText(oneLine(p.app), GLANCE.appPart)}` : "";
  // The helper's own fix names the update itself ("undoing the 11:16 update"): don't say it twice.
  const at = fix?.kind === "undo_update" && fix.mode !== "helper" ? updateTime(fix.title) : null;
  return `${t}${on}${at ? ` since the ${at} update` : ""}`;
}

export const messages = {
  wakePush(p: ProblemView, nextCallS: number): Message {
    return {
      title: alertTitle(p),
      body: line({ what: whatOf(p), ask: `Tap "I'm on it", or we'll call you in ${plainDuration(nextCallS)}.` }),
    };
  },
  /**
   * Call copy: deliver speaks "Pagerless.", the title, the body, then "Press 1 ..." itself (#8).
   * Only the problem title, the app name and fixed words: the helper's diagnosis is never spoken.
   */
  wakeCall(p: ProblemView, fix: PendingFix | null = null): Message {
    return { title: spokenTitle(p, fix), body: fixSpoken(fix) };
  },
  backupPush(p: ProblemView, missed: Person[]): Message {
    return {
      title: alertTitle(p),
      body: line({ lead: missedLead(missed) || "No one has answered.", ask: 'Tap "I\'m on it" to take over.' }),
    };
  },
  /** The person who didn't answer comes first; with more than one, a short "Nobody has answered." */
  backupCall(p: ProblemView, missed: Person[], fix: PendingFix | null = null): Message {
    const lead = missed.length === 1 ? missedLead(missed) : "Nobody has answered.";
    return { title: `${lead} ${spokenTitle(p, fix)}`, body: fixSpoken(fix) };
  },
  /**
   * A push that carries Approve / Take over: the body asks about the fix, never 'Tap "I'm on it"'
   * (#21). `missed`: people who didn't answer before this one.
   */
  pendingFix(p: ProblemView, fix: PendingFix | string, missed: Person[]): Message {
    const f = typeof fix === "string" ? { title: fix } : fix;
    if (f.mode === "helper") return messages.helperFixing(p, f, missed);
    return { title: alertTitle(p), body: line({ lead: missedLead(missed), ask: fixQuestion(f) }) };
  },
  /**
   * The helper is already fixing it alone (policy "alone"): say so, and that nothing is needed. Never
   * 'Tap "I'm on it"' or a call countdown; the alert carries Open only.
   */
  helperFixing(p: ProblemView, fix: PendingFix, missed: Person[]): Message {
    return {
      title: alertTitle(p),
      body: line({ lead: missedLead(missed), ask: `${helperDoing(fix)} Nothing to do.` }),
    };
  },
  tell(p: ProblemView): Message {
    // A floor signal (payments etc.) is never played down, even at tell level (#19).
    const ask = p.floor ? "Look as soon as you can." : "No rush; look when you can.";
    return { title: alertTitle(p), body: line({ what: whatOf(p), ask }) };
  },
  /** A note from Fix (e.g. a fix it couldn't confirm), sent at tell level. */
  tellNote(p: ProblemView, note: string): Message {
    return { title: alertTitle(p), body: clipText(oneLine(note), GLANCE.pushBody) };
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
