import type { IngestEvent, Level } from "@pagerless/schema";
import { z } from "zod";
import type { SnsNotification } from "./sns.js";

/**
 * Maps SNS notifications (CloudWatch alarms, EventBridge events, anything else) to ingest events.
 * Every string from AWS is the customer's own text: untrusted. It is cleaned, capped and only ever
 * displayed or stored as a sample; the helper model sees samples inside <untrusted_data>.
 */

// ───────────── loudness rules, from the subscription URL ─────────────

const Patterns = z
  .string()
  .max(2000)
  .transform((s) =>
    s
      .split(",")
      .map((p) => p.trim())
      .filter((p) => p !== ""),
  )
  .pipe(z.array(z.string().max(255)).max(50));

/**
 * Query parameters on the subscription URL. `level` is the default for the topic ("page" = wake);
 * `wake`, `tell`, `log` are comma-separated alarm-name patterns (`*` matches anything). When several
 * match, the loudest wins.
 */
export const AwsRules = z.object({
  level: z
    .enum(["wake", "tell", "log", "page"])
    .transform((l): Level => (l === "page" ? "wake" : l))
    .default("tell"),
  wake: Patterns.optional(),
  tell: Patterns.optional(),
  log: Patterns.optional(),
  service: z.string().min(1).max(100).optional(),
  env: z.string().min(1).max(40).optional(),
});
export type AwsRules = z.infer<typeof AwsRules>;

export function rulesFromQuery(params: URLSearchParams) {
  const raw: Record<string, string> = {};
  for (const k of ["level", "wake", "tell", "log", "service", "env"]) {
    const v = params.get(k);
    if (v !== null) raw[k] = v;
  }
  return AwsRules.safeParse(raw);
}

function globToRegExp(glob: string): RegExp {
  const body = glob
    .split("*")
    .map((part) => part.replace(/[.+?^${}()|[\]\\]/g, "\\$&"))
    .join(".*");
  return new RegExp(`^${body}$`, "i");
}

const matchesAny = (name: string, patterns: string[] | undefined): boolean =>
  (patterns ?? []).some((p) => globToRegExp(p).test(name));

/** Loudest name rule that matches, if any. */
export function ruleLevel(name: string, rules: AwsRules): Level | undefined {
  if (matchesAny(name, rules.wake)) return "wake";
  if (matchesAny(name, rules.tell)) return "tell";
  if (matchesAny(name, rules.log)) return "log";
  return undefined;
}

/** Loudest matching name rule, else the topic's level. */
export function levelFor(name: string, rules: AwsRules): Level {
  return ruleLevel(name, rules) ?? rules.level;
}

// ───────────── AWS message shapes ─────────────

const Dimension = z.object({ name: z.string(), value: z.string() }).partial();

/** CloudWatch alarm notification (the SNS action on an alarm). Only fields we use. */
export const CloudWatchAlarm = z.object({
  AlarmName: z.string().min(1).max(512),
  AlarmArn: z.string().max(1024).optional(),
  AWSAccountId: z.string().max(20).optional(),
  NewStateValue: z.enum(["ALARM", "OK", "INSUFFICIENT_DATA"]),
  NewStateReason: z.string().max(10_000).optional(),
  StateChangeTime: z.string().max(40).optional(),
  Region: z.string().max(100).optional(),
  Trigger: z
    .object({
      MetricName: z.string().max(255).optional(),
      Namespace: z.string().max(255).optional(),
      Dimensions: z.array(Dimension).max(30).optional(),
    })
    .nullable()
    .optional(),
});
export type CloudWatchAlarm = z.infer<typeof CloudWatchAlarm>;

/** An EventBridge event delivered through SNS. */
export const EventBridgeEvent = z.object({
  "detail-type": z.string().min(1).max(255),
  source: z.string().min(1).max(255),
  account: z.string().max(20).optional(),
  time: z.string().max(40).optional(),
  region: z.string().max(40).optional(),
  resources: z.array(z.string().max(1024)).max(50).optional(),
  detail: z.unknown().optional(),
});
export type EventBridgeEvent = z.infer<typeof EventBridgeEvent>;

