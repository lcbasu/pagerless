import {
  Action,
  type ApprovalChallenge,
  type ApprovalProof,
  Channel,
  Person,
  PolicyPreset,
  PolicyRule,
  Problem,
} from "@pagerless/schema";
import { z } from "zod";

/**
 * Typed client for cloud/api. Every response is validated with zod before the UI sees it:
 * wire types come from @pagerless/schema; the few web-only view shapes are defined below.
 *
 * Routes (all JSON, cookie session, same origin through the /v1 proxy):
 *   GET  /v1/me                              → Me
 *   POST /v1/auth/email                      { email } → { sent }
 *   GET  /v1/auth/oauth/:provider/start      (browser redirect, not fetched)
 *   POST /v1/auth/passkey/login/options      → PublicKeyCredentialRequestOptionsJSON
 *   POST /v1/auth/passkey/login/verify       { response } → { ok }
 *   POST /v1/auth/passkey/register/options   → PublicKeyCredentialCreationOptionsJSON
 *   POST /v1/auth/passkey/register/verify    { response } → { ok }
 *   POST /v1/auth/logout                     → { ok }
 *   GET  /v1/home                            → Home
 *   GET  /v1/reports/weekly                  → Weekly
 *   GET  /v1/projects                        → { projects }
 *   POST /v1/setup/connect                   → { project, key }
 *   GET  /v1/projects/:id/status             → ProjectStatus
 *   GET  /v1/problems?state=                 → { problems }
 *   GET  /v1/problems/:id                    → ProblemView
 *   POST /v1/problems/:id/ack                → { problem }
 *   POST /v1/actions/:id/approval            → ApprovalChallenge
 *   POST /v1/actions/:id/approve             { proof } → { action }
 *   POST /v1/actions/:id/reject              → { action }
 *   GET  /v1/rules                           → { rules }
 *   PUT  /v1/rules                           { rule } → { rules }
 *   POST /v1/rules/preset                    { preset } → { rules }
 *   GET  /v1/people                          → { people }
 *   POST /v1/people/invite                   { name, email } → { person }
 *   GET  /v1/channels                        → { channels }
 *   PUT  /v1/channels                        { channel } → { channel }
 *   POST /v1/channels/:id/test               → { ok, at, error? }
 *   GET  /v1/alerts                          → AlertSettings
 *   GET  /v1/plan                            → PlanInfo
 *   POST /v1/plan/checkout                   → { url }
 * Errors: non-2xx with { error: { code, message } }; message is plain words safe to show.
 */

export const Me = z.object({
  person: Person,
  account: z.object({ id: z.string(), name: z.string().max(100) }),
  hasPasskey: z.boolean(),
});
export type Me = z.infer<typeof Me>;

export const FeedItem = z.object({
  id: z.string(),
  kind: z.enum(["fixed", "told", "needed"]),
  title: z.string().max(200),
  detail: z.string().max(500),
  at: z.number().int(),
  problemId: z.string().nullable(),
});
export type FeedItem = z.infer<typeof FeedItem>;

export const Home = z.object({
  stats: z.object({
    fixed: z.number().int().nonnegative(),
    told: z.number().int().nonnegative(),
    needed: z.number().int().nonnegative(),
  }),
  fixedToday: z.number().int().nonnegative(),
  /** Days since the last outage across all apps; null when there is no history yet. */
  upDays: z.number().int().nonnegative().nullable(),
  feed: z.array(FeedItem),
});
export type Home = z.infer<typeof Home>;

export const Weekly = z.object({
  fixed: z.number().int().nonnegative(),
  needed: z.number().int().nonnegative(),
  /** Total seconds a human spent on alerts this week. */
  secondsSpent: z.number().int().nonnegative(),
});
export type Weekly = z.infer<typeof Weekly>;

export const ProjectState = z.enum(["waiting", "up", "down", "paused"]);
export const Project = z.object({
  id: z.string(),
  name: z.string().max(100),
  /** Host id from the connectors registry ("vercel", "railway", ...), null when unknown. */
  host: z.string().max(40).nullable(),
  state: ProjectState,
  since: z.number().int().nullable(),
});
export type Project = z.infer<typeof Project>;

