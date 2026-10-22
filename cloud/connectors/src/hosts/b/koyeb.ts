import type { Connector, ConnectorContext, Version } from "@pagerless/schema";
import { type HostInfo, toEpochMs } from "../../http.js";
import { describeVersion, ok, pickUndoTarget, scaledCount, shortLabel } from "../a-common.js";
import { client, notFound, plural, seg } from "./common.js";

/**
 * Koyeb API v1 (OpenAPI in github.com/koyeb/koyeb-api-client-go, api/v1/koyeb/api/openapi.yaml). Bearer token.
 * Resource: the service id.
 *   versions  GET  /v1/deployments?service_id={id}&limit=20 + GET /v1/services/{id} (active_deployment_id = live)
 *   undo      git service:    POST /v1/services/{id}/redeploy { sha, deployment_group }   (redeploy the old commit)
 *             docker service: PUT  /v1/services/{id} { definition: <old deployment's definition> }
 *   restart   POST /v1/services/{id}/redeploy { skip_build: true }
 *   scale     PUT  /v1/services/{id} { definition: { ...current, scalings: min/max × factor }, skip_build: true }
 */
const host: HostInfo = { hostId: "koyeb", hostName: "Koyeb" };
const call = client(host, () => "https://app.koyeb.com/v1");

type Scaling = { min?: number; max?: number; [k: string]: unknown };
type Definition = {
  git?: { sha?: string; [k: string]: unknown };
  docker?: unknown;
  scalings?: Scaling[];
  [k: string]: unknown;
};
type Deployment = {
  id: string;
  created_at?: string;
  status?: string;
  deployment_group?: string;
  definition?: Definition;
  metadata?: { trigger?: { git?: { sha?: string; message?: string } }; git?: { git_env?: { sha?: string } } };
};
type Service = { id: string; active_deployment_id?: string; latest_deployment_id?: string };

/** Deployments that ran healthy: the live one, or ones later replaced (stopped/stashed) or put to sleep. */
const RAN_OK = new Set(["HEALTHY", "STOPPED", "STASHED", "SLEEPING"]);

/** The commit a deployment ran, when it was built from git. */
export function deploymentSha(d: Deployment): string | undefined {
  return d.metadata?.trigger?.git?.sha || d.metadata?.git?.git_env?.sha || d.definition?.git?.sha || undefined;
}

export function parseKoyebDeployments(list: Deployment[], activeId: string | undefined): Version[] {
  return list
    .filter((d) => d.id === activeId || (d.status !== undefined && RAN_OK.has(d.status)))
    .map((d) => {
      const sha = deploymentSha(d);
      return {
        id: d.id,
        createdAt: toEpochMs(d.created_at),
        label: shortLabel(
          d.metadata?.trigger?.git?.message,
          sha ? `Commit ${sha.slice(0, 7)}` : `Deployment ${d.id.slice(0, 8)}`,
        ),
        live: d.id === activeId,
      };
    })
    .sort((a, b) => b.createdAt - a.createdAt);
}

async function getService(ctx: ConnectorContext, id: string): Promise<Service> {
  const res = await call<{ service?: Service }>(ctx, `/services/${seg(id)}`);
  if (!res?.service) throw notFound(host, `the service "${id}"`);
  return res.service;
}

async function getDeployment(ctx: ConnectorContext, id: string): Promise<Deployment> {
  const res = await call<{ deployment?: Deployment }>(ctx, `/deployments/${seg(id)}`);
  if (!res?.deployment) throw notFound(host, `the deployment "${id}"`);
  return res.deployment;
}

async function listVersions(ctx: ConnectorContext, resource: string): Promise<Version[]> {
  const [svc, res] = await Promise.all([
    getService(ctx, resource),
    call<{ deployments?: Deployment[] }>(ctx, "/deployments", { query: { service_id: resource, limit: 20 } }),
  ]);
  return parseKoyebDeployments(res?.deployments ?? [], svc.active_deployment_id);
}

export const koyeb: Connector = {
  hostId: host.hostId,
  capabilities: { undo: true, restart: true, scale: true, events: false },
  listVersions,
  async undo(ctx, resource, toVersionId) {
    const target = pickUndoTarget(host.hostName, toVersionId ? [] : await listVersions(ctx, resource), toVersionId);
    const dep = await getDeployment(ctx, target.id);
    const sha = deploymentSha(dep);
    if (dep.definition?.git && sha) {
      await call(ctx, `/services/${seg(resource)}/redeploy`, {
        method: "POST",
        body: { sha, ...(dep.deployment_group ? { deployment_group: dep.deployment_group } : {}) },
      });
      return ok(`Koyeb is redeploying commit ${sha.slice(0, 7)}.`);
    }
    if (!dep.definition) throw notFound(host, `the settings of ${describeVersion(target)}`);
    await call(ctx, `/services/${seg(resource)}`, { method: "PUT", body: { definition: dep.definition } });
    return ok(`Koyeb is going back to ${describeVersion(target)}.`);
  },
  async restart(ctx, resource) {
    await call(ctx, `/services/${seg(resource)}/redeploy`, { method: "POST", body: { skip_build: true } });
    return ok("Koyeb is restarting the service with the same build.");
  },
  async scale(ctx, resource, factor) {
    const svc = await getService(ctx, resource);
    const depId = svc.active_deployment_id || svc.latest_deployment_id;
    if (!depId) throw notFound(host, "a running deployment to scale");
    const def = (await getDeployment(ctx, depId)).definition;
    const scalings = def?.scalings ?? [];
    if (!def || !scalings.length) throw notFound(host, "scaling settings for this service");
    const next = scalings.map((s) => {
      const min = scaledCount(s.min ?? 1, factor);
      return { ...s, min, max: Math.max(min, scaledCount(s.max ?? s.min ?? 1, factor)) };
    });
    await call(ctx, `/services/${seg(resource)}`, {
      method: "PUT",
      body: { definition: { ...def, scalings: next }, skip_build: true },
    });
    const first = next[0];
    return ok(
      first && first.min === first.max
        ? `Koyeb now runs ${plural(first.min, "instance")}.`
        : `Koyeb now runs between ${first?.min} and ${plural(first?.max ?? 0, "instance")}.`,
    );
  },
};
