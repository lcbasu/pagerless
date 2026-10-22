import type { Action, Problem, WeekStats } from "@pagerless/schema";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { openWeb, type WebSession } from "../src/browser.js";
import type { Api } from "../src/clients/api.js";
import {
  FakeHost,
  FakeTwilio,
  PushBridge,
  type PushRecord,
  pushDeepLink,
  pushProblemId,
  Shop,
  type TwilioCall,
} from "../src/clients/dev.js";
import { fakeHostProjectId, people, timing, urls } from "../src/config.js";
import { HttpFailure } from "../src/http.js";
import { waitFor } from "../src/poll.js";
import { readSeededEnv, runSeed, type SeededEnv } from "../src/seed.js";
import { signIn } from "../src/session.js";
import { startTraffic, type Traffic } from "../src/traffic.js";

/**
 * make e2e: Maya's night (docs/artifacts/pagerless.html#local), the 8 steps, each asserted against
 * the real local stack. Steps share one `night` record and run in order; a step that needs an
 * earlier one's result fails with "needs step N" rather than a confusing timeout.
 */

type Night = {
  seeded?: SeededEnv;
  api?: Api;
  sessionToken?: string;
  weeklyBefore?: WeekStats;
  deployAt?: number;
  problem?: Problem;
  action?: Action;
  push?: PushRecord;
  call?: TwilioCall;
  web?: WebSession;
  approveBody?: unknown;
  approvedAt?: number;
  /** When Pagerless first reached Maya (problem view `pagedAt`). */
  pagedAt?: number;
  /** Approval time minus pagedAt: the "you spent" figure. */
  spentMs?: number;
  rolledBackAt?: number;
  /** Device tokens of Maya's push_ios channels. */
  iosTokens?: string[];
};

const night: Night = {};
const host = new FakeHost();
const twilio = new FakeTwilio();
const bridge = new PushBridge();
const shop = new Shop();
let traffic: Traffic | null = null;

function need<T>(v: T | undefined, step: string): T {
  if (v === undefined) throw new Error(`needs ${step}, which did not finish`);
  return v;
}

const isPaymentsProblem = (p: Problem) =>
  p.decision.floor === "payments_failing" || /pay|checkout|card/i.test(`${p.title} ${p.key}`);

