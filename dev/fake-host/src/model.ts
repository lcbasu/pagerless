import { HttpError } from "@pagerless/dev-kit";
import { z } from "zod";

/**
 * The fake host's state and its pure transitions. Semantics follow Vercel's production model:
 *
 * - A project has one live production deployment (what the production domain points at).
 * - A new production deployment goes live only while `autoAssignDomains` is on.
 * - Rollback ("Instant Rollback") points production at an older READY deployment and turns
 *   auto-assignment OFF, so later deploys stay off production until someone promotes one.
 * - Promote points production at a deployment and turns auto-assignment back ON.
 * - Redeploy builds a fresh copy of a deployment; redeploying the live one is our "restart" and
 *   goes live, as on Vercel where it re-targets production.
 */

export const Deployment = z.object({
  id: z.string(),
  createdAt: z.number().int(),
  label: z.string(),
  /** Hidden from the host API: only the control API and the sample shop see it. */
  buggy: z.boolean(),
  state: z.literal("READY"),
  target: z.literal("production"),
  url: z.string(),
  /** Set when this deployment is a redeploy of another one. */
  redeployOf: z.string().nullable(),
});
export type Deployment = z.infer<typeof Deployment>;

export const Project = z.object({
  id: z.string(),
  name: z.string(),
  liveDeploymentId: z.string(),
  autoAssignDomains: z.boolean(),
  scaleFactor: z.number(),
  /** Newest first. */
  deployments: z.array(Deployment),
});
export type Project = z.infer<typeof Project>;

export const Webhook = z.object({ url: z.string().url(), secret: z.string().min(1) });
export type Webhook = z.infer<typeof Webhook>;

export const HostState = z.object({
  projects: z.record(z.string(), Project),
  webhook: Webhook.nullable(),
});
export type HostState = z.infer<typeof HostState>;

export type Ids = { deployment: () => string };

export const DEFAULT_PROJECT_ID = "prj_mayasshop";
export const DEFAULT_PROJECT_NAME = "mayas-shop";

export function initialState(now: number, ids: Ids, webhook: Webhook | null): HostState {
  const v1 = newDeployment(DEFAULT_PROJECT_NAME, { label: "v1", buggy: false }, now, ids, null);
  return {
    projects: {
      [DEFAULT_PROJECT_ID]: {
        id: DEFAULT_PROJECT_ID,
        name: DEFAULT_PROJECT_NAME,
        liveDeploymentId: v1.id,
        autoAssignDomains: true,
        scaleFactor: 1,
        deployments: [v1],
      },
    },
    webhook,
  };
}

function newDeployment(
  projectName: string,
  input: { label: string; buggy: boolean },
  now: number,
  ids: Ids,
  redeployOf: string | null,
): Deployment {
  const id = ids.deployment();
  return {
    id,
    createdAt: now,
    label: input.label,
    buggy: input.buggy,
    state: "READY",
    target: "production",
    url: `${projectName}-${id.slice(4, 13)}.fake-host.localhost`,
    redeployOf,
  };
}

const err = (status: number, code: string, message: string) => new HttpError(status, { error: { code, message } });

/** Finds by id or by name, like Vercel's `idOrName` path parameter. */
export function findProject(s: HostState, idOrName: string): Project {
  const p = s.projects[idOrName] ?? Object.values(s.projects).find((x) => x.name === idOrName);
  if (!p) throw err(404, "not_found", "Project not found");
  return p;
}

export function findDeployment(p: Project, id: string): Deployment {
  const d = p.deployments.find((x) => x.id === id);
  if (!d) throw err(404, "not_found", "Deployment not found");
  return d;
}

export function liveDeployment(p: Project): Deployment {
  return findDeployment(p, p.liveDeploymentId);
}

export type DeployResult = { deployment: Deployment; live: boolean };

export function deploy(p: Project, input: { label: string; buggy: boolean }, now: number, ids: Ids): DeployResult {
  const d = newDeployment(p.name, input, now, ids, null);
  p.deployments.unshift(d);
  if (p.autoAssignDomains) p.liveDeploymentId = d.id;
  return { deployment: d, live: p.autoAssignDomains };
}

export function rollback(p: Project, deploymentId: string): Deployment {
  const d = findDeployment(p, deploymentId);
  if (d.id === p.liveDeploymentId) {
    throw err(400, "deployment_already_current", "This deployment is already serving production");
  }
  p.liveDeploymentId = d.id;
  p.autoAssignDomains = false;
  return d;
}

export function promote(p: Project, deploymentId: string): Deployment {
  const d = findDeployment(p, deploymentId);
  p.liveDeploymentId = d.id;
  p.autoAssignDomains = true;
  return d;
}

export function redeploy(p: Project, fromId: string | undefined, now: number, ids: Ids): Deployment {
  const from = fromId ? findDeployment(p, fromId) : liveDeployment(p);
  const d = newDeployment(p.name, { label: from.label, buggy: from.buggy }, now, ids, from.id);
  p.deployments.unshift(d);
  if (from.id === p.liveDeploymentId || p.autoAssignDomains) p.liveDeploymentId = d.id;
  return d;
}

export const MAX_SCALE = 10;

export function scale(p: Project, factor: number): number {
  if (!Number.isFinite(factor) || factor <= 0 || factor > MAX_SCALE) {
    throw err(400, "bad_request", `factor must be > 0 and <= ${MAX_SCALE}`);
  }
  p.scaleFactor = factor;
  return factor;
}

/** The public view (no `buggy`): mirrors the `Version` shape connectors return. */
export function publicDeployment(p: Project, d: Deployment) {
  return {
    id: d.id,
    createdAt: d.createdAt,
    label: d.label,
    live: d.id === p.liveDeploymentId,
    state: d.state,
    target: d.target,
    url: d.url,
  };
}

/** Vercel `GET /v6/deployments` item shape. */
export function vercelDeployment(p: Project, d: Deployment) {
  return {
    uid: d.id,
    name: p.name,
    url: d.url,
    created: d.createdAt,
    createdAt: d.createdAt,
    state: d.state,
    readyState: d.state,
    target: d.target,
    projectId: p.id,
    meta: { label: d.label, ...(d.redeployOf ? { redeployOf: d.redeployOf } : {}) },
  };
}
