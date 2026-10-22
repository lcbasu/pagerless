import type { Connector, ConnectorContext, Version } from "@pagerless/schema";
import { type HostInfo, toEpochMs } from "../../http.js";
import { describeVersion, ok, pickUndoTarget, scaledCount, shortLabel } from "../a-common.js";
import { client, notFound, plural, seg } from "./common.js";

/**
 * Render public API (api-docs.render.com, openapi render-public-api-1.json). Bearer API key.
 * Resource: the service id (`srv-...`).
 *   versions  GET  /v1/services/{id}/deploys?limit=20   → [{ deploy, cursor }]
 *   undo      POST /v1/services/{id}/rollback { deployId }
 *   restart   POST /v1/services/{id}/restart
 *   scale     GET  /v1/services/{id} → serviceDetails.{numInstances, autoscaling}
 *             POST /v1/services/{id}/scale { numInstances }   or, when autoscaling is on,
 *             PUT  /v1/services/{id}/autoscaling { enabled, min, max, criteria }
 */
const host: HostInfo = { hostId: "render", hostName: "Render" };
const call = client(host, () => "https://api.render.com/v1");

type Deploy = {
  id: string;
  status?: string;
  createdAt?: string;
  finishedAt?: string;
  commit?: { id?: string; message?: string };
  image?: { ref?: string };
};
type Autoscaling = { enabled?: boolean; min?: number; max?: number; criteria?: unknown };
type Service = { id: string; serviceDetails?: { numInstances?: number; autoscaling?: Autoscaling } };

/** Only deploys that ran successfully are undo targets; "live" is the one serving now. */
export function parseRenderDeploys(list: Array<{ deploy?: Deploy }>): Version[] {
  return list
    .map((x) => x.deploy)
    .filter((d): d is Deploy => !!d && (d.status === "live" || d.status === "deactivated"))
    .map((d) => ({
      id: d.id,
      createdAt: toEpochMs(d.finishedAt ?? d.createdAt),
      label: shortLabel(d.commit?.message, d.commit?.id ? `Commit ${d.commit.id.slice(0, 7)}` : (d.image?.ref ?? d.id)),
      live: d.status === "live",
    }))
    .sort((a, b) => b.createdAt - a.createdAt);
}

async function listVersions(ctx: ConnectorContext, resource: string): Promise<Version[]> {
  const list = await call<Array<{ deploy?: Deploy }>>(ctx, `/services/${seg(resource)}/deploys`, {
    query: { limit: 20 },
  });
  return parseRenderDeploys(list ?? []);
}

export const render: Connector = {
  hostId: host.hostId,
  capabilities: { undo: true, restart: true, scale: true, events: true },
  listVersions,
  async undo(ctx, resource, toVersionId) {
    const target = pickUndoTarget(host.hostName, toVersionId ? [] : await listVersions(ctx, resource), toVersionId);
    await call(ctx, `/services/${seg(resource)}/rollback`, { method: "POST", body: { deployId: target.id } });
    return ok(`Render is rolling back to ${describeVersion(target)}.`);
  },
  async restart(ctx, resource) {
    await call(ctx, `/services/${seg(resource)}/restart`, { method: "POST" });
    return ok("Render is restarting the service.");
  },
  async scale(ctx, resource, factor) {
    const svc = await call<Service>(ctx, `/services/${seg(resource)}`);
    const details = svc?.serviceDetails;
    if (!details) throw notFound(host, "a scalable service with that id (static sites and cron jobs can't scale)");
    const auto = details.autoscaling;
    if (auto?.enabled && typeof auto.min === "number" && typeof auto.max === "number") {
      const min = scaledCount(auto.min, factor);
      const max = Math.max(min, scaledCount(auto.max, factor));
      await call(ctx, `/services/${seg(resource)}/autoscaling`, {
        method: "PUT",
        body: { enabled: true, min, max, criteria: auto.criteria },
      });
      return ok(`Render will now run between ${min} and ${plural(max, "instance")}.`);
    }
    const numInstances = scaledCount(details.numInstances ?? 1, factor);
    await call(ctx, `/services/${seg(resource)}/scale`, { method: "POST", body: { numInstances } });
    return ok(`Render now runs ${plural(numInstances, "instance")}.`);
  },
};
