import type { Level } from "@pagerless/schema";
import { z } from "zod";
import { arnName, type Mapped, parseTime, plain, type ServicePlatform, sha, signalTags, tagValue } from "./awstext.js";
import { EcsTaskDetail, mapEcsTask } from "./ecs.js";
import { scrub } from "./scrub.js";
import type { SnsNotification } from "./sns.js";

export { type Mapped, plain } from "./awstext.js";

/**
 * Maps SNS notifications (CloudWatch alarms, EventBridge events, anything else) to ingest events.
 * Every string from AWS is the customer's own text: untrusted. It is cleaned, capped and only ever
 * displayed or stored as a sample; the helper model sees samples inside <untrusted_data>.
 *
 * Tag contract with core: every AWS signal has `tags.kind` (a SignalKind: alarm, alarm_ok,
 * task_stopped, task_running, aws_event) and `tags.service_platform` ("ecs" | "lambda" | "aws").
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

const LOUDNESS: Record<Level, number> = { wake: 0, tell: 1, log: 2 };

/** Loudest rule matching any of the names, else the topic's level. */
export function levelForAny(names: string[], rules: AwsRules): Level {
  const hits = names.map((n) => ruleLevel(n, rules)).filter((l): l is Level => l !== undefined);
  return hits.sort((a, b) => LOUDNESS[a] - LOUDNESS[b])[0] ?? rules.level;
}

// ───────────── AWS message shapes ─────────────

const Dimension = z.object({ name: z.string(), value: z.string() }).partial();
const State = z.enum(["ALARM", "OK", "INSUFFICIENT_DATA"]);