export const ProjectStatus = z.object({
  online: z.boolean(),
  /** Service name from the first event, e.g. "mayas-shop". */
  service: z.string().max(100).nullable(),
  /** Plain-words list of what we can see: "checkout", "payments (Stripe)". */
  found: z.array(z.string().max(100)),
});
export type ProjectStatus = z.infer<typeof ProjectStatus>;

export const TimelineItem = z.object({
  at: z.number().int(),
  text: z.string().max(300),
  hot: z.boolean().default(false),
});
export type TimelineItem = z.infer<typeof TimelineItem>;

export const ProblemView = z.object({
  problem: Problem,
  actions: z.array(Action),
  timeline: z.array(TimelineItem),
  /** Display name of the app this problem belongs to. */
  appName: z.string().max(100),
});
export type ProblemView = z.infer<typeof ProblemView>;

export const AlertSettings = z.object({
  wakeFor: z.array(z.string().max(100)),
  quietHours: z.object({ from: z.string(), to: z.string() }).nullable(),
  summary: z.object({ at: z.string(), where: z.string() }).nullable(),
});
export type AlertSettings = z.infer<typeof AlertSettings>;

export const PlanInfo = z.object({
  plan: z.enum(["free", "team"]),
  people: z.number().int().nonnegative(),
  apps: z.number().int().nonnegative(),
  limits: z.object({ people: z.number().int().nullable(), apps: z.number().int().nullable() }),
});
export type PlanInfo = z.infer<typeof PlanInfo>;

const TestResult = z.object({ ok: z.boolean(), at: z.number().int(), error: z.string().optional() });
export type TestResult = z.infer<typeof TestResult>;

const ApprovalChallengeSchema = z.object({
  actionId: z.string(),
  challenge: z.string().min(16),
  expiresAt: z.number().int(),
});

/** WebAuthn option JSON is checked by @simplewebauthn/browser; we only make sure it is an object with a challenge. */
const WebAuthnOptions = z.looseObject({ challenge: z.string() });

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    options?: { cause?: unknown },
  ) {
    super(message, options);
    this.name = "ApiError";
  }
}

const ErrorBody = z.object({ error: z.object({ code: z.string(), message: z.string() }) });

export type ApiOptions = { fetch: typeof fetch; base?: string };

