import type { CliReportView } from "@pagerless/schema";
import {
  AccountSettingsBody,
  type Action,
  Activity,
  ALWAYS_NEVER,
  Channel,
  CheckInEdit,
  PolicyPreset,
  PolicyRule,
  PRESETS,
  type Problem,
  Timing,
} from "@pagerless/schema";
import { z } from "zod";
import { type MockState, SEED_NOW, seed } from "./data";

/**
 * In-memory stand-in for cloud/api, used by `VITE_MOCK_API=1` and by tests.
 * It is a `fetch` implementation, so the real typed client runs unchanged on top of it.
 */
export type MockOptions = {
  now?: () => number;
  /** How many status polls before Maya's shop sends its first event. */
  onlineAfterPolls?: number;
  /** Artificial latency, so loading states are visible in the browser. */
  delayMs?: number;
  state?: MockState;
  /** What `npx pagerless connect` last reported (setup screen). */
  cliReport?: CliReportView | null;
  /** The /connect code has expired. */
  cliExpired?: boolean;
};

type Handler = (req: { params: Record<string, string>; body: unknown; query: URLSearchParams }) => Response;

const json = (data: unknown, status = 200) =>
  new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json" } });
const fail = (status: number, code: string, message: string) => json({ error: { code, message } }, status);