const AlarmStateDetail = z.object({
  alarmName: z.string().min(1).max(512),
  state: z.object({ value: z.enum(["ALARM", "OK", "INSUFFICIENT_DATA"]), reason: z.string().max(10_000).optional() }),
  configuration: z
    .object({
      metrics: z
        .array(
          z
            .object({
              metricStat: z
                .object({
                  metric: z
                    .object({
                      namespace: z.string().max(255).optional(),
                      name: z.string().max(255).optional(),
                      dimensions: z.record(z.string(), z.string()).optional(),
                    })
                    .optional(),
                })
                .optional(),
            })
            .partial(),
        )
        .max(20)
        .optional(),
    })
    .optional(),
});

// ───────────── mapping ─────────────

/** Control characters and runs of whitespace out; capped. Display-only text stays one plain line. */
export function plain(text: string, max: number): string {
  // biome-ignore lint/suspicious/noControlCharactersInRegex: stripping them is the point.
  const one = text.replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e]+/g, " ");
  return one.replace(/\s+/g, " ").trim().slice(0, max);
}

async function sha(text: string): Promise<string> {
  const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  let hex = "";
  for (const b of new Uint8Array(d)) hex += b.toString(16).padStart(2, "0");
  return hex.slice(0, 40);
}

/** One problem per alarm: the ARN is stable across SNS and EventBridge deliveries. */
export async function alarmFingerprint(arn: string): Promise<string> {
  return `cw:${await sha(arn)}`;
}

/** Dimensions that name the thing being watched, most specific first. */
const SERVICE_DIMENSIONS = [
  "ServiceName",
  "FunctionName",
  "QueueName",
  "DBInstanceIdentifier",
  "DBClusterIdentifier",
  "LoadBalancer",
  "TargetGroup",
  "ClusterName",
  "TableName",
  "ApiName",
  "BucketName",
];

