import { type ApprovalProof, accountErrorCode, WorkflowIds } from "@pagerless/schema";
import { describe, expect, it } from "vitest";
import type { AccountDO } from "../src/account.js";
import { event, inDO, makeAuthenticator, maya, msg, T0, uid } from "./fixtures.js";

async function setup(o: AccountDO, acc: string): Promise<string> {
  await o.upsertPerson(maya);
  await o.upsertPerson({ ...maya, id: "per_sam", name: "Sam", email: "sam@example.com", order: 1 });
  const r = await o.ingest(Array.from({ length: 3 }, () => msg(acc, event({ route: "/api/checkout" }))));
  return r.opened[0] ?? "";
}

const propose = (
  o: AccountDO,
  problemId: string,
  kind: Parameters<AccountDO["proposeAction"]>[0]["kind"],
  extra = {},
) =>
  o.proposeAction({
    problemId,
    kind,
    title: "Undo the 3:08 update",
    params: {},
    target: { hostId: "fake", connectionId: "con_1", resource: "shop" },
    proposedBy: "helper",
    reversible: true,
    ...extra,
  });

async function codeOf(p: Promise<unknown>): Promise<string | null> {
  try {
    await p;
    return null;
  } catch (err) {
    return accountErrorCode(err) ?? (err instanceof Error ? err.name : "unknown");
  }
}

describe("proposeAction: policy outcomes", () => {
  it("balanced preset: restart alone → approved and Fix starts; undo asks; data change refused", async () => {
    const acc = uid("acc");
    const out = await inDO(acc, async (o, { started }) => {
      const pid = await setup(o, acc);
      started.length = 0;
      const restart = await propose(o, pid, "restart", { actor: "agent:tok_1", proposedBy: "agent" });
      const undo = await propose(o, pid, "undo_update");
      const data = await propose(o, pid, "data_change");
      return { restart, undo, data, started: [...started], audit: await o.audit(0, 200) };
    });
    expect(out.restart).toMatchObject({ state: "approved", policy: "alone" });
    expect(out.restart.policyReason).toContain("restart");
    expect(out.undo).toMatchObject({ state: "awaiting_approval", policy: "ask" });
    expect(out.data).toMatchObject({ state: "refused", policy: "never" });
    expect(out.started).toEqual([
      {
        binding: "FIX",
        id: WorkflowIds.fix(out.restart.id),
        params: { accountId: acc, problemId: out.restart.problemId, actionId: out.restart.id },
      },
    ]);
    const proposed = out.audit.filter((a) => a.kind === "action.proposed");
    expect(proposed.map((a) => a.actor)).toEqual(["agent:tok_1", "helper", "helper"]);
  });

  it("a taught rule (undo alone when payments break after a deploy) is honoured", async () => {
    const acc = uid("acc");
    const undo = await inDO(acc, async (o) => {
      await o.ingest([msg(acc, event({ type: "deploy", release: "v2", error: undefined }), T0 - 60_000)]);
      const pid = await setup(o, acc);
      await o.setRule(
        { kind: "undo_update", mode: "alone", when: { floor: ["payments_failing"], afterDeployWithinS: 600 } },
        "per_maya",
      );
      return propose(o, pid, "undo_update");
    });
    expect(undo.state).toBe("approved");
  });
});

