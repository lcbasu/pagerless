import type { Level } from "@pagerless/schema";
import { z } from "zod";
import { arnName, type Mapped, parseTime, plain, sha, signalTags, tagValue } from "./awstext.js";
import type { AwsRules } from "./cloudwatch.js";
import { scrub } from "./scrub.js";

/**
 * EventBridge "ECS Task State Change" → one signal for the ECS service the task belongs to.
 *
 * - A task that stopped because it failed (an essential container exited, a container exited non-zero
 *   or without a code, it failed to start, it failed health checks) is a problem: `custom`, kind
 *   `task_stopped`, one fingerprint per service and cluster.
 * - A task that is RUNNING, or was stopped on purpose (scale-in, deploy, someone stopped it), is not a
 *   problem: it is sent as `resolve` under its own fingerprint, so core logs it but never closes the
 *   stop problem with it (a crash loop starts a new task every minute; that must stay loud).
 * - Other in-between states (PENDING, PROVISIONING, …) are dropped.
 */

const Container = z
  .object({
    name: z.string().max(255),
    exitCode: z.number().int().nullable(),
    lastStatus: z.string().max(40),
    reason: z.string().max(10_000),
  })
  .partial();

export const EcsTaskDetail = z.object({
  clusterArn: z.string().max(1024).optional(),
  taskArn: z.string().max(1024).optional(),
  taskDefinitionArn: z.string().max(1024).optional(),
  group: z.string().max(512).optional(),
  lastStatus: z.string().max(40),
  desiredStatus: z.string().max(40).optional(),
  stopCode: z.string().max(100).optional(),
  stoppedReason: z.string().max(10_000).optional(),
  containers: z.array(Container).max(50).optional(),
});
export type EcsTaskDetail = z.infer<typeof EcsTaskDetail>;

type Event = {
  "detail-type": string;
  source: string;
  account?: string;
  region?: string;
  time?: string;
};

/** "service:proofsource-api-api" → "proofsource-api-api"; else the task definition family. */
export function ecsServiceName(d: Pick<EcsTaskDetail, "group" | "taskDefinitionArn">): string | undefined {
  const g = d.group?.match(/^(?:service|family):(.+)$/)?.[1];
  if (g) return plain(g, 100) || undefined;
  // "arn:aws:ecs:…:task-definition/proofsource-api-api:42" → "proofsource-api-api"
  const family = d.taskDefinitionArn?.split("/").pop()?.replace(/:\d+$/, "");
  return plain(family ?? "", 100) || undefined;
}

/** Stopped by ECS or a person on purpose, not because something failed. */
const ON_PURPOSE = new Set(["ServiceSchedulerInitiated", "UserInitiated", "TerminationNotice"]);

type Container = z.infer<typeof Container>;
const failed = (c: Container) => c.exitCode === undefined || c.exitCode === null || c.exitCode !== 0;

/** Did this STOPPED task fail? */
export function stoppedBadly(d: EcsTaskDetail): boolean {
  if (d.stopCode === "EssentialContainerExited" || d.stopCode === "TaskFailedToStart") return true;
  // ECS stops tasks that fail health checks with ServiceSchedulerInitiated: still a failure.
  if (/health ?check/i.test(d.stoppedReason ?? "")) return true;
  if (d.stopCode && ON_PURPOSE.has(d.stopCode)) return false;
  const cs = d.containers ?? [];
  return cs.length === 0 || cs.some(failed);
}

function containerWords(c: Container): string {
  const name = plain(c.name ?? "", 60) || "a container";
  if (typeof c.exitCode === "number") return `${name} exited with code ${c.exitCode}`;
  const why = plain(scrub(c.reason ?? ""), 80);
  return why ? `${name} stopped: ${why}` : `${name} stopped without an exit code`;
}

function stopWords(d: EcsTaskDetail): string {
  const bad = (d.containers ?? []).filter(failed);
  if (bad.length > 0) return bad.map(containerWords).join(", ");
  return plain(scrub(d.stoppedReason ?? ""), 120) || "no reason given";
}

