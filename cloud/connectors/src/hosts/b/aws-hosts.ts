import { type Connector, type ConnectorContext, NotSupported, type Version } from "@pagerless/schema";
import { BadResource, type HostInfo, toEpochMs } from "../../http.js";
import { describeVersion, ok, pickUndoTarget, scaledCount, shortLabel } from "../a-common.js";
import { awsJson, awsTarget, parseArn } from "./aws.js";
import { notFound } from "./common.js";

/* ------------------------------------------------------------------ ECS ------------------------------------------------------------------ */

/**
 * Amazon ECS (docs.aws.amazon.com/AmazonECS/latest/APIReference). JSON 1.1, target prefix AmazonEC2ContainerServiceV20141113.
 * Resource: the service ARN, `arn:aws:ecs:<region>:<account>:service/<cluster>/<service>`.
 *   versions  DescribeServices → live task definition; ListTaskDefinitions(familyPrefix, DESC) + DescribeTaskDefinition
 *   undo      UpdateService { taskDefinition: <older revision>, forceNewDeployment }
 *   restart   UpdateService { forceNewDeployment: true }
 *   scale     UpdateService { desiredCount }
 */
const ecsHost: HostInfo = { hostId: "aws-ecs", hostName: "AWS ECS" };
const ECS_EXPECTED = "arn:aws:ecs:<region>:<account>:service/<cluster>/<service>";
const ECS = "AmazonEC2ContainerServiceV20141113";

export function parseEcsResource(resource: string): { region: string; cluster: string; service: string } {
  const arn = parseArn(ecsHost.hostName, resource, "ecs", ECS_EXPECTED);
  const [kind, cluster, service, ...rest] = arn.resource.split("/");
  if (kind !== "service" || !cluster || !service || rest.length) {
    throw new BadResource(ecsHost.hostName, resource, ECS_EXPECTED);
  }
  return { region: arn.region, cluster, service };
}

type EcsService = { taskDefinition?: string; desiredCount?: number; serviceName?: string };
type DescribeServicesOut = { services?: EcsService[]; failures?: Array<{ reason?: string }> };

async function describeEcsService(ctx: ConnectorContext, resource: string) {
  const r = parseEcsResource(resource);
  const out = await awsTarget<DescribeServicesOut>(ctx, ecsHost, r.region, "ecs", `${ECS}.DescribeServices`, {
    cluster: r.cluster,
    services: [r.service],
  });
  const svc = out?.services?.[0];
  if (!svc?.taskDefinition) throw notFound(ecsHost, `the service "${r.service}" in cluster "${r.cluster}"`);
  return { r, svc, taskDefinition: svc.taskDefinition };
}

/** `arn:aws:ecs:...:task-definition/web:42` → { family: "web", revision: 42 } */
export function taskDefParts(arn: string): { family: string; revision: number } {
  const tail = arn.split("task-definition/")[1] ?? arn;
  const i = tail.lastIndexOf(":");
  return i < 0 ? { family: tail, revision: 0 } : { family: tail.slice(0, i), revision: Number(tail.slice(i + 1)) || 0 };
}

async function ecsVersions(ctx: ConnectorContext, resource: string): Promise<Version[]> {
  const { r, taskDefinition } = await describeEcsService(ctx, resource);
  const { family } = taskDefParts(taskDefinition);
  const list = await awsTarget<{ taskDefinitionArns?: string[] }>(
    ctx,
    ecsHost,
    r.region,
    "ecs",
    `${ECS}.ListTaskDefinitions`,
    { familyPrefix: family, sort: "DESC", status: "ACTIVE", maxResults: 10 },
  );
  const arns = list?.taskDefinitionArns ?? [];
  if (!arns.includes(taskDefinition)) arns.unshift(taskDefinition);
  const described = await Promise.all(
    arns.map((arn) =>
      awsTarget<{ taskDefinition?: { registeredAt?: number } }>(
        ctx,
        ecsHost,
        r.region,
        "ecs",
        `${ECS}.DescribeTaskDefinition`,
        { taskDefinition: arn },
      ),
    ),
  );
  return arns
    .map((arn, i) => ({
      id: arn,
      createdAt: toEpochMs(described[i]?.taskDefinition?.registeredAt),
      label: `Version ${taskDefParts(arn).revision} of ${family}`,
      live: arn === taskDefinition,
    }))
    .sort((a, b) => taskDefParts(b.id).revision - taskDefParts(a.id).revision);
}

function updateEcs(ctx: ConnectorContext, resource: string, patch: Record<string, unknown>) {
  const r = parseEcsResource(resource);
  return awsTarget(ctx, ecsHost, r.region, "ecs", `${ECS}.UpdateService`, {
    cluster: r.cluster,
    service: r.service,
    ...patch,
  });
}

