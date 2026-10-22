import {
  CheckInEdit,
  CheckInSlug,
  CLIENT_KEY_PREFIX,
  CreateIngestKeyBody,
  type HeartbeatStatus,
  HookSource,
  hashIngestKey,
  IdPrefix,
  type IngestKeyKind,
  IngestKeyRecord,
  type ProjectStatusView,
  type ProjectView,
  type WeeklyView,
} from "@pagerless/schema";
import { Hono } from "hono";
import { z } from "zod";
import { publicPasskey } from "../auth/passkey.js";
import { endSession } from "../auth/session.js";
import { removePasskeyEverywhere } from "../auth/sync.js";
import {
  ACCOUNT_HEADER,
  type AccountCtx,
  API_TOKEN_PREFIX,
  type AppEnv,
  type Ctx,
  readJson,
  requireAccount,
  requireUser,
  upstream,
} from "../context.js";
import { hex, newId, newSecret, sha256Hex } from "../crypto.js";
import type { Plan, Project } from "../directory.js";
import { ApiError, notFound } from "../errors.js";
import { loadResolved, outcomes, resolvedIn } from "./outcomes.js";

/** Plan limits. Free = you + one backup (D-12). Helper allowance size is still open (task 17). */
export const PLAN_LIMITS: Record<Plan, { people: number | null; apps: number | null }> = {
  free: { people: 2, apps: 3 },
  team: { people: null, apps: null },
};

/** Ingest keys look like the mock: `pl_live_` + 32 hex chars (128 bits). */
export const INGEST_KEY_PREFIX = "pl_live_";
/** How long ingest may keep accepting a revoked key (its cache TTL plus KV propagation). */
export const REVOKE_PROPAGATION_S = 60;

export async function planOf(c: Ctx, accountId: string): Promise<Plan> {
  return (await c.var.deps.directory.getAccount(accountId))?.plan ?? "free";
}

// ------------------------------------------------------------------ projects ("apps")

export const projects = new Hono<AppEnv>();

/**
 * The dashboard's app card, from AccountDO's heartbeat status: "waiting" until the first heartbeat,
 * "up" while any service is online (AccountDO applies its own silence window), else "down".
 */
export function projectView(p: Project, beats: HeartbeatStatus[] = []): ProjectView {
  if (p.pausedAt !== null) return { id: p.id, name: p.name, host: p.host, state: "paused", since: p.pausedAt };
  const mine = beats.filter((b) => b.projectId === p.id);
  if (mine.length === 0) return { id: p.id, name: p.name, host: p.host, state: "waiting", since: p.createdAt };
  const online = mine.filter((b) => b.online);
  if (online.length > 0) {
    const since = Math.min(...online.map((b) => b.upSince ?? b.firstAt));
    return { id: p.id, name: p.name, host: p.host, state: "up", since };
  }
  return { id: p.id, name: p.name, host: p.host, state: "down", since: Math.max(...mine.map((b) => b.lastAt)) };
}

/** Days since this set of services last had an outage: the smallest, since any service down is the app down. */
export function upDaysOf(beats: HeartbeatStatus[]): number | null {
  if (beats.length === 0 || beats.some((b) => !b.online)) return beats.length === 0 ? null : 0;
  return Math.min(...beats.map((b) => b.upDays ?? 0));
}

/** Heartbeat status per service, from AccountDO. */
export async function heartbeats(c: Ctx, accountId: string): Promise<HeartbeatStatus[]> {
  return upstream(c, "load app status", () => c.var.deps.account(accountId).heartbeatStatus());
}

projects.get("/", async (c) => {
  const a = await requireAccount(c);
  const [list, beats] = await Promise.all([c.var.deps.directory.listProjects(a.accountId), heartbeats(c, a.accountId)]);
  return c.json({ projects: list.map((p) => ({ ...p, ...projectView(p, beats) })) });
});

/** Setup screen: "MAYAS-SHOP IS ONLINE" once the SDK's first heartbeat arrives. */
projects.get("/:id/status", async (c) => {
  const a = await requireAccount(c);
  const p = await c.var.deps.directory.getProject(a.accountId, c.req.param("id"));
  if (!p) throw notFound("We couldn't find this app.");
  const mine = (await heartbeats(c, a.accountId))
    .filter((b) => b.projectId === p.id)
    .sort((x, y) => y.lastAt - x.lastAt);
  const first = mine[0];
  const status: ProjectStatusView = {
    online: mine.some((b) => b.online),
    service: first?.service.slice(0, 100) ?? null,
    found: [...new Set(mine.map((b) => b.service.slice(0, 100)))],
    upDays: upDaysOf(mine),
  };
  return c.json(status);
});