describe("approvals", () => {
  it("passkey: a valid assertion over the issued challenge approves and starts Fix", async () => {
    const acc = uid("acc");
    const auth = await makeAuthenticator();
    const out = await inDO(acc, async (o, { started }) => {
      const pid = await setup(o, acc);
      await o.addPasskey({
        id: auth.credentialId,
        personId: "per_maya",
        publicKey: auth.publicKey,
        counter: 0,
        createdAt: T0,
      });
      const a = await propose(o, pid, "undo_update");
      const ch = await o.requestApproval(a.id, "per_maya");
      const approved = await o.approve(a.id, "per_maya", await auth.assert(ch.challenge));
      return { a, ch, approved, started: [...started] };
    });
    expect(out.ch.challenge).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(out.ch.expiresAt).toBe(T0 + 600_000);
    expect(out.approved.state).toBe("approved");
    expect(out.approved.approval).toMatchObject({ personId: "per_maya", method: "passkey" });
    expect(out.started.at(-1)).toMatchObject({ binding: "FIX", id: WorkflowIds.fix(out.a.id) });
  });

  it("rejects replayed, expired, wrong-action, wrong-person and forged proofs", async () => {
    const acc = uid("acc");
    const auth = await makeAuthenticator();
    const clock = { t: T0 };
    const codes = await inDO(
      acc,
      async (o) => {
        const pid = await setup(o, acc);
        await o.addPasskey({
          id: auth.credentialId,
          personId: "per_maya",
          publicKey: auth.publicKey,
          counter: 0,
          createdAt: T0,
        });
        const a1 = await propose(o, pid, "undo_update");
        const a2 = await propose(o, pid, "undo_update");
        const a3 = await propose(o, pid, "undo_update");

        // wrong action: challenge for a1 used on a2
        const c1 = await o.requestApproval(a1.id, "per_maya");
        const wrongAction = await codeOf(o.approve(a2.id, "per_maya", await auth.assert(c1.challenge)));
        // wrong person: challenge for Maya presented as Sam
        const wrongPerson = await codeOf(o.approve(a1.id, "per_sam", await auth.assert(c1.challenge)));
        // forged: signed for another relying party
        const forged = await codeOf(
          o.approve(a1.id, "per_maya", await auth.assert(c1.challenge, { rpId: "evil.example" })),
        );
        // no user verification (no Face ID / fingerprint)
        const noUv = await codeOf(o.approve(a1.id, "per_maya", await auth.assert(c1.challenge, { flags: 0x01 })));
        // ok, then replay the same challenge
        const proof = await auth.assert(c1.challenge);
        await o.approve(a1.id, "per_maya", proof);
        const c2 = await o.requestApproval(a2.id, "per_maya");
        const replayOnOther = await codeOf(o.approve(a2.id, "per_maya", await auth.assert(c1.challenge)));
        // expired
        const c3 = await o.requestApproval(a3.id, "per_maya");
        clock.t += 601_000;
        const expired = await codeOf(o.approve(a3.id, "per_maya", await auth.assert(c3.challenge)));
        // never issued
        const unknown = await codeOf(o.approve(a2.id, "per_maya", await auth.assert("bm90LWlzc3VlZA")));
        void c2;
        return { wrongAction, wrongPerson, forged, noUv, replayOnOther, expired, unknown };
      },
      { clock },
    );
    expect(codes).toEqual({
      wrongAction: "approval_mismatch",
      wrongPerson: "approval_mismatch",
      forged: "proof_invalid",
      noUv: "proof_invalid",
      replayOnOther: "approval_replayed",
      expired: "approval_expired",
      unknown: "approval_missing",
    });
  });

  it("a replayed proof for an already approved action is refused, and failures are audited", async () => {
    const acc = uid("acc");
    const auth = await makeAuthenticator();
    const out = await inDO(acc, async (o) => {
      const pid = await setup(o, acc);
      await o.addPasskey({
        id: auth.credentialId,
        personId: "per_maya",
        publicKey: auth.publicKey,
        counter: 0,
        createdAt: T0,
      });
      const a = await propose(o, pid, "undo_update");
      const ch = await o.requestApproval(a.id, "per_maya");
      const proof = await auth.assert(ch.challenge);
      await o.approve(a.id, "per_maya", proof);
      const again = await codeOf(o.approve(a.id, "per_maya", proof));
      return { again, audit: await o.audit(0, 500) };
    });
    expect(out.again).toBe("invalid_state");
    expect(out.audit.filter((e) => e.kind === "approval.failed")).toHaveLength(1);
  });

  it("tap is refused for kinds that need a passkey and accepted where the rule allows it", async () => {
    const acc = uid("acc");
    const out = await inDO(acc, async (o) => {
      const pid = await setup(o, acc);
      const undo = await propose(o, pid, "undo_update");
      const pause = await propose(o, pid, "pause");
      const tap: ApprovalProof = { method: "tap", sessionId: "ses_1" };
      await o.requestApproval(undo.id, "per_maya");
      const undoCode = await codeOf(o.approve(undo.id, "per_maya", tap));
      const noChallenge = await codeOf(o.approve(pause.id, "per_maya", tap));
      await o.requestApproval(pause.id, "per_maya");
      const paused = await o.approve(pause.id, "per_maya", tap);
      return { undoCode, noChallenge, paused };
    });
    expect(out.undoCode).toBe("passkey_required");
    expect(out.noChallenge).toBe("approval_missing");
    expect(out.paused).toMatchObject({ state: "approved", approval: { method: "tap" } });
  });

  it("reject closes the action and its open challenges", async () => {
    const acc = uid("acc");
    const out = await inDO(acc, async (o) => {
      const pid = await setup(o, acc);
      const a = await propose(o, pid, "pause");
      await o.requestApproval(a.id, "per_maya");
      const rejected = await o.reject(a.id, "per_maya");
      const late = await codeOf(o.approve(a.id, "per_maya", { method: "tap", sessionId: "s" }));
      return { rejected, late };
    });
    expect(out.rejected.state).toBe("rejected");
    expect(out.late).toBe("invalid_state");
  });
});

