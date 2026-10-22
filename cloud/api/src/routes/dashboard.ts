import {
  type AlertSettingsView,
  type FeedItem,
  type HomeView,
  type HostConnection,
  IdPrefix,
  IngestEvent,
  type Problem,
  type QueueMessage,
} from "@pagerless/schema";
import { Hono } from "hono";
import { z } from "zod";
import { type AppEnv, type Ctx, readJson, requireAccount, upstream } from "../context.js";
import { hmacSha1Hex, newId, newSecret, safeEqual } from "../crypto.js";
import { ApiError, forbidden, notFound } from "../errors.js";
import { readSecret } from "../secrets.js";
import { mintIngestKey, PLAN_LIMITS, projectView } from "./projects.js";

const DAY_MS = 24 * 3600_000;
const WEEK_MS = 7 * DAY_MS;

// ------------------------------------------------------------------ home (screen 6)

function feedKind(p: Problem): FeedItem["kind"] {
  if (p.ackedBy !== null) return "needed";
  if (p.state === "resolved") return "fixed";
  return "told";
}

export const home = new Hono<AppEnv>();

home.get("/", async (c) => {
  const a = await requireAccount(c);
  const acc = c.var.deps.account(a.accountId);
  const now = c.var.deps.now();
  const [week, today, recent] = await Promise.all([
    upstream(c, "load this week", () => acc.weekStats(now - WEEK_MS, now)),
    upstream(c, "load today", () => acc.weekStats(now - (now % DAY_MS), now)),
    upstream(c, "load problems", () => acc.listProblems({ limit: 20 })),
  ]);
  const feed: FeedItem[] = recent
    .filter((p) => p.lastSeenAt >= now - WEEK_MS && p.decision.level !== "log")
    .map((p) => ({
      id: p.id,
      kind: feedKind(p),
      title: p.title,
      detail: (p.summary ?? p.diagnosis?.what ?? p.decision.reason).slice(0, 500),
      at: p.lastSeenAt,
      problemId: p.id,
    }));
  const view: HomeView = {
    stats: { fixed: week.fixedByHelper, told: week.told, needed: week.neededYou },
    fixedToday: today.fixedByHelper,
    // Needs per-app uptime history, which the contract doesn't carry yet.
    upDays: null,
    feed,
  };
  return c.json(view);
});

// ------------------------------------------------------------------ alerts (screen 11)

export const alerts = new Hono<AppEnv>();

/** The floor signals always wake someone (they can never be demoted); quiet hours and summaries aren't stored yet. */
alerts.get("/", async (c) => {
  await requireAccount(c);
  const view: AlertSettingsView = {
    wakeFor: ["Payments down", "App down", "App keeps crashing", "Server errors"],
    quietHours: null,
    summary: null,
  };
  return c.json(view);
});

// ------------------------------------------------------------------ setup step 1 (screen 3)

export const setup = new Hono<AppEnv>();

/** One step for the setup screen: the account's first app (created if needed) plus a fresh ingest key. */
setup.post("/connect", async (c) => {
  const a = await requireAccount(c, { ownerOnly: true });
  const deps = c.var.deps;
  const body = await readJson(c, z.object({ name: z.string().trim().min(1).max(100).optional() }).default({}));
  let project = (await deps.directory.listProjects(a.accountId))[0] ?? null;
  if (!project) {
    const plan = (await deps.directory.getAccount(a.accountId))?.plan ?? "free";
    if (PLAN_LIMITS[plan].apps === 0) throw new ApiError("plan_limit", "Your plan doesn't include apps.");
    const id = newId(IdPrefix.project, deps.now(), deps.random);
    await deps.directory.createProject({
      id,
      accountId: a.accountId,
      name: body.name ?? "My app",
      host: null,
      at: deps.now(),
    });
    project = await deps.directory.getProject(a.accountId, id);
  }
  if (!project) throw new ApiError("internal", "We couldn't create your app. Please try again.");
  const minted = await mintIngestKey(c, a, project.id);
  return c.json({ project: projectView(project), key: minted.key, keyId: minted.id }, 201);
});