function tagsOf(d: EcsTaskDetail, e: Event, kind: "task_stopped" | "task_running" | "aws_event") {
  const tags: Record<string, string> = { source: "aws.ecs", ...signalTags(kind, "ecs") };
  const put = (k: string, v: string | undefined) => {
    const t = v === undefined ? "" : tagValue(v);
    if (t) tags[k] = t;
  };
  put("cluster", arnName(d.clusterArn));
  put("task", arnName(d.taskArn));
  put("task_definition", d.taskDefinitionArn?.split("/").pop());
  const cs = d.containers ?? [];
  put(
    "containers",
    cs
      .map((c) => c.name ?? "")
      .filter((n) => n !== "")
      .join(","),
  );
  const codes = cs.filter((c) => c.name && typeof c.exitCode === "number");
  put("exit_codes", codes.map((c) => `${c.name}=${c.exitCode}`).join(","));
  const firstBad = cs.find((c) => typeof c.exitCode === "number" && c.exitCode !== 0) ?? codes[0];
  if (firstBad && typeof firstBad.exitCode === "number") put("exit_code", String(firstBad.exitCode));
  put("stop_code", d.stopCode);
  put("stopped_reason", d.stoppedReason === undefined ? undefined : scrub(d.stoppedReason));
  put("last_status", d.lastStatus);
  put("desired_status", d.desiredStatus);
  put("aws_region", e.region);
  put("aws_account", e.account);
  return tags;
}

/** Maps one ECS Task State Change (already parsed as an EventBridge event). */
export async function mapEcsTask(
  e: Event,
  d: EcsTaskDetail,
  ctx: { id: string; rules: AwsRules; now: number; levelOf: (names: string[]) => Level },
): Promise<Mapped> {
  const status = d.lastStatus.toUpperCase();
  if (status !== "STOPPED" && status !== "RUNNING") {
    return { kind: "ignored", reason: `ECS task is ${plain(d.lastStatus, 40)}; only stopped and running are sent.` };
  }
  const name = ecsServiceName(d) ?? "ecs";
  const service = ctx.rules.service ?? name;
  const cluster = arnName(d.clusterArn) ?? "";
  const base = {
    v: 1 as const,
    id: ctx.id,
    ts: parseTime(e.time) ?? ctx.now,
    service,
    env: ctx.rules.env ?? "production",
    count: 1,
  };

  if (status === "STOPPED" && stoppedBadly(d)) {
    const verb = d.stopCode === "TaskFailedToStart" ? "task failed to start" : "task stopped";
    const reason = [d.stoppedReason, ...(d.containers ?? []).map((c) => c.reason)]
      .filter((r): r is string => !!r)
      .map((r) => scrub(r))
      .join(" · ");
    return {
      kind: "event",
      event: {
        ...base,
        type: "custom",
        fingerprint: `ecs:${await sha(`${cluster}\n${name}`)}`,
        title: plain(`${name} ${verb}: ${stopWords(d)}`, 200),
        severity: ctx.levelOf([name, e["detail-type"]]),
        error: { type: "ECS task stopped", message: plain(reason, 2000) || "The task stopped." },
        tags: tagsOf(d, e, "task_stopped"),
      },
    };
  }

  const running = status === "RUNNING";
  const why = plain(scrub(d.stoppedReason ?? ""), 120);
  return {
    kind: "event",
    event: {
      ...base,
      type: "resolve",
      // Not the stop problem's fingerprint: a task starting never closes a crash.
      fingerprint: `ecs-ok:${await sha(`${cluster}\n${name}`)}`,
      title: plain(
        running ? `${name} task is running` : `${name} task stopped on purpose${why ? `: ${why}` : ""}`,
        200,
      ),
      tags: tagsOf(d, e, running ? "task_running" : "aws_event"),
    },
  };
}
