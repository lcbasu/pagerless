import { type Action, type HomeView, type Problem, Timing, type WeekStats } from "@pagerless/schema";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { openWeb, type WebSession } from "../src/browser.js";
import { browserAlertFailures, greetingFor, repeatedSentences, saysCouldNotConfirm } from "../src/checks.js";
import type { Api } from "../src/clients/api.js";
import {
  FakeHost,
  FakeTwilio,
  PushBridge,
  type PushRecord,
  pushActionId,
  pushCategory,
  pushDeepLink,
  pushProblemId,
  pushText,
  Shop,
  type TwilioCall,
} from "../src/clients/dev.js";
import { fakeHostProjectId, people, timing, urls } from "../src/config.js";
import { HttpFailure } from "../src/http.js";
import { newPasskey, readTestPasskeys, testPasskeysToRemove, writeTestPasskeys } from "../src/passkeys.js";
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
  homeBefore?: HomeView;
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
    expect(mine.map((c) => c.kind)).toEqual(expect.arrayContaining(["push_ios", "email", "call"]));
    night.iosTokens = mine.filter((c) => c.kind === "push_ios").map((c) => c.config.deviceToken ?? "");

    const live = await host.live();
    expect(live).toMatchObject({ projectId: fakeHostProjectId, label: "v1", buggy: false });
    const health = await shop.health();
    expect(health.reporter, "the shop reports errors to Pagerless (restart it after a first seed)").not.toBe("off");

    night.weeklyBefore = await api.weekly();
    night.homeBefore = await api.home();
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

  it("5b. while the undo waits for a yes, a push offers Approve for it (PL_APPROVE, pl.actionId, copy asks for a yes)", async () => {
    // Walkthrough bug: pushes always used PL_ALERT ("I'm on it" / Open), so nobody could approve from
    // the lock screen. Escalation keeps sending (Maya, then Sam); any push sent after the helper
    // proposed the undo must carry it.
    const problem = need(night.problem, "step 3");
    const action = need(night.action, "step 4");
    const ours = async () => (await bridge.pushes()).filter((p) => pushProblemId(p) === problem.id);
    let approvePush: PushRecord | undefined;
    try {
      approvePush = await waitFor(
        async () => (await ours()).find((p) => pushCategory(p) === "PL_APPROVE"),
        (p) => p !== undefined,
        { what: `a PL_APPROVE push for ${problem.id}`, timeoutMs: (timing.escalateStepS * 4 + 30) * 1000 },
      );
    } catch (e) {
      const seen = (await ours()).map((p) => ({
        category: pushCategory(p),
        actionId: pushActionId(p),
        ...pushText(p),
      }));
      throw new Error(
        `${e instanceof Error ? e.message : String(e)}\npushes for this problem: ${JSON.stringify(seen)}`,
      );
    }
    if (!approvePush) throw new Error("unreachable: waitFor returned no push");
    expect(pushActionId(approvePush), "the push names the waiting undo").toBe(action.id);
    const { body } = pushText(approvePush);
    expect(body, "the copy asks for a yes").toMatch(/approv|yes|undo/i);
    expect(body, "Approve pushes don't tell Maya to tap \"I'm on it\"").not.toMatch(/I'm on it|I’m on it/i);
  });

  it("5c. the call says each sentence once (no 'This is Pagerless. This is Pagerless.')", async () => {
    const first = need(night.call, "step 5");
    // fake-twilio fills `said` when it fetches the TwiML, a moment after the call is created.
    const call = await waitFor(
      async () => (await twilio.calls()).find((c) => c.sid === first.sid),
      (c) => c !== undefined && c.said.length > 0,
      { what: `the call ${first.sid} to speak`, timeoutMs: 20_000 },
    );
    const said = call?.said ?? [];
    expect(repeatedSentences(said), JSON.stringify(said)).toEqual([]);
  });

  it("6. Maya saves a passkey, approves the undo with it in the web app; a replayed proof is rejected", async () => {
    const api = need(night.api, "step 1");
    const web = need(night.web, "step 5");
    const problem = need(night.problem, "step 3");
    const action = need(night.action, "step 4");
    const { page } = web;

    // A fresh virtual authenticator per run: remove only the passkeys earlier runs saved (as Maya
    // would remove an old phone). Her own passkeys on this local account (Touch ID) stay.
    const onAccount = (await api.me()).passkeys.map((pk) => pk.id);
    for (const id of testPasskeysToRemove(onAccount, readTestPasskeys())) await api.removePasskey(id);
    const before = (await api.me()).passkeys.map((pk) => pk.id);
    await page.goto("/setup/people");
    await page.getByRole("button", { name: /save a passkey|add a passkey for this device/i }).click();
    const afterIds = await waitFor(
      async () => (await api.me()).passkeys.map((pk) => pk.id),
      (ids) => ids.length === before.length + 1,
      { what: "the api to store the new passkey", timeoutMs: 15_000 },
    );
    const saved = newPasskey(before, afterIds);
    expect(saved, "the api stored exactly one new passkey for Maya").not.toBeNull();
    if (saved) writeTestPasskeys([...readTestPasskeys().filter((id) => afterIds.includes(id)), saved]);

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

    // The same signed proof again: the server must refuse it (single-use challenge). Once the fix has
    // started, cloud/api answers with where it is (already_running / already_done, bug #13).
    const replay = await api.approveRaw(action.id, night.approveBody);
    expect(replay.status, replay.text).toBe(409);
    const code = new HttpFailure("POST", replay.url, replay.status, replay.text, "cloud/api").apiError.code;
    expect(["challenge_used", "invalid_state", "already_running", "already_done"], replay.text).toContain(code);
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

  it("7b. the timeline has no 'Couldn't reach Maya by browser alert' lines", async () => {
    const api = need(night.api, "step 1");
    const problem = need(night.problem, "step 3");
    const { timeline } = await api.problem(problem.id);
    expect(browserAlertFailures(timeline).map((t) => t.text)).toEqual([]);
  });

  it("8a. the audit chain verifies (GET /v1/audit/verify)", async () => {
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

    // The dashboard counts the same night the same way (GET /v1/home, same 7-day window).
    const homeBefore = need(night.homeBefore, "step 1");
    const home = await api.home();
    expect(home.stats.needed - homeBefore.stats.needed, JSON.stringify({ homeBefore, home })).toBe(1);
    expect(home.stats.fixed - homeBefore.stats.fixed, "an approved fix is not 'fixed by your helper'").toBe(0);
    expect(home.stats.needed, "home and weekly agree").toBe(after.neededYou);
    expect(home.stats.fixed).toBe(after.fixedByHelper);
  });

  it("8c. the home and weekly screens show those numbers, and the greeting doesn't say 'you haven't been needed'", async () => {
    const api = need(night.api, "step 1");
    const { page } = need(night.web, "step 5");
    const home = await api.home();

    await page.goto("/home");
    const h1 = page.getByRole("heading", { level: 1 }).first();
    await h1.waitFor({ timeout: 15_000 });
    const hour = await page.evaluate(() => new Date().getHours());
    expect(await h1.innerText(), "time-of-day greeting").toMatch(new RegExp(`^${greetingFor(hour)}`));

    const stats = await page.getByRole("region", { name: "This week" }).innerText();
    const shown = (label: RegExp) => Number(new RegExp(`(\\d+)\\s*${label.source}`, "i").exec(stats)?.[1] ?? NaN);
    expect(shown(/needed you/), stats).toBe(home.stats.needed);
    expect(shown(/fixed by your helper/), stats).toBe(home.stats.fixed);

    const main = await page.locator("main").innerText();
    if (home.stats.needed > 0) {
      expect(main, "Maya was needed this week; the greeting must not say otherwise").not.toMatch(
        /haven.?t been needed|not been needed/i,
      );
    }

    await page.goto("/weekly");
    await page
      .getByText(/YOU WERE NEEDED/i)
      .first()
      .waitFor({ timeout: 15_000 });
    const weekly = await page.locator("main").innerText();
    expect(Number(/YOU WERE NEEDED\s+(\d+)/i.exec(weekly)?.[1] ?? NaN), weekly).toBe(home.stats.needed);
    expect(Number(/HELPER FIXED\s+(\d+)/i.exec(weekly)?.[1] ?? NaN), weekly).toBe(home.stats.fixed);
  });

  it("9. a second bad update, approved, then no traffic: the problem is NOT resolved and the timeline says the fix couldn't be confirmed", async () => {
    // Walkthrough bug #11: with no checkouts after the undo there are no errors either, and the verify
    // step counted that as recovery. Zero traffic proves nothing; the problem has to stay open.
    const api = need(night.api, "step 1");
    const { page } = need(night.web, "step 5");
    const first = need(night.problem, "step 3");
    need(night.approvedAt, "step 6");

    // Only v1 on the host, so the undo of v3 goes back to v1 (not to the buggy v2 from step 2).
    await host.reset();
    const dep = await host.deploy("v3", true);
    const deployAt = Date.now();
    expect(dep.live).toBe(true);
    traffic = startTraffic(timing.trafficRate);

    const opened = await waitFor(
      async () =>
        (await api.problems()).filter(
          (p) => p.id !== first.id && p.openedAt >= deployAt - 2000 && isPaymentsProblem(p),
        ),
      (ps) => ps.length > 0,
      { what: "a second payments problem to open after v3", timeoutMs: timing.problemOpenS * 1000 },
    );
    const problem = opened[0] as Problem;
    const d = await waitFor(
      () => api.problem(problem.id),
      (v) => v.actions.some((a) => a.kind === "undo_update" && a.state === "awaiting_approval"),
      { what: "an undo_update waiting for a yes on the second problem", timeoutMs: 60_000, intervalMs: 1000 },
    );
    const action = d.actions.find((a) => a.kind === "undo_update" && a.state === "awaiting_approval") as Action;

    await page.goto(`/problems/${encodeURIComponent(problem.id)}`);
    const approveRes = page.waitForResponse((r) =>
      r.url().endsWith(`/v1/actions/${encodeURIComponent(action.id)}/approve`),
    );
    await page.getByRole("button", { name: "Yes, undo it" }).click();
    const res = await approveRes;
    expect(res.status(), await res.text()).toBe(200);

    // Traffic stops the moment the fix is approved: nobody checks out after the undo.
    await traffic.stop();
    traffic = null;
    await waitFor(
      () => host.live(),
      (l) => l.label === "v1" && !l.buggy,
      { what: "fake-host production back on v1", timeoutMs: 60_000 },
    );

    const settled = await waitFor(
      () => api.problem(problem.id),
      (v) => v.problem.state === "resolved" || saysCouldNotConfirm(v.timeline),
      {
        what: "the verify step to finish (resolved or 'couldn't confirm')",
        // With no traffic, verify keeps watching for up to verifyMaxWindows windows before saying so (#11).
        timeoutMs: (timing.verifyWindowS * Timing.verifyMaxWindows + 60) * 1000,
        intervalMs: 1000,
      },
    );
    const lines = settled.timeline.map((t) => t.text);
    expect(settled.problem.state, `no traffic is not recovery; timeline: ${JSON.stringify(lines)}`).not.toBe(
      "resolved",
    );
    expect(saysCouldNotConfirm(settled.timeline), JSON.stringify(lines)).toBe(true);
    // And it stays that way (no late "resolved" once the window closes).
    await new Promise((r) => setTimeout(r, 5000));
    expect((await api.problem(problem.id)).problem.state).not.toBe("resolved");
    // Close it as Maya would after checking by hand, so escalation stops and the next run starts clean.
    await api.resolve(problem.id, "Closed by make e2e after the no-traffic check.");
  });
});
