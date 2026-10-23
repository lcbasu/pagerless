import { IngestEvent, SignalKind } from "@pagerless/schema";
import { describe, expect, it } from "vitest";
import { alarmFingerprint, mapNotification, rulesFromQuery } from "./cloudwatch.js";
import { ecsServiceName, stoppedBadly } from "./ecs.js";
import {
  ACCOUNT,
  ebAlarmNoDimensions,
  ecsCpuAlarm,
  ecsTaskRunning,
  ecsTaskStopped,
  lambdaErrorsAlarm,
} from "./fixtures/aws.js";
import { SnsNotification } from "./sns.js";
import { CERT_URL, TOPIC_ARN } from "./testing.js";

const NOW = 1_760_000_000_000;

function note(message: unknown): SnsNotification {
  return SnsNotification.parse({
    Type: "Notification",
    MessageId: "0b9e1c6a-0000-4000-8000-000000000002",
    TopicArn: TOPIC_ARN,
    Message: JSON.stringify(message),
    Timestamp: "2026-10-22T08:15:03.000Z",
    SignatureVersion: "2",
    Signature: "x",
    SigningCertURL: CERT_URL,
  });
}

function rules(q = "") {
  const r = rulesFromQuery(new URLSearchParams(q));
  if (!r.success) throw r.error;
  return r.data;
}

/** Maps, checks the result is a valid wire event with the tag contract, and returns it. */
async function event(message: unknown, q = ""): Promise<IngestEvent> {
  const m = await mapNotification(note(message), rules(q), NOW);
  if (m.kind !== "event") throw new Error(`expected an event, got: ${m.reason}`);
  const parsed = IngestEvent.parse(m.event);
  expect(SignalKind.safeParse(parsed.tags?.kind).success).toBe(true);
  expect(["ecs", "lambda", "aws"]).toContain(parsed.tags?.service_platform);
  return parsed;
}

describe("ECS Task State Change", () => {
  it("names the ECS service and says which container exited with which code", async () => {
    const e = await event(ecsTaskStopped());
    expect(e).toMatchObject({
      type: "custom",
      service: "proofsource-api-api",
      title: "proofsource-api-api task stopped: api exited with code 2",
      severity: "tell",
      ts: Date.parse("2026-10-22T08:15:02Z"),
      error: { type: "ECS task stopped", message: "Essential container in task exited" },
    });
    expect(e.tags).toEqual({
      source: "aws.ecs",
      kind: "task_stopped",
      service_platform: "ecs",
      cluster: "proofsource",
      task: "0f1e2d3c4b5a49788796a5b4c3d2e1f0",
      task_definition: "proofsource-api-api:42",
      containers: "api",
      exit_codes: "api=2",
      exit_code: "2",
      stop_code: "EssentialContainerExited",
      stopped_reason: "Essential container in task exited",
      last_status: "STOPPED",
      desired_status: "STOPPED",
      aws_region: "us-east-1",
      aws_account: ACCOUNT,
    });
  });

  it("groups every stop of one service into one problem, and wake rules can name the service", async () => {
    const a = await event(ecsTaskStopped(), "wake=proofsource-api-*");
    const b = await event(ecsTaskStopped({ taskArn: "arn:aws:ecs:us-east-1:1:task/proofsource/other" }));
    expect(a.severity).toBe("wake");
    expect(a.fingerprint).toBe(b.fingerprint);
    const other = await event(ecsTaskStopped({ group: "service:proofsource-worker" }));
    expect(other.fingerprint).not.toBe(a.fingerprint);
    expect(other.service).toBe("proofsource-worker");
  });

  it("sends a running task as a quiet signal that never closes the stop problem", async () => {
    const stop = await event(ecsTaskStopped());
    const run = await event(ecsTaskRunning());
    expect(run).toMatchObject({
      type: "resolve",
      service: "proofsource-api-api",
      title: "proofsource-api-api task is running",
      tags: { kind: "task_running", service_platform: "ecs", last_status: "RUNNING", cluster: "proofsource" },
    });
    expect(run.severity).toBe(undefined);
    expect(run.fingerprint).not.toBe(stop.fingerprint);
  });

  it("does not treat a scale-in or deploy stop as a failure, but does a failed health check", async () => {
    const scaleIn = {
      stopCode: "ServiceSchedulerInitiated",
      stoppedReason: "Scaling activity initiated by (deployment ecs-svc/123)",
      containers: [{ name: "api", exitCode: 143, lastStatus: "STOPPED" }],
    };
    const quiet = await event(ecsTaskStopped(scaleIn));
    expect(quiet).toMatchObject({ type: "resolve", tags: { kind: "aws_event" } });
    expect(quiet.title).toBe(
      "proofsource-api-api task stopped on purpose: Scaling activity initiated by (deployment ecs-svc/123)",
    );
    const unhealthy = await event(
      ecsTaskStopped({ ...scaleIn, stoppedReason: "Task failed ELB health checks in (target-group arn:aws:x)" }),
    );
    expect(unhealthy).toMatchObject({ type: "custom", tags: { kind: "task_stopped" } });
  });

  it("names a container that stopped without an exit code, with its reason scrubbed", async () => {
    const e = await event(
      ecsTaskStopped({
        stopCode: "TaskFailedToStart",
        stoppedReason: "CannotPullContainerError: pull access denied token=abc123secret",
        containers: [{ name: "api", lastStatus: "STOPPED", reason: "CannotPullContainerError: pull access denied" }],
      }),
    );
    expect(e.title).toBe(
      "proofsource-api-api task failed to start: api stopped: CannotPullContainerError: pull access denied",
    );
    expect(e.tags?.stopped_reason).toBe("CannotPullContainerError: pull access denied token=[redacted]");
    expect(e.tags?.exit_code).toBe(undefined);
  });

  it("falls back to the task definition family; drops in-between states", async () => {
    expect(ecsServiceName({ taskDefinitionArn: "arn:aws:ecs:us-east-1:1:task-definition/proofsource-cron:7" })).toBe(
      "proofsource-cron",
    );
    expect(ecsServiceName({ group: "family:proofsource-cron" })).toBe("proofsource-cron");
    const m = await mapNotification(note(ecsTaskStopped({ lastStatus: "PENDING" })), rules(), NOW);
    expect(m.kind).toBe("ignored");
    expect(stoppedBadly({ lastStatus: "STOPPED", containers: [{ name: "a", exitCode: 0 }] })).toBe(false);
    expect(stoppedBadly({ lastStatus: "STOPPED", containers: [{ name: "a" }] })).toBe(true);
  });

  it("keeps the URL's service override", async () => {
    expect((await event(ecsTaskStopped(), "service=backend")).service).toBe("backend");
  });
});

