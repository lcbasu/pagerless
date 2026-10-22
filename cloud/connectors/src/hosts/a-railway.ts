import type { Connector, ConnectorContext, Version } from "@pagerless/schema";
import { type HostInfo, requestGraphQL, toEpochMs } from "../http.js";
import {
  type ConnectInfo,
  describeVersion,
  ok,
  pickUndoTarget,
  scaledCount,
  shortLabel,
  splitResource,
} from "./a-common.js";

/**
 * Railway public GraphQL API (docs.railway.com/reference/public-api), Bearer token.
 * Resource: "<serviceId>/<environmentId>".
 *   deployments(input: { serviceId, environmentId })   newest first
 *   deploymentRollback(id)    undo
 *   deploymentRestart(id)     restart the live deployment
 *   serviceInstance { numReplicas region } -> serviceInstanceUpdate(multiRegionConfig) -> deploymentRedeploy(live,
 *   usePreviousImageTag)   scale, single region. Railway documents only `numReplicas` and staff call it deprecated in
 *   favour of multiRegionConfig; whether a redeploy is needed to apply it is unverified (contract-test live, M5).
 */
export const RAILWAY_GRAPHQL = "https://backboard.railway.com/graphql/v2";
const host: HostInfo = { hostId: "railway", hostName: "Railway" };

/** Statuses of the deployment currently serving traffic. */
const LIVE = new Set(["SUCCESS", "SLEEPING"]);

type Node = {
  id: string;
  status: string;
  createdAt: string;
  canRollback?: boolean | null;
  meta?: { commitMessage?: string | null; commitHash?: string | null } | null;
};

const LIST = `query PlDeployments($input: DeploymentListInput!, $first: Int) {
  deployments(input: $input, first: $first) {
    edges { node { id status createdAt canRollback meta } }
  }
}`;

export function parseRailwayDeployments(nodes: Node[]): Version[] {
  return nodes
    .filter((n) => LIVE.has(n.status) || n.canRollback === true)
    .map((n) => ({
      id: n.id,
      createdAt: toEpochMs(n.createdAt),
      label: shortLabel(
        n.meta?.commitMessage,
        n.meta?.commitHash ? `Commit ${n.meta.commitHash.slice(0, 7)}` : `Deploy ${n.id.slice(0, 8)}`,
      ),
      live: LIVE.has(n.status),
    }))
    .sort((a, b) => b.createdAt - a.createdAt);
}

function ids(resource: string) {
  return splitResource(host.hostName, resource, ["serviceId", "environmentId"] as const);
}

async function listVersions(ctx: ConnectorContext, resource: string): Promise<Version[]> {
  const { serviceId, environmentId } = ids(resource);
  const data = await requestGraphQL<{ deployments: { edges: Array<{ node: Node }> } }>(
    ctx,
    host,
    RAILWAY_GRAPHQL,
    LIST,
    { input: { serviceId, environmentId }, first: 30 },
    { idempotent: true },
  );
  return parseRailwayDeployments(data.deployments.edges.map((e) => e.node));
}

async function liveDeployment(ctx: ConnectorContext, resource: string): Promise<Version> {
  const live = (await listVersions(ctx, resource)).find((v) => v.live);
  if (!live) throw new Error("Railway: this service has no running deployment.");
  return live;
}

const INSTANCE = `query PlInstance($serviceId: String!, $environmentId: String!) {
  serviceInstance(serviceId: $serviceId, environmentId: $environmentId) { numReplicas region }
}`;
const UPDATE_REPLICAS = `mutation PlReplicas($serviceId: String!, $environmentId: String!, $input: ServiceInstanceUpdateInput!) {
  serviceInstanceUpdate(serviceId: $serviceId, environmentId: $environmentId, input: $input)
}`;
const REDEPLOY = `mutation PlRedeploy($id: String!) { deploymentRedeploy(id: $id, usePreviousImageTag: true) { id } }`;

export const railway: Connector = {
  hostId: host.hostId,
  capabilities: { undo: true, restart: true, scale: true, events: true },
  listVersions,
  async undo(ctx, resource, toVersionId) {
    const target = pickUndoTarget(host.hostName, toVersionId ? [] : await listVersions(ctx, resource), toVersionId);
    await requestGraphQL(
      ctx,
      host,
      RAILWAY_GRAPHQL,
      "mutation PlRollback($id: String!) { deploymentRollback(id: $id) }",
      {
        id: target.id,
      },
    );
    return ok(`Railway is rolling back to ${describeVersion(target)}.`);
  },
  async restart(ctx, resource) {
    const live = await liveDeployment(ctx, resource);
    await requestGraphQL(
      ctx,
      host,
      RAILWAY_GRAPHQL,
      "mutation PlRestart($id: String!) { deploymentRestart(id: $id) }",
      {
        id: live.id,
      },
    );
    return ok("Restarted the running Railway deployment.");
  },
  async scale(ctx, resource, factor) {
    const { serviceId, environmentId } = ids(resource);
    const live = await liveDeployment(ctx, resource);
    const { serviceInstance } = await requestGraphQL<{
      serviceInstance: { numReplicas?: number | null; region?: string | null };
    }>(ctx, host, RAILWAY_GRAPHQL, INSTANCE, { serviceId, environmentId }, { idempotent: true });
    const region = serviceInstance.region;
    if (!region) throw new Error("Railway: couldn't tell which region this service runs in.");
    const replicas = scaledCount(serviceInstance.numReplicas ?? 1, factor);
    await requestGraphQL(ctx, host, RAILWAY_GRAPHQL, UPDATE_REPLICAS, {
      serviceId,
      environmentId,
      input: { multiRegionConfig: { [region]: { numReplicas: replicas } } },
    });
    // Apply the new count by redeploying the live image: never pulls newer (possibly broken) code.
    await requestGraphQL(ctx, host, RAILWAY_GRAPHQL, REDEPLOY, { id: live.id });
    return ok(`Railway is running ${replicas} copies in ${region}.`);
  },
};

export const railwayConnect: ConnectInfo = {
  kind: "oauth",
  authorizeUrl:
    "https://backboard.railway.com/oauth/auth?response_type=code&client_id={client_id}&redirect_uri={redirect_uri}&scope={scope}&state={state}&prompt=consent",
  tokenUrl: "https://backboard.railway.com/oauth/token",
  // offline_access only yields a refresh token together with prompt=consent; access tokens last 1 hour.
  scopes: ["openid", "offline_access", "project:member"],
  scopeSeparator: " ",
  pkce: true,
  resource: "<serviceId>/<environmentId>",
};
