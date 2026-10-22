import { DurableObject, WorkerEntrypoint } from "cloudflare:workers";
import {
  type Action,
  type AlertSettings,
  type Channel,
  type Connector,
  type ConnectorContext,
  type DeliveryRecord,
  type DeliveryRequest,
  type DeliveryResult,
  type EscalationClaim,
  NotSupported,
  type Person,
  type Problem,
  type ProblemRate,
  type ProblemTraffic,
  type Version,
  type WeekStats,
} from "@pagerless/schema";
import { createFlows, type FlowsEnv } from "../src/index.js";

/**
 * Test worker: the real Workflow classes, wired to in-memory fakes of the contract.
 * - FakeAccount: AccountApi subset the flows call, plus test hooks (seed, state).
 * - FakeDeliver: DeliverApi over a service binding; records into FakeAccount, fails scripted channels.
 * - FakeHost: a tiny Vercel-like host over HTTP; the fake connector talks to it through ctx.fetch.
 */

export type Script = {
  /** Channel IDs whose delivery fails. */
  failChannels?: string[];
  /** Channel IDs whose first delivery fails, then works. */
  failOnceChannels?: string[];
  /** Channel IDs whose DELIVER.test fails. */
  failTestChannels?: string[];
  /** Ack the problem (by the person reached) after this many successful deliveries. */
  ackAfterSends?: number;
  /** getProblemRate returns these counts in order (last one repeats). */
  rates?: number[];
  /**
   * getProblemTraffic: successful requests / heartbeats per call, in order (last one repeats).
   * Errors come from `rates`. Default: 10 requests per call (traffic is flowing).
   */
  traffic?: Array<{ requests: number; heartbeats?: number }>;
  /** getProblemTraffic.requestMetrics (default true). */
  requestMetrics?: boolean;
  stats?: WeekStats;
  /** getAlertSettings throws. */
  alertsUnavailable?: boolean;
  /** recordDelivery throws (paging must go on). */
  recordFails?: boolean;
  /** What claimEscalation reports the upgraded tell already reached (core tracks it for real). */
  alreadyReached?: Array<{ personId: string; channelKind: Channel["kind"] }>;
};

export type Seed = {
  problem: Problem;
  people: Person[];
  channels: Channel[];
  action?: Action;
  script?: Script;
  /** Account alert settings returned by getAlertSettings (default: none). */
  alerts?: AlertSettings;
  /** projectName for the problem's project (default: unknown). "throw" = the read fails. */
  app?: string | "throw";
};

export type State = Seed & {
  deliveries: Array<{
    personId: string;
    channelId: string;
    kind: Channel["kind"];
    level: string;
    title: string;
    body: string;
    buttons: DeliveryRequest["buttons"];
    actionId: string | null;
    ok: boolean;
  }>;
  actionStates: Action["state"][];
  rateCalls: number;
  tests: string[];
  reopened: string[];
  resolved: string[];
  /** What Escalate reported through recordDelivery. */
  records: Array<DeliveryRecord & { problemId: string }>;
  /** Escalation claim per problem, like AccountDO (B1). */
  claims?: Record<string, { runId: string; level: "wake" | "tell"; until: number }>;
};

export class FakeAccount extends DurableObject {
  private async load(): Promise<State> {
    const s = await this.ctx.storage.get<State>("s");
    if (!s) throw new Error("FakeAccount not seeded");
    return s;
  }
  private save(s: State) {
    return this.ctx.storage.put("s", s);
  }

  async seed(seed: Seed): Promise<void> {
    await this.save({
      ...seed,
      deliveries: [],
      actionStates: [],
      rateCalls: 0,
      tests: [],
      reopened: [],
      resolved: [],
      records: [],
    });
  }
  async state(): Promise<State> {
    return this.load();
  }

