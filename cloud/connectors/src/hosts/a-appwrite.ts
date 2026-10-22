import type { Connector, ConnectorContext, Version } from "@pagerless/schema";
import { BadResource, type HostInfo, type RequestOptions, requestJson, toEpochMs } from "../http.js";
import { type ConnectInfo, describeVersion, ok, pickUndoTarget, shortLabel } from "./a-common.js";

/**
 * Appwrite Cloud (appwrite/specs open-api3-latest). Resource: "<region>/<projectId>/<functions|sites>/<id>",
 * e.g. "fra/shop-prod/functions/checkout". Auth: X-Appwrite-Project + X-Appwrite-Key (API key with
 * functions.* / sites.* scopes) as the connection token.
 *   deployments GET   /v1/{kind}/{id}/deployments           { total, deployments }
 *   live        GET   /v1/{kind}/{id}                       deploymentId
 *   undo        PATCH /v1/{kind}/{id}/deployment            { deploymentId }
 *   restart     POST  /v1/{kind}/{id}/deployments/duplicate { deploymentId: live }
 *   scale       PUT   /v1/{kind}/{id}  full update body with runtimeSpecification (or legacy `specification`) one
 *               step up the size ladder. PUT replaces, so every known updatable field is sent back unchanged.
 */
const host: HostInfo = { hostId: "appwrite", hostName: "Appwrite" };

type Kind = "functions" | "sites";
type Target = { base: string; project: string; kind: Kind; id: string };
type Deployment = {
  $id: string;
  $createdAt?: string;
  status?: string;
  providerCommitMessage?: string;
  providerCommitHash?: string;
};
type Resource = { deploymentId?: string; [k: string]: unknown };

/** Compute sizes, smallest first. */
export const APPWRITE_SPECS = [
  "s-0.5vcpu-512mb",
  "s-1vcpu-512mb",
  "s-1vcpu-1gb",
  "s-2vcpu-2gb",
  "s-2vcpu-4gb",
  "s-4vcpu-4gb",
  "s-4vcpu-8gb",
  "s-8vcpu-4gb",
  "s-8vcpu-8gb",
] as const;

/** Fields the update (PUT) endpoints accept; anything else from GET (ids, timestamps, deployment info) is dropped. */
const UPDATABLE: Record<Kind, readonly string[]> = {
  functions: [
    "name",
    "runtime",
    "execute",
    "events",
    "schedule",
    "timeout",
    "enabled",
    "logging",
    "entrypoint",
    "commands",
    "scopes",
    "installationId",
    "providerRepositoryId",
    "providerBranch",
    "providerSilentMode",
    "providerRootDirectory",
    "specification",
    "buildSpecification",
    "runtimeSpecification",
  ],
  sites: [
    "name",
    "framework",
    "enabled",
    "logging",
    "timeout",
    "installCommand",
    "buildCommand",
    "outputDirectory",
    "buildRuntime",
    "adapter",
    "fallbackFile",
    "installationId",
    "providerRepositoryId",
    "providerBranch",
    "providerSilentMode",
    "providerRootDirectory",
    "specification",
    "buildSpecification",
    "runtimeSpecification",
  ],
};

export function parseAppwriteResource(resource: string): Target {
  const [region, project, kind, id, ...rest] = resource.split("/");
  if (
    region &&
    /^[a-z0-9-]+$/.test(region) &&
    project &&
    (kind === "functions" || kind === "sites") &&
    id &&
    !rest.length
  ) {
    return { base: `https://${region}.cloud.appwrite.io/v1`, project, kind, id };
  }
  throw new BadResource(host.hostName, resource, "<region>/<projectId>/<functions|sites>/<id>");
}

const call = <T>(ctx: ConnectorContext, t: Target, path: string, opts: RequestOptions = {}) =>
  requestJson<T>(ctx, host, `${t.base}/${t.kind}/${encodeURIComponent(t.id)}${path}`, {
    ...opts,
    noBearer: true,
    headers: { "x-appwrite-project": t.project, "x-appwrite-key": ctx.accessToken, ...opts.headers },
  });