projects.post("/", async (c) => {
  const a = await requireAccount(c, { ownerOnly: true });
  const deps = c.var.deps;
  const body = await readJson(
    c,
    z.object({ name: z.string().trim().min(1).max(100), host: z.string().trim().max(40).nullable().default(null) }),
  );
  const limit = PLAN_LIMITS[await planOf(c, a.accountId)].apps;
  const count = (await deps.directory.listProjects(a.accountId)).length;
  if (limit !== null && count >= limit) {
    throw new ApiError("plan_limit", `The free plan covers ${limit} apps. Upgrade to add more.`);
  }
  const id = newId(IdPrefix.project, deps.now(), deps.random);
  await deps.directory.createProject({ id, accountId: a.accountId, name: body.name, host: body.host, at: deps.now() });
  return c.json({ project: await deps.directory.getProject(a.accountId, id) }, 201);
});

projects.patch("/:id", async (c) => {
  const a = await requireAccount(c, { ownerOnly: true });
  const patch = await readJson(
    c,
    z.object({
      name: z.string().trim().min(1).max(100).optional(),
      host: z.string().trim().max(40).nullable().optional(),
      paused: z.boolean().optional(),
    }),
  );
  const p = await c.var.deps.directory.updateProject(a.accountId, c.req.param("id"), patch, c.var.deps.now());
  if (!p) throw notFound("We couldn't find this app.");
  return c.json({ project: p });
});

// ------------------------------------------------------------------ scheduled-job check-ins

/** The app's check-ins: name, last run, next due, state. Jobs appear on their first check-in. */
projects.get("/:id/checkins", async (c) => {
  const a = await requireAccount(c);
  const p = await c.var.deps.directory.getProject(a.accountId, c.req.param("id"));
  if (!p) throw notFound("We couldn't find this app.");
  const checkins = await upstream(c, "load scheduled jobs", () => c.var.deps.account(a.accountId).listCheckIns(p.id));
  return c.json({ checkins });
});

/** Creates or edits a check-in. From then on the schedule the SDK sends no longer changes it. */
projects.put("/:id/checkins/:slug", async (c) => {
  const a = await requireAccount(c, { ownerOnly: true });
  const slug = CheckInSlug.safeParse(c.req.param("slug"));
  if (!slug.success) throw notFound("We couldn't find this job.");
  const edit = await readJson(c, CheckInEdit);
  const p = await c.var.deps.directory.getProject(a.accountId, c.req.param("id"));
  if (!p) throw notFound("We couldn't find this app.");
  const checkin = await upstream(c, "save this job", () =>
    c.var.deps.account(a.accountId).setCheckIn(p.id, slug.data, edit, a.actor),
  );
  return c.json({ checkin });
});

projects.delete("/:id/checkins/:slug", async (c) => {
  const a = await requireAccount(c, { ownerOnly: true });
  const p = await c.var.deps.directory.getProject(a.accountId, c.req.param("id"));
  if (!p) throw notFound("We couldn't find this app.");
  await upstream(c, "stop watching this job", () =>
    c.var.deps.account(a.accountId).removeCheckIn(p.id, c.req.param("slug"), a.actor),
  );
  return c.json({ removed: true });
});

// ------------------------------------------------------------------ ingest keys (write-only, per project)

projects.get("/:id/keys", async (c) => {
  const a = await requireAccount(c, { ownerOnly: true });
  return c.json({ keys: await c.var.deps.directory.listIngestKeys(a.accountId, c.req.param("id")) });
});

/** Returns the raw key once. Only sha256(key) is kept: KV for ingest, the directory for listing. */
/**
 * Mints an ingest key for a project. KV first: if it fails nothing was shown to anyone, and no
 * listed key is unusable. Only sha256(key) is kept; the raw key is returned once.
 */
export async function mintIngestKey(c: Ctx, a: AccountCtx, projectId: string, kind: IngestKeyKind = "server") {
  const deps = c.var.deps;
  const at = deps.now();
  const key = `${kind === "client" ? CLIENT_KEY_PREFIX : INGEST_KEY_PREFIX}${hex(deps.random(16))}`;
  const keyId = newId(IdPrefix.key, at, deps.random);
  const hash = await hashIngestKey(key);
  const record: IngestKeyRecord = {
    accountId: a.accountId,
    projectId,
    revoked: false,
    keyId,
    ...(kind === "client" ? { kind } : {}),
  };
  await upstream(c, "create the key", () => deps.keys.put(hash, JSON.stringify(record)));
  await deps.directory.createIngestKey({
    id: keyId,
    hash,
    accountId: a.accountId,
    projectId,
    last4: key.slice(-4),
    createdBy: a.actor,
    at,
  });
  return { key, id: keyId, projectId, last4: key.slice(-4), createdAt: at, kind };
}