// ------------------------------------------------------------------ secrets (seed, settings)

export const secrets = new Hono<AppEnv>();

const SECRET_PART = /^[a-z0-9_]{1,64}$/;
const SCOPE_PART = /^[A-Za-z0-9_-]{1,64}$/;

/** Stores a secret in AccountDO and returns only its reference. The value is never readable through the api. */
secrets.put("/:name/:scope", async (c) => {
  const a = await requireAccount(c, { ownerOnly: true });
  const name = c.req.param("name");
  const scope = c.req.param("scope");
  if (!SECRET_PART.test(name) || !SCOPE_PART.test(scope)) {
    throw new ApiError("bad_request", "Secret names use lowercase letters, digits and _.");
  }
  const { value } = await readJson(c, z.object({ value: z.string().min(1).max(8192) }));
  const ref = await upstream(c, "save this secret", () =>
    c.var.deps.account(a.accountId).putSecret(name, scope, value, a.actor),
  );
  return c.json({ ref });
});

// ------------------------------------------------------------------ host connections

export const connections = new Hono<AppEnv>();

const WEBHOOK_SECRET_PREFIX = "whsec_";
/** Reference conventions flows can rely on: `secret:host_access_token:<connectionId>`. */
export const HOST_TOKEN_SECRET = "host_access_token";
export const HOST_WEBHOOK_SECRET = "host_webhook_secret";

const ConnectionBody = z.object({
  projectId: z.string().min(1).max(64),
  hostId: z.string().regex(/^[a-z0-9-]{1,40}$/),
  resource: z.string().min(1).max(300),
  accessToken: z.string().min(1).max(8192),
  baseUrl: z.string().url().max(500).optional(),
});

/**
 * Connects a host by token (OAuth hosts redirect through /:host/start once their apps exist).
 * Returns the deploy-webhook address and its signing secret once, for the host's settings.
 */
connections.post("/", async (c) => {
  const a = await requireAccount(c, { ownerOnly: true });
  const deps = c.var.deps;
  const body = await readJson(c, ConnectionBody);
  if (!(await deps.directory.getProject(a.accountId, body.projectId))) throw notFound("We couldn't find this app.");
  const id = newId(IdPrefix.connection, deps.now(), deps.random);
  const webhookSecret = newSecret(WEBHOOK_SECRET_PREFIX, deps.random);
  const acc = deps.account(a.accountId);
  const [tokenRef, webhookRef] = await upstream(c, "save the connection", () =>
    Promise.all([
      acc.putSecret(HOST_TOKEN_SECRET, id, body.accessToken, a.actor),
      acc.putSecret(HOST_WEBHOOK_SECRET, id, webhookSecret, a.actor),
    ]),
  );
  const hostConnection: HostConnection = {
    id,
    projectId: body.projectId,
    hostId: body.hostId,
    resource: body.resource,
    secretRef: tokenRef,
    createdAt: deps.now(),
  };
  // AccountDO owns the connection (helper targeting, Fix tokens); the directory keeps the routing
  // index for unauthenticated deploy webhooks (connection id → account, webhook secret, base URL).
  const saved = await upstream(c, "save the connection", () => acc.upsertConnection(hostConnection, a.actor));
  await deps.directory.createConnection({
    ...hostConnection,
    accountId: a.accountId,
    baseUrl: body.baseUrl ?? null,
    tokenRef,
    webhookRef,
  });
  await deps.directory.updateProject(a.accountId, body.projectId, { host: body.hostId }, deps.now());
  return c.json(
    {
      id,
      connection: { ...saved, baseUrl: body.baseUrl ?? null },
      webhook: { url: `${deps.config.apiOrigin}/v1/hooks/hosts/${id}`, secret: webhookSecret },
    },
    201,
  );
});

