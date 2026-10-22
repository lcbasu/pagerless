import type { WorkflowEvent, WorkflowStep, WorkflowStepConfig } from "cloudflare:workers";
import { type Channel, type DigestParams, type Person, WeekStats } from "@pagerless/schema";
import { appUrl, errorText, type FlowDeps, type FlowsEnv } from "./env.js";
import { messages } from "./plan.js";

export const WEEK_MS = 7 * 24 * 3600 * 1000;

export type DigestResult = {
  stats: WeekStats;
  sent: Array<{ personId: string; channelId: string; ok: boolean; error?: string }>;
};

const READ: WorkflowStepConfig = {
  retries: { limit: 4, delay: "5 seconds", backoff: "exponential" },
  timeout: "30 seconds",
};
const SEND: WorkflowStepConfig = {
  retries: { limit: 3, delay: "30 seconds", backoff: "exponential" },
  timeout: "45 seconds",
};

/**
 * One email per person: their own email channels if they set any up, else a channel built from
 * their address. Deliver's email adapter falls back to `person.email` when `config.to` is absent.
 */
export function digestTargets(people: Person[], channels: Channel[]): Array<{ person: Person; channel: Channel }> {
  return people.flatMap((person) => {
    const own = channels.filter((c) => c.kind === "email" && c.personId === person.id);
    const chans: Channel[] =
      own.length > 0
        ? own
        : [
            {
              id: `chn_digest_${person.id}`,
              kind: "email",
              personId: person.id,
              config: { to: person.email },
              levels: ["log"],
              lastTestAt: null,
              lastTestOk: null,
            },
          ];
    return chans.map((channel) => ({ person, channel }));
  });
}

export async function runDigest(
  env: FlowsEnv,
  deps: FlowDeps,
  event: Readonly<WorkflowEvent<DigestParams>>,
  step: WorkflowStep,
): Promise<DigestResult> {
  const { accountId } = event.payload;
  const account = () => deps.account(env, accountId);
  const toMs = event.payload.weekEndMs ?? event.timestamp.getTime();
  const fromMs = toMs - WEEK_MS;

  const stats = await step.do<WeekStats>("stats", READ, async () =>
    WeekStats.parse(await account().weekStats(fromMs, toMs)),
  );
  const targets = await step.do("recipients", READ, async () => {
    const a = account();
    const [people, channels] = await Promise.all([a.listPeople(), a.listChannels()]);
    return digestTargets(people, channels);
  });

  const msg = messages.digest(stats);
  const sent: DigestResult["sent"] = [];
  for (const { person, channel } of targets) {
    try {
      const r = await step.do(`send:${person.id}:${channel.id}`, SEND, async () => {
        const res = await deps.deliver(env).send({
          accountId,
          problemId: `digest_${toMs}`,
          level: "log",
          person,
          channel,
          title: msg.title,
          body: msg.body,
          buttons: ["open"],
          deepLink: `${appUrl(env)}/reports/weekly`,
        });
        return { ok: res.ok === true, error: res.ok ? null : (res.error ?? "delivery failed") };
      });
      sent.push(
        r.error
          ? { personId: person.id, channelId: channel.id, ok: r.ok, error: r.error }
          : { personId: person.id, channelId: channel.id, ok: r.ok },
      );
    } catch (e) {
      sent.push({ personId: person.id, channelId: channel.id, ok: false, error: errorText(e) });
    }
  }
  return { stats, sent };
}