describe("action lifecycle and the agent loop", () => {
  it("setActionState follows allowed transitions, is idempotent and moves the problem to fixing", async () => {
    const acc = uid("acc");
    const out = await inDO(acc, async (o) => {
      const pid = await setup(o, acc);
      const a = await propose(o, pid, "restart");
      const running = await o.setActionState(a.id, "running");
      const again = await o.setActionState(a.id, "running");
      const bad = await codeOf(o.setActionState(a.id, "approved"));
      const done = await o.setActionState(a.id, "done", { ok: true, detail: "Restarted" });
      return { running, again, bad, done, p: await o.getProblem(pid) };
    });
    expect(out.running.state).toBe("running");
    expect(out.again.state).toBe("running");
    expect(out.bad).toBe("invalid_state");
    expect(out.done.result).toEqual({ ok: true, detail: "Restarted" });
    expect(out.p?.state).toBe("fixing");
  });

  it("an agent's own target-less fix: no Fix on approval; ok report starts verify-only Fix", async () => {
    const acc = uid("acc");
    const out = await inDO(acc, async (o, { started }) => {
      const pid = await setup(o, acc);
      started.length = 0;
      const a = await propose(o, pid, "custom", { target: null, proposedBy: "agent", actor: "agent:tok_9" });
      await o.requestApproval(a.id, "per_maya");
      await o.approve(a.id, "per_maya", { method: "tap", sessionId: "s" });
      const afterApprove = [...started];
      const reported = await o.reportActionResult(a.id, "agent:tok_9", { ok: true, detail: "Patched the bug" });
      const notAgain = await codeOf(o.reportActionResult(a.id, "agent:tok_9", { ok: true, detail: "x" }));
      return { afterApprove, reported, notAgain, started: [...started] };
    });
    expect(out.afterApprove).toEqual([]);
    expect(out.reported.state).toBe("verifying");
    expect(out.notAgain).toBe("ActionNotReportable");
    expect(out.started).toEqual([
      {
        binding: "FIX",
        id: WorkflowIds.verify(out.reported.id),
        params: { accountId: acc, problemId: out.reported.problemId, actionId: out.reported.id, mode: "verify" },
      },
    ]);
  });

  it("a failed agent fix reopens the problem and escalates again", async () => {
    const acc = uid("acc");
    const out = await inDO(acc, async (o, { started }) => {
      const pid = await setup(o, acc);
      await o.ack(pid, "per_maya");
      const a = await propose(o, pid, "custom", { target: null, proposedBy: "agent" });
      await o.requestApproval(a.id, "per_maya");
      await o.approve(a.id, "per_maya", { method: "tap", sessionId: "s" });
      started.length = 0;
      const failed = await o.reportActionResult(a.id, "agent:tok", { ok: false, detail: "Didn't help" });
      return { failed, p: await o.getProblem(pid), started: [...started] };
    });
    expect(out.failed.state).toBe("failed");
    expect(out.p).toMatchObject({ state: "open", ackedAt: null });
    expect(out.started[0]).toMatchObject({
      binding: "ESCALATE",
      id: WorkflowIds.escalateAfterFix(out.p?.id ?? "", out.failed.id),
    });
  });

  it("askHuman delivers to the first person in order; answers are single use", async () => {
    const acc = uid("acc");
    const out = await inDO(acc, async (o) => {
      const pid = await setup(o, acc);
      await o.upsertChannel({
        id: "chn_maya_web",
        kind: "web",
        personId: "per_maya",
        config: {},
        levels: ["wake", "tell"],
        lastTestAt: null,
        lastTestOk: null,
      });
      const q = await o.askHuman({ problemId: pid, question: "Can I restart the payments worker?", actor: "agent:t" });
      const answered = await o.answerQuestion(q.id, "per_maya", "yes");
      const twice = await codeOf(o.answerQuestion(q.id, "per_maya", "no"));
      return { q, answered, twice };
    });
    expect(out.q.answer).toBeNull();
    expect(out.answered).toMatchObject({ answer: "yes", answeredBy: "per_maya" });
    expect(out.twice).toBe("QuestionClosed");
  });
});