connections.get("/", async (c) => {
  const a = await requireAccount(c);
  const projectId = c.req.query("project");
  const list = await upstream(c, "load connections", () => c.var.deps.account(a.accountId).listConnections(projectId));
  return c.json({ connections: list });
});

connections.delete("/:id", async (c) => {
  const a = await requireAccount(c, { ownerOnly: true });
  await upstream(c, "remove the connection", () =>
    c.var.deps.account(a.accountId).removeConnection(c.req.param("id"), a.actor),
  );
  return c.json({ removed: true });
});

/** One-click OAuth connect for hosts. Each host's OAuth app is a separate piece of work (tasks 15, 33). */
connections.get("/:host/start", () => {
  throw new ApiError(
    "not_implemented",
    "One-click connect for this host isn't ready yet. Paste an access token instead.",
  );
});

// ------------------------------------------------------------------ host deploy webhooks

export const hostHooks = new Hono<AppEnv>();

const VercelEvent = z.object({
  id: z.string().min(1).max(64),
  type: z.string().max(60),
  createdAt: z.number().int(),
  payload: z.record(z.string(), z.unknown()),
});
const DEPLOY_TYPES = new Set(["deployment.succeeded", "deployment.promoted", "deployment.rollback"]);
/** Hosts whose deploy webhooks are signed like Vercel's: hex(HMAC-SHA1(secret, raw body)) in x-vercel-signature. */
const VERCEL_STYLE = new Set(["vercel", "fake-host"]);

function str(v: unknown): string | undefined {
  return typeof v === "string" ? v : undefined;
}

/**
 * Deploy events from a connected host become `deploy` events on the account, so the helper can
 * say "it started right after the 3:08 update". Verified with the connection's own secret.
 */
hostHooks.post("/:connectionId", async (c: Ctx) => {
  const deps = c.var.deps;
  const conn = await deps.directory.getConnection(c.req.param("connectionId") ?? "");
  if (!conn) throw notFound("Unknown connection.");
  if (!VERCEL_STYLE.has(conn.hostId))
    throw new ApiError("not_implemented", "Deploy webhooks aren't supported for this host yet.");
  const raw = await c.req.text();
  const signature = c.req.header("x-vercel-signature") ?? "";
  const secret = await upstream(c, "check the webhook", () => readSecret(deps, conn.accountId, conn.webhookRef));
  if (!secret || !signature || !safeEqual(await hmacSha1Hex(secret, raw), signature)) {
    throw forbidden("Webhook signature doesn't match.");
  }
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch {
    throw new ApiError("bad_request", "Webhook body is not JSON.");
  }
  const parsed = VercelEvent.safeParse(json);
  if (!parsed.success) throw new ApiError("bad_request", "Unrecognised webhook body.");
  const ev = parsed.data;
  if (!DEPLOY_TYPES.has(ev.type)) return c.json({ accepted: false, ignored: ev.type }, 202);

  const dep = (ev.payload.deployment ?? ev.payload) as Record<string, unknown>;
  const meta = (dep.meta ?? {}) as Record<string, unknown>;
  const project = await deps.directory.getProject(conn.accountId, conn.projectId);
  const event = IngestEvent.parse({
    v: 1,
    id: `host_${ev.id}`.slice(0, 64),
    type: "deploy",
    ts: ev.createdAt,
    service: (str(dep.name) ?? project?.name ?? conn.resource).slice(0, 100),
    env: "production",
    release: (str(dep.id) ?? ev.id).slice(0, 100),
    title:
      `${ev.type === "deployment.rollback" ? "Rolled back to" : "Deployed"} ${str(meta.label) ?? str(dep.id) ?? "a new version"}`.slice(
        0,
        200,
      ),
    tags: { host: conn.hostId, hostEvent: ev.type },
  });
  const msg: QueueMessage = { accountId: conn.accountId, projectId: conn.projectId, receivedAt: deps.now(), event };
  await upstream(c, "record the deploy", () => deps.account(conn.accountId).ingest([msg]));
  return c.json({ accepted: true }, 202);
});