describe("Maya's night", () => {
  beforeAll(() => {
    // Nothing to set up: global-setup already checked every piece of `make dev` is up.
  });

  afterAll(async () => {
    await traffic?.stop();
    await night.web?.close();
  });

  it("0. a clean slate: no problem left open by an earlier run", async () => {
    // The account persists across runs; an open payments problem from an aborted run would swallow
    // tonight's errors. Close any leftovers (counted before the weekly baseline in step 1).
    const { api } = await signIn(people.maya.email);
    for (const p of await api.problems()) {
      if (p.state !== "resolved") await api.resolve(p.id, "Closed by make e2e before a new run.");
    }
    expect((await api.problems()).filter((p) => p.state !== "resolved")).toEqual([]);
  });

  it("1. seed Maya, Sam, Balanced rules, channels and the fake-host connection; shop v1 is live", async () => {
    const seed = await runSeed();
    expect(seed.code, `seed output:\n${seed.output}`).toBe(0);
    night.seeded = readSeededEnv();

    const { api, token } = await signIn(people.maya.email);
    night.api = api;
    night.sessionToken = token;

    const team = await api.people();
    const maya = team.find((p) => p.email === people.maya.email);
    const sam = team.find((p) => p.email === people.sam.email);
    expect(maya, "Maya is a person on her account").toBeDefined();
    expect(sam, "Sam is a person on Maya's account").toBeDefined();
    expect(maya?.order).toBe(0);
    expect(sam?.order).toBe(1);
    expect(maya?.id).toBe(night.seeded.mayaPersonId);

    // Balanced: undoing an update needs a yes (ask).
    const rules = await api.rules();
    const undo = rules.filter((r) => r.kind === "undo_update");
    expect(undo.length, "Balanced has an undo_update rule").toBeGreaterThan(0);
    expect(
      undo.every((r) => r.mode === "ask"),
      JSON.stringify(undo),
    ).toBe(true);

    const mine = (await api.channels()).filter((c) => c.personId === maya?.id);
    expect(mine.map((c) => c.kind)).toEqual(expect.arrayContaining(["web", "push_ios", "email", "call"]));
    night.iosTokens = mine.filter((c) => c.kind === "push_ios").map((c) => c.config.deviceToken ?? "");

    const live = await host.live();
    expect(live).toMatchObject({ projectId: fakeHostProjectId, label: "v1", buggy: false });
    const health = await shop.health();
    expect(health.reporter, "the shop reports errors to Pagerless (restart it after a first seed)").not.toBe("off");

    night.weeklyBefore = await api.weekly();
  });

  it("2. deploy v2 with the payment bug and drive checkout traffic", async () => {
    need(night.api, "step 1");
    const dep = await host.deploy("v2", true);
    night.deployAt = Date.now();
    expect(dep.live, "v2 goes live (auto-assign is on after the seed's reset)").toBe(true);
    expect(await host.live()).toMatchObject({ label: "v2", buggy: true });

    traffic = startTraffic(timing.trafficRate);
    const stats = await waitFor(
      () => shop.stats(10),
      (s) => (s.byRelease.v2?.failed ?? 0) > 0,
      { what: "checkouts on v2 to start failing in the shop", timeoutMs: 15_000 },
    );
    expect(stats.byRelease.v2?.failed).toBeGreaterThan(0);
  });

  it("3. one 'payments' problem opens within 30 s, decided wake by the floor, with 1,000+ errors grouped", async () => {
    const api = need(night.api, "step 1");
    const deployAt = need(night.deployAt, "step 2");
    const fresh = (ps: Problem[]) => ps.filter((p) => p.openedAt >= deployAt - 2000 && isPaymentsProblem(p));

    const opened = await waitFor(
      async () => fresh(await api.problems()),
      (ps) => ps.length > 0,
      { what: "a payments problem to open", timeoutMs: timing.problemOpenS * 1000 },
    );
    const first = opened[0] as Problem;
    expect(first.openedAt - deployAt, "opened within 30 s of the deploy").toBeLessThanOrEqual(
      timing.problemOpenS * 1000,
    );

    const grown = await waitFor(
      () => api.problem(first.id),
      (d) => d.problem.eventCount >= 1000,
      { what: "1,000 errors grouped into the problem", timeoutMs: 90_000, intervalMs: 1000 },
    );
    // Still exactly one payments problem: every error grouped into it, none split off.
    const all = fresh(await api.problems());
    expect(
      all.map((p) => p.id),
      "exactly one payments problem",
    ).toEqual([first.id]);
    expect(grown.problem.decision.level).toBe("wake");
    expect(grown.problem.decision.decidedBy).toBe("floor");
    expect(grown.problem.decision.floor).toBe("payments_failing");
    expect(grown.problem.eventCount).toBeGreaterThanOrEqual(1000);
    night.problem = grown.problem;
  });

  it("4. the helper names the update as the cause; one undo_update on the fake host awaits approval (policy ask)", async () => {
    const api = need(night.api, "step 1");
    const problem = need(night.problem, "step 3");
    const seeded = need(night.seeded, "step 1");
    const d = await waitFor(
      () => api.problem(problem.id),
      (v) => v.problem.diagnosis !== null && v.actions.some((a) => a.kind === "undo_update"),
      { what: "a diagnosis and an undo_update action", timeoutMs: 60_000, intervalMs: 1000 },
    );
    const diag = d.problem.diagnosis;
    expect(diag, "diagnosis").not.toBeNull();
    expect(`${diag?.what} ${diag?.why}`, "the diagnosis names the update").toMatch(/update|v2|deploy/i);
    expect(diag?.plan[0]?.kind).toBe("undo_update");

    const undos = d.actions.filter((a) => a.kind === "undo_update");
    expect(undos, "exactly one undo_update").toHaveLength(1);
    const action = undos[0] as Action;
    expect(action.state).toBe("awaiting_approval");
    expect(action.policy).toBe("ask");
    expect(action.proposedBy).toBe("helper");
    expect(action.target).toEqual({
      hostId: "fake-host",
      connectionId: seeded.connectionId,
      resource: fakeHostProjectId,
    });
    expect(action.title, "plain words").toMatch(/^Undo /);
    night.action = action;
  });

  it("5. a push reaches the phone (push-bridge) and opens the problem on the web; a call follows after the step", async () => {
    const problem = need(night.problem, "step 3");
    const token = need(night.sessionToken, "step 1");
    const push = await waitFor(
      async () => (await bridge.pushes()).find((p) => pushProblemId(p) === problem.id),
      (p) => p !== undefined,
      { what: `a push for ${problem.id} at push-bridge`, timeoutMs: 30_000 },
    );
    if (!push) throw new Error("unreachable: waitFor returned no push");
    expect(push.platform).toBe("ios");
    expect(need(night.iosTokens, "step 1")).toContain(push.deviceToken);
    expect(push.status, "push-bridge accepted it").not.toBe("failed");
    night.push = push;

    // Open the push's deep link in the web app (as tapping it would), signed in as Maya.
    const link = pushDeepLink(push);
    expect(link, "the push carries a deep link").toBeTruthy();
    expect(new URL(link as string).origin).toBe(new URL(urls.web).origin);
    night.web = await openWeb(token);
    await night.web.page.goto(link as string);
    await night.web.page.getByRole("heading", { level: 1, name: problem.title }).waitFor({ timeout: 15_000 });

    // Escalation: no answer to the push, so after ESCALATE_STEP_S Maya's phone rings (fake Twilio).
    const call = await waitFor(
      async () => (await twilio.calls()).find((c) => c.to === people.maya.phone && c.createdAt >= push.at),
      (c) => c !== undefined,
      { what: "a call to Maya at fake Twilio", timeoutMs: (timing.escalateStepS + 30) * 1000 },
    );
    if (!call) throw new Error("unreachable: waitFor returned no call");
    const gapMs = call.createdAt - push.at;
    // One second of slack below the step for clock rounding between processes.
    expect(gapMs, "the call waits one escalation step after the push").toBeGreaterThanOrEqual(
      timing.escalateStepS * 1000 - 1000,
    );
    expect(gapMs).toBeLessThan((timing.escalateStepS + 25) * 1000);
    night.call = call;

    // The problem view records when Maya was first reached (first delivered page), and its timeline says so.
    const view = await need(night.api, "step 1").problem(problem.id);
    expect(view.pagedAt, "pagedAt is set once a page is delivered").not.toBeNull();
    const pagedAt = view.pagedAt as number;
    expect(pagedAt).toBeGreaterThanOrEqual(problem.openedAt);
    expect(pagedAt, "first page at or before the push reached push-bridge").toBeLessThanOrEqual(push.at + 1000);
    expect(view.timeline.length, "the problem page has a plain-words timeline").toBeGreaterThan(0);
    night.pagedAt = pagedAt;
  });

  it("6. Maya saves a passkey, approves the undo with it in the web app; a replayed proof is rejected", async () => {
    const api = need(night.api, "step 1");
    const web = need(night.web, "step 5");
    const problem = need(night.problem, "step 3");
    const action = need(night.action, "step 4");
    const { page } = web;

    // A fresh virtual authenticator per run: remove passkeys earlier runs registered (as Maya would
    // remove an old phone), so the web app offers "Save a passkey".
    for (const pk of (await api.me()).passkeys) await api.removePasskey(pk.id);
    await page.goto("/setup/people");
    await page.getByRole("button", { name: "Save a passkey" }).click();
    await page.getByText("passkey saved").waitFor({ timeout: 15_000 });
    expect((await api.me()).passkeys, "the api stored Maya's passkey").toHaveLength(1);

    // Approve on the problem page; keep the exact approve request body to replay it afterwards.
    await page.goto(`/problems/${encodeURIComponent(problem.id)}`);
    const approveReq = page.waitForRequest(
      (r) => r.method() === "POST" && r.url().endsWith(`/v1/actions/${encodeURIComponent(action.id)}/approve`),
    );
    const approveRes = page.waitForResponse((r) =>
      r.url().endsWith(`/v1/actions/${encodeURIComponent(action.id)}/approve`),
    );
    await page.getByRole("button", { name: "Yes, undo it" }).click();
    const req = await approveReq;
    const res = await approveRes;
    expect(res.status(), await res.text()).toBe(200);
    night.approveBody = req.postDataJSON();
    night.approvedAt = Date.now();

    const approved = await api.action(action.id);
    expect(approved.approval?.method).toBe("passkey");
    // "You spent": from the first page to Maya's yes.
    const spentMs = (approved.approval?.at ?? 0) - need(night.pagedAt, "step 5");
    expect(spentMs, "approval came after the page").toBeGreaterThan(0);
    night.spentMs = spentMs;
    expect(approved.approval?.personId).toBe(need(night.seeded, "step 1").mayaPersonId);
    expect(["approved", "running", "verifying", "done"]).toContain(approved.state);

    // The same signed proof again: the server must refuse it (single-use challenge).
    const replay = await api.approveRaw(action.id, night.approveBody);
    expect(replay.status, replay.text).toBe(409);
    const code = new HttpFailure("POST", replay.url, replay.status, replay.text, "cloud/api").apiError.code;
    expect(["challenge_used", "invalid_state"], replay.text).toContain(code);
    const after = await api.action(action.id);
    expect(after.approval?.at, "the replay changed nothing").toBe(approved.approval?.at);
  });

  it("7. the fake host is back on v1, checkout errors stay at 0 for the verify window, the problem is resolved", async () => {
    const api = need(night.api, "step 1");
    const problem = need(night.problem, "step 3");
    const action = need(night.action, "step 4");
    need(night.approvedAt, "step 6");

    await waitFor(
      () => host.live(),
      (l) => l.label === "v1" && !l.buggy,
      { what: "fake-host production back on v1", timeoutMs: 60_000 },
    );
    night.rolledBackAt = Date.now();
    // The verify window starts when the shop itself serves v1 (it re-reads the live build every second
    // and checkouts already in flight finish on v2): the last 2 s of checkouts are all v1.
    await waitFor(
      () => shop.stats(2),
      (s) => s.total > 0 && s.byRelease.v2 === undefined,
      { what: "the shop to serve only v1", timeoutMs: 30_000 },
    );
    const windowStart = Date.now();
    await new Promise((r) => setTimeout(r, timing.verifyWindowS * 1000));
    const stats = await shop.stats(Math.floor((Date.now() - windowStart) / 1000));
    expect(stats.total, "checkout traffic kept flowing").toBeGreaterThan(
      timing.verifyWindowS * timing.trafficRate * 0.5,
    );
    expect(stats.failed, JSON.stringify(stats)).toBe(0);
    expect(stats.errorRate).toBe(0);

    const resolved = await waitFor(
      () => api.problem(problem.id),
      (d) => d.problem.state === "resolved",
      {
        what: "the problem to resolve after the verify window",
        timeoutMs: (timing.verifyWindowS + 60) * 1000,
        intervalMs: 1000,
      },
    );
    expect(resolved.problem.resolvedAt).not.toBeNull();
    const done = resolved.actions.find((a) => a.id === action.id);
    expect(done?.state).toBe("done");
    expect(done?.result?.ok).toBe(true);
    await traffic?.stop();
    traffic = null;
  });

  // TODO(cloud/api): expose AccountDO.verifyAudit() as GET /v1/audit/verify → { ok, brokenAt } (owner: cloud/api,
  // "gaps agent (core/api)"). Until it lands this step is expected to fail; when it lands, `it.fails`
  // turns red and this becomes a plain `it`.
  it.fails("8a. the audit chain verifies (GET /v1/audit/verify) [TODO cloud/api: route missing]", async () => {
    const api = need(night.api, "step 1");
    need(night.problem, "step 3");
    const audit = await api.auditVerify();
    expect(audit).toEqual({ ok: true, brokenAt: null });
  });

  it("8b. the weekly report counts 1 needed-you for the night", async () => {
    const api = need(night.api, "step 1");
    const before = need(night.weeklyBefore, "step 1");
    need(night.problem, "step 3");
    // The account persists across runs, so count this night: exactly one more problem that needed Maya.
    const after = await api.weekly();
    expect(after.neededYou - before.neededYou, JSON.stringify({ before, after })).toBe(1);
    expect(after.problems - before.problems).toBe(1);
    expect(after.fixedByHelper - before.fixedByHelper, "approved fixes count as needed-you, not fixed alone").toBe(0);
    // Seconds of Maya's time: first page to approval (whole seconds; allow rounding either way).
    const spentS = need(night.spentMs, "step 6") / 1000;
    const human = after.humanSeconds - before.humanSeconds;
    expect(Math.abs(human - spentS), JSON.stringify({ human, spentS })).toBeLessThanOrEqual(1);
  });
});
