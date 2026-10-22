import type { Connector, ConnectorContext, Version } from "@pagerless/schema";
import { type HostInfo, type RequestOptions, requestJson, toEpochMs } from "../http.js";
import { type ConnectInfo, describeVersion, ok, pickUndoTarget, scaledCount, shortLabel } from "./a-common.js";

/**
 * DigitalOcean App Platform (docs.digitalocean.com/reference/api/digitalocean). Resource: the app id.
 *   deployments GET  /v2/apps/{id}/deployments        phase ACTIVE = live, SUPERSEDED = earlier good
 *   undo        POST /v2/apps/{id}/rollback           { deployment_id, skip_pin: false }
 *   restart     POST /v2/apps/{id}/restart            {}
 *   scale       GET  /v2/apps/{id} -> spec; PUT /v2/apps/{id} { spec, update_all_source_versions: false } with services[].instance_count scaled
 * A rollback pins the app (auto-deploys pause) until it is committed or reverted in DigitalOcean; that is the
 * safe default during an incident and keeps "redo" one click away.
 */
const API = "https://api.digitalocean.com/v2";
const host: HostInfo = { hostId: "digitalocean", hostName: "DigitalOcean" };

type Deployment = { id: string; phase?: string; cause?: string; created_at?: string };
type ServiceSpec = { name: string; instance_count?: number; autoscaling?: unknown; [k: string]: unknown };
type AppSpec = { services?: ServiceSpec[]; [k: string]: unknown };

const call = <T>(ctx: ConnectorContext, path: string, opts: RequestOptions = {}) =>
  requestJson<T>(ctx, host, `${API}${path}`, opts);
const app = (resource: string) => `/apps/${encodeURIComponent(resource)}`;

export function parseDoDeployments(list: Deployment[]): Version[] {
  return list
    .filter((d) => d.phase === "ACTIVE" || d.phase === "SUPERSEDED")
    .map((d) => ({
      id: d.id,
      createdAt: toEpochMs(d.created_at),
      label: shortLabel(d.cause, `Deploy ${d.id.slice(0, 8)}`),
      live: d.phase === "ACTIVE",
    }))
    .sort((a, b) => b.createdAt - a.createdAt);
}

async function listVersions(ctx: ConnectorContext, resource: string): Promise<Version[]> {
  const res = await call<{ deployments?: Deployment[] }>(ctx, `${app(resource)}/deployments`, {
    query: { page: 1, per_page: 30 },
  });
  return parseDoDeployments(res?.deployments ?? []);
}

/** Returns a new spec with fixed-size services scaled; autoscaled services are left to their autoscaler. */
export function scaleSpec(spec: AppSpec, factor: number): { spec: AppSpec; changed: string[] } {
  const changed: string[] = [];
  const services = (spec.services ?? []).map((s) => {
    if (s.autoscaling) return s;
    const next = scaledCount(s.instance_count ?? 1, factor);
    changed.push(`${s.name}: ${next}`);
    return { ...s, instance_count: next };
  });
  return { spec: { ...spec, services }, changed };
}

export const digitalocean: Connector = {
  hostId: host.hostId,
  capabilities: { undo: true, restart: true, scale: true, events: false },
  listVersions,
  async undo(ctx, resource, toVersionId) {
    const target = pickUndoTarget(host.hostName, toVersionId ? [] : await listVersions(ctx, resource), toVersionId);
    await call(ctx, `${app(resource)}/rollback`, {
      method: "POST",
      body: { deployment_id: target.id, skip_pin: false },
    });
    return ok(
      `DigitalOcean is rolling back to ${describeVersion(target)}. Automatic deploys are paused until you confirm.`,
    );
  },
  async restart(ctx, resource) {
    await call(ctx, `${app(resource)}/restart`, { method: "POST", body: {} });
    return ok("Restarted the app on DigitalOcean.");
  },
  async scale(ctx, resource, factor) {
    const res = await call<{ app?: { spec?: AppSpec } }>(ctx, app(resource));
    const current = res?.app?.spec;
    if (!current) throw new Error("DigitalOcean: couldn't read the app's settings.");
    const { spec, changed } = scaleSpec(current, factor);
    if (!changed.length) throw new Error("DigitalOcean: every service autoscales already; nothing to scale.");
    await call(ctx, app(resource), { method: "PUT", body: { spec, update_all_source_versions: false } });
    return ok(`DigitalOcean instances now: ${changed.join(", ")}.`);
  },
};

export const digitaloceanConnect: ConnectInfo = {
  kind: "oauth",
  authorizeUrl:
    "https://cloud.digitalocean.com/v1/oauth/authorize?client_id={client_id}&redirect_uri={redirect_uri}&response_type=code&scope={scope}&state={state}",
  tokenUrl: "https://cloud.digitalocean.com/v1/oauth/token",
  // Custom scopes app:read + app:update are the least privilege; whether OAuth apps may request them directly is
  // unverified, so we ask for read/write.
  scopes: ["read", "write"],
  pkce: false,
  scopeSeparator: " ",
  resource: "<app id>",
};