export function createApi({ fetch: doFetch, base = "" }: ApiOptions) {
  async function call<S extends z.ZodType>(
    method: "GET" | "POST" | "PUT",
    path: string,
    schema: S,
    body?: unknown,
  ): Promise<z.infer<S>> {
    let res: Response;
    try {
      res = await doFetch(`${base}${path}`, {
        method,
        credentials: "same-origin",
        headers: body === undefined ? { accept: "application/json" } : { "content-type": "application/json" },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
    } catch (cause) {
      throw new ApiError(0, "network", "We couldn't reach Pagerless. Check your connection and try again.", {
        cause,
      });
    }
    const text = await res.text();
    let json: unknown = null;
    if (text) {
      try {
        json = JSON.parse(text);
      } catch {
        throw new ApiError(res.status, "bad_response", "Pagerless sent a reply we couldn't read. Try again.");
      }
    }
    if (!res.ok) {
      const err = ErrorBody.safeParse(json);
      if (err.success) throw new ApiError(res.status, err.data.error.code, err.data.error.message);
      throw new ApiError(res.status, `http_${res.status}`, "Something went wrong on our side. Try again.");
    }
    const parsed = schema.safeParse(json);
    if (!parsed.success) {
      throw new ApiError(res.status, "bad_response", "Pagerless sent a reply we couldn't read. Try again.");
    }
    return parsed.data;
  }

  const enc = encodeURIComponent;

  return {
    me: () => call("GET", "/v1/me", Me),
    sendEmailLink: (email: string) => call("POST", "/v1/auth/email", z.object({ sent: z.boolean() }), { email }),
    oauthStartUrl: (provider: "google" | "github") => `${base}/v1/auth/oauth/${provider}/start`,
    passkeyLoginOptions: () => call("POST", "/v1/auth/passkey/login/options", WebAuthnOptions, {}),
    passkeyLoginVerify: (response: unknown) =>
      call("POST", "/v1/auth/passkey/login/verify", z.object({ ok: z.boolean() }), { response }),
    passkeyRegisterOptions: () => call("POST", "/v1/auth/passkey/register/options", WebAuthnOptions, {}),
    passkeyRegisterVerify: (response: unknown) =>
      call("POST", "/v1/auth/passkey/register/verify", z.object({ ok: z.boolean() }), { response }),
    logout: () => call("POST", "/v1/auth/logout", z.object({ ok: z.boolean() }), {}),

    home: () => call("GET", "/v1/home", Home),
    weekly: () => call("GET", "/v1/reports/weekly", Weekly),

    projects: () => call("GET", "/v1/projects", z.object({ projects: z.array(Project) })).then((r) => r.projects),
    connect: () => call("POST", "/v1/setup/connect", z.object({ project: Project, key: z.string().min(8) }), {}),
    projectStatus: (id: string) => call("GET", `/v1/projects/${enc(id)}/status`, ProjectStatus),
    hostConnectUrl: (host: string, projectId: string) =>
      `${base}/v1/connections/${enc(host)}/start?project=${enc(projectId)}`,

    problems: (state?: Problem["state"]) =>
      call("GET", `/v1/problems${state ? `?state=${enc(state)}` : ""}`, z.object({ problems: z.array(Problem) })).then(
        (r) => r.problems,
      ),
    problem: (id: string) => call("GET", `/v1/problems/${enc(id)}`, ProblemView),
    ack: (id: string) =>
      call("POST", `/v1/problems/${enc(id)}/ack`, z.object({ problem: Problem }), {}).then((r) => r.problem),

    requestApproval: (actionId: string): Promise<ApprovalChallenge> =>
      call("POST", `/v1/actions/${enc(actionId)}/approval`, ApprovalChallengeSchema, {}),
    approve: (actionId: string, proof: ApprovalProof) =>
      call("POST", `/v1/actions/${enc(actionId)}/approve`, z.object({ action: Action }), { proof }).then(
        (r) => r.action,
      ),
    reject: (actionId: string) =>
      call("POST", `/v1/actions/${enc(actionId)}/reject`, z.object({ action: Action }), {}).then((r) => r.action),

    rules: () => call("GET", "/v1/rules", z.object({ rules: z.array(PolicyRule) })).then((r) => r.rules),
    setRule: async (rule: PolicyRule) =>
      call("PUT", "/v1/rules", z.object({ rules: z.array(PolicyRule) }), { rule: PolicyRule.parse(rule) }).then(
        (r) => r.rules,
      ),
    applyPreset: async (preset: PolicyPreset) =>
      call("POST", "/v1/rules/preset", z.object({ rules: z.array(PolicyRule) }), {
        preset: PolicyPreset.parse(preset),
      }).then((r) => r.rules),

    people: () => call("GET", "/v1/people", z.object({ people: z.array(Person) })).then((r) => r.people),
    invite: (name: string, email: string) =>
      call("POST", "/v1/people/invite", z.object({ person: Person }), { name, email }).then((r) => r.person),
    channels: () => call("GET", "/v1/channels", z.object({ channels: z.array(Channel) })).then((r) => r.channels),
    saveChannel: async (channel: Channel) =>
      call("PUT", "/v1/channels", z.object({ channel: Channel }), { channel: Channel.parse(channel) }).then(
        (r) => r.channel,
      ),
    testChannel: (id: string) => call("POST", `/v1/channels/${enc(id)}/test`, TestResult, {}),

    alerts: () => call("GET", "/v1/alerts", AlertSettings),
    plan: () => call("GET", "/v1/plan", PlanInfo),
    checkout: () => call("POST", "/v1/plan/checkout", z.object({ url: z.string().url() }), {}),
  };
}

export type Api = ReturnType<typeof createApi>;