  async getProblem(id: string): Promise<Problem | null> {
    const s = await this.load();
    return s.problem.id === id ? s.problem : null;
  }
  async listPeople(): Promise<Person[]> {
    return (await this.load()).people;
  }
  async listChannels(): Promise<Channel[]> {
    return (await this.load()).channels;
  }
  async upsertChannel(c: Channel): Promise<Channel> {
    const s = await this.load();
    s.channels = [...s.channels.filter((x) => x.id !== c.id), c];
    await this.save(s);
    return c;
  }
  /** Called by FakeDeliver.test. */
  async recordTest(channel: Channel): Promise<DeliveryResult> {
    const s = await this.load();
    const ok = !(s.script?.failTestChannels ?? []).includes(channel.id);
    s.tests.push(channel.id);
    await this.save(s);
    return ok ? { ok: true, at: Date.now() } : { ok: false, error: "Slack says the app was removed", at: Date.now() };
  }
  async ack(problemId: string, personId: string): Promise<Problem> {
    const s = await this.load();
    if (s.problem.id !== problemId) throw new Error("no problem");
    s.problem = { ...s.problem, state: "acked", ackedBy: personId, ackedAt: Date.now() };
    await this.save(s);
    return s.problem;
  }
  async resolve(problemId: string, _actor: string, summary: string): Promise<Problem> {
    const s = await this.load();
    s.problem = { ...s.problem, state: "resolved", resolvedAt: Date.now(), summary };
    s.resolved.push(problemId);
    await this.save(s);
    return s.problem;
  }
  async reopen(problemId: string, _actor: string, reason: string): Promise<Problem> {
    const s = await this.load();
    s.problem = { ...s.problem, state: "open", ackedAt: null, ackedBy: null };
    s.reopened.push(`${problemId}: ${reason}`);
    await this.save(s);
    return s.problem;
  }
  /** AccountProblemsApi.listActions: the seeded action, if it belongs to this problem. */
  async listActions(problemId: string): Promise<Action[]> {
    const s = await this.load();
    return s.action && s.action.problemId === problemId ? [s.action] : [];
  }
  async getAction(id: string): Promise<Action | null> {
    const s = await this.load();
    return s.action?.id === id ? s.action : null;
  }
  async setActionState(actionId: string, state: Action["state"], result?: Action["result"]): Promise<Action> {
    const s = await this.load();
    if (!s.action || s.action.id !== actionId) throw new Error("no action");
    s.action = { ...s.action, state, result: result ?? s.action.result };
    s.actionStates.push(state);
    // Mirrors core: a running fix owns the problem, so escalation stops.
    if (state === "running") s.problem = { ...s.problem, state: "fixing" };
    await this.save(s);
    return s.action;
  }
  async getProblemRate(problemId: string, windowS: number): Promise<ProblemRate> {
    const s = await this.load();
    const rates = s.script?.rates ?? [0];
    const count = rates[Math.min(s.rateCalls, rates.length - 1)] ?? 0;
    s.rateCalls += 1;
    await this.save(s);
    return { problemId, windowS, count, perMinute: (count * 60) / windowS, at: Date.now() };
  }
  async getProblemTraffic(problemId: string, windowS: number): Promise<ProblemTraffic> {
    const s = await this.load();
    const i = s.rateCalls;
    const rates = s.script?.rates ?? [0];
    const errors = rates[Math.min(i, rates.length - 1)] ?? 0;
    const traffic = s.script?.traffic ?? [{ requests: 10 }];
    const t = traffic[Math.min(i, traffic.length - 1)] ?? { requests: 0 };
    s.rateCalls += 1;
    await this.save(s);
    return {
      problemId,
      windowS,
      errors,
      requests: t.requests,
      heartbeats: t.heartbeats ?? 0,
      requestMetrics: s.script?.requestMetrics ?? true,
      at: Date.now(),
    };
  }
  async weekStats(fromMs: number, toMs: number): Promise<WeekStats> {
    const s = await this.load();
    return s.script?.stats ?? { fromMs, toMs, problems: 0, fixedByHelper: 0, told: 0, neededYou: 0, humanSeconds: 0 };
  }

