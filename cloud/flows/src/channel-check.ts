import type { WorkflowEvent, WorkflowStep, WorkflowStepConfig } from "cloudflare:workers";
import { type Channel, type ChannelCheckParams, isDeliverableKind, type Person } from "@pagerless/schema";
import { digestTargets } from "./digest.js";
import { appUrl, type FlowDeps, type FlowsEnv } from "./env.js";
import { DeliveryFailed, failureReason, SEND } from "./escalate.js";
import { escalationOrder } from "./plan.js";

/**
 * Daily channel check (task 26): test every channel, record the result on the channel, and tell
 * the owner of a broken channel on one that works. A broken channel is never discovered at 3 am.
 */

export type ChannelTest = {
  channelId: string;
  personId: string | null;
  kind: Channel["kind"];
  ok: boolean;
  error?: string;
};
export type ChannelNotice = { personId: string; viaChannelId: string; about: string[]; ok: boolean; error?: string };
export type ChannelCheckResult = { tested: ChannelTest[]; notices: ChannelNotice[] };

const READ: WorkflowStepConfig = {
  retries: { limit: 4, delay: "5 seconds", backoff: "exponential" },
  timeout: "30 seconds",
};

const KIND_NAME: Record<Channel["kind"], string> = {
  push_ios: "the iPhone app",
  push_android: "the Android app",
  web: "browser alerts",
  slack: "Slack",
  telegram: "Telegram",
  email: "email",
  webhook: "your webhook",
  call: "phone calls",
};

/** The person a channel belongs to; shared channels are tested as (and reported to) the first owner. */
function ownerOf(channel: Channel, people: Person[]): Person | null {
  if (channel.personId) return people.find((p) => p.id === channel.personId) ?? null;
  const ordered = escalationOrder(people);
  return ordered.find((p) => p.role === "owner") ?? ordered[0] ?? null;
}

/** Where to tell a person about broken channels: a channel that just tested fine (push first), else email. */
export function noticeChannel(person: Person, channels: Channel[], working: Set<string>): Channel | null {
  const rank: Channel["kind"][] = ["push_ios", "push_android", "web", "slack", "telegram", "email", "webhook"];
  const ok = channels
    .filter((c) => c.personId === person.id && working.has(c.id) && c.kind !== "call")
    .sort((a, b) => rank.indexOf(a.kind) - rank.indexOf(b.kind));
  if (ok[0]) return ok[0];
  // Nothing tested fine: fall back to their address unless email itself is what broke.
  const fallback = digestTargets([person], [])[0]?.channel ?? null;
  const emailBroken = channels.some((c) => c.personId === person.id && c.kind === "email" && !working.has(c.id));
  return emailBroken ? null : fallback;
}

export function brokenMessage(broken: Array<{ kind: Channel["kind"]; error?: string }>): {
  title: string;
  body: string;
} {
  const names = [...new Set(broken.map((b) => KIND_NAME[b.kind]))];
  const list = names.length === 1 ? names[0] : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
  const reason = broken.find((b) => b.error)?.error;
  return {
    title: `Your alerts on ${list} stopped working`,
    body: `We tested ${list} today and couldn't reach you${reason ? ` (${reason})` : ""}. Fix it in Pagerless under Alerts so you don't miss a problem.`,
  };
}

export async function runChannelCheck(
  env: FlowsEnv,
  deps: FlowDeps,
  event: Readonly<WorkflowEvent<ChannelCheckParams>>,
  step: WorkflowStep,
): Promise<ChannelCheckResult> {
  const { accountId } = event.payload;
  const account = () => deps.account(env, accountId);
  const tested: ChannelTest[] = [];
  const notices: ChannelNotice[] = [];

  const { people, channels } = await step.do("load", READ, async () => {
    const a = account();
    const [people, channels] = await Promise.all([a.listPeople(), a.listChannels()]);
    return { people, channels };
  });

  for (const channel of channels) {
    // No deliver adapter for this kind (e.g. web): a test would only report it broken (#7).
    if (!isDeliverableKind(channel.kind)) continue;
    const person = ownerOf(channel, people);
    if (!person) continue;
    let rec: ChannelTest;
    try {
      await step.do(`test:${channel.id}`, SEND, async () => {
        const r = await deps.deliver(env).testChannel({ channel, person, accountId });
        if (!r.ok) throw new DeliveryFailed(r.error ?? "test failed");
        return true;
      });
      rec = { channelId: channel.id, personId: channel.personId, kind: channel.kind, ok: true };
    } catch (e) {
      rec = {
        channelId: channel.id,
        personId: channel.personId,
        kind: channel.kind,
        ok: false,
        error: failureReason(e),
      };
    }
    tested.push(rec);
    // Re-read before writing so a config edit made meanwhile isn't overwritten.
    await step.do(`record:${channel.id}`, READ, async () => {
      const a = account();
      const current = (await a.listChannels()).find((c) => c.id === channel.id);
      if (!current) return false;
      await a.upsertChannel({ ...current, lastTestAt: deps.now(), lastTestOk: rec.ok });
      return true;
    });
  }

  const working = new Set(tested.filter((t) => t.ok).map((t) => t.channelId));
  const brokenByPerson = new Map<string, ChannelTest[]>();
  for (const t of tested) {
    if (t.ok) continue;
    const channel = channels.find((c) => c.id === t.channelId);
    const owner = channel ? ownerOf(channel, people) : null;
    if (owner) brokenByPerson.set(owner.id, [...(brokenByPerson.get(owner.id) ?? []), t]);
  }

  const ordered = escalationOrder(people);
  for (const person of ordered) {
    const broken = brokenByPerson.get(person.id);
    if (!broken) continue;
    const about = broken.map((b) => b.channelId);
    let to = person;
    let via = noticeChannel(person, channels, working);
    let msg = brokenMessage(broken);
    if (!via) {
      // Louder, never quieter: nobody can reach this person, so tell a teammate who can be reached.
      const mate = ordered.find((p) => p.id !== person.id && noticeChannel(p, channels, working) !== null);
      if (mate) {
        to = mate;
        via = noticeChannel(mate, channels, working);
        msg = {
          title: `We can't reach ${person.name}`,
          body: `${person.name}'s alerts all failed their test today, so a problem could miss them. Ask them to fix it in Pagerless under Alerts.`,
        };
      }
    }
    if (!via) {
      notices.push({ personId: person.id, viaChannelId: "", about, ok: false, error: "no working channel" });
      continue;
    }
    const channel = via;
    const recipient = to;
    const message = msg;
    try {
      await step.do(`notify:${person.id}:${recipient.id}:${channel.id}`, SEND, async () => {
        const r = await deps.deliver(env).send({
          accountId,
          problemId: `chk_${person.id}`,
          level: "tell",
          person: recipient,
          channel,
          title: message.title,
          body: message.body,
          buttons: ["open"],
          deepLink: `${appUrl(env)}/alerts`,
        });
        if (!r.ok) throw new DeliveryFailed(r.error ?? "delivery failed");
        return true;
      });
      notices.push({ personId: recipient.id, viaChannelId: channel.id, about, ok: true });
    } catch (e) {
      notices.push({ personId: recipient.id, viaChannelId: channel.id, about, ok: false, error: failureReason(e) });
    }
  }
  return { tested, notices };
}