/** CloudWatch alarm notification (the SNS action on an alarm). Only fields we use. */
export const CloudWatchAlarm = z.object({
  AlarmName: z.string().min(1).max(512),
  AlarmArn: z.string().max(1024).optional(),
  AWSAccountId: z.string().max(20).optional(),
  NewStateValue: State,
  OldStateValue: z.string().max(40).optional(),
  NewStateReason: z.string().max(10_000).optional(),
  StateChangeTime: z.string().max(40).optional(),
  Region: z.string().max(100).optional(),
  Trigger: z
    .object({
      MetricName: z.string().max(255).nullable().optional(),
      Namespace: z.string().max(255).nullable().optional(),
      Statistic: z.string().max(40).nullable().optional().catch(undefined),
      ExtendedStatistic: z.string().max(40).nullable().optional().catch(undefined),
      Period: z.number().nullable().optional().catch(undefined),
      Threshold: z.number().nullable().optional().catch(undefined),
      ComparisonOperator: z.string().max(60).nullable().optional().catch(undefined),
      Dimensions: z.array(Dimension).max(30).nullable().optional(),
      // Extras only add tags: a surprise in one of them never stops the alarm from being read.
      /** Metric-math alarms list their metrics here instead. */
      Metrics: z
        .array(
          z
            .object({
              MetricStat: z
                .object({
                  Metric: z
                    .object({
                      MetricName: z.string().max(255),
                      Namespace: z.string().max(255),
                      Dimensions: z.array(Dimension).max(30),
                    })
                    .partial(),
                  Period: z.number(),
                  Stat: z.string().max(40),
                })
                .partial(),
            })
            .partial(),
        )
        .max(20)
        .nullable()
        .optional()
        .catch(undefined),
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
  state: z.object({ value: State, reason: z.string().max(10_000).optional() }),
  previousState: z
    .object({ value: z.string().max(40) })
    .partial()
    .optional(),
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
                  period: z.number().optional(),
                  stat: z.string().max(40).optional(),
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

/** One problem per alarm: the ARN is stable across SNS and EventBridge deliveries. */
export async function alarmFingerprint(arn: string): Promise<string> {
  return `cw:${await sha(arn)}`;
}

/** Dimensions that name the thing being watched, most specific first. */
const SERVICE_DIMENSIONS = [
  "ServiceName",
  "FunctionName",
  "RuleName",
  "DBInstanceIdentifier",
  "DBClusterIdentifier",
  "LoadBalancer",
  "TargetGroup",
  "QueueName",
  "TableName",
  "ApiName",
  "ClusterName",
  "BucketName",
];

/** "app/proofsource-api/50dc6c495c0c9188" → "proofsource-api"; "targetgroup/api-tg/…" → "api-tg". */
function dimensionService(name: string, value: string): string {
  if (name === "LoadBalancer" || name === "TargetGroup") {
    const parts = value.split("/");
    if (parts.length === 3 && parts[1]) return parts[1];
  }
  return value;
}

/** The service an alarm watches: its first naming dimension, else the alarm's own name. */
export function alarmService(alarmName: string, dims: Record<string, string>): string {
  for (const d of SERVICE_DIMENSIONS) {
    const v = dims[d];
    if (v) {
      const s = plain(dimensionService(d, v), 100);
      if (s) return s;
    }
  }
  return plain(alarmName, 100) || "aws";
}

export function alarmPlatform(namespace: string | undefined, dims: Record<string, string>): ServicePlatform {
  if (namespace === "AWS/Lambda" || dims.FunctionName) return "lambda";
  if (namespace === "AWS/ECS" || namespace === "ECS/ContainerInsights" || (dims.ServiceName && dims.ClusterName)) {
    return "ecs";
  }
  return "aws";
}

type AlarmFacts = {
  name: string;
  arn: string;
  state: "ALARM" | "OK" | "INSUFFICIENT_DATA";
  oldState?: string;
  reason: string;
  at: number | null;
  namespace?: string;
  metric?: string;
  statistic?: string;
  period?: number;
  threshold?: number;
  comparison?: string;
  dims: Record<string, string>;
  region?: string;
  account?: string;
};

const MAX_DIM_TAGS = 10;

function tagsOf(f: AlarmFacts, kind: "alarm" | "alarm_ok"): Record<string, string> {
  const tags: Record<string, string> = {
    source: "aws.cloudwatch",
    ...signalTags(kind, alarmPlatform(f.namespace, f.dims)),
    alarm: tagValue(f.name),
  };
  const put = (k: string, v: string | number | undefined) => {
    const t = v === undefined ? "" : tagValue(String(v));
    if (t) tags[k] = t;
  };
  put("aws_region", f.region);
  put("aws_account", f.account);
  put("namespace", f.namespace);
  put("metric", f.metric);
  put("statistic", f.statistic);
  put("period", f.period);
  put("threshold", f.threshold);
  put("comparison", f.comparison);
  put("old_state", f.oldState);
  put("new_state", f.state);
  put("reason", f.reason ? scrub(f.reason) : undefined);
  for (const [name, value] of Object.entries(f.dims).slice(0, MAX_DIM_TAGS)) {
    put(`dim_${name.replace(/[^A-Za-z0-9_]/g, "_")}`.slice(0, 64), value);
  }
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
    service: rules.service ?? alarmService(f.name, f.dims),
    env: rules.env ?? "production",
    fingerprint: await alarmFingerprint(f.arn),
    count: 1,
  };
  if (f.state === "OK") {
    // Sent even when no problem is open: core logs it as "Alarm OK" for the service.
    return {
      kind: "event",
      event: { ...base, type: "resolve", title: `AWS alarm ${name} is back to OK`, tags: tagsOf(f, "alarm_ok") },
    };
  }
  return {
    kind: "event",
    event: {
      ...base,
      type: "custom",
      title: `AWS alarm: ${name}`,
      severity: levelFor(f.name, rules),
      error: { type: "CloudWatch alarm", message: plain(f.reason, 2000) || "The alarm went off." },
      tags: tagsOf(f, "alarm"),
    },
  };
}

function parseJsonObject(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

function dimsOf(list: ReadonlyArray<{ name?: string; value?: string }> | null | undefined): Record<string, string> {
  const dims: Record<string, string> = {};
  for (const d of list ?? []) if (d.name && d.value) dims[d.name] = d.value;
  return dims;
}

const orUndef = <T>(v: T | null | undefined): T | undefined => v ?? undefined;

function snsAlarmFacts(a: CloudWatchAlarm, n: SnsNotification): AlarmFacts {
  const t = a.Trigger;
  const math = t?.Metrics?.find((m) => m.MetricStat?.Metric)?.MetricStat;
  const dims = t?.Dimensions?.length ? dimsOf(t.Dimensions) : dimsOf(math?.Metric?.Dimensions);
  return {
    name: a.AlarmName,
    arn: a.AlarmArn ?? `${a.AWSAccountId ?? n.TopicArn}:alarm:${a.AlarmName}`,
    state: a.NewStateValue,
    oldState: a.OldStateValue,
    reason: a.NewStateReason ?? "",
    at: parseTime(a.StateChangeTime),
    namespace: orUndef(t?.Namespace) ?? math?.Metric?.Namespace,
    metric: orUndef(t?.MetricName) ?? math?.Metric?.MetricName,
    statistic: orUndef(t?.Statistic) ?? orUndef(t?.ExtendedStatistic) ?? math?.Stat,
    period: orUndef(t?.Period) ?? math?.Period,
    threshold: orUndef(t?.Threshold),
    comparison: orUndef(t?.ComparisonOperator),
    dims,
    region: a.Region,
    account: a.AWSAccountId,
  };
}

/** Maps one verified SNS Notification to at most one ingest event. */
export async function mapNotification(n: SnsNotification, rules: AwsRules, now: number): Promise<Mapped> {
  const body = parseJsonObject(n.Message);
  const id = `sns_${n.MessageId}`.slice(0, 64);

  const alarm = CloudWatchAlarm.safeParse(body);
  if (alarm.success) return alarmEvent(snsAlarmFacts(alarm.data, n), n, rules, now);

  const eb = EventBridgeEvent.safeParse(body);
  if (eb.success) {
    const e = eb.data;
    const state = AlarmStateDetail.safeParse(e.detail);
    if (e.source === "aws.cloudwatch" && state.success) {
      const d = state.data;
      const stat = d.configuration?.metrics?.find((m) => m.metricStat?.metric)?.metricStat;
      return alarmEvent(
        {
          name: d.alarmName,
          arn: e.resources?.[0] ?? `arn:aws:cloudwatch:${e.region ?? ""}:${e.account ?? ""}:alarm:${d.alarmName}`,
          state: d.state.value,
          oldState: d.previousState?.value,
          reason: d.state.reason ?? "",
          at: parseTime(e.time),
          namespace: stat?.metric?.namespace,
          metric: stat?.metric?.name,
          statistic: stat?.stat,
          period: stat?.period,
          dims: stat?.metric?.dimensions ?? {},
          region: e.region,
          account: e.account,
        },
        n,
        rules,
        now,
      );
    }
    const task = EcsTaskDetail.safeParse(e.detail);
    if (e.source === "aws.ecs" && e["detail-type"] === "ECS Task State Change" && task.success) {
      return mapEcsTask(e, task.data, { id, rules, now, levelOf: (names) => levelForAny(names, rules) });
    }
    return otherEventBridge(e, id, rules, now);
  }

  // Anything else on the topic: group by topic and subject.
  const subject = plain(n.Subject ?? "", 150);
  const topic = n.TopicArn.split(":").pop() ?? "topic";
  const title = subject || `Message on ${plain(topic, 150)}`;
  return {
    kind: "event",
    event: {
      v: 1,
      id,
      type: "custom",
      ts: parseTime(n.Timestamp) ?? now,
      service: rules.service ?? "aws",
      env: rules.env ?? "production",
      fingerprint: `sns:${await sha(`${n.TopicArn}\n${subject}`)}`,
      count: 1,
      title: `AWS: ${title}`,
      severity: levelFor(title, rules),
      error: { type: "SNS message", message: plain(n.Message, 2000) || "(empty message)" },
      tags: { source: "aws.sns", ...signalTags("aws_event", "aws"), topic: tagValue(topic) },
    },
  };
}

/** Any other EventBridge event: grouped by source and detail type; an ECS service ARN names the service. */
async function otherEventBridge(e: EventBridgeEvent, id: string, rules: AwsRules, now: number): Promise<Mapped> {
  const what = plain(e["detail-type"], 150) || "event";
  const ecsService = e.source === "aws.ecs" ? arnName(e.resources?.find((r) => r.includes(":service/"))) : undefined;
  const service = rules.service ?? (plain(ecsService ?? e.source.replace(/^aws\./, ""), 100) || "aws");
  return {
    kind: "event",
    event: {
      v: 1,
      id,
      type: "custom",
      ts: parseTime(e.time) ?? now,
      service,
      env: rules.env ?? "production",
      fingerprint: `eb:${await sha(`${e.source}\n${e["detail-type"]}${ecsService ? `\n${ecsService}` : ""}`)}`,
      count: 1,
      title: `AWS: ${what}`,
      severity: levelForAny([e["detail-type"], ...(ecsService ? [ecsService] : [])], rules),
      error: { type: "EventBridge event", message: plain(JSON.stringify(e.detail ?? {}), 2000) },
      tags: {
        source: tagValue(e.source),
        ...signalTags("aws_event", ecsService ? "ecs" : "aws"),
        ...(e.region ? { aws_region: tagValue(e.region) } : {}),
      },
    },
  };
}
