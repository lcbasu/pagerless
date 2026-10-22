import { type Connector, type ConnectorContext, NotSupported, type Version } from "@pagerless/schema";
import { BadResource, HostHttpError, type HostInfo, type RequestOptions, requestJson, toEpochMs } from "../http.js";
import { type ConnectInfo, NothingToUndo, ok, shortLabel } from "./a-common.js";

/**
 * Cloudflare API v4 (developers.cloudflare.com/api). Resource:
 *   "workers/<accountId>/<scriptName>"  or  "pages/<accountId>/<projectName>"
 * Workers
 *   versions     GET  /accounts/{a}/workers/scripts/{s}/versions      result.items
 *   deployments  GET  /accounts/{a}/workers/scripts/{s}/deployments   result.deployments, newest first
 *   undo         POST /accounts/{a}/workers/scripts/{s}/deployments   { strategy: "percentage", versions, annotations }
 * Pages
 *   deployments  GET  /accounts/{a}/pages/projects/{p}/deployments?env=production
 *   live         GET  /accounts/{a}/pages/projects/{p}               result.canonical_deployment.id
 *   undo         POST /accounts/{a}/pages/projects/{p}/deployments/{id}/rollback
 * Restart and capacity don't apply to Cloudflare (n/a in the D-9 matrix).
 */
const API = "https://api.cloudflare.com/client/v4";
const host: HostInfo = { hostId: "cloudflare", hostName: "Cloudflare" };

type Envelope<T> = { success?: boolean; errors?: Array<{ message?: string }>; result: T };
type WorkerVersion = {
  id: string;
  number?: number;
  metadata?: { created_on?: string; source?: string };
  annotations?: Record<string, string | undefined>;
};
type WorkerDeployment = {
  id: string;
  created_on?: string;
  versions: Array<{ version_id: string; percentage: number }>;
};
type PagesDeployment = {
  id: string;
  created_on?: string;
  latest_stage?: { name?: string; status?: string };
  deployment_trigger?: { metadata?: { commit_message?: string; commit_hash?: string } };
};

type Target = { kind: "workers" | "pages"; account: string; name: string };

export function parseCloudflareResource(resource: string): Target {
  const [kind, account, name, ...rest] = resource.split("/");
  if ((kind === "workers" || kind === "pages") && account && name && rest.length === 0) return { kind, account, name };
  throw new BadResource(host.hostName, resource, "workers/<accountId>/<scriptName> or pages/<accountId>/<projectName>");
}

async function call<T>(ctx: ConnectorContext, path: string, opts: RequestOptions = {}): Promise<T> {
  const res = await requestJson<Envelope<T>>(ctx, host, `${API}${path}`, opts);
  if (!res || res.success === false) {
    throw new HostHttpError({
      hostId: host.hostId,
      kind: "host",
      status: 200,
      message: `${host.hostName} refused the request.`,
      hostBody: (res?.errors ?? []).map((e) => e.message ?? "").join("; "),
    });
  }
  return res.result;
}

const enc = encodeURIComponent;
const scriptPath = (t: Target) => `/accounts/${enc(t.account)}/workers/scripts/${enc(t.name)}`;
const pagesPath = (t: Target) => `/accounts/${enc(t.account)}/pages/projects/${enc(t.name)}`;

export function parseWorkerVersions(items: WorkerVersion[], current: WorkerDeployment | undefined): Version[] {
  const live = new Set((current?.versions ?? []).filter((v) => v.percentage > 0).map((v) => v.version_id));
  return items
    .map((v) => ({
      id: v.id,
      createdAt: toEpochMs(v.metadata?.created_on),
      label: shortLabel(
        v.annotations?.["workers/message"],
        v.number ? `Version ${v.number}` : `Version ${v.id.slice(0, 8)}`,
      ),
      live: live.has(v.id),
    }))
    .sort((a, b) => b.createdAt - a.createdAt);
}

export function parsePagesDeployments(list: PagesDeployment[], liveId: string | undefined): Version[] {
  return list
    .filter((d) => d.id === liveId || d.latest_stage?.status === "success")
    .map((d) => {
      const meta = d.deployment_trigger?.metadata;
      return {
        id: d.id,
        createdAt: toEpochMs(d.created_on),
        label: shortLabel(
          meta?.commit_message,
          meta?.commit_hash ? `Commit ${meta.commit_hash.slice(0, 7)}` : d.id.slice(0, 8),
        ),
        live: d.id === liveId,
      };
    })
    .sort((a, b) => b.createdAt - a.createdAt);
}

