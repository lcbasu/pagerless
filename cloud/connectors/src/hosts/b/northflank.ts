import type { Connector, ConnectorContext, Version } from "@pagerless/schema";
import { type HostInfo, toEpochMs } from "../../http.js";
import { describeVersion, ok, pickUndoTarget, scaledCount, shortLabel, splitResource } from "../a-common.js";
import { client, notFound, plural, seg } from "./common.js";

/**
 * Northflank API v1 (northflank.com/docs/v1/api). Bearer API token (RBAC).
 * Resource: `<projectId>/<serviceId>`.
 *   versions  GET   /v1/projects/{p}/services/{s}/deployments?per_page=20 → data.deployments (newest first, `active`)
 *   undo      POST  /v1/projects/{p}/services/{s}/rollout/rollback { deployment }
 *   restart   POST  /v1/projects/{p}/services/{s}/restart
 *   scale     GET   /v1/projects/{p}/services/{s} → data.{serviceType, deployment.instances}
 *             PATCH /v1/projects/{p}/services/{combined|deployment}/{s} { deployment: { instances } }
 *             (the old POST .../scale is deprecated in favour of the PATCH endpoints)
 */
const host: HostInfo = { hostId: "northflank", hostName: "Northflank" };
const call = client(host, () => "https://api.northflank.com/v1");

type Deployment = {
  id: string;
  name?: string | null;
  createdAt?: string;
  active?: boolean;
  image?: { tag?: string };
  commit?: { sha?: string; message?: string };
};

function parse(resource: string) {
  const r = splitResource(host.hostName, resource, ["projectId", "serviceId"] as const);
  return { ...r, base: `/projects/${seg(r.projectId)}/services` };
}

export function parseNorthflankDeployments(list: Deployment[]): Version[] {
  return list
    .map((d) => ({
      id: d.id,
      createdAt: toEpochMs(d.createdAt),
      label: shortLabel(
        d.commit?.message ?? d.name,
        d.commit?.sha ? `Commit ${d.commit.sha.slice(0, 7)}` : d.image?.tag ? `Image ${d.image.tag}` : d.id,
      ),
      live: d.active === true,
    }))
    .sort((a, b) => b.createdAt - a.createdAt);
}

async function listVersions(ctx: ConnectorContext, resource: string): Promise<Version[]> {
  const r = parse(resource);
  const res = await call<{ data?: { deployments?: Deployment[] } }>(ctx, `${r.base}/${seg(r.serviceId)}/deployments`, {
    query: { per_page: 20 },
  });
  return parseNorthflankDeployments(res?.data?.deployments ?? []);
}

export const northflank: Connector = {
  hostId: host.hostId,
  capabilities: { undo: true, restart: true, scale: true, events: true },
  listVersions,
  async undo(ctx, resource, toVersionId) {
    const r = parse(resource);
    const target = pickUndoTarget(host.hostName, toVersionId ? [] : await listVersions(ctx, resource), toVersionId);
    await call(ctx, `${r.base}/${seg(r.serviceId)}/rollout/rollback`, {
      method: "POST",
      body: { deployment: target.id },
    });
    return ok(`Northflank is rolling back to ${describeVersion(target)}.`);
  },
  async restart(ctx, resource) {
    const r = parse(resource);
    await call(ctx, `${r.base}/${seg(r.serviceId)}/restart`, { method: "POST" });
    return ok("Northflank is restarting the service.");
  },
  async scale(ctx, resource, factor) {
    const r = parse(resource);
    const svc = await call<{ data?: { serviceType?: string; deployment?: { instances?: number } } }>(
      ctx,
      `${r.base}/${seg(r.serviceId)}`,
    );
    const type = svc?.data?.serviceType;
    if (type !== "combined" && type !== "deployment") throw notFound(host, "a running service with that id");
    const instances = scaledCount(svc?.data?.deployment?.instances ?? 1, factor);
    await call(ctx, `${r.base}/${type}/${seg(r.serviceId)}`, {
      method: "PATCH",
      body: { deployment: { instances } },
    });
    return ok(`Northflank now runs ${plural(instances, "instance")}.`);
  },
};