describe("CloudWatch alarms name the real service", () => {
  it("ECS ServiceName dimension: service, full alarm name and every alarm detail in tags", async () => {
    const e = await event(ecsCpuAlarm());
    expect(e).toMatchObject({
      type: "custom",
      service: "proofsource-api-api",
      title: "AWS alarm: proofsource-api-vendor-balance-low-openai",
    });
    expect(e.tags).toEqual({
      source: "aws.cloudwatch",
      kind: "alarm",
      service_platform: "ecs",
      alarm: "proofsource-api-vendor-balance-low-openai",
      aws_region: "US East (N. Virginia)",
      aws_account: ACCOUNT,
      namespace: "AWS/ECS",
      metric: "CPUUtilization",
      statistic: "AVERAGE",
      period: "60",
      threshold: "80",
      comparison: "GreaterThanThreshold",
      old_state: "OK",
      new_state: "ALARM",
      reason: expect.stringContaining("was greater than the threshold (80.0)"),
      dim_ServiceName: "proofsource-api-api",
      dim_ClusterName: "proofsource",
    });
  });

  it("Lambda FunctionName dimension", async () => {
    const e = await event(lambdaErrorsAlarm());
    expect(e).toMatchObject({
      service: "proofsource-listicle-sweep",
      title: "AWS alarm: proofsource-api-listicle-sweep-paying-org-unfunded",
      tags: {
        kind: "alarm",
        service_platform: "lambda",
        alarm: "proofsource-api-listicle-sweep-paying-org-unfunded",
        dim_FunctionName: "proofsource-listicle-sweep",
        statistic: "SUM",
        threshold: "1",
      },
    });
  });

  it("no naming dimension: the service is the full alarm name; OK still sent as alarm_ok", async () => {
    const alarm = await event(ebAlarmNoDimensions("ALARM", "OK"));
    expect(alarm).toMatchObject({
      type: "custom",
      service: "proofsource-api-deploy-health",
      title: "AWS alarm: proofsource-api-deploy-health",
      tags: {
        kind: "alarm",
        service_platform: "aws",
        namespace: "Proofsource",
        metric: "DeployHealthy",
        statistic: "Minimum",
        period: "300",
        dim_Stage: "prod",
        old_state: "OK",
        new_state: "ALARM",
      },
    });
    const ok = await event(ebAlarmNoDimensions("OK", "ALARM"));
    expect(ok).toMatchObject({
      type: "resolve",
      service: "proofsource-api-deploy-health",
      fingerprint: alarm.fingerprint,
      title: "AWS alarm proofsource-api-deploy-health is back to OK",
      tags: { kind: "alarm_ok", old_state: "ALARM", new_state: "OK" },
    });
  });

  it("SNS OK transition resolves the same alarm", async () => {
    const ok = await event(ecsCpuAlarm({ NewStateValue: "OK", OldStateValue: "ALARM" }));
    expect(ok).toMatchObject({
      type: "resolve",
      service: "proofsource-api-api",
      fingerprint: await alarmFingerprint(
        `arn:aws:cloudwatch:us-east-1:${ACCOUNT}:alarm:proofsource-api-vendor-balance-low-openai`,
      ),
      tags: { kind: "alarm_ok", service_platform: "ecs" },
    });
  });

  it("an odd extra field never stops an alarm from being read", async () => {
    const odd = ecsCpuAlarm();
    const e = await event({ ...odd, Trigger: { ...(odd.Trigger as object), Threshold: "eighty", Period: null } });
    expect(e.service).toBe("proofsource-api-api");
    expect(e.tags?.threshold).toBe(undefined);
  });

  it("load balancer and target group dimensions give their plain names", async () => {
    const e = await event(
      ecsCpuAlarm({
        Trigger: {
          Namespace: "AWS/ApplicationELB",
          MetricName: "HTTPCode_Target_5XX_Count",
          Dimensions: [{ name: "LoadBalancer", value: "app/proofsource-api/50dc6c495c0c9188" }],
        },
      }),
    );
    expect(e.service).toBe("proofsource-api");
    expect(e.tags?.service_platform).toBe("aws");
  });
});
