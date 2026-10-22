import { env, introspectWorkflow, introspectWorkflowInstance } from "cloudflare:test";
import { Timing, WorkflowIds } from "@pagerless/schema";
import { describe, expect, it } from "vitest";
import { release } from "../src/env.js";
import type { EscalateResult, FixResult } from "../src/index.js";
import { account, action, hostState, problem, seed, team, uid } from "./fixtures.js";

async function runFix(acc: string, prb: string, act: string, mode?: "verify") {
  const id = mode ? WorkflowIds.verify(act) : WorkflowIds.fix(act);
  const wf = await introspectWorkflowInstance(env.FIX, id);
  await wf.modify(async (m) => {
    await m.disableSleeps();
  });
  const params = { accountId: acc, problemId: prb, actionId: act };
  release(await env.FIX.create({ id, params: mode ? { ...params, mode } : params }));
  await wf.waitForStatus("complete");
  const out = (await wf.getOutput()) as FixResult;
  await wf.dispose();
  return out;
}

describe("FixWorkflow", () => {
  it("approved undo: goes back to the previous update, verifies, resolves the problem", async () => {
    const acc = uid("acc");
    const prb = uid("prb");
    const act = uid("act");
    const a = action(act, prb);
    await seed(acc, { problem: problem(prb, "wake", "acked"), ...team(), action: a, script: { rates: [3, 0, 0] } });

    const out = await runFix(acc, prb, act);

    expect(out.outcome).toBe("done");
    expect(out.rates).toEqual([3, 0, 0]);
    const st = await account(acc).state();
    expect(st.actionStates).toEqual(["running", "verifying", "done"]);
    expect(st.action?.result?.ok).toBe(true);
    expect(st.problem.state).toBe("resolved");
    expect(st.problem.summary).toContain('Undo the 3:08 update: worked. Went back to "3:01 update".');
    expect(st.reopened).toEqual([]);
    expect((await hostState(a.target?.resource ?? "")).calls).toEqual(["undo:v1"]);
  });

  it("#11: no traffic since the fix: not resolved; reopened and a human is told (not paged)", async () => {
    const acc = uid("acc");
    const prb = uid("prb");
    const act = uid("act");
    await seed(acc, {
      problem: problem(prb, "wake", "acked"),
      ...team(),
      action: action(act, prb),
      script: { rates: [0], traffic: [{ requests: 0 }] },
    });
    await using escalations = await introspectWorkflow(env.ESCALATE);
    await escalations.modifyAll(async (m) => {
      await m.disableSleeps();
    });

    const out = await runFix(acc, prb, act);

    expect(out.outcome).toBe("unconfirmed");
    // Kept watching up to the max window before giving up.
    expect(out.rates).toHaveLength(Timing.verifyPolls * Timing.verifyMaxWindows);
    const st = await account(acc).state();
    expect(st.resolved).toEqual([]);
    expect(st.problem.state).not.toBe("resolved");
    expect(st.actionStates).toEqual(["running", "verifying", "done"]);
    expect(st.action?.result?.ok).toBe(false);
    expect(st.action?.result?.detail).toContain("Couldn't confirm: no traffic since the fix.");
    expect(st.reopened).toHaveLength(1);

    const [esc] = await escalations.get();
    if (!esc) throw new Error("expected a tell-level Escalate run");
    await esc.waitForStatus("complete");
    expect(((await esc.getOutput()) as EscalateResult).outcome).toBe("told");
    const sent = (await account(acc).state()).deliveries;
    expect(sent.length).toBeGreaterThan(0);
    expect(sent.every((d) => d.level === "tell" && d.kind !== "call")).toBe(true);
    expect(sent[0]?.body).toContain("Couldn't confirm: no traffic since the fix.");
  });

  it("#11: traffic with no errors: resolved, even when the traffic only comes after the first window", async () => {
    const acc = uid("acc");
    const prb = uid("prb");
    const act = uid("act");
    await seed(acc, {
      problem: problem(prb, "wake", "acked"),
      ...team(),
      action: action(act, prb),
      script: {
        rates: [0],
        traffic: [{ requests: 0 }, { requests: 0 }, { requests: 0 }, { requests: 0 }, { requests: 6 }],
      },
    });

    const out = await runFix(acc, prb, act);

    expect(out.outcome).toBe("done");
    expect(out.rates).toHaveLength(5);
    const st = await account(acc).state();
    expect(st.problem.state).toBe("resolved");
    expect(st.reopened).toEqual([]);
  });

  it("#11: an app that sends no request metrics: heartbeats since the fix are the evidence", async () => {
    const acc = uid("acc");
    const prb = uid("prb");
    const act = uid("act");
    await seed(acc, {
      problem: problem(prb, "wake", "acked"),
      ...team(),
      action: action(act, prb),
      script: { rates: [0], traffic: [{ requests: 0, heartbeats: 1 }], requestMetrics: false },
    });
    const out = await runFix(acc, prb, act);
    expect(out.outcome).toBe("done");
    expect(out.rates).toHaveLength(Timing.verifyPolls);
  });

  it("#14: the fix summary names the whole verified window, not one slice", async () => {
    const acc = uid("acc");
    const prb = uid("prb");
    const act = uid("act");
    await seed(acc, {
      problem: problem(prb, "wake", "acked"),
      ...team(),
      action: action(act, prb),
      script: { rates: [0] },
    });
    const out = await runFix(acc, prb, act);
    // VERIFY_WINDOW_S is 300 in the test worker: three 100 s slices.
    expect(out.detail).toContain("No new errors for 5 min after the fix.");

    // Watched longer while waiting for traffic: five slices of 100 s.
    const acc2 = uid("acc");
    const prb2 = uid("prb");
    const act2 = uid("act");
    const quiet = { requests: 0 };
    await seed(acc2, {
      problem: problem(prb2, "wake", "acked"),
      ...team(),
      action: action(act2, prb2),
      script: { rates: [0], traffic: [quiet, quiet, quiet, quiet, { requests: 6 }] },
    });
    expect((await runFix(acc2, prb2, act2)).detail).toContain("No new errors for 8 min after the fix.");
  });

  it("verify fails after an undo: keeps the undo (never re-deploys the bad update), fails it, reopens and escalates", async () => {
    const acc = uid("acc");
    const prb = uid("prb");
    const act = uid("act");
    const a = action(act, prb, { policy: "alone", state: "proposed", approval: null });
    await seed(acc, { problem: problem(prb, "wake", "fixing"), ...team(), action: a, script: { rates: [9, 7, 5] } });
    await using escalations = await introspectWorkflow(env.ESCALATE);
    await escalations.modifyAll(async (m) => {
      await m.disableSleeps();
    });

    const out = await runFix(acc, prb, act);

    expect(out.outcome).toBe("failed_verify");
    const st = await account(acc).state();
    expect(st.actionStates).toEqual(["running", "verifying", "failed"]);
    expect(st.action?.result?.ok).toBe(false);
    expect(st.action?.result?.detail).toMatch(
      /^The undo didn't stop the errors; I left it in place and woke you\. \(5 in the last /,
    );
    // Only the undo: v2 (the known-bad update) is never put back live.
    expect((await hostState(a.target?.resource ?? "")).calls).toEqual(["undo:v1"]);
    expect(st.reopened).toHaveLength(1);

    const [esc] = await escalations.get();
    if (!esc) throw new Error("expected an Escalate run after the failed verify");
    await esc.waitForStatus("complete");
    expect(((await esc.getOutput()) as EscalateResult).outcome).toBe("exhausted");
    const after = await account(acc).state();
    expect(after.deliveries.filter((d) => d.kind === "call").map((d) => d.personId)).toEqual(["per_maya", "per_sam"]);
  });

  it("host has no API for it (NotSupported): fails with a guided fix and escalates", async () => {
    const acc = uid("acc");
    const prb = uid("prb");
    const act = uid("act");
    const a = action(act, prb, {
      kind: "restart",
      title: "Restart the shop",
      target: { hostId: "lovable", connectionId: "con_test", resource: "site" },
    });
    await seed(acc, { problem: problem(prb), ...team(), action: a });
    await using escalations = await introspectWorkflow(env.ESCALATE);
    await escalations.modifyAll(async (m) => {
      await m.disableSleeps();
    });

    const out = await runFix(acc, prb, act);

    expect(out.outcome).toBe("not_supported");
    expect(out.detail).toMatch(/^Lovable's API can publish but can't go back/);
    expect(out.detail).toContain("\n1. ");
    const st = await account(acc).state();
    expect(st.actionStates).toEqual(["running", "failed"]);
    expect(st.action?.result).toEqual({ ok: false, detail: out.detail });
    expect(st.reopened).toHaveLength(1);
    const instances = await escalations.get();
    expect(instances).toHaveLength(1);
    await instances[0]?.waitForStatus("complete");
  });

  it("unknown host connector is treated as NotSupported", async () => {
    const acc = uid("acc");
    const prb = uid("prb");
    const act = uid("act");
    const a = action(act, prb, { target: { hostId: "replit", connectionId: "con_test", resource: "x" } });
    await seed(acc, { problem: problem(prb), ...team(), action: a });
    await using escalations = await introspectWorkflow(env.ESCALATE);
    await escalations.modifyAll(async (m) => {
      await m.disableSleeps();
    });
    const out = await runFix(acc, prb, act);
    expect(out.outcome).toBe("not_supported");
    expect(out.detail).toMatch(/^Replit has no public API to undo or restart/);
  });

  it("missing credentials fail plainly and escalate", async () => {
    const acc = uid("acc");
    const prb = uid("prb");
    const act = uid("act");
    const a = action(act, prb, { target: { hostId: "fake", connectionId: "con_gone", resource: uid("shop") } });
    await seed(acc, { problem: problem(prb), ...team(), action: a });
    await using escalations = await introspectWorkflow(env.ESCALATE);
    await escalations.modifyAll(async (m) => {
      await m.disableSleeps();
    });
    const out = await runFix(acc, prb, act);
    expect(out.outcome).toBe("failed");
    expect(out.detail).toBe("We lost access to your host. Reconnect it in Pagerless, then try the fix again.");
    expect((await account(acc).state()).reopened).toHaveLength(1);
  });

  it("add capacity, verify fails: keeps the capacity (no scale back), fails it and escalates", async () => {
    const acc = uid("acc");
    const prb = uid("prb");
    const act = uid("act");
    const a = action(act, prb, {
      kind: "add_capacity",
      title: "Add capacity",
      params: { factor: 2 },
      policy: "alone",
      state: "proposed",
    });
    await seed(acc, { problem: problem(prb), ...team(), action: a, script: { rates: [4] } });
    await using escalations = await introspectWorkflow(env.ESCALATE);
    await escalations.modifyAll(async (m) => {
      await m.disableSleeps();
    });
    const out = await runFix(acc, prb, act);
    expect(out.outcome).toBe("failed_verify");
    expect(out.detail).toMatch(/^The extra capacity didn't stop the errors; I left it in place and woke you\./);
    const h = await hostState(a.target?.resource ?? "");
    expect(h.calls).toEqual(["scale:2"]);
    expect(h.replicas).toBe(2);
    expect((await account(acc).state()).reopened).toHaveLength(1);
  });

  it("add capacity, recovered: capacity stays on and the result says a person may scale it back", async () => {
    const acc = uid("acc");
    const prb = uid("prb");
    const act = uid("act");
    const a = action(act, prb, {
      kind: "add_capacity",
      title: "Add capacity",
      params: { factor: 2 },
      policy: "alone",
      state: "proposed",
    });
    await seed(acc, { problem: problem(prb), ...team(), action: a, script: { rates: [0] } });
    const out = await runFix(acc, prb, act);
    expect(out.outcome).toBe("done");
    expect(out.detail).toContain("scale it back when you're ready");
    expect((await hostState(a.target?.resource ?? "")).calls).toEqual(["scale:2"]);
  });

  it("restart, verify fails: nothing to put back; fails with a plain message and escalates", async () => {
    const acc = uid("acc");
    const prb = uid("prb");
    const act = uid("act");
    const resource = uid("shop");
    const a = action(act, prb, {
      kind: "restart",
      title: "Restart the shop",
      target: { hostId: "fake", connectionId: "con_test", resource },
    });
    await seed(acc, { problem: problem(prb), ...team(), action: a, script: { rates: [3] } });
    await using escalations = await introspectWorkflow(env.ESCALATE);
    await escalations.modifyAll(async (m) => {
      await m.disableSleeps();
    });
    const out = await runFix(acc, prb, act);
    expect(out.outcome).toBe("failed_verify");
    expect(out.detail).toMatch(/^The restart didn't stop the errors; I woke you\./);
    expect((await hostState(resource)).calls).toEqual(["restart"]);
    expect(await escalations.get()).toHaveLength(1);
  });

  it("not approved yet: nothing runs", async () => {
    const acc = uid("acc");
    const prb = uid("prb");
    const act = uid("act");
    const a = action(act, prb, { state: "awaiting_approval", approval: null });
    await seed(acc, { problem: problem(prb), ...team(), action: a });
    const out = await runFix(acc, prb, act);
    expect(out.outcome).toBe("not_runnable");
    expect((await account(acc).state()).actionStates).toEqual([]);
    expect((await hostState(a.target?.resource ?? "")).calls).toEqual([]);
  });

  it("never-list kinds are refused even when approved", async () => {
    const acc = uid("acc");
    const prb = uid("prb");
    const act = uid("act");
    const a = action(act, prb, { kind: "data_change", title: "Delete old orders", policy: "alone" });
    await seed(acc, { problem: problem(prb), ...team(), action: a });
    const out = await runFix(acc, prb, act);
    expect(out.outcome).toBe("refused");
    expect((await account(acc).state()).actionStates).toEqual(["refused"]);
  });

  it("an explicit toVersionId is used for the undo", async () => {
    const acc = uid("acc");
    const prb = uid("prb");
    const act = uid("act");
    const a = action(act, prb, { params: { toVersionId: "v1" } });
    await seed(acc, { problem: problem(prb), ...team(), action: a, script: { rates: [0] } });
    const out = await runFix(acc, prb, act);
    expect(out.outcome).toBe("done");
    expect((await hostState(a.target?.resource ?? "")).calls).toEqual(["undo:v1"]);
  });

  it("B2: the blamed update was already undone: says so plainly and checks the errors, no failure", async () => {
    // Walkthrough, 22 Oct: live was already the older update; the undo failed with "There is no
    // earlier update to go back to." and paged everyone.
    const acc = uid("acc");
    const prb = uid("prb");
    const first = action(uid("act"), prb, { params: { toVersionId: "v1" } });
    await seed(acc, { problem: problem(prb), ...team(), action: first, script: { rates: [0] } });
    await runFix(acc, prb, first.id); // v1 is live now

    const act = uid("act");
    const a = action(act, prb, {
      title: "Undo the 10:29 update",
      params: { fromRelease: "v2", toRelease: "v1" },
      target: first.target,
    });
    await seed(acc, { problem: problem(prb, "wake", "acked"), ...team(), action: a, script: { rates: [0] } });
    const out = await runFix(acc, prb, act);

    expect(out.outcome).toBe("done");
    const st = await account(acc).state();
    expect(st.actionStates).toEqual(["running", "verifying", "done"]);
    expect(st.action?.result?.detail).toContain("The 10:29 update isn't live any more.");
    expect(st.reopened).toEqual([]);
    expect((await hostState(a.target?.resource ?? "")).calls).toEqual(["undo:v1"]); // nothing new ran
  });
});

describe("FixWorkflow, verify-only (the customer's agent did the fix)", () => {
  const reported = (act: string, prb: string) =>
    action(act, prb, {
      kind: "custom",
      title: "Roll back the checkout change",
      proposedBy: "agent",
      target: null,
      state: "verifying",
      result: { ok: true, detail: "Reverted commit abc123 and redeployed." },
    });

  it("errors stop: done, problem resolved by the agent, nothing run on the host", async () => {
    const acc = uid("acc");
    const prb = uid("prb");
    const act = uid("act");
    await seed(acc, {
      problem: problem(prb, "wake", "fixing"),
      ...team(),
      action: reported(act, prb),
      script: { rates: [2, 0, 0] },
    });

    const out = await runFix(acc, prb, act, "verify");

    expect(out.outcome).toBe("done");
    const st = await account(acc).state();
    expect(st.actionStates).toEqual(["done"]);
    expect(st.problem.state).toBe("resolved");
    expect(st.problem.summary).toContain("Reverted commit abc123 and redeployed. No new errors");
    expect(st.reopened).toEqual([]);
  });

  it("errors continue: failed (no revert possible), reopened and escalated", async () => {
    const acc = uid("acc");
    const prb = uid("prb");
    const act = uid("act");
    await seed(acc, {
      problem: problem(prb, "wake", "fixing"),
      ...team(),
      action: reported(act, prb),
      script: { rates: [6] },
    });
    await using escalations = await introspectWorkflow(env.ESCALATE);
    await escalations.modifyAll(async (m) => {
      await m.disableSleeps();
    });

    const out = await runFix(acc, prb, act, "verify");

    expect(out.outcome).toBe("failed");
    const st = await account(acc).state();
    expect(st.actionStates).toEqual(["failed"]);
    expect(st.action?.result?.detail).toContain("Roll back the checkout change didn't stop the errors (6 in the last");
    expect(st.reopened).toHaveLength(1);
    const runs = await escalations.get();
    expect(runs).toHaveLength(1);
    await runs[0]?.waitForStatus("complete");
  });

  it("does nothing unless the action is verifying", async () => {
    const acc = uid("acc");
    const prb = uid("prb");
    const act = uid("act");
    await seed(acc, { problem: problem(prb), ...team(), action: { ...reported(act, prb), state: "approved" } });
    const out = await runFix(acc, prb, act, "verify");
    expect(out.outcome).toBe("not_runnable");
    expect((await account(acc).state()).actionStates).toEqual([]);
  });
});

describe("FixWorkflow, host semantics", () => {
  it("database undo with no snapshot goes to 1 min before the problem opened; nothing to revert", async () => {
    const acc = uid("acc");
    const prb = uid("prb");
    const act = uid("act");
    const resource = uid("db");
    const a = action(act, prb, {
      title: "Put the database back to just before 3:08",
      target: { hostId: "neon", connectionId: "con_test", resource },
    });
    const opened = Date.UTC(2026, 9, 22, 3, 8, 0);
    await seed(acc, {
      problem: { ...problem(prb, "wake", "acked"), openedAt: opened },
      ...team(),
      action: a,
      script: { rates: [0] },
    });
    const out = await runFix(acc, prb, act);
    expect(out.outcome).toBe("done");
    expect(out.detail).toContain("Put the database back to 03:07 UTC, 1 min before the problem started.");
    expect((await hostState(resource)).calls).toEqual(["undo:at:2026-10-22T03:07:00.000Z"]);
  });

  it("host says no (ok:false): failed and escalated at once, no retry", async () => {
    const acc = uid("acc");
    const prb = uid("prb");
    const act = uid("act");
    const resource = uid("pinned");
    const a = action(act, prb, {
      kind: "restart",
      title: "Restart the shop",
      target: { hostId: "fake", connectionId: "con_test", resource },
    });
    await seed(acc, { problem: problem(prb), ...team(), action: a });
    await using escalations = await introspectWorkflow(env.ESCALATE);
    await escalations.modifyAll(async (m) => {
      await m.disableSleeps();
    });
    const out = await runFix(acc, prb, act);
    expect(out.outcome).toBe("failed");
    expect(out.detail).toBe("Your host refused the restart: traffic is pinned to an old revision");
    expect((await hostState(resource)).calls).toEqual(["restart"]);
    expect((await account(acc).state()).reopened).toHaveLength(1);
    expect(await escalations.get()).toHaveLength(1);
  });
});
