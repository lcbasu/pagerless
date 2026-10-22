import { type Connector, type ConnectorContext, type ConnectorResult, NotSupported } from "@pagerless/schema";
import { type HostInfo, requestJson } from "../http.js";
import { type ConnectInfo, ok } from "./a-common.js";

/**
 * Lovable API (docs.lovable.dev/api-reference, api.lovable.dev/v1/openapi.yaml). D-9 level: alerts + guide.
 * The API can publish but has no version list or restore, so the contract operations throw NotSupported and the
 * human is walked through "restore a version" in Lovable's UI (or the task goes to their agent).
 * Resource: the project id.
 *   publish  POST /v1/projects/{id}/publish                -> 202 { id, status }
 *   status   GET  /v1/projects/{id}/publish/{deploymentId}  (poll at most every 2 s)
 */
const API = "https://api.lovable.dev/v1";
const VERSION = "2026-09-11";
const host: HostInfo = { hostId: "lovable", hostName: "Lovable" };

export type LovablePublish = { id: string; status: "running" | "completed" | "error" | "unknown"; url?: string | null };

const project = (resource: string) => `${API}/projects/${encodeURIComponent(resource)}`;
const headers = { "lovable-version": VERSION };

export const lovable: Connector & {
  publish(ctx: ConnectorContext, resource: string): Promise<ConnectorResult & { deploymentId: string }>;
  publishStatus(ctx: ConnectorContext, resource: string, deploymentId: string): Promise<LovablePublish>;
} = {
  hostId: host.hostId,
  capabilities: { undo: false, restart: false, scale: false, events: false },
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
  async publish(ctx, resource) {
    const res = await requestJson<LovablePublish>(ctx, host, `${project(resource)}/publish`, {
      method: "POST",
      headers,
      body: {},
    });
    return { ...ok("Lovable started publishing the latest version."), deploymentId: res.id };
  },
  async publishStatus(ctx, resource, deploymentId) {
    return requestJson<LovablePublish>(ctx, host, `${project(resource)}/publish/${encodeURIComponent(deploymentId)}`, {
      headers,
    });
  },
};

export const lovableConnect: ConnectInfo = {
  kind: "oauth",
  authorizeUrl:
    "https://lovable.dev/oauth/authorize?client_id={client_id}&redirect_uri={redirect_uri}&response_type=code&scope={scope}&state={state}",
  tokenUrl: "https://lovable.dev/oauth/token",
  // projects:* are sensitive scopes: Business plan and Lovable app verification required.
  scopes: ["openid", "offline", "projects:read", "projects:write"],
  scopeSeparator: " ",
  pkce: true,
  resource: "<project id>",
};
