import { env } from "cloudflare:workers";
import { FakeAccount } from "@pagerless/mcp/testing";
import {
  AccountError,
  type AccountSettings,
  type Action,
  type ApprovalChallenge,
  type ApprovalProof,
  type Channel,
  type CheckInEdit,
  type CheckInView,
  type DeliverApi,
  type DeliveryRequest,
  type DeliveryResult,
  type HostConnection,
  type IngestResult,
  type PasskeyCredential,
  type Person,
  type PolicyPreset,
  type PolicyRule,
  PRESETS,
  type Problem,
  type QueueMessage,
  type ServiceFacts,
  type ServiceSignal,
  type WeekStats,
} from "@pagerless/schema";
import { verifyAuthenticationResponse } from "@simplewebauthn/server";
import { createApp, type RateLimiter } from "../src/app.js";
import { b64url, fromB64url } from "../src/crypto.js";
import { type Deps, depsFromEnv, type Env } from "../src/env.js";

export const WEB = "http://localhost:5180";
export const API = "http://localhost:8787";

/**
 * In-memory AccountDO for api tests: the MCP FakeAccount plus people, channels, rules, passkeys,
 * secrets and an approval flow that verifies passkey assertions the way AccountDO must
 * (challenge bound to one action, single use, signature checked against the person's passkey).
 */
export class ApiFakeAccount extends FakeAccount {
  people: Person[] = [];
  channelList: Channel[] = [];
  passkeys: PasskeyCredential[] = [];
  secrets = new Map<string, string>();
  challenges = new Map<string, { challenge: string; personId: string; used: boolean }>();
  approvals: Array<{ actionId: string; personId: string; proof: ApprovalProof }> = [];
  acks: Array<{ problemId: string; personId: string }> = [];
  stats: WeekStats | null = null;
  rpId = "localhost";
  timeZone: string | null = null;
  checkIns: CheckInView[] = [];

  facts: ServiceFacts[] = [];
  activity: Array<ServiceSignal & { projectId: string }> = [];
  activityCalls: Array<{ projectId: string; services: string[]; limit: number | undefined }> = [];

  async serviceFacts(projectId: string): Promise<ServiceFacts[]> {
    return this.facts.filter((f) => f.projectId === projectId);
  }
  async serviceActivity(projectId: string, services: string[], limit?: number): Promise<ServiceSignal[]> {
    this.activityCalls.push({ projectId, services, limit });
    const names = new Set(services);
    return this.activity
      .filter((s) => s.projectId === projectId && names.has(s.service))
      .sort((a, b) => b.at - a.at)
      .slice(0, limit)
      .map(({ projectId: _, ...s }) => s);
  }

  async listCheckIns(projectId?: string): Promise<CheckInView[]> {
    return this.checkIns.filter((v) => projectId === undefined || v.projectId === projectId);
  }

  async setCheckIn(projectId: string, slug: string, edit: CheckInEdit, _personId: string): Promise<CheckInView> {
    const view: CheckInView = {
      projectId,
      slug,
      name: edit.name ?? slug,
      expectEverySeconds: edit.expectEverySeconds ?? null,
      cron: edit.cron ?? null,
      tz: edit.tz ?? null,
      graceSeconds: edit.graceSeconds ?? 300,
      level: edit.level ?? "tell",
      editedInApp: true,
      paused: edit.paused ?? false,
      createdAt: 0,
      lastAt: null,
      lastStatus: null,
      lastDurationMs: null,
      nextDueAt: null,
      state: edit.paused ? "paused" : "new",
      problemId: null,
    };
    this.checkIns = [...this.checkIns.filter((v) => !(v.projectId === projectId && v.slug === slug)), view];
    return view;
  }

  async removeCheckIn(projectId: string, slug: string, _personId: string): Promise<void> {
    const before = this.checkIns.length;
    this.checkIns = this.checkIns.filter((v) => !(v.projectId === projectId && v.slug === slug));
    if (this.checkIns.length === before) throw new AccountError("not_found", `check-in ${slug} not found`);
  }

  async getSettings(): Promise<AccountSettings> {
    return { timeZone: this.timeZone };
  }
  async setTimeZone(timeZone: string, _personId: string): Promise<AccountSettings> {
    this.timeZone = timeZone;
    return { timeZone };
  }

