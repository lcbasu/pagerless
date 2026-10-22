import type { Connector, ConnectorContext, Version } from "@pagerless/schema";
import { type HostInfo, requestJson, toEpochMs } from "../http.js";
import { type ConnectInfo, describeVersion, newestFirst, ok, pickUndoTarget, shortLabel } from "./a-common.js";

/**
 * Local dev host (dev/fake-host, :3200). Vercel-like:
 *   GET  /v1/projects/:id/deployments
 *   POST /v1/projects/:id/rollback/:deploymentId
 *   POST /v1/projects/:id/redeploy
 *   POST /v1/projects/:id/scale   { factor }
 * Resource: the project id.
 */
export const FAKE_HOST_DEFAULT_URL = "http://localhost:3200";

type FakeDeployment = {
  id?: unknown;
  createdAt?: unknown;
  created_at?: unknown;
  label?: unknown;
  version?: unknown;
  message?: unknown;
  live?: unknown;
  current?: unknown;
  state?: unknown;
  status?: unknown;
};

export function parseFakeDeployments(body: unknown): Version[] {
  const list: unknown[] = Array.isArray(body)
    ? body
    : body && typeof body === "object" && Array.isArray((body as { deployments?: unknown }).deployments)
      ? (body as { deployments: unknown[] }).deployments
      : [];
  const out: Version[] = [];
  for (const raw of list) {
    if (!raw || typeof raw !== "object") continue;
    const d = raw as FakeDeployment;
    if (typeof d.id !== "string" || !d.id) continue;
    const state = typeof d.state === "string" ? d.state : typeof d.status === "string" ? d.status : "";
    out.push({
      id: d.id,
      createdAt: toEpochMs(d.createdAt ?? d.created_at),
      label: shortLabel(d.label ?? d.version ?? d.message, d.id),
      live: d.live === true || d.current === true || state === "live",
    });
  }
  return newestFirst(out);
}

export function createFakeHostConnector(baseUrl: string = FAKE_HOST_DEFAULT_URL): Connector {
  const host: HostInfo = { hostId: "fake-host", hostName: "Fake host" };
  const root = baseUrl.replace(/\/+$/, "");
  const project = (resource: string) => `${root}/v1/projects/${encodeURIComponent(resource)}`;

  const listVersions = async (ctx: ConnectorContext, resource: string) =>
    parseFakeDeployments(await requestJson<unknown>(ctx, host, `${project(resource)}/deployments`));

  return {
    hostId: host.hostId,
    capabilities: { undo: true, restart: true, scale: true, events: true },
    listVersions,
    async undo(ctx, resource, toVersionId) {
      const target = pickUndoTarget(host.hostName, toVersionId ? [] : await listVersions(ctx, resource), toVersionId);
      await requestJson(ctx, host, `${project(resource)}/rollback/${encodeURIComponent(target.id)}`, {
        method: "POST",
      });
      return ok(`Production is going back to ${describeVersion(target)}.`);
    },
    async restart(ctx, resource) {
      await requestJson(ctx, host, `${project(resource)}/redeploy`, { method: "POST" });
      return ok("Started a fresh copy of the current version.");
    },
    async scale(ctx, resource, factor) {
      if (!Number.isFinite(factor) || factor <= 0) throw new RangeError(`scale factor must be > 0, got ${factor}`);
      await requestJson(ctx, host, `${project(resource)}/scale`, { method: "POST", body: { factor } });
      return ok(`Capacity set to ${factor}x.`);
    },
  };
}

export const fakeHost = createFakeHostConnector();

export const fakeHostConnect: ConnectInfo = {
  kind: "none",
  resource: "<projectId>",
  notes: "Local development only; no credentials.",
};
