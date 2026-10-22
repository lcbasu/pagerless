import { type Connector, type ConnectorContext, type ConnectorResult, NotSupported } from "@pagerless/schema";
import { BadResource, type HostInfo, requestJson } from "../http.js";
import { type ConnectInfo, ok } from "./a-common.js";

/**
 * Convex (docs.convex.dev). D-9 level: partial, pause only. There is no undo, restart or capacity API, so the four
 * contract operations throw NotSupported. `pause`/`unpause` are extras the Fix flow can call as a guided kill switch.
 * Resource: the deployment name (e.g. "happy-otter-123").
 *   pause    POST https://{name}.convex.cloud/api/v1/pause_deployment     Authorization: Convex <token>
 *   unpause  POST https://{name}.convex.cloud/api/v1/unpause_deployment
 * While paused, function calls fail, scheduled jobs queue and crons are skipped.
 */
const host: HostInfo = { hostId: "convex", hostName: "Convex" };

const deploymentUrl = (resource: string) => {
  if (!/^[a-z0-9-]+$/.test(resource)) throw new BadResource(host.hostName, resource, "<deployment name>");
  return `https://${resource}.convex.cloud/api/v1`;
};

async function post(ctx: ConnectorContext, resource: string, op: "pause_deployment" | "unpause_deployment") {
  await requestJson(ctx, host, `${deploymentUrl(resource)}/${op}`, {
    method: "POST",
    headers: { authorization: `Convex ${ctx.accessToken}` },
  });
}

export const convex: Connector & {
  pause(ctx: ConnectorContext, resource: string): Promise<ConnectorResult>;
  unpause(ctx: ConnectorContext, resource: string): Promise<ConnectorResult>;
} = {
  hostId: host.hostId,
  // Events: Convex log streams push to a sink we can receive.
  capabilities: { undo: false, restart: false, scale: false, events: true },
  async listVersions() {
    throw new NotSupported(host.hostId, "listVersions");
  },
  async undo() {
    throw new NotSupported(host.hostId, "undo");
  },
  async restart() {
    throw new NotSupported(host.hostId, "restart");
  },
  async scale() {
    throw new NotSupported(host.hostId, "scale");
  },
  async pause(ctx, resource) {
    await post(ctx, resource, "pause_deployment");
    return ok("Paused the Convex backend. Calls will fail until it is resumed.");
  },
  async unpause(ctx, resource) {
    await post(ctx, resource, "unpause_deployment");
    return ok("Resumed the Convex backend.");
  },
};

export const convexConnect: ConnectInfo = {
  kind: "oauth",
  // Project-level grant is the least privilege; Convex has no finer scopes.
  authorizeUrl:
    "https://dashboard.convex.dev/oauth/authorize/project?client_id={client_id}&redirect_uri={redirect_uri}&response_type=code&state={state}",
  tokenUrl: "https://api.convex.dev/oauth/token",
  scopes: [],
  scopeSeparator: " ",
  pkce: true,
  resource: "<deployment name>",
  notes: "Tokens carry the authorizing member's permissions. Deployment API calls use 'Authorization: Convex <token>'.",
};
