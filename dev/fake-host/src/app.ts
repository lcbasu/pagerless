import { timingSafeEqual } from "node:crypto";
import { HttpError, type JsonStore, jsonBody, type Logger, type Req, Router } from "@pagerless/dev-kit";
import { z } from "zod";
import {
  deploy,
  findProject,
  type HostState,
  type Ids,
  liveDeployment,
  type Project,
  promote,
  publicDeployment,
  redeploy,
  rollback,
  scale,
  vercelDeployment,
  Webhook,
} from "./model.js";
import type { HostEvent, HostEventType, WebhookSender } from "./webhooks.js";

export type AppDeps = {
  store: JsonStore<HostState>;
  webhooks: WebhookSender;
  /** Accepted bearer tokens. */
  tokens: string[];
  now: () => number;
  ids: Ids & { event: () => string };
  log: Logger;
};

const forbidden = () =>
  new HttpError(403, { error: { code: "forbidden", message: "Not authorized", invalidToken: true } });

function authorize(req: Req, tokens: string[]): void {
  const m = /^Bearer (.+)$/.exec(req.headers.authorization ?? "");
  if (!m?.[1]) throw new HttpError(403, { error: { code: "forbidden", message: "Missing token", missingToken: true } });
  const got = Buffer.from(m[1]);
  const ok = tokens.some((t) => {
    const want = Buffer.from(t);
    return want.length === got.length && timingSafeEqual(want, got);
  });
  if (!ok) throw forbidden();
}

const bad = (message: string) => new HttpError(400, { error: { code: "bad_request", message } });

function parse<T>(schema: z.ZodType<T>, req: Req): T {
  const r = schema.safeParse(jsonBody(req));
  if (!r.success) throw bad(r.error.issues.map((i) => `${i.path.join(".") || "body"}: ${i.message}`).join("; "));
  return r.data;
}

const DeployBody = z.object({
  label: z.string().min(1).max(60),
  buggy: z.boolean().default(false),
  projectId: z.string().optional(),
});
const ScaleBody = z.object({ factor: z.number() });
const RedeployBody = z.object({ deploymentId: z.string().optional() });
/** Vercel `POST /v13/deployments` redeploy form. */
const VercelCreateBody = z.object({
  name: z.string().optional(),
  deploymentId: z.string(),
  project: z.string().optional(),
  target: z.literal("production").optional(),
});