export const awsEcs: Connector = {
  hostId: ecsHost.hostId,
  capabilities: { undo: true, restart: true, scale: true, events: true },
  listVersions: ecsVersions,
  async undo(ctx, resource, toVersionId) {
    const target = pickUndoTarget(ecsHost.hostName, toVersionId ? [] : await ecsVersions(ctx, resource), toVersionId);
    await updateEcs(ctx, resource, { taskDefinition: target.id, forceNewDeployment: true });
    return ok(`AWS ECS is going back to ${describeVersion(target)}.`);
  },
  async restart(ctx, resource) {
    await updateEcs(ctx, resource, { forceNewDeployment: true });
    return ok("AWS ECS is replacing every task with a fresh one.");
  },
  async scale(ctx, resource, factor) {
    const { svc } = await describeEcsService(ctx, resource);
    const desiredCount = scaledCount(svc.desiredCount ?? 0, factor);
    await updateEcs(ctx, resource, { desiredCount });
    return ok(`AWS ECS now runs ${desiredCount} task${desiredCount === 1 ? "" : "s"}.`);
  },
};

/* ----------------------------------------------------------------- Lambda ---------------------------------------------------------------- */

/**
 * AWS Lambda (docs.aws.amazon.com/lambda/latest/api). REST JSON, signing name "lambda".
 * Resource: `arn:aws:lambda:<region>:<account>:function:<name>:<alias>` (the alias your traffic uses).
 *   versions  GET /2015-03-31/functions/{name}/versions + GET .../aliases/{alias} (live)
 *   undo      PUT /2015-03-31/functions/{name}/aliases/{alias} { FunctionVersion, RoutingConfig: none }
 *   restart   not offered: Lambda has no restart
 *   scale     GET/PUT reserved concurrency (2019-09-30 / 2017-10-31 .../concurrency)
 */
const lambdaHost: HostInfo = { hostId: "aws-lambda", hostName: "AWS Lambda" };
const LAMBDA_EXPECTED = "arn:aws:lambda:<region>:<account>:function:<name>:<alias>";

export function parseLambdaResource(resource: string): { region: string; name: string; alias: string } {
  const arn = parseArn(lambdaHost.hostName, resource, "lambda", LAMBDA_EXPECTED);
  const [kind, name, alias, ...rest] = arn.resource.split(":");
  if (kind !== "function" || !name || !alias || rest.length || /^\d+$|^\$LATEST$/.test(alias)) {
    throw new BadResource(lambdaHost.hostName, resource, LAMBDA_EXPECTED);
  }
  return { region: arn.region, name, alias };
}

type LambdaVersion = { Version?: string; LastModified?: string; Description?: string };

/** Lambda dates look like 2026-10-22T03:08:00.000+0000; make the offset ISO so Date.parse reads it. */
export function lambdaDate(s: string | undefined): number {
  return toEpochMs(typeof s === "string" ? s.replace(/([+-]\d{2})(\d{2})$/, "$1:$2") : s);
}

async function lambdaVersions(ctx: ConnectorContext, resource: string): Promise<Version[]> {
  const r = parseLambdaResource(resource);
  const fn = `/2015-03-31/functions/${encodeURIComponent(r.name)}`;
  const alias = await awsJson<{ FunctionVersion?: string }>(ctx, lambdaHost, {
    region: r.region,
    service: "lambda",
    method: "GET",
    path: `${fn}/aliases/${encodeURIComponent(r.alias)}`,
  });
  // Versions come oldest first; walk a few pages and keep the newest.
  const all: LambdaVersion[] = [];
  let marker: string | undefined;
  for (let page = 0; page < 10; page++) {
    const out = await awsJson<{ Versions?: LambdaVersion[]; NextMarker?: string }>(ctx, lambdaHost, {
      region: r.region,
      service: "lambda",
      method: "GET",
      path: `${fn}/versions`,
      query: { MaxItems: 50, Marker: marker },
    });
    all.push(...(out?.Versions ?? []));
    marker = out?.NextMarker ?? undefined;
    if (!marker) break;
  }
  return all
    .filter((v): v is LambdaVersion & { Version: string } => !!v.Version && v.Version !== "$LATEST")
    .map((v) => ({
      id: v.Version,
      createdAt: lambdaDate(v.LastModified),
      label: shortLabel(v.Description, `Version ${v.Version}`),
      live: v.Version === alias?.FunctionVersion,
    }))
    .sort((a, b) => Number(b.id) - Number(a.id))
    .slice(0, 20);
}