  override async listPeople(): Promise<Person[]> {
    return this.people;
  }
  override async upsertPerson(p?: Person): Promise<Person> {
    if (!p) throw new Error("person required");
    this.people = [...this.people.filter((x) => x.id !== p.id), p];
    return p;
  }
  override async listChannels(): Promise<Channel[]> {
    return this.channelList;
  }
  override async upsertChannel(c?: Channel): Promise<Channel> {
    if (!c) throw new Error("channel required");
    this.channelList = [...this.channelList.filter((x) => x.id !== c.id), c];
    return c;
  }
  override async setRule(rule: PolicyRule): Promise<PolicyRule[]> {
    this.rules = [...this.rules.filter((r) => r.kind !== rule.kind), rule];
    return this.rules;
  }
  override async applyPreset(preset: PolicyPreset): Promise<PolicyRule[]> {
    this.rules = PRESETS[preset];
    return this.rules;
  }
  override async ack(problemId?: string, personId?: string): Promise<Problem> {
    const p = this.problems.get(problemId ?? "");
    if (!p) throw new AccountError("not_found", "no problem");
    this.acks.push({ problemId: p.id, personId: personId ?? "" });
    return { ...p, state: "acked", ackedBy: personId ?? null };
  }
  connections: HostConnection[] = [];
  async upsertConnection(c: HostConnection): Promise<HostConnection> {
    this.connections = [...this.connections.filter((x) => x.id !== c.id), c];
    return c;
  }
  async listConnections(projectId?: string): Promise<HostConnection[]> {
    return this.connections.filter((x) => !projectId || x.projectId === projectId);
  }
  async removeConnection(id: string): Promise<void> {
    this.connections = this.connections.filter((x) => x.id !== id);
  }
  async connectionAccessToken(id: string): Promise<string> {
    const c = this.connections.find((x) => x.id === id);
    if (!c) throw new AccountError("not_found", "no connection");
    return this.resolveSecret(c.secretRef);
  }

  ingested: QueueMessage[] = [];
  override async ingest(messages?: QueueMessage[]): Promise<IngestResult> {
    this.ingested.push(...(messages ?? []));
    return { opened: [], updated: [], ignored: 0 };
  }

  override async weekStats(): Promise<WeekStats> {
    if (!this.stats) throw new Error("no stats");
    return this.stats;
  }

  async addPasskey(c: PasskeyCredential): Promise<void> {
    this.passkeys.push(c);
  }
  async listPasskeys(personId: string) {
    return this.passkeys.filter((p) => p.personId === personId).map(({ publicKey: _, ...rest }) => rest);
  }
  async removePasskey(personId: string, id: string): Promise<void> {
    this.passkeys = this.passkeys.filter((p) => !(p.personId === personId && p.id === id));
  }
  async putSecret(name: string, scope: string, value: string): Promise<string> {
    const ref = `secret:${name}:${scope}`;
    this.secrets.set(ref, value);
    return ref;
  }
  async resolveSecret(ref: string): Promise<string> {
    const v = this.secrets.get(ref);
    if (v === undefined) throw new AccountError("not_found", "no secret");
    return v;
  }

  override async requestApproval(actionId?: string, personId?: string): Promise<ApprovalChallenge> {
    const a = this.actions.get(actionId ?? "");
    if (!a) throw new AccountError("not_found", "no action");
    const challenge = b64url(crypto.getRandomValues(new Uint8Array(32)));
    this.challenges.set(actionId ?? "", { challenge, personId: personId ?? "", used: false });
    return { actionId: a.id, challenge, expiresAt: 2_000_000_000_000 };
  }

  override async approve(actionId: string, personId: string, proof: ApprovalProof): Promise<Action> {
    const a = this.actions.get(actionId);
    if (!a) throw new AccountError("not_found", "no action");
    if (proof.method !== "passkey") throw new AccountError("passkey_required", "passkey needed");
    const ch = this.challenges.get(actionId);
    if (!ch || ch.personId !== personId) throw new AccountError("approval_missing", "ask first");
    if (ch.used) throw new AccountError("approval_replayed", "used");
    const cred = this.passkeys.find((p) => p.id === proof.credentialId && p.personId === personId);
    if (!cred) throw new AccountError("proof_invalid", "unknown credential");
    const sent = JSON.parse(new TextDecoder().decode(fromB64url(proof.clientDataJSON))) as { challenge: string };
    if (sent.challenge !== ch.challenge) throw new AccountError("approval_mismatch", "other challenge");
    const r = await verifyAuthenticationResponse({
      response: {
        id: proof.credentialId,
        rawId: proof.credentialId,
        type: "public-key",
        clientExtensionResults: {},
        response: {
          clientDataJSON: proof.clientDataJSON,
          authenticatorData: proof.authenticatorData,
          signature: proof.signature,
        },
      },
      expectedChallenge: ch.challenge,
      expectedOrigin: [WEB, API],
      expectedRPID: this.rpId,
      credential: { id: cred.id, publicKey: fromB64url(cred.publicKey), counter: cred.counter },
      requireUserVerification: true,
    }).catch(() => ({ verified: false }));
    if (!r.verified) throw new AccountError("proof_invalid", "bad signature");
    ch.used = true;
    this.approvals.push({ actionId, personId, proof });
    const next = { ...a, state: "approved" as const, approval: { personId, at: 1, method: "passkey" as const } };
    this.actions.set(actionId, next);
    return next;
  }
}