const workerDeployments = async (ctx: ConnectorContext, t: Target) =>
  (await call<{ deployments: WorkerDeployment[] }>(ctx, `${scriptPath(t)}/deployments`)).deployments ?? [];

async function listVersions(ctx: ConnectorContext, resource: string): Promise<Version[]> {
  const t = parseCloudflareResource(resource);
  if (t.kind === "workers") {
    const [versions, deployments] = await Promise.all([
      call<{ items: WorkerVersion[] }>(ctx, `${scriptPath(t)}/versions`),
      workerDeployments(ctx, t),
    ]);
    return parseWorkerVersions(versions.items ?? [], deployments[0]);
  }
  const [list, project] = await Promise.all([
    call<PagesDeployment[]>(ctx, `${pagesPath(t)}/deployments`, { query: { env: "production" } }),
    call<{ canonical_deployment?: { id?: string } | null }>(ctx, pagesPath(t)),
  ]);
  return parsePagesDeployments(list ?? [], project?.canonical_deployment?.id);
}

async function undoWorker(ctx: ConnectorContext, t: Target, toVersionId: string) {
  let versions: WorkerDeployment["versions"];
  if (toVersionId) {
    versions = [{ version_id: toVersionId, percentage: 100 }];
  } else {
    // Previous deployment, verbatim (it may itself have been a gradual split).
    const previous = (await workerDeployments(ctx, t))[1];
    if (!previous) throw new NothingToUndo(host.hostName);
    versions = previous.versions.map((v) => ({ version_id: v.version_id, percentage: v.percentage }));
  }
  await call(ctx, `${scriptPath(t)}/deployments`, {
    method: "POST",
    body: { strategy: "percentage", versions, annotations: { "workers/message": "Undo by Pagerless" } },
  });
  const label = versions.length === 1 ? `version ${versions[0]?.version_id.slice(0, 8)}` : "the previous deployment";
  return ok(`The Worker now serves ${label}.`);
}

async function undoPages(ctx: ConnectorContext, t: Target, toVersionId: string) {
  let id = toVersionId;
  if (!id) {
    const versions = await listVersions(ctx, `pages/${t.account}/${t.name}`);
    const liveIdx = versions.findIndex((v) => v.live);
    const target = versions.slice(liveIdx + 1)[0];
    if (!target) throw new NothingToUndo(host.hostName);
    id = target.id;
  }
  await call(ctx, `${pagesPath(t)}/deployments/${enc(id)}/rollback`, { method: "POST" });
  return ok(`The Pages site now serves deployment ${id.slice(0, 8)}.`);
}

export const cloudflare: Connector = {
  hostId: host.hostId,
  // Events are "partial" in the matrix (no deploy/crash webhook we can subscribe to per app), so: false.
  capabilities: { undo: true, restart: false, scale: false, events: false },
  listVersions,
  async undo(ctx, resource, toVersionId) {
    const t = parseCloudflareResource(resource);
    return t.kind === "workers" ? undoWorker(ctx, t, toVersionId) : undoPages(ctx, t, toVersionId);
  },
  async restart() {
    throw new NotSupported(host.hostId, "restart");
  },
  async scale() {
    throw new NotSupported(host.hostId, "scale");
  },
};

export const cloudflareConnect: ConnectInfo = {
  kind: "oauth",
  authorizeUrl:
    "https://dash.cloudflare.com/oauth2/auth?response_type=code&client_id={client_id}&redirect_uri={redirect_uri}&scope={scope}&state={state}",
  tokenUrl: "https://dash.cloudflare.com/oauth2/token",
  // Names follow Cloudflare API-token permissions (moderate confidence; confirm with GET /client/v4/oauth/scopes).
  scopes: ["account:read", "workers_scripts:write", "pages:write", "offline_access"],
  pkce: true,
  scopeSeparator: " ",
  resource: "workers/<accountId>/<scriptName> or pages/<accountId>/<projectName>",
};