projects.post("/:id/keys", async (c) => {
  const a = await requireAccount(c, { ownerOnly: true });
  const projectId = c.req.param("id");
  if (!(await c.var.deps.directory.getProject(a.accountId, projectId))) throw notFound("We couldn't find this app.");
  // No body (older clients) is a server key.
  const { kind } =
    (await c.req.text()).trim() === "" ? { kind: "server" as const } : await readJson(c, CreateIngestKeyBody);
  return c.json(await mintIngestKey(c, a, projectId, kind), 201);
});

projects.delete("/:id/keys/:keyId", async (c) => {
  const a = await requireAccount(c, { ownerOnly: true });
  const deps = c.var.deps;
  const r = await deps.directory.revokeIngestKey(a.accountId, c.req.param("keyId"), deps.now());
  if (!r || r.projectId !== c.req.param("id")) throw notFound("We couldn't find this key.");
  const record: IngestKeyRecord = {
    accountId: a.accountId,
    projectId: r.projectId,
    revoked: true,
    keyId: c.req.param("keyId"),
  };
  await upstream(c, "turn off the key", () => deps.keys.put(r.hash, JSON.stringify(record)));
  return c.json({ revoked: true, stopsWithinS: REVOKE_PROPAGATION_S });
});

// ------------------------------------------------------------------ webhook signing secrets, per key and tool

const HookSecretBody = z.object({ secret: z.string().trim().min(8).max(256) });

/**
 * Saves (or, with null, removes) a tool's signing secret on an ingest key: Stripe's whsec_…,
 * Sentry's client secret, or one the owner chose for GitHub, Grafana, Checkly or generic. Ingest
 * then refuses deliveries for that tool that are not signed with it. Write-only: never echoed.
 */
async function setHookSecret(c: Ctx, secret: string | null) {
  const a = await requireAccount(c, { ownerOnly: true });
  const deps = c.var.deps;
  const source = HookSource.safeParse(c.req.param("source"));
  if (!source.success) throw notFound("Pagerless does not know this tool.");
  const k = await deps.directory.getIngestKey(a.accountId, c.req.param("keyId") ?? "");
  if (!k || k.projectId !== c.req.param("id")) throw notFound("We couldn't find this key.");
  if (k.revokedAt !== null) throw new ApiError("conflict", "This key is turned off. Use a current key.");
  const raw = await upstream(c, "read the key", () => deps.keys.get(k.hash));
  const current = IngestKeyRecord.safeParse(raw === null ? null : JSON.parse(raw));
  if (!current.success) throw new ApiError("internal", "This key could not be read. Create a new key.");
  const hookSecrets = { ...current.data.hookSecrets };
  if (secret === null) delete hookSecrets[source.data];
  else hookSecrets[source.data] = secret;
  const { hookSecrets: _old, ...rest } = current.data;
  const next: IngestKeyRecord = Object.keys(hookSecrets).length > 0 ? { ...rest, hookSecrets } : rest;
  await upstream(c, "save the secret", () => deps.keys.put(k.hash, JSON.stringify(next)));
  return c.json({ source: source.data, saved: secret !== null, takesEffectWithinS: REVOKE_PROPAGATION_S });
}

projects.put("/:id/keys/:keyId/hook-secrets/:source", async (c) => {
  const { secret } = await readJson(c, HookSecretBody);
  return setHookSecret(c, secret);
});
projects.delete("/:id/keys/:keyId/hook-secrets/:source", (c) => setHookSecret(c, null));

// ------------------------------------------------------------------ API tokens for agents (MCP + REST)

export const tokens = new Hono<AppEnv>();

tokens.get("/", async (c) => {
  const a = await requireAccount(c, { ownerOnly: true });
  return c.json({ tokens: await c.var.deps.directory.listApiTokens(a.accountId) });
});

tokens.post("/", async (c) => {
  const a = await requireAccount(c, { ownerOnly: true });
  const deps = c.var.deps;
  const { name } = await readJson(c, z.object({ name: z.string().trim().min(1).max(60) }));
  const token = newSecret(API_TOKEN_PREFIX, deps.random);
  const at = deps.now();
  const id = newId("tok", at, deps.random);
  await deps.directory.createApiToken({
    id,
    hash: await sha256Hex(token),
    accountId: a.accountId,
    name,
    createdBy: a.actor,
    at,
  });
  return c.json({ token, id, name, createdAt: at }, 201);
});