  async projectName(projectId: string): Promise<string | null> {
    const s = await this.load();
    if (s.app === "throw") throw new Error("account unavailable");
    return projectId === s.problem.projectId ? (s.app ?? null) : null;
  }

  async getAlertSettings(): Promise<AlertSettings> {
    const s = await this.load();
    if (s.script?.alertsUnavailable) throw new Error("settings store down");
    return s.alerts ?? { quietHours: null, wakeFor: [], morningSummary: null };
  }
  /** AccountEscalationApi, same rules as AccountDO. */
  async claimEscalation(
    problemId: string,
    runId: string,
    level: "wake" | "tell",
    leaseMs: number,
  ): Promise<EscalationClaim> {
    const s = await this.load();
    const claims = s.claims ?? {};
    const held = claims[problemId];
    const now = Date.now();
    const takes = !held || held.runId === runId || held.until <= now || (level === "wake" && held.level === "tell");
    if (!takes) return { go: false, holder: held.runId };
    claims[problemId] = { runId, level, until: now + leaseMs };
    s.claims = claims;
    await this.save(s);
    const upgrade = held && held.runId !== runId && level === "wake" && held.level === "tell";
    return { go: true, holder: runId, ...(upgrade ? { alreadyReached: s.script?.alreadyReached ?? [] } : {}) };
  }
  async releaseEscalation(problemId: string, runId: string): Promise<void> {
    const s = await this.load();
    if (s.claims?.[problemId]?.runId === runId) {
      delete s.claims[problemId];
      await this.save(s);
    }
  }

  /** AccountProblemsApi.recordDelivery: idempotent by key, like AccountDO. */
  async recordDelivery(problemId: string, d: DeliveryRecord): Promise<void> {
    const s = await this.load();
    if (s.script?.recordFails) throw new Error("account unavailable");
    if (d.key !== undefined && s.records.some((r) => r.key === d.key)) return;
    s.records.push({ ...d, problemId });
    await this.save(s);
  }

  /** Called by FakeDeliver. */
  async recordSend(req: DeliveryRequest): Promise<DeliveryResult> {
    const s = await this.load();
    const id = req.channel.id;
    const failOnce = (s.script?.failOnceChannels ?? []).includes(id) && !s.deliveries.some((d) => d.channelId === id);
    const ok = !failOnce && !(s.script?.failChannels ?? []).includes(id);
    s.deliveries.push({
      personId: req.person.id,
      channelId: req.channel.id,
      kind: req.channel.kind,
      level: req.level,
      title: req.title,
      body: req.body,
      buttons: req.buttons,
      actionId: req.actionId ?? null,
      ok,
    });
    const okCount = s.deliveries.filter((d) => d.ok).length;
    if (
      ok &&
      s.script?.ackAfterSends !== undefined &&
      okCount >= s.script.ackAfterSends &&
      s.problem.state === "open"
    ) {
      s.problem = { ...s.problem, state: "acked", ackedBy: req.person.id, ackedAt: Date.now() };
    }
    await this.save(s);
    return ok
      ? { ok: true, providerId: `fake_${s.deliveries.length}`, at: Date.now() }
      : { ok: false, error: "channel revoked", at: Date.now() };
  }
}

type TestEnv = FlowsEnv & { HOST: DurableObjectNamespace };

export class FakeDeliver extends WorkerEntrypoint<TestEnv> {
  private account(accountId: string): FakeAccount {
    return this.env.ACCOUNT.get(this.env.ACCOUNT.idFromName(accountId)) as unknown as FakeAccount;
  }
  async send(req: DeliveryRequest): Promise<DeliveryResult> {
    return this.account(req.accountId).recordSend(req);
  }
  /** Fails without accountId, like real deliver does for channels that use customer secrets. */
  async testChannel(input: { channel: Channel; person: Person; accountId?: string }): Promise<DeliveryResult> {
    if (!input.accountId) return { ok: false, error: "no account: customer secrets can't resolve", at: Date.now() };
    return this.account(input.accountId).recordTest(input.channel);
  }
}

