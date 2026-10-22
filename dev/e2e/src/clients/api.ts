import {
  Action,
  Channel,
  HomeView,
  Person,
  PolicyRule,
  Problem,
  ProblemView,
  TimelineItem,
  WeekStats,
} from "@pagerless/schema";
import { z } from "zod";
import { urls } from "../config.js";
import { Http, type HttpFailure } from "../http.js";

/**
 * cloud/api as a native client sees it (`Authorization: Bearer pls_…`, no Origin header), using the
 * routes cloud/api serves and apps/ios Endpoints.swift calls. Responses are validated with the
 * shared schemas from @pagerless/schema.
 */

export type ProblemDetail = ProblemView;

export const AuditVerify = z.object({ ok: z.boolean(), brokenAt: z.number().int().nullable() });

const Me = z.looseObject({
  user: z.looseObject({ id: z.string(), email: z.string() }),
  accounts: z.array(z.looseObject({ accountId: z.string() })),
  passkeys: z.array(z.looseObject({ id: z.string() })),
});

const NativeSession = z.looseObject({
  session: z.object({ token: z.string().min(8), personId: z.string().nullable() }),
});

export class Api {
  readonly http: Http;
  constructor(
    private readonly token: string | null,
    base = urls.api,
    doFetch: typeof fetch = fetch,
  ) {
    this.http = new Http({
      base,
      owner: "cloud/api",
      fetch: doFetch,
      headers: (): Record<string, string> => (this.token ? { authorization: `Bearer ${this.token}` } : {}),
    });
  }

  // ---- auth (email link; the link lands in Mailpit) ----
  startEmailLink(email: string) {
    return this.http.post("/v1/auth/email/start", z.looseObject({ sent: z.literal(true) }), { email });
  }
  async verifyEmailLink(token: string): Promise<{ token: string; personId: string | null }> {
    const r = await this.http.post("/v1/auth/email/verify", NativeSession, { token });
    return r.session;
  }
  me() {
    return this.http.get("/v1/me", Me);
  }
  removePasskey(id: string) {
    return this.http.json("DELETE", `/v1/me/passkeys/${encodeURIComponent(id)}`, z.looseObject({}));
  }

  // ---- problems and fixes ----
  async problems(state?: Problem["state"]): Promise<Problem[]> {
    const q = state ? `?state=${state}&limit=200` : "?limit=200";
    return (await this.http.get(`/v1/problems${q}`, z.object({ problems: z.array(Problem) }))).problems;
  }
  problem(id: string): Promise<ProblemDetail> {
    return this.http.get(`/v1/problems/${encodeURIComponent(id)}`, ProblemView);
  }
  async resolve(id: string, summary: string): Promise<Problem> {
    const path = `/v1/problems/${encodeURIComponent(id)}/resolve`;
    return (await this.http.post(path, z.object({ problem: Problem }), { summary })).problem;
  }
  async action(id: string): Promise<Action> {
    return (await this.http.get(`/v1/actions/${encodeURIComponent(id)}`, z.object({ action: Action }))).action;
  }
  /** Replays a captured approve body exactly as the browser sent it. Returns status + body, never throws on 4xx. */
  approveRaw(actionId: string, body: unknown) {
    return this.http.raw("POST", `/v1/actions/${encodeURIComponent(actionId)}/approve`, body);
  }
  async timeline(id: string): Promise<TimelineItem[]> {
    const T = z.object({ timeline: z.array(TimelineItem) });
    return (await this.http.get(`/v1/problems/${encodeURIComponent(id)}/timeline`, T)).timeline;
  }

  // ---- settings ----
  async people(): Promise<Person[]> {
    return (await this.http.get("/v1/people", z.object({ people: z.array(Person) }))).people;
  }
  async channels(): Promise<Channel[]> {
    return (await this.http.get("/v1/channels", z.object({ channels: z.array(Channel) }))).channels;
  }
  async rules(): Promise<PolicyRule[]> {
    return (await this.http.get("/v1/rules", z.object({ rules: z.array(PolicyRule) }))).rules;
  }
  testChannel(id: string) {
    return this.http.post(`/v1/channels/${encodeURIComponent(id)}/test`, z.looseObject({ ok: z.boolean() }));
  }

  putSecret(name: string, scope: string, value: string) {
    const path = `/v1/secrets/${encodeURIComponent(name)}/${encodeURIComponent(scope)}`;
    return this.http.json("PUT", path, z.looseObject({}), { value });
  }

  // ---- report and audit ----
  /** The dashboard's numbers (screen 6): this week's fixed / told / needed and today's fixed. */
  home(): Promise<HomeView> {
    return this.http.get("/v1/home", HomeView);
  }
  async weekly(): Promise<WeekStats> {
    return (await this.http.get("/v1/report/weekly", z.object({ report: WeekStats }))).report;
  }
  /** AccountDO.verifyAudit() over HTTP. Agreed route; owner cloud/api. */
  auditVerify() {
    return this.http.get("/v1/audit/verify", AuditVerify);
  }
}

export function isNotFound(e: unknown): e is HttpFailure {
  return e instanceof Error && e.name === "HttpFailure" && (e as HttpFailure).status === 404;
}
