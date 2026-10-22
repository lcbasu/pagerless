import { type Connector, type ConnectorContext, NotSupported, type Version } from "@pagerless/schema";
import { BadResource, type HostInfo, type RequestOptions, requestJson, toEpochMs } from "../http.js";
import { type ConnectInfo, describeVersion, ok, pickUndoTarget, shortLabel } from "./a-common.js";

/**
 * Vercel REST API (vercel.com/docs/rest-api). Resource: "<projectId>" or "<teamId>/<projectId>".
 *   deployments GET  /v7/deployments?projectId=&target=production&limit=
 *   live        GET  /v9/projects/{id}            -> targets.production.id
 *   undo        POST /v1/projects/{id}/rollback/{deploymentId}
 *   restart     POST /v13/deployments             { name, deploymentId, target: "production" } (redeploy live)
 * Team-owned projects need `teamId` on every call.
 */
const API = "https://api.vercel.com";
const host: HostInfo = { hostId: "vercel", hostName: "Vercel" };

type Deployment = {
  uid: string;
  created?: number;
  createdAt?: number;
  state?: string;
  readyState?: string;
  meta?: { githubCommitMessage?: string; gitlabCommitMessage?: string; bitbucketCommitMessage?: string } | null;
};
type Project = { id: string; name: string; targets?: { production?: { id?: string } | null } | null };

export function parseVercelResource(resource: string): { teamId?: string; projectId: string } {
  const parts = resource.split("/");
  if (parts.length === 1 && parts[0]) return { projectId: parts[0] };
  if (parts.length === 2 && parts[0] && parts[1]) return { teamId: parts[0], projectId: parts[1] };
  throw new BadResource(host.hostName, resource, "<projectId> or <teamId>/<projectId>");
}

const call = <T>(ctx: ConnectorContext, resource: string, path: string, opts: RequestOptions = {}) => {
  const { teamId } = parseVercelResource(resource);
  return requestJson<T>(ctx, host, `${API}${path}`, { ...opts, query: { ...opts.query, teamId } });
};

export function parseVercelDeployments(list: Deployment[], liveId: string | undefined): Version[] {
  return list
    .filter((d) => d.uid === liveId || (d.readyState ?? d.state) === "READY")
    .map((d) => {
      const msg = d.meta?.githubCommitMessage ?? d.meta?.gitlabCommitMessage ?? d.meta?.bitbucketCommitMessage;
      return {
        id: d.uid,
        createdAt: toEpochMs(d.created ?? d.createdAt),
        label: shortLabel(msg, `Deployment ${d.uid.slice(0, 12)}`),
        live: d.uid === liveId,
      };
    })
    .sort((a, b) => b.createdAt - a.createdAt);
}

const project = (ctx: ConnectorContext, resource: string) =>
  call<Project>(ctx, resource, `/v9/projects/${encodeURIComponent(parseVercelResource(resource).projectId)}`);

async function listVersions(ctx: ConnectorContext, resource: string): Promise<Version[]> {
  const { projectId } = parseVercelResource(resource);
  const [list, proj] = await Promise.all([
    call<{ deployments?: Deployment[] }>(ctx, resource, "/v7/deployments", {
      query: { projectId, target: "production", limit: 30 },
    }),
    project(ctx, resource),
  ]);
  return parseVercelDeployments(list?.deployments ?? [], proj?.targets?.production?.id);
}

export const vercel: Connector = {
  hostId: host.hostId,
  capabilities: { undo: true, restart: true, scale: false, events: true },
  listVersions,
  async undo(ctx, resource, toVersionId) {
    const { projectId } = parseVercelResource(resource);
    const target = pickUndoTarget(host.hostName, toVersionId ? [] : await listVersions(ctx, resource), toVersionId);
    await call(
      ctx,
      resource,
      `/v1/projects/${encodeURIComponent(projectId)}/rollback/${encodeURIComponent(target.id)}`,
      { method: "POST" },
    );
    return ok(`Vercel production now points at ${describeVersion(target)}.`);
  },
  async restart(ctx, resource) {
    const proj = await project(ctx, resource);
    const liveId = proj?.targets?.production?.id;
    if (!proj || !liveId) throw new Error("Vercel: this project has no production deployment to redeploy.");
    await call(ctx, resource, "/v13/deployments", {
      method: "POST",
      body: { name: proj.name, deploymentId: liveId, target: "production", withLatestCommit: false },
    });
    return ok("Started a fresh Vercel deployment of what's live now.");
  },
  async scale() {
    throw new NotSupported(host.hostId, "scale");
  },
};

export const vercelConnect: ConnectInfo = {
  kind: "oauth",
  // Vercel integrations: the user installs the integration; scopes are fixed on the integration, not requested.
  authorizeUrl: "https://vercel.com/integrations/{slug}/new?state={state}",
  tokenUrl: "https://api.vercel.com/v2/oauth/access_token",
  scopes: [],
  scopeSeparator: " ",
  resource: "<projectId> or <teamId>/<projectId>",
  notes:
    "Integration permissions (set in the Integration Console): deployment read/write, project read/write. Token exchange is form-encoded; the callback carries teamId, which must be stored with the connection.",
};