export function buildApp(deps: AppDeps): Router {
  const { store, webhooks, tokens, now, ids, log } = deps;
  const r = new Router();

  const emit = (type: HostEventType, p: Project, payload: Record<string, unknown>) => {
    const event: HostEvent = {
      id: ids.event(),
      type,
      createdAt: now(),
      region: "dev1",
      payload: { project: { id: p.id }, target: "production", ...payload },
    };
    void webhooks.send(store.get().webhook, event);
  };
  const depPayload = (p: Project, id: string) => {
    const d = p.deployments.find((x) => x.id === id);
    return d ? { id: d.id, url: d.url, name: p.name, meta: { label: d.label } } : { id };
  };

  /** Runs `fn` against a project under auth. */
  const withProject = <R>(req: Req, fn: (p: Project) => R): R => {
    authorize(req, tokens);
    return store.update((s) => fn(findProject(s, req.params.id ?? "")));
  };

  r.get("/health", () => ({ status: 200, body: { ok: true } }));

  // ---- Host API (our documented shape) ----
  r.get("/v1/projects/:id", (req) => withProject(req, (p) => ({ status: 200, body: projectView(p) })));

  r.get("/v1/projects/:id/deployments", (req) =>
    withProject(req, (p) => ({ status: 200, body: { deployments: p.deployments.map((d) => publicDeployment(p, d)) } })),
  );

  // Same path and verb as Vercel's rollback (vercel.com/docs/rest-api/reference/endpoints/projects).
  r.post("/v1/projects/:id/rollback/:deploymentId", (req) =>
    withProject(req, (p) => {
      const from = p.liveDeploymentId;
      const d = rollback(p, req.params.deploymentId ?? "");
      log("rollback", { project: p.id, from, to: d.id, label: d.label, description: req.query.get("description") });
      emit("deployment.rollback", p, { deployment: depPayload(p, d.id), from: depPayload(p, from) });
      emit("deployment.promoted", p, { deployment: depPayload(p, d.id), reason: "rollback" });
      return { status: 201, body: {} };
    }),
  );

  r.post("/v1/projects/:id/redeploy", (req) => {
    const body = parse(RedeployBody, req);
    return withProject(req, (p) => {
      const d = redeploy(p, body.deploymentId, now(), ids);
      log("redeploy", { project: p.id, id: d.id, of: d.redeployOf, live: d.id === p.liveDeploymentId });
      emit("deployment.created", p, { deployment: depPayload(p, d.id) });
      emit("deployment.succeeded", p, { deployment: depPayload(p, d.id) });
      return { status: 201, body: { deployment: publicDeployment(p, d) } };
    });
  });

  r.post("/v1/projects/:id/scale", (req) => {
    const body = parse(ScaleBody, req);
    return withProject(req, (p) => {
      const factor = scale(p, body.factor);
      log("scale", { project: p.id, factor });
      emit("project.scaled", p, { scaleFactor: factor });
      return { status: 200, body: { scaleFactor: factor } };
    });
  });

  // ---- Vercel-shaped aliases, so the Vercel connector's exact requests are testable here ----
  r.get("/v9/projects/:id", (req) =>
    withProject(req, (p) => {
      const live = liveDeployment(p);
      return {
        status: 200,
        body: {
          ...projectView(p),
          targets: { production: { id: live.id, url: live.url, createdAt: live.createdAt, readyState: live.state } },
        },
      };
    }),
  );

  r.get("/v6/deployments", (req) => {
    authorize(req, tokens);
    const s = store.get();
    const pid = req.query.get("projectId");
    const target = req.query.get("target");
    const limit = Math.min(Number(req.query.get("limit") ?? 20) || 20, 100);
    const projects = pid ? [findProject(s, pid)] : Object.values(s.projects);
    const all = projects
      .flatMap((p) => p.deployments.map((d) => vercelDeployment(p, d)))
      .filter((d) => !target || d.target === target)
      .sort((a, b) => b.created - a.created)
      .slice(0, limit);
    return { status: 200, body: { deployments: all, pagination: { count: all.length, next: null, prev: null } } };
  });

  r.post("/v10/projects/:id/promote/:deploymentId", (req) =>
    withProject(req, (p) => {
      const d = promote(p, req.params.deploymentId ?? "");
      log("promote", { project: p.id, to: d.id, label: d.label });
      emit("deployment.promoted", p, { deployment: depPayload(p, d.id), reason: "promote" });
      return { status: 201, body: {} };
    }),
  );

  r.post("/v13/deployments", (req) => {
    authorize(req, tokens);
    const body = parse(VercelCreateBody, req);
    return store.update((s) => {
      const p = Object.values(s.projects).find((x) => x.deployments.some((d) => d.id === body.deploymentId));
      if (!p) throw new HttpError(404, { error: { code: "not_found", message: "Deployment not found" } });
      const d = redeploy(p, body.deploymentId, now(), ids);
      emit("deployment.created", p, { deployment: depPayload(p, d.id) });
      emit("deployment.succeeded", p, { deployment: depPayload(p, d.id) });
      return { status: 200, body: vercelDeployment(p, d) };
    });
  });

  // ---- Control API for e2e and the sample shop (local only, no auth) ----
  r.post("/_control/deploy", (req) => {
    const body = parse(DeployBody, req);
    return store.update((s) => {
      const p = findProject(s, body.projectId ?? Object.keys(s.projects)[0] ?? "");
      const res = deploy(p, { label: body.label, buggy: body.buggy }, now(), ids);
      log("deploy", { project: p.id, label: body.label, buggy: body.buggy, live: res.live });
      emit("deployment.created", p, { deployment: depPayload(p, res.deployment.id) });
      emit("deployment.succeeded", p, { deployment: depPayload(p, res.deployment.id) });
      if (res.live) emit("deployment.promoted", p, { deployment: depPayload(p, res.deployment.id), reason: "deploy" });
      return { status: 201, body: { deployment: res.deployment, live: res.live } };
    });
  });

  r.get("/_control/live", (req) => {
    const s = store.get();
    const p = findProject(s, req.query.get("projectId") ?? Object.keys(s.projects)[0] ?? "");
    const d = liveDeployment(p);
    return {
      status: 200,
      body: { projectId: p.id, id: d.id, label: d.label, buggy: d.buggy, scaleFactor: p.scaleFactor },
    };
  });

  r.get("/_control/state", () => ({ status: 200, body: store.get() }));

  r.post("/_control/reset", () => {
    const keep = store.get().webhook;
    store.reset();
    store.update((s) => {
      s.webhook = keep;
    });
    log("reset");
    return { status: 200, body: store.get() };
  });

  r.post("/_control/webhook", (req) => {
    const hook = parse(Webhook.nullable(), req);
    store.update((s) => {
      s.webhook = hook;
    });
    log("webhook configured", { url: hook?.url ?? null });
    return { status: 200, body: { url: hook?.url ?? null } };
  });

  r.get("/_control/webhooks", async () => {
    await webhooks.idle();
    return { status: 200, body: { deliveries: webhooks.deliveries } };
  });

  return r;
}

function projectView(p: Project) {
  return {
    id: p.id,
    name: p.name,
    liveDeploymentId: p.liveDeploymentId,
    autoAssignCustomDomains: p.autoAssignDomains,
    scaleFactor: p.scaleFactor,
  };
}
