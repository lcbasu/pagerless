import { type Connector, type ConnectorContext, NotSupported, type Version } from "@pagerless/schema";
import { type HostInfo, type RequestOptions, requestJson, toEpochMs } from "../http.js";
import { type ConnectInfo, describeVersion, ok, pickUndoTarget, shortLabel } from "./a-common.js";

/**
 * Netlify API v1 (open-api.netlify.com). Resource: the site id.
 *   deploys  GET  /api/v1/sites/{site_id}/deploys?production=true&per_page=50
 *   live     GET  /api/v1/sites/{site_id}  -> published_deploy.id
 *   undo     POST /api/v1/sites/{site_id}/deploys/{deploy_id}/restore
 *   restart  POST /api/v1/sites/{site_id}/builds   (rebuild from the production branch)
 */
const API = "https://api.netlify.com/api/v1";
const host: HostInfo = { hostId: "netlify", hostName: "Netlify" };

type Deploy = {
  id: string;
  state?: string;
  created_at?: string;
  published_at?: string | null;
  title?: string | null;
  commit_ref?: string | null;
  context?: string;
};
type Site = { published_deploy?: { id?: string } | null };

const call = <T>(ctx: ConnectorContext, path: string, opts: RequestOptions = {}) =>
  requestJson<T>(ctx, host, `${API}${path}`, opts);
const site = (resource: string) => `/sites/${encodeURIComponent(resource)}`;

export function parseNetlifyDeploys(deploys: Deploy[], liveId: string | undefined): Version[] {
  return deploys
    .filter((d) => d.id === liveId || d.state === "ready")
    .map((d) => ({
      id: d.id,
      createdAt: toEpochMs(d.created_at),
      label: shortLabel(d.title, d.commit_ref ? `Commit ${d.commit_ref.slice(0, 7)}` : `Deploy ${d.id.slice(0, 8)}`),
      live: d.id === liveId,
    }))
    .sort((a, b) => b.createdAt - a.createdAt);
}

async function listVersions(ctx: ConnectorContext, resource: string): Promise<Version[]> {
  const [deploys, info] = await Promise.all([
    call<Deploy[]>(ctx, `${site(resource)}/deploys`, { query: { production: true, per_page: 50 } }),
    call<Site>(ctx, site(resource)),
  ]);
  return parseNetlifyDeploys(deploys ?? [], info?.published_deploy?.id);
}

export const netlify: Connector = {
  hostId: host.hostId,
  capabilities: { undo: true, restart: true, scale: false, events: true },
  listVersions,
  async undo(ctx, resource, toVersionId) {
    const target = pickUndoTarget(host.hostName, toVersionId ? [] : await listVersions(ctx, resource), toVersionId);
    await call(ctx, `${site(resource)}/deploys/${encodeURIComponent(target.id)}/restore`, { method: "POST" });
    return ok(`Netlify now serves ${describeVersion(target)}.`);
  },
  async restart(ctx, resource) {
    await call(ctx, `${site(resource)}/builds`, { method: "POST" });
    return ok("Started a fresh Netlify build of the site.");
  },
  async scale() {
    throw new NotSupported(host.hostId, "scale");
  },
};

export const netlifyConnect: ConnectInfo = {
  kind: "oauth",
  authorizeUrl:
    "https://app.netlify.com/authorize?client_id={client_id}&response_type=code&redirect_uri={redirect_uri}&state={state}",
  tokenUrl: "https://api.netlify.com/oauth/token",
  scopes: [],
  scopeSeparator: " ",
  resource: "<site id>",
  notes:
    "Netlify OAuth has no scopes; the token can act on every site the user can. The code-for-token exchange URL is community-documented, not in Netlify's official docs (verify before launch).",
};