tokens.delete("/:id", async (c) => {
  const a = await requireAccount(c, { ownerOnly: true });
  const ok = await c.var.deps.directory.revokeApiToken(a.accountId, c.req.param("id"), c.var.deps.now());
  if (!ok) throw notFound("We couldn't find this token.");
  return c.json({ revoked: true });
});

// ------------------------------------------------------------------ plan and weekly report

export const plan = new Hono<AppEnv>();

plan.post("/checkout", () => {
  throw new ApiError("not_implemented", "Upgrades aren't available yet. You're on the free plan for now.");
});

plan.get("/", async (c) => {
  const a = await requireAccount(c, { humanOnly: true });
  const deps = c.var.deps;
  const p = await planOf(c, a.accountId);
  const [people, apps] = await Promise.all([
    upstream(c, "load people", () => deps.account(a.accountId).listPeople()),
    deps.directory.listProjects(a.accountId),
  ]);
  return c.json({
    plan: p,
    people: { used: people.length, limit: PLAN_LIMITS[p].people },
    apps: apps.length,
    limits: PLAN_LIMITS[p],
    usage: { people: people.length, apps: apps.length },
    // D-8 / task 17: the monthly helper allowance is not decided yet.
    helperAllowance: { perMonth: null },
    calls: "Phone calls use your own Twilio account, so we never mark them up.",
  });
});

export const report = new Hono<AppEnv>();

const WEEK_MS = 7 * 24 * 3600_000;

report.get("/weekly", async (c) => {
  const a = await requireAccount(c);
  const to = c.var.deps.now();
  const acc = c.var.deps.account(a.accountId);
  const [stats, resolved] = await Promise.all([
    upstream(c, "load the weekly report", () => acc.weekStats(to - WEEK_MS, to)),
    loadResolved(c, acc),
  ]);
  const view: WeeklyView = {
    fixed: stats.fixedByHelper,
    needed: stats.neededYou,
    ...outcomes(stats, resolvedIn(resolved, to - WEEK_MS, to)),
    secondsSpent: stats.humanSeconds,
  };
  return c.json({ ...view, report: stats });
});

// ------------------------------------------------------------------ audit

export const audit = new Hono<AppEnv>();

/** Checks the account's tamper-evident audit chain. People in the account only (not API tokens). */
audit.get("/verify", async (c) => {
  const a = await requireAccount(c, { humanOnly: true });
  const { ok, brokenAt } = await upstream(c, "check the audit log", () =>
    c.var.deps.account(a.accountId).verifyAudit(),
  );
  return c.json({ ok, brokenAt });
});

// ------------------------------------------------------------------ me

export const me = new Hono<AppEnv>();

me.get("/", async (c) => {
  const { user } = requireUser(c);
  const { directory } = c.var.deps;
  const [accounts, passkeys] = await Promise.all([directory.listMemberships(user.id), directory.listPasskeys(user.id)]);
  // The selected account (header or first) gives the web app's `person` and `account`.
  const wanted = c.req.header(ACCOUNT_HEADER);
  const m = (wanted ? accounts.find((x) => x.accountId === wanted) : accounts[0]) ?? null;
  const person = m
    ? ((await upstream(c, "load your details", () => c.var.deps.account(m.accountId).listPeople())).find(
        (p) => p.id === m.personId,
      ) ?? null)
    : null;
  return c.json({
    user,
    accounts,
    passkeys: passkeys.map(publicPasskey),
    person,
    account: m ? { id: m.accountId, name: m.accountName } : null,
    hasPasskey: passkeys.length > 0,
  });
});

me.delete("/passkeys/:id", async (c) => {
  const { user } = requireUser(c);
  const deps = c.var.deps;
  const id = c.req.param("id");
  const pk = await deps.directory.getPasskey(id);
  if (!pk || pk.userId !== user.id) throw notFound("We couldn't find this passkey.");
  await removePasskeyEverywhere(deps, id, await deps.directory.listMemberships(user.id));
  await deps.directory.deletePasskey(user.id, id);
  return c.json({ removed: true });
});

export const signOut = async (c: Ctx) => {
  const p = requireUser(c);
  await endSession(c, p.sessionHash);
  return c.json({ ok: true, signedOut: true });
};
me.post("/logout", signOut);