export function parseAppwriteDeployments(list: Deployment[], liveId: string | undefined): Version[] {
  return list
    .filter((d) => d.$id === liveId || d.status === "ready")
    .map((d) => ({
      id: d.$id,
      createdAt: toEpochMs(d.$createdAt),
      label: shortLabel(
        d.providerCommitMessage,
        d.providerCommitHash ? `Commit ${d.providerCommitHash.slice(0, 7)}` : `Deployment ${d.$id.slice(0, 8)}`,
      ),
      live: d.$id === liveId,
    }))
    .sort((a, b) => b.createdAt - a.createdAt);
}

export function nextSpec(current: string, factor: number): string | null {
  if (!Number.isFinite(factor) || factor <= 0) throw new RangeError(`scale factor must be > 0, got ${factor}`);
  const i = (APPWRITE_SPECS as readonly string[]).indexOf(current);
  if (i < 0 || factor === 1) return null;
  return APPWRITE_SPECS[factor > 1 ? i + 1 : i - 1] ?? null;
}

async function listVersions(ctx: ConnectorContext, resource: string): Promise<Version[]> {
  const t = parseAppwriteResource(resource);
  const [list, info] = await Promise.all([
    call<{ deployments?: Deployment[] }>(ctx, t, "/deployments"),
    call<Resource>(ctx, t, ""),
  ]);
  return parseAppwriteDeployments(list?.deployments ?? [], info?.deploymentId);
}

export const appwrite: Connector = {
  hostId: host.hostId,
  capabilities: { undo: true, restart: true, scale: true, events: true },
  listVersions,
  async undo(ctx, resource, toVersionId) {
    const t = parseAppwriteResource(resource);
    const target = pickUndoTarget(host.hostName, toVersionId ? [] : await listVersions(ctx, resource), toVersionId);
    await call(ctx, t, "/deployment", { method: "PATCH", body: { deploymentId: target.id } });
    return ok(`Appwrite now runs ${describeVersion(target)}.`);
  },
  async restart(ctx, resource) {
    const t = parseAppwriteResource(resource);
    const info = await call<Resource>(ctx, t, "");
    if (!info?.deploymentId) throw new Error("Appwrite: nothing is deployed yet, so there is nothing to restart.");
    await call(ctx, t, "/deployments/duplicate", { method: "POST", body: { deploymentId: info.deploymentId } });
    return ok("Started a fresh copy of the current Appwrite deployment.");
  },
  async scale(ctx, resource, factor) {
    const t = parseAppwriteResource(resource);
    const info = (await call<Resource>(ctx, t, "")) ?? {};
    const field = typeof info.runtimeSpecification === "string" ? "runtimeSpecification" : "specification";
    const current = typeof info[field] === "string" ? (info[field] as string) : "";
    const next = nextSpec(current, factor);
    if (!next) throw new Error(`Appwrite: no ${factor > 1 ? "larger" : "smaller"} size after "${current}".`);
    const body: Record<string, unknown> = {};
    for (const k of UPDATABLE[t.kind]) if (info[k] !== undefined && info[k] !== null) body[k] = info[k];
    body[field] = next;
    await call(ctx, t, "", { method: "PUT", body });
    return ok(`Appwrite size changed from ${current} to ${next}.`);
  },
};

export const appwriteConnect: ConnectInfo = {
  kind: "token",
  tokenLabel: "Appwrite API key with functions.read, functions.write, sites.read and sites.write",
  helpUrl: "https://appwrite.io/docs/advanced/security/api-keys",
  resource: "<region>/<projectId>/<functions|sites>/<id>",
  notes:
    "Appwrite console OAuth (cloud.appwrite.io/v1/oauth2/console, scopes project:functions.* / project:sites.*) exists, but whether /functions and /sites accept its Bearer token is unverified; API key until confirmed.",
};