export class FakeDeliver implements DeliverApi {
  sent: DeliveryRequest[] = [];
  tests: Array<{ channel: Channel; person: Person; accountId: string | undefined }> = [];
  fail = false;
  async send(req: DeliveryRequest): Promise<DeliveryResult> {
    if (this.fail) return { ok: false, error: "down", at: 1 };
    this.sent.push(req);
    return { ok: true, providerId: `msg_${this.sent.length}`, at: 1 };
  }
  async testChannel({
    channel,
    person,
    accountId,
  }: {
    channel: Channel;
    person: Person;
    accountId?: string;
  }): Promise<DeliveryResult> {
    this.tests.push({ channel, person, accountId });
    return { ok: true, at: 1_234 };
  }
  /** Deprecated in the contract; pl-deliver no longer serves it. */
  async test(): Promise<DeliveryResult> {
    throw new Error("use testChannel");
  }
  /** The newest sign-in link's token. */
  lastLinkToken(): string {
    const link = this.sent.at(-1)?.deepLink ?? "";
    return new URL(link).searchParams.get("token") ?? "";
  }
}

export type FetchCall = { url: string; init: RequestInit | undefined };

export function harness(
  opts: {
    oauth?: boolean;
    fetch?: (url: string, init?: RequestInit) => Promise<Response>;
    mcpLimiter?: RateLimiter;
  } = {},
) {
  const accounts = new Map<string, ApiFakeAccount>();
  const deliver = new FakeDeliver();
  const ingestCalls: Request[] = [];
  const fetchCalls: FetchCall[] = [];
  const clock = { t: 1_800_000_000_000 };
  const testEnv: Env = {
    ...(env as unknown as Env),
    API_ORIGIN: API,
    WEB_ORIGINS: WEB,
    RP_ID: "localhost",
    ...(opts.oauth
      ? {
          GOOGLE_CLIENT_ID: "g-id",
          GOOGLE_CLIENT_SECRET: "g-secret",
          GITHUB_CLIENT_ID: "gh-id",
          GITHUB_CLIENT_SECRET: "gh-secret",
        }
      : {}),
  };
  const account = (id: string): ApiFakeAccount => {
    let a = accounts.get(id);
    if (!a) {
      a = new ApiFakeAccount(() => clock.t);
      accounts.set(id, a);
    }
    return a;
  };
  const app = createApp({
    deps: (e): Deps => ({
      ...depsFromEnv(e),
      account: (id) => account(id) as unknown as ReturnType<Deps["account"]>,
      deliver,
      ingest: {
        fetch: async (input: RequestInfo | URL, init?: RequestInit) => {
          ingestCalls.push(new Request(input, init));
          return new Response(JSON.stringify({ accepted: 1 }), { status: 202 });
        },
        connect: () => {
          throw new Error("no sockets");
        },
      } as unknown as Fetcher,
      fetch: async (input, init) => {
        const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
        fetchCalls.push({ url, init });
        if (!opts.fetch) throw new Error(`unexpected fetch ${url}`);
        return opts.fetch(url, init);
      },
      now: () => clock.t,
    }),
    ...(opts.mcpLimiter ? { mcpLimiter: () => opts.mcpLimiter } : {}),
  });

  /** A tiny browser: keeps cookies, sends Origin on writes like a real one does. */
  const jar = new Map<string, string>();
  async function req(
    method: string,
    path: string,
    o: { json?: unknown; form?: Record<string, string>; headers?: Record<string, string>; origin?: string | null } = {},
  ): Promise<Response> {
    const headers = new Headers(o.headers);
    if (jar.size && !headers.has("cookie")) headers.set("cookie", [...jar].map(([k, v]) => `${k}=${v}`).join("; "));
    if (method !== "GET" && o.origin !== null && !headers.has("origin")) headers.set("origin", o.origin ?? WEB);
    let body: BodyInit | undefined;
    if (o.json !== undefined) {
      headers.set("content-type", "application/json");
      body = JSON.stringify(o.json);
    } else if (o.form) {
      headers.set("content-type", "application/x-www-form-urlencoded");
      body = new URLSearchParams(o.form).toString();
    }
    const res = await app.request(`${API}${path}`, { method, headers, body, redirect: "manual" }, testEnv);
    for (const sc of res.headers.getSetCookie()) {
      const [pair] = sc.split(";");
      const [k, ...v] = (pair ?? "").split("=");
      if (!k) continue;
      if (/max-age=0/i.test(sc) || v.join("=") === "") jar.delete(k.trim());
      else jar.set(k.trim(), v.join("="));
    }
    return res;
  }

  /** Signs in by email link and returns the account context. */
  async function signIn(email: string) {
    await req("POST", "/v1/auth/email/start", { json: { email } });
    const res = await req("POST", "/v1/auth/email/verify", { json: { token: deliver.lastLinkToken() } });
    if (res.status !== 200) throw new Error(`sign-in failed ${res.status} ${await res.text()}`);
    const me = (await (await req("GET", "/v1/me")).json()) as {
      user: { id: string };
      accounts: Array<{ accountId: string; personId: string; role: string }>;
    };
    const first = me.accounts[0];
    if (!first) throw new Error("no account");
    return { userId: me.user.id, accountId: first.accountId, personId: first.personId, acc: account(first.accountId) };
  }

  return { app, env: testEnv, accounts, account, deliver, ingestCalls, fetchCalls, clock, jar, req, signIn };
}

let seq = 0;
/** Unique emails: the directory DO persists across tests in a file. */
export function email(name = "maya"): string {
  seq += 1;
  return `${name}.${Date.now().toString(36)}.${seq}@example.com`;
}