export const awsLambda: Connector = {
  hostId: lambdaHost.hostId,
  capabilities: { undo: true, restart: false, scale: true, events: true },
  listVersions: lambdaVersions,
  async undo(ctx, resource, toVersionId) {
    const r = parseLambdaResource(resource);
    const target = pickUndoTarget(
      lambdaHost.hostName,
      toVersionId ? [] : await lambdaVersions(ctx, resource),
      toVersionId,
    );
    await awsJson(ctx, lambdaHost, {
      region: r.region,
      service: "lambda",
      method: "PUT",
      path: `/2015-03-31/functions/${encodeURIComponent(r.name)}/aliases/${encodeURIComponent(r.alias)}`,
      // Clearing RoutingConfig stops any weighted split still sending traffic to the bad version.
      body: { FunctionVersion: target.id, RoutingConfig: { AdditionalVersionWeights: {} } },
    });
    return ok(`AWS Lambda now sends all "${r.alias}" traffic to ${describeVersion(target)}.`);
  },
  async restart() {
    throw new NotSupported(lambdaHost.hostId, "restart");
  },
  async scale(ctx, resource, factor) {
    const r = parseLambdaResource(resource);
    const fn = encodeURIComponent(r.name);
    const cur = await awsJson<{ ReservedConcurrentExecutions?: number }>(ctx, lambdaHost, {
      region: r.region,
      service: "lambda",
      method: "GET",
      path: `/2019-09-30/functions/${fn}/concurrency`,
    });
    const reserved = cur?.ReservedConcurrentExecutions;
    if (typeof reserved !== "number") {
      return {
        ok: false,
        detail: "This Lambda function has no concurrency cap, so it already scales on its own. Nothing to raise.",
      };
    }
    const next = scaledCount(reserved, factor);
    await awsJson(ctx, lambdaHost, {
      region: r.region,
      service: "lambda",
      method: "PUT",
      path: `/2017-10-31/functions/${fn}/concurrency`,
      body: { ReservedConcurrentExecutions: next },
    });
    return ok(`AWS Lambda can now run ${next} copies of this function at once (was ${reserved}).`);
  },
};

/* ----------------------------------------------------------------- Amplify --------------------------------------------------------------- */

/**
 * AWS Amplify Hosting (docs.aws.amazon.com/amplify/latest/APIReference). REST JSON, signing name "amplify".
 * Resource: `arn:aws:amplify:<region>:<account>:apps/<appId>/branches/<branch>` (branch may contain `/`).
 *   versions  GET  /apps/{appId}/branches/{branch}/jobs?maxResults=20 (successful jobs; newest is live)
 *   undo      POST /apps/{appId}/branches/{branch}/jobs { jobType: "RETRY", jobId } (re-run a good job)
 *   restart, scale: not offered by Amplify Hosting.
 */
const amplifyHost: HostInfo = { hostId: "aws-amplify", hostName: "AWS Amplify" };
const AMPLIFY_EXPECTED = "arn:aws:amplify:<region>:<account>:apps/<appId>/branches/<branch>";

export function parseAmplifyResource(resource: string): { region: string; appId: string; branch: string } {
  const arn = parseArn(amplifyHost.hostName, resource, "amplify", AMPLIFY_EXPECTED);
  const m = /^apps\/([^/]+)\/branches\/(.+)$/.exec(arn.resource);
  if (!m?.[1] || !m[2]) throw new BadResource(amplifyHost.hostName, resource, AMPLIFY_EXPECTED);
  return { region: arn.region, appId: m[1], branch: m[2] };
}

type JobSummary = { jobId?: string; commitId?: string; commitMessage?: string; status?: string; startTime?: number };

function amplifyJobsPath(r: { appId: string; branch: string }): string {
  return `/apps/${encodeURIComponent(r.appId)}/branches/${encodeURIComponent(r.branch)}/jobs`;
}

async function amplifyVersions(ctx: ConnectorContext, resource: string): Promise<Version[]> {
  const r = parseAmplifyResource(resource);
  const out = await awsJson<{ jobSummaries?: JobSummary[] }>(ctx, amplifyHost, {
    region: r.region,
    service: "amplify",
    method: "GET",
    path: amplifyJobsPath(r),
    query: { maxResults: 20 },
  });
  const good = (out?.jobSummaries ?? [])
    .filter((j): j is JobSummary & { jobId: string } => !!j.jobId && j.status === "SUCCEED")
    .sort((a, b) => Number(b.jobId) - Number(a.jobId));
  return good.map((j, i) => ({
    id: j.jobId,
    createdAt: toEpochMs(j.startTime),
    label: shortLabel(j.commitMessage, `Build ${j.jobId}${j.commitId ? ` (${j.commitId.slice(0, 7)})` : ""}`),
    live: i === 0,
  }));
}

export const awsAmplify: Connector = {
  hostId: amplifyHost.hostId,
  capabilities: { undo: true, restart: false, scale: false, events: true },
  listVersions: amplifyVersions,
  async undo(ctx, resource, toVersionId) {
    const r = parseAmplifyResource(resource);
    const target = pickUndoTarget(
      amplifyHost.hostName,
      toVersionId ? [] : await amplifyVersions(ctx, resource),
      toVersionId,
    );
    await awsJson(ctx, amplifyHost, {
      region: r.region,
      service: "amplify",
      method: "POST",
      path: amplifyJobsPath(r),
      body: { jobType: "RETRY", jobId: target.id, jobReason: "Pagerless undo" },
    });
    return ok(`AWS Amplify is rebuilding and publishing ${describeVersion(target)} again.`);
  },
  async restart() {
    throw new NotSupported(amplifyHost.hostId, "restart");
  },
  async scale() {
    throw new NotSupported(amplifyHost.hostId, "scale");
  },
};