export function createMockServer(opts: MockOptions = {}) {
  const now = opts.now ?? (() => SEED_NOW);
  const onlineAfter = opts.onlineAfterPolls ?? 2;
  const state = opts.state ?? seed();
  let polls = 0;
  const cliStates = new Map<string, "pending" | "approved" | "denied">();
  let challenges = new Map<string, { challenge: string; expiresAt: number }>();

  const problemById = (id: string) => state.problems.find((p) => p.id === id);
  const actionById = (id: string) => state.actions.find((a) => a.id === id);
  const update = <T extends { id: string }>(list: T[], next: T) => list.map((x) => (x.id === next.id ? next : x));

  function resolveAfterFix(action: Action, approvedAt: number) {
    const problem = problemById(action.problemId);
    if (!problem) return;
    const doneAt = approvedAt + 6 * 60_000;
    const resolved: Problem = {
      ...problem,
      state: "resolved",
      resolvedAt: doneAt,
      lastSeenAt: approvedAt,
      summary: `${action.title}. Payments working again.`,
    };
    state.problems = update(state.problems, resolved);
    const t = state.timelines[problem.id] ?? [];
    state.timelines[problem.id] = [
      ...t,
      { at: approvedAt, text: `${state.me.person.name} said yes from her phone.`, hot: false },
      { at: approvedAt + 60_000, text: `Helper did it: ${action.title.toLowerCase()}.`, hot: false },
      { at: doneAt, text: "Payments working again for 5 minutes. Closed.", hot: false },
    ];
    const follow = (id: string, kind: Action["kind"], title: string, reversible: boolean): Action => ({
      ...action,
      id,
      kind,
      title,
      params: {},
      target: null,
      policy: "ask",
      state: "proposed",
      reversible,
      approval: null,
      result: null,
      createdAt: doneAt,
      updatedAt: doneAt,
    });
    state.actions.push(
      follow("act_pr", "open_pr", "A proper fix is ready for review", true),
      follow("act_email", "email_customers", "Email 37 customers a “please try again” note", false),
    );
    state.stats = { ...state.stats, needed: state.stats.needed + 1 };
  }

  const routes: Array<[string, string, Handler]> = [
    ["GET", "/v1/me", () => json(state.me)],
    ["GET", "/v1/settings", () => json(state.settings)],
    [
      "PUT",
      "/v1/settings",
      ({ body }) => {
        if (state.me.person.role !== "owner") return fail(403, "forbidden", "Only the owner can change this.");
        const r = AccountSettingsBody.safeParse(body);
        if (!r.success) return fail(400, "bad_request", "That time zone isn't one we know.");
        state.settings = { timeZone: r.data.timeZone };
        return json(state.settings);
      },
    ],
    [
      "POST",
      "/v1/auth/email/verify",
      ({ body }) => {
        const r = z.object({ token: z.string().min(20) }).safeParse(body);
        if (!r.success) return fail(400, "bad_request", "This sign-in link is not valid.");
        // A token of one repeated letter stands for a link that was already used.
        if (/^(.)\1+$/.test(r.data.token))
          return fail(410, "gone", "This sign-in link was already used. Ask for a new one.");
        return json({ user: { id: "usr_maya", email: state.me.person.email }, isNew: false, next: "/home" });
      },
    ],
    ["GET", "/v1/auth/oauth/providers", () => json({ providers: ["google", "github"] })],
    [
      "POST",
      "/v1/auth/email",
      ({ body }) => {
        const r = z.object({ email: z.string().email() }).safeParse(body);
        return r.success ? json({ sent: true }) : fail(400, "bad_email", "That email address doesn't look right.");
      },
    ],
    [
      "POST",
      "/v1/auth/passkey/login/options",
      () => json({ challenge: "bW9jay1sb2dpbi1jaGFsbGVuZ2U", userVerification: "required", timeout: 60_000 }),
    ],
    ["POST", "/v1/auth/passkey/login/verify", () => json({ ok: true })],
    [
      "POST",
      "/v1/auth/passkey/register/options",
      () =>
        json({
          challenge: "bW9jay1yZWdpc3Rlci1jaGFsbGVuZ2U",
          rp: { name: "Pagerless" },
          user: { id: "cGVyX21heWE", name: state.me.person.email, displayName: state.me.person.name },
          pubKeyCredParams: [{ type: "public-key", alg: -7 }],
        }),
    ],
    [
      "POST",
      "/v1/auth/passkey/register/verify",
      () => {
        state.me = { ...state.me, hasPasskey: true };
        return json({ ok: true });
      },
    ],
    ["POST", "/v1/auth/logout", () => json({ ok: true })],
    [
      "GET",
      "/v1/home",
      () => json({ stats: state.stats, fixedToday: state.fixedToday, today: state.today, upDays: 7, feed: state.feed }),
    ],
    ["GET", "/v1/reports/weekly", () => json(state.weekly)],
    [
      "GET",
      "/v1/cli/authorize/:code",
      ({ params }) =>
        opts.cliExpired
          ? fail(404, "not_found", "This code has expired. Run npx pagerless connect again.")
          : json({
              userCode: params.code,
              host: "lokesh-mbp",
              repo: "proofsource",
              client: "pagerless-cli/0.1.0",
              state: cliStates.get(params.code ?? "") ?? "pending",
              createdAt: now(),
              expiresAt: now() + 600_000,
            }),
    ],
    [
      "POST",
      "/v1/cli/authorize/:code/options",
      () =>
        state.me.hasPasskey
          ? json({ challenge: "cli-challenge", userVerification: "required" })
          : fail(403, "passkey_required", "Add a passkey first. Connecting code needs Face ID or your fingerprint."),
    ],
    [
      "POST",
      "/v1/cli/authorize/:code/approve",
      ({ params }) => {
        cliStates.set(params.code ?? "", "approved");
        return json({ ok: true, state: "approved" });
      },
    ],
    [
      "POST",
      "/v1/cli/authorize/:code/deny",
      ({ params }) => {
        cliStates.set(params.code ?? "", "denied");
        return json({ ok: true, state: "denied" });
      },
    ],
    ["GET", "/v1/cli/report", () => json({ report: opts.cliReport ?? null })],
    ["GET", "/v1/projects", () => json({ projects: state.projects })],
    ["POST", "/v1/setup/connect", () => json({ project: state.projects[0] ?? null, key: state.ingestKey })],
    [
      "POST",
      "/v1/projects/:id/keys",
      ({ params }) => {
        if (state.me.person.role !== "owner") return fail(403, "forbidden", "Only the owner can make keys.");
        if (!state.projects.some((p) => p.id === params.id))
          return fail(404, "not_found", "We couldn't find this app.");
        return json(
          { key: state.ingestKey, id: "key_mock_1", projectId: params.id, last4: state.ingestKey.slice(-4) },
          201,
        );
      },
    ],
    [
      "PUT",
      "/v1/projects/:id/keys/:keyId/hook-secrets/:source",
      ({ params, body }) => {
        const secret = (body as { secret?: unknown } | null)?.secret;
        if (typeof secret !== "string" || secret.trim().length < 8) {
          return fail(400, "bad_request", "Paste the whole secret from the tool.");
        }
        return json({ source: params.source, saved: true, takesEffectWithinS: 60 });
      },
    ],
    [
      "GET",
      "/v1/projects/:id/status",
      ({ params }) => {
        if (!state.projects.some((p) => p.id === params.id)) return fail(404, "not_found", "We can't find that app.");
        polls += 1;
        const online = polls > onlineAfter;
        return json({
          online,
          service: online ? "mayas-shop" : null,
          found: online ? ["checkout", "product pages", "payments (Stripe)", "emails"] : [],
        });
      },
    ],
    [
      "GET",
      "/v1/projects/:id/services",
      ({ params }) => {
        if (!state.projects.some((p) => p.id === params.id))
          return fail(404, "not_found", "We couldn't find this app.");
        return json(state.services[params.id ?? ""] ?? { services: [], connectedAt: null });
      },
    ],
    [
      "GET",
      "/v1/projects/:id/services/:name/activity",
      ({ params, query }) => {
        const id = params.id ?? "";
        const name = (params.name ?? "").toLowerCase();
        // A service is found by its name or by any name its signals arrive under.
        const service = state.services[id]?.services.find(
          (s) => s.name.toLowerCase() === name || s.keys.some((k) => k.toLowerCase() === name),
        );
        if (!service) return fail(404, "not_found", "We couldn't find this service.");
        const limit = Math.min(Number(query.get("limit")) || Activity.readDefault, Activity.readMax);
        const keys = new Set(service.keys.map((k) => k.toLowerCase()));
        const signals = (state.signals[id] ?? [])
          .filter((s) => keys.has(s.service.toLowerCase()))
          .sort((a, b) => b.at - a.at)
          .slice(0, limit);
        return json({ service, signals });
      },
    ],
    [
      "GET",
      "/v1/projects/:id/checkins",
      ({ params }) => json({ checkins: state.checkIns.filter((c) => c.projectId === params.id) }),
    ],
    [
      "PUT",
      "/v1/projects/:id/checkins/:slug",
      ({ params, body }) => {
        if (state.me.person.role !== "owner") return fail(403, "forbidden", "Only the owner can change this.");
        const r = CheckInEdit.safeParse(body);
        if (!r.success) return fail(400, "bad_request", r.error.issues[0]?.message ?? "That schedule isn't valid.");
        const old = state.checkIns.find((c) => c.projectId === params.id && c.slug === params.slug);
        if (!old) return fail(404, "not_found", "We couldn't find this job.");
        const e = r.data;
        const next = {
          ...old,
          name: e.name ?? old.name,
          expectEverySeconds: e.expectEverySeconds ?? null,
          cron: e.cron ?? null,
          tz: e.tz ?? null,
          graceSeconds: e.graceSeconds ?? old.graceSeconds,
          level: e.level ?? old.level,
          paused: e.paused ?? false,
          state: e.paused ? ("paused" as const) : old.state === "paused" ? ("ok" as const) : old.state,
          editedInApp: true,
        };
        state.checkIns = state.checkIns.map((c) => (c === old ? next : c));
        return json({ checkin: next });
      },
    ],
    [
      "GET",
      "/v1/problems",
      ({ query }) => {
        const s = query.get("state");
        return json({ problems: s ? state.problems.filter((p) => p.state === s) : state.problems });
      },
    ],
    [
      "GET",
      "/v1/problems/:id",
      ({ params }) => {
        const problem = problemById(params.id ?? "");
        if (!problem) return fail(404, "not_found", "We can't find that problem. It may have been closed.");
        return json({
          problem,
          actions: state.actions.filter((a) => a.problemId === problem.id),
          timeline: state.timelines[problem.id] ?? [],
          appName: state.appNames[problem.projectId] ?? "Your app",
        });
      },
    ],
    [
      "POST",
      "/v1/problems/:id/ack",
      ({ params }) => {
        const problem = problemById(params.id ?? "");
        if (!problem) return fail(404, "not_found", "We can't find that problem.");
        const next: Problem = { ...problem, state: "acked", ackedAt: now(), ackedBy: state.me.person.id };
        state.problems = update(state.problems, next);
        return json({ problem: next });
      },
    ],
    [
      "POST",
      "/v1/actions/:id/challenge",
      ({ params }) => {
        const action = actionById(params.id ?? "");
        if (!action) return fail(404, "not_found", "That fix no longer exists.");
        if (ALWAYS_NEVER.includes(action.kind)) return fail(403, "never", "Your helper is never allowed to do this.");
        if (action.state !== "awaiting_approval" && action.state !== "proposed")
          return fail(409, "not_waiting", "This fix isn't waiting for a yes any more.");
        const c = { challenge: `mock-challenge-${action.id}-${now()}`, expiresAt: now() + Timing.approvalTtlS * 1000 };
        challenges.set(action.id, c);
        return json({ actionId: action.id, ...c });
      },
    ],
    [
      "POST",
      "/v1/actions/:id/approve",
      ({ params, body }) => {
        const action = actionById(params.id ?? "");
        if (!action) return fail(404, "not_found", "That fix no longer exists.");
        const c = challenges.get(action.id);
        if (!c || c.expiresAt < now()) return fail(410, "expired", "That request timed out. Try again.");
        const proof = z.object({ proof: z.object({ method: z.enum(["passkey", "tap"]) }).loose() }).safeParse(body);
        if (!proof.success) return fail(400, "bad_proof", "We couldn't check your Face ID. Try again.");
        challenges = new Map([...challenges].filter(([k]) => k !== action.id));
        const at = now();
        const next: Action = {
          ...action,
          state: "done",
          approval: { personId: state.me.person.id, at, method: proof.data.proof.method },
          result: { ok: true, detail: "Done and checked." },
          updatedAt: at,
        };
        state.actions = update(state.actions, next);
        if (action.problemId === "prb_payments" && action.kind === "undo_update") resolveAfterFix(next, at);
        return json({ action: next });
      },
    ],
    [
      "POST",
      "/v1/actions/:id/reject",
      ({ params }) => {
        const action = actionById(params.id ?? "");
        if (!action) return fail(404, "not_found", "That fix no longer exists.");
        const next: Action = { ...action, state: "rejected", updatedAt: now() };
        state.actions = update(state.actions, next);
        return json({ action: next });
      },
    ],
    ["GET", "/v1/rules", () => json({ rules: state.rules })],
    [
      "PUT",
      "/v1/rules",
      ({ body }) => {
        const r = z.object({ rule: PolicyRule }).safeParse(body);
        if (!r.success) return fail(400, "bad_rule", "That rule isn't valid.");
        const rule = r.data.rule;
        if (ALWAYS_NEVER.includes(rule.kind) && rule.mode !== "never")
          return fail(403, "never", "This one is always off. No one can turn it on.");
        const sameSlot = (x: PolicyRule) =>
          x.kind === rule.kind && JSON.stringify(x.when?.floor ?? null) === JSON.stringify(rule.when?.floor ?? null);
        const exists = state.rules.some(sameSlot);
        state.rules = exists ? state.rules.map((x) => (sameSlot(x) ? rule : x)) : [...state.rules, rule];
        return json({ rules: state.rules });
      },
    ],
    [
      "POST",
      "/v1/rules/preset",
      ({ body }) => {
        const r = z.object({ preset: PolicyPreset }).safeParse(body);
        if (!r.success) return fail(400, "bad_preset", "Pick Careful, Balanced or Hands-off.");
        state.rules = PRESETS[r.data.preset].map((x) => ({ ...x }));
        return json({ rules: state.rules });
      },
    ],
    ["GET", "/v1/people", () => json({ people: state.people })],
    [
      "POST",
      "/v1/people/invite",
      ({ body }) => {
        const r = z.object({ name: z.string().min(1).max(100), email: z.string().email() }).safeParse(body);
        if (!r.success) return fail(400, "bad_person", "Add a name and a valid email.");
        const person = {
          id: `per_${state.people.length + 1}`,
          name: r.data.name,
          email: r.data.email,
          role: "member" as const,
          order: state.people.length,
          phoneE164: null,
        };
        state.people = [...state.people, person];
        return json({ person });
      },
    ],
    ["GET", "/v1/channels", () => json({ channels: state.channels })],
    [
      "PUT",
      "/v1/channels",
      ({ body }) => {
        const r = z.object({ channel: Channel }).safeParse(body);
        if (!r.success) return fail(400, "bad_channel", "That channel isn't valid.");
        const c = r.data.channel;
        state.channels = state.channels.some((x) => x.id === c.id) ? update(state.channels, c) : [...state.channels, c];
        return json({ channel: c });
      },
    ],
    [
      "POST",
      "/v1/channels/:id/test",
      ({ params }) => {
        const c = state.channels.find((x) => x.id === params.id);
        if (!c) return fail(404, "not_found", "That channel no longer exists.");
        state.channels = update(state.channels, { ...c, lastTestAt: now(), lastTestOk: true });
        return json({ ok: true, at: now() });
      },
    ],
    ["GET", "/v1/alerts", () => json(state.alerts)],
    ["GET", "/v1/plan", () => json(state.plan)],
    ["POST", "/v1/plan/checkout", () => json({ url: "https://example.com/checkout/mock" })],
  ];

  const compiled = routes.map(([method, pattern, handler]) => {
    const names: string[] = [];
    const re = new RegExp(
      `^${pattern.replace(/:(\w+)/g, (_m, name: string) => {
        names.push(name);
        return "([^/]+)";
      })}$`,
    );
    return { method, re, names, handler };
  });

  const fetchImpl: typeof fetch = async (input, init) => {
    const url = new URL(
      typeof input === "string" ? input : input instanceof URL ? input.href : input.url,
      "http://mock",
    );
    const method = (init?.method ?? "GET").toUpperCase();
    if (opts.delayMs) await new Promise((r) => setTimeout(r, opts.delayMs));
    let body: unknown;
    if (typeof init?.body === "string") {
      try {
        body = JSON.parse(init.body);
      } catch {
        return fail(400, "bad_json", "Bad request.");
      }
    }
    for (const r of compiled) {
      if (r.method !== method) continue;
      const m = r.re.exec(url.pathname);
      if (!m) continue;
      const params = Object.fromEntries(r.names.map((n, i) => [n, decodeURIComponent(m[i + 1] ?? "")]));
      return r.handler({ params, body, query: url.searchParams });
    }
    return fail(404, "not_found", "Not found.");
  };

  return { fetch: fetchImpl, state };
}