function serviceOf(namespace: string | undefined, dims: Record<string, string>): string {
  for (const d of SERVICE_DIMENSIONS) {
    const v = dims[d];
    if (v) return plain(v, 100) || "aws";
  }
  if (namespace) return plain(namespace.replace(/^AWS\//, "").toLowerCase(), 100) || "aws";
  return "aws";
}

export type Mapped = { kind: "event"; event: IngestEvent } | { kind: "ignored"; reason: string };

type AlarmFacts = {
  name: string;
  arn: string;
  state: "ALARM" | "OK" | "INSUFFICIENT_DATA";
  reason: string;
  at: number | null;
  namespace?: string;
  metric?: string;
  dims: Record<string, string>;
  region?: string;
  account?: string;
};

function tagsOf(f: AlarmFacts): Record<string, string> {
  const tags: Record<string, string> = { source: "aws.cloudwatch", alarm: plain(f.name, 256) };
  if (f.region) tags.aws_region = plain(f.region, 256);
  if (f.account) tags.aws_account = plain(f.account, 256);
  if (f.namespace) tags.namespace = plain(f.namespace, 256);
  if (f.metric) tags.metric = plain(f.metric, 256);
  return tags;
}

async function alarmEvent(f: AlarmFacts, n: SnsNotification, rules: AwsRules, now: number): Promise<Mapped> {
  if (f.state === "INSUFFICIENT_DATA")
    return { kind: "ignored", reason: "Alarm has insufficient data; nothing to do." };
  const name = plain(f.name, 180) || "unnamed alarm";
  const base = {
    v: 1 as const,
    id: `sns_${n.MessageId}`.slice(0, 64),
    ts: f.at ?? now,
    service: rules.service ?? serviceOf(f.namespace, f.dims),
    env: rules.env ?? "production",
    fingerprint: await alarmFingerprint(f.arn),
    count: 1,
    tags: tagsOf(f),
  };
  if (f.state === "OK") {
    return { kind: "event", event: { ...base, type: "resolve", title: `AWS alarm ${name} is back to OK` } };
  }
  return {
    kind: "event",
    event: {
      ...base,
      type: "custom",
      title: `AWS alarm: ${name}`,
      severity: levelFor(f.name, rules),
      error: { type: "CloudWatch alarm", message: plain(f.reason, 2000) || "The alarm went off." },
    },
  };
}

function parseTime(s: string | undefined): number | null {
  if (!s) return null;
  // CloudWatch uses "2026-10-22T08:15:02.123+0000"; Date.parse wants "+00:00".
  const t = Date.parse(s.replace(/([+-]\d{2})(\d{2})$/, "$1:$2"));
  return Number.isFinite(t) && t >= 0 ? Math.floor(t) : null;
}

function parseJsonObject(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

/** Maps one verified SNS Notification to at most one ingest event. */
export async function mapNotification(n: SnsNotification, rules: AwsRules, now: number): Promise<Mapped> {
  const body = parseJsonObject(n.Message);

  const alarm = CloudWatchAlarm.safeParse(body);
  if (alarm.success) {
    const a = alarm.data;
    const dims: Record<string, string> = {};
    for (const d of a.Trigger?.Dimensions ?? []) if (d.name && d.value) dims[d.name] = d.value;
    return alarmEvent(
      {
        name: a.AlarmName,
        arn: a.AlarmArn ?? `${a.AWSAccountId ?? n.TopicArn}:alarm:${a.AlarmName}`,
        state: a.NewStateValue,
        reason: a.NewStateReason ?? "",
        at: parseTime(a.StateChangeTime),
        namespace: a.Trigger?.Namespace,
        metric: a.Trigger?.MetricName,
        dims,
        region: a.Region,
        account: a.AWSAccountId,
      },
      n,
      rules,
      now,
    );
  }

  const eb = EventBridgeEvent.safeParse(body);
  if (eb.success) {
    const e = eb.data;
    const state = AlarmStateDetail.safeParse(e.detail);
    if (e.source === "aws.cloudwatch" && state.success) {
      const d = state.data;
      const metric = d.configuration?.metrics?.[0]?.metricStat?.metric;
      return alarmEvent(
        {
          name: d.alarmName,
          arn: e.resources?.[0] ?? `arn:aws:cloudwatch:${e.region ?? ""}:${e.account ?? ""}:alarm:${d.alarmName}`,
          state: d.state.value,
          reason: d.state.reason ?? "",
          at: parseTime(e.time),
          namespace: metric?.namespace,
          metric: metric?.name,
          dims: metric?.dimensions ?? {},
          region: e.region,
          account: e.account,
        },
        n,
        rules,
        now,
      );
    }
    const what = plain(e["detail-type"], 150) || "event";
    return {
      kind: "event",
      event: {
        v: 1,
        id: `sns_${n.MessageId}`.slice(0, 64),
        type: "custom",
        ts: parseTime(e.time) ?? now,
        service: rules.service ?? (plain(e.source.replace(/^aws\./, ""), 100) || "aws"),
        env: rules.env ?? "production",
        fingerprint: `eb:${await sha(`${e.source}\n${e["detail-type"]}`)}`,
        count: 1,
        title: `AWS: ${what}`,
        severity: levelFor(e["detail-type"], rules),
        error: { type: "EventBridge event", message: plain(JSON.stringify(e.detail ?? {}), 2000) },
        tags: { source: plain(e.source, 256), ...(e.region ? { aws_region: plain(e.region, 256) } : {}) },
      },
    };
  }

  // Anything else on the topic: group by topic and subject.
  const subject = plain(n.Subject ?? "", 150);
  const topic = n.TopicArn.split(":").pop() ?? "topic";
  const title = subject || `Message on ${plain(topic, 150)}`;
  return {
    kind: "event",
    event: {
      v: 1,
      id: `sns_${n.MessageId}`.slice(0, 64),
      type: "custom",
      ts: parseTime(n.Timestamp) ?? now,
      service: rules.service ?? "aws",
      env: rules.env ?? "production",
      fingerprint: `sns:${await sha(`${n.TopicArn}\n${subject}`)}`,
      count: 1,
      title: `AWS: ${title}`,
      severity: levelFor(title, rules),
      error: { type: "SNS message", message: plain(n.Message, 2000) || "(empty message)" },
      tags: { source: "aws.sns", topic: plain(topic, 256) },
    },
  };
}