describe("ack, resolve, reopen, stats", () => {
  it("tracks a human ack and a helper fix in weekStats", async () => {
    const acc = uid("acc");
    const clock = { t: T0 };
    const stats = await inDO(
      acc,
      async (o) => {
        const pid = await setup(o, acc);
        // Human time runs from the first successful page, not from when the problem opened.
        await o.recordDelivery(pid, { personId: "per_maya", channelKind: "push_ios", ok: false, at: T0 + 10_000 });
        await o.recordDelivery(pid, { personId: "per_maya", channelKind: "push_ios", ok: true, at: T0 + 30_000 });
        clock.t = T0 + 90_000;
        await o.ack(pid, "per_maya");
        await o.resolve(pid, "per_maya", "Undid the update");
        const reopened = await o.reopen(pid, "helper", "the fix did not hold");
        expect(reopened.state).toBe("open");
        return o.weekStats(T0 - 1000, T0 + 7 * 86_400_000);
      },
      { clock },
    );
    expect(stats).toMatchObject({ problems: 1, neededYou: 1, humanSeconds: 60 });
  });

  it("a fix resolved after a Face ID yes, with no ack, counts as needed you and exposes firstHumanAt (#18)", async () => {
    const acc = uid("acc");
    const clock = { t: T0 };
    const auth = await makeAuthenticator();
    const out = await inDO(
      acc,
      async (o) => {
        const pid = await setup(o, acc);
        await o.addPasskey({
          id: auth.credentialId,
          personId: "per_maya",
          publicKey: auth.publicKey,
          counter: 0,
          createdAt: T0,
        });
        const a = await propose(o, pid, "undo_update");
        clock.t = T0 + 30_000;
        const ch = await o.requestApproval(a.id, "per_maya");
        await o.approve(a.id, "per_maya", await auth.assert(ch.challenge));
        await o.setActionState(a.id, "running");
        await o.setActionState(a.id, "done", { ok: true, detail: "Undid it" });
        await o.resolve(pid, "helper", "Undid the update");
        return {
          stats: await o.weekStats(T0 - 1000, T0 + 7 * 86_400_000),
          problem: await o.getProblem(pid),
          listed: (await o.listProblems({ state: "resolved" }))[0],
        };
      },
      { clock },
    );
    expect(out.problem?.ackedAt).toBeNull();
    expect(out.stats).toMatchObject({ neededYou: 1, fixedByHelper: 0 });
    expect(out.problem?.firstHumanAt).toBe(T0 + 30_000);
    expect(out.listed?.firstHumanAt).toBe(T0 + 30_000);
  });

  it("a human who acts without being paged counts as needed, with no alert-to-answer time", async () => {
    const acc = uid("acc");
    const clock = { t: T0 };
    const stats = await inDO(
      acc,
      async (o) => {
        const pid = await setup(o, acc);
        clock.t = T0 + 3_600_000;
        await o.ack(pid, "per_maya");
        return o.weekStats(T0 - 1000, T0 + 7 * 86_400_000);
      },
      { clock },
    );
    expect(stats).toMatchObject({ neededYou: 1, humanSeconds: 0 });
  });
});