type HostState = { versions: Version[]; calls: string[]; replicas: number };

/** One fake host per resource (DO named by resource). Requires the test token. */
export class FakeHost extends DurableObject {
  override async fetch(req: Request): Promise<Response> {
    if (req.headers.get("authorization") !== "Bearer tok-test") return new Response("unauthorized", { status: 401 });
    const url = new URL(req.url);
    const s = (await this.ctx.storage.get<HostState>("h")) ?? {
      versions: [
        { id: "v1", createdAt: 1000, label: "3:01 update", live: false },
        { id: "v2", createdAt: 2000, label: "3:08 update", live: true },
      ],
      calls: [],
      replicas: 1,
    };
    let body: unknown = { ok: true, detail: "done" };
    if (url.pathname === "/versions") body = s.versions;
    else if (url.pathname === "/undo") {
      const to = url.searchParams.get("to");
      s.calls.push(`undo:${to}`);
      s.versions = s.versions.map((v) => ({ ...v, live: v.id === to }));
    } else if (url.pathname === "/restart") {
      s.calls.push("restart");
      // Like Cloud Run with traffic pinned to an old revision: the host says no.
      if ((url.searchParams.get("resource") ?? "").startsWith("pinned")) {
        body = { ok: false, detail: "traffic is pinned to an old revision" };
      }
    } else if (url.pathname === "/scale") {
      const f = Number(url.searchParams.get("factor"));
      s.calls.push(`scale:${f}`);
      s.replicas *= f;
    } else if (url.pathname === "/state") body = s;
    await this.ctx.storage.put("h", s);
    return Response.json(body);
  }
}

async function hostCall<T>(ctx: ConnectorContext, path: string, resource: string, q = ""): Promise<T> {
  const res = await ctx.fetch(`https://fake-host.test${path}?resource=${encodeURIComponent(resource)}${q}`, {
    method: path === "/versions" ? "GET" : "POST",
    headers: { authorization: `Bearer ${ctx.accessToken}` },
  });
  if (!res.ok) throw new Error(`fake host ${res.status}`);
  return (await res.json()) as T;
}

const fakeConnector: Connector = {
  hostId: "fake",
  capabilities: { undo: true, restart: true, scale: true, events: false },
  listVersions: (ctx, r) => hostCall<Version[]>(ctx, "/versions", r),
  undo: (ctx, r, to) => hostCall(ctx, "/undo", r, `&to=${encodeURIComponent(to)}`),
  restart: (ctx, r) => hostCall(ctx, "/restart", r),
  scale: (ctx, r, f) => hostCall(ctx, "/scale", r, `&factor=${f}`),
};

const unsupported = (op: string) => () => Promise.reject(new NotSupported("lovable", op));
const noApiConnector: Connector = {
  hostId: "lovable",
  capabilities: { undo: false, restart: false, scale: false, events: false },
  listVersions: unsupported("listVersions"),
  undo: unsupported("undo"),
  restart: unsupported("restart"),
  scale: unsupported("scale"),
};

/** A database host: undo goes to a point in time (same fake host underneath). */
const pointInTimeConnector: Connector = { ...fakeConnector, hostId: "neon" };

const testConnectors = new Map([fakeConnector, noApiConnector, pointInTimeConnector].map((c) => [c.hostId, c]));

export const { EscalateWorkflow, FixWorkflow, DigestWorkflow, ChannelCheckWorkflow } = createFlows((env) => ({
  getConnector: (hostId) => testConnectors.get(hostId),
  // Route the connector's HTTP to the FakeHost DO for the resource.
  fetch: async (input, init) => {
    const req = new Request(input, init);
    const resource = new URL(req.url).searchParams.get("resource") ?? "default";
    const ns = (env as TestEnv).HOST;
    return ns.get(ns.idFromName(resource)).fetch(req);
  },
}));

export default {
  fetch: () => new Response("pagerless flows test worker"),
};
