import { env, introspectWorkflowInstance } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import type { EscalateResult } from "../src/index.js";
import { account, action, channel, maya, problem, sam, seed, team, uid } from "./fixtures.js";

async function start(accountId: string, problemId: string, id = uid("esc")) {
  return { id, create: () => env.ESCALATE.create({ id, params: { accountId, problemId } }) };
}

const sendsOf = async (accountId: string) =>
  (await account(accountId).state()).deliveries.map((d) => `${d.personId}:${d.kind}:${d.ok ? "ok" : "fail"}`);

describe("EscalateWorkflow", () => {
  it("C5: a wake that upgrades a tell doesn't send the same push again; it goes on to the call", async () => {
    // Walkthrough cycle 3: Maya got a tell push + email, then the same push + email again at wake.
    const acc = uid("acc");
    const prb = uid("prb");
    await seed(acc, {
      problem: problem(prb),
      ...team(),
      script: { ackAfterSends: 1, alreadyReached: [{ personId: maya.id, channelKind: "push_ios" }] },
    });
    // The tell's claim (core tracks who it reached).
    const fake = env.ACCOUNT.get(env.ACCOUNT.idFromName(acc)) as unknown as {
      claimEscalation(p: string, r: string, l: "tell", ms: number): Promise<unknown>;
    };
    await fake.claimEscalation(prb, `esc_${prb}`, "tell", 60_000);
    const run = await start(acc, prb, `esc_${prb}_wake`);
    await using wf = await introspectWorkflowInstance(env.ESCALATE, run.id);
    await wf.modify(async (m) => {
      await m.disableSleeps();
    });
    await run.create();
    await wf.waitForStatus("complete");
    expect(await sendsOf(acc)).toEqual(["per_maya:call:ok"]);
  });

  it("B1: two runs for one problem (a failed fix restarts escalation) page each person once, not twice", async () => {
    // Walkthrough, 22 Oct: the problem's own run and the failed fix's run both paged, same second.
    const acc = uid("acc");
    const prb = uid("prb");
    await seed(acc, { problem: problem(prb), ...team() });
    const a = await start(acc, prb, `esc_${prb}`);
    const b = await start(acc, prb, `esc_${prb}_act_1`);
    await using wa = await introspectWorkflowInstance(env.ESCALATE, a.id);
    await using wb = await introspectWorkflowInstance(env.ESCALATE, b.id);
    for (const wf of [wa, wb]) {
      await wf.modify(async (m) => {
        await m.disableSleeps();
      });
    }
    await Promise.all([a.create(), b.create()]);
    await wa.waitForStatus("complete");
    await wb.waitForStatus("complete");

    const outcomes = [
      ((await wa.getOutput()) as EscalateResult).outcome,
      ((await wb.getOutput()) as EscalateResult).outcome,
    ];
    expect(outcomes.filter((o) => o === "duplicate")).toHaveLength(1);
    const sent = await sendsOf(acc);
    expect(sent).toEqual([...new Set(sent)]);
    expect(sent).toContain("per_maya:push_ios:ok");
    expect((await account(acc).state()).claims?.[prb]).toBeUndefined(); // released at the end
  });

  it("stops as soon as the first person acks: one push, no call, no backup", async () => {
    const acc = uid("acc");
    const prb = uid("prb");
    await seed(acc, { problem: problem(prb), ...team(), script: { ackAfterSends: 1 } });
    const run = await start(acc, prb);
    await using wf = await introspectWorkflowInstance(env.ESCALATE, run.id);
    await wf.modify(async (m) => {
      await m.disableSleeps();
    });
    await run.create();
    await wf.waitForStatus("complete");

    const out = (await wf.getOutput()) as EscalateResult;
    expect(out.outcome).toBe("handled");
    expect(await sendsOf(acc)).toEqual(["per_maya:push_ios:ok"]);
  });

  it("a fix waiting for a yes rides on the push as Approve / Take over; the call says a yes is waiting", async () => {
    // Regression (walkthrough, 22 Oct): every push went out as a plain alert, so nobody could approve from the lock screen.
    const acc = uid("acc");
    const prb = uid("prb");
    const act = uid("act");
    await seed(acc, {
      problem: { ...problem(prb), title: "Payments are failing" },
      ...team(),
      action: action(act, prb, { state: "awaiting_approval", policy: "ask" }),
      script: { ackAfterSends: 2 },
      app: "Maya's Shop",
    });
    const run = await start(acc, prb);
    await using wf = await introspectWorkflowInstance(env.ESCALATE, run.id);
    await wf.modify(async (m) => {
      await m.disableSleeps();
    });
    await run.create();
    await wf.waitForStatus("complete");

    const sent = (await account(acc).state()).deliveries;
    const push = sent.find((d) => d.kind === "push_ios");
    expect(push?.buttons).toEqual(["approve", "take_over"]);
    expect(push?.actionId).toBe(act);
    // #21: the body matches the buttons. Demo (22 Oct): one glanceable line, the app in the title.
    expect(push?.title).toBe("Payments failing · Maya's Shop");
    expect(push?.body).toBe("Since the 3:08 update. Undo it?");
    const calls = sent.filter((d) => d.kind === "call");
    expect(calls).not.toHaveLength(0);
    for (const call of calls) {
      expect(call.buttons).toEqual([]);
      expect(call.actionId).toBeNull();
      // Demo (22 Oct): the call never said a yes was waiting.
      expect(call.title).toMatch(/Payments are failing on Maya's Shop since the 3:08 update$/);
      expect(call.body).toBe("Your helper can undo it. Open the app to approve.");
    }
  });

  it("the helper is already fixing it alone: the push says so, nothing to do, Open only", async () => {
    // Regression (Chrome walkthrough, 22 Oct): with policy "alone" the undo was already running, yet
    // Maya's push said 'Tap "I'm on it", or we'll call you in 5 seconds.'
    for (const state of ["approved", "running", "verifying"] as const) {
      const acc = uid("acc");
      const prb = uid("prb");
      await seed(acc, {
        problem: { ...problem(prb), title: "Payments are failing" },
        ...team(),
        action: action(uid("act"), prb, { title: "Undo the 11:16 update", state, policy: "alone", approval: null }),
        script: { ackAfterSends: 1 },
        app: "Maya's Shop",
      });
      const run = await start(acc, prb);
      await using wf = await introspectWorkflowInstance(env.ESCALATE, run.id);
      await wf.modify(async (m) => {
        await m.disableSleeps();
      });
      await run.create();
      await wf.waitForStatus("complete");
      const push = (await account(acc).state()).deliveries.find((d) => d.kind === "push_ios");
      expect(push?.title).toBe("Payments failing · Maya's Shop");
      expect(push?.body).toBe("Your helper is undoing the 11:16 update. Nothing to do.");
      expect(push?.buttons).toEqual(["open"]);
      expect(push?.actionId).toBeNull();
    }
  });

  it("the app's name can't be read: still pages, the title just leaves it out", async () => {
    const acc = uid("acc");
    const prb = uid("prb");
    await seed(acc, { problem: problem(prb), ...team(), script: { ackAfterSends: 1 }, app: "throw" });
    const run = await start(acc, prb);
    await using wf = await introspectWorkflowInstance(env.ESCALATE, run.id);
    await wf.modify(async (m) => {
      await m.disableSleeps();
    });
    await run.create();
    await wf.waitForStatus("complete");
    const sent = (await account(acc).state()).deliveries;
    expect(sent[0]?.title).toBe("Payments stopped on Maya's Shop");
    expect(sent[0]?.ok).toBe(true);
  });

  it("#7: a web channel (no deliver adapter) is skipped, not recorded as a failed delivery", async () => {
    const acc = uid("acc");
    const prb = uid("prb");
    const t = team();
    await seed(acc, {
      problem: problem(prb),
      people: t.people,
      channels: [channel("chn_maya_web", maya.id, "web"), ...t.channels],
      script: { ackAfterSends: 1 },
    });
    const run = await start(acc, prb);
    await using wf = await introspectWorkflowInstance(env.ESCALATE, run.id);
    await wf.modify(async (m) => {
      await m.disableSleeps();
    });
    await run.create();
    await wf.waitForStatus("complete");
    expect(await sendsOf(acc)).toEqual(["per_maya:push_ios:ok"]);
  });

  it("no pending fix: plain I'm on it / Open buttons", async () => {
    const acc = uid("acc");
    const prb = uid("prb");
    await seed(acc, { problem: problem(prb), ...team(), script: { ackAfterSends: 1 } });
    const run = await start(acc, prb);
    await using wf = await introspectWorkflowInstance(env.ESCALATE, run.id);
    await wf.modify(async (m) => {
      await m.disableSleeps();
    });
    await run.create();
    await wf.waitForStatus("complete");
    const push = (await account(acc).state()).deliveries[0];
    expect(push?.buttons).toEqual(["ack", "open"]);
    expect(push?.actionId).toBeNull();
  });

  it("stops before the call when the check step sees an ack (mockStepResult)", async () => {
    const acc = uid("acc");
    const prb = uid("prb");
    await seed(acc, { problem: problem(prb), ...team() });
    const run = await start(acc, prb);
    await using wf = await introspectWorkflowInstance(env.ESCALATE, run.id);
    await wf.modify(async (m) => {
      await m.disableSleeps();
      await m.mockStepResult(
        { name: "check:0:call" },
        { id: prb, state: "acked", level: "wake", title: "Payments stopped", what: null },
      );
    });
    await run.create();
    await wf.waitForStatus("complete");

    expect(((await wf.getOutput()) as EscalateResult).outcome).toBe("handled");
    expect(await sendsOf(acc)).toEqual(["per_maya:push_ios:ok"]);
  });

  it("ignored problem: push then exactly one call to each person, in order", async () => {
    const acc = uid("acc");
    const prb = uid("prb");
    await seed(acc, { problem: problem(prb), ...team() });
    const run = await start(acc, prb);
    await using wf = await introspectWorkflowInstance(env.ESCALATE, run.id);
    await wf.modify(async (m) => {
      await m.disableSleeps();
    });
    await run.create();
    await wf.waitForStatus("complete");

    const out = (await wf.getOutput()) as EscalateResult;
    expect(out.outcome).toBe("exhausted");
    expect(await sendsOf(acc)).toEqual([
      "per_maya:push_ios:ok",
      "per_maya:call:ok",
      "per_sam:push_ios:ok",
      "per_sam:call:ok",
    ]);
    const calls = out.sends.filter((s) => s.kind === "call");
    expect(calls.map((c) => c.personId)).toEqual([maya.id, sam.id]);

    const st = await account(acc).state();
    expect(st.deliveries[0]?.body).toContain("we'll call you in 5 min");
    expect(st.deliveries[2]?.body).toContain("Maya hasn't answered");
  });

  it("every channel failing for a person jumps straight to the next person, without waiting", async () => {
    const acc = uid("acc");
    const prb = uid("prb");
    await seed(acc, {
      problem: problem(prb),
      ...team(),
      script: { failChannels: ["chn_maya_push", "chn_maya_call"], ackAfterSends: 1 },
    });
    const run = await start(acc, prb);
    await using wf = await introspectWorkflowInstance(env.ESCALATE, run.id);
    // Only Sam's waits are skipped. If Maya's failures triggered a 300 s wait, this test would time out.
    await wf.modify(async (m) => {
      await m.disableSleeps([{ name: "wait:1:push" }, { name: "wait:1:call" }]);
      await m.disableRetryDelays();
    });
    await run.create();
    await wf.waitForStatus("complete");

    expect(((await wf.getOutput()) as EscalateResult).outcome).toBe("handled");
    // Each failed send is retried once (deliver never retries), then the next channel or person.
    expect(await sendsOf(acc)).toEqual([
      "per_maya:push_ios:fail",
      "per_maya:push_ios:fail",
      "per_maya:call:fail",
      "per_maya:call:fail",
      "per_sam:push_ios:ok",
    ]);
  });

  it("a failed push makes the call happen now (louder, never quieter)", async () => {
    const acc = uid("acc");
    const prb = uid("prb");
    await seed(acc, {
      problem: problem(prb),
      ...team(),
      script: { failChannels: ["chn_maya_push"], ackAfterSends: 1 },
    });
    const run = await start(acc, prb);
    await using wf = await introspectWorkflowInstance(env.ESCALATE, run.id);
    await wf.modify(async (m) => {
      await m.disableSleeps([{ name: "wait:0:call" }]);
      await m.disableRetryDelays();
    });
    await run.create();
    await wf.waitForStatus("complete");
    expect(await sendsOf(acc)).toEqual(["per_maya:push_ios:fail", "per_maya:push_ios:fail", "per_maya:call:ok"]);
  });

  it("a send that fails once is retried and counts as delivered", async () => {
    const acc = uid("acc");
    const prb = uid("prb");
    await seed(acc, {
      problem: problem(prb),
      ...team(),
      script: { failOnceChannels: ["chn_maya_push"], ackAfterSends: 1 },
    });
    const run = await start(acc, prb);
    await using wf = await introspectWorkflowInstance(env.ESCALATE, run.id);
    await wf.modify(async (m) => {
      await m.disableSleeps();
      await m.disableRetryDelays();
    });
    await run.create();
    await wf.waitForStatus("complete");
    const out = (await wf.getOutput()) as EscalateResult;
    expect(out.outcome).toBe("handled");
    expect(out.sends).toEqual([{ personId: "per_maya", channelId: "chn_maya_push", kind: "push_ios", ok: true }]);
    expect(await sendsOf(acc)).toEqual(["per_maya:push_ios:fail", "per_maya:push_ios:ok"]);
  });

  it("records the plain reason when a send keeps failing", async () => {
    const acc = uid("acc");
    const prb = uid("prb");
    await seed(acc, {
      problem: problem(prb),
      people: [maya],
      channels: team().channels,
      script: { failChannels: ["chn_maya_push", "chn_maya_call"] },
    });
    const run = await start(acc, prb);
    await using wf = await introspectWorkflowInstance(env.ESCALATE, run.id);
    await wf.modify(async (m) => {
      await m.disableSleeps();
      await m.disableRetryDelays();
    });
    await run.create();
    await wf.waitForStatus("complete");
    const out = (await wf.getOutput()) as EscalateResult;
    expect(out.outcome).toBe("unreachable");
    expect(out.sends.map((s) => s.error)).toEqual(["channel revoked", "channel revoked"]);
  });

  it("does nothing for a problem already acked, fixing or resolved", async () => {
    for (const state of ["acked", "fixing", "resolved"] as const) {
      const acc = uid("acc");
      const prb = uid("prb");
      await seed(acc, { problem: problem(prb, "wake", state), ...team() });
      const run = await start(acc, prb);
      await using wf = await introspectWorkflowInstance(env.ESCALATE, run.id);
      await run.create();
      await wf.waitForStatus("complete");
      expect(((await wf.getOutput()) as EscalateResult).outcome).toBe("handled");
      expect(await sendsOf(acc)).toEqual([]);
    }
  });

  it("tell: messages the first person on non-call channels only, plus shared channels, then stops", async () => {
    const acc = uid("acc");
    const prb = uid("prb");
    const { people, channels } = team();
    await seed(acc, {
      problem: problem(prb, "tell"),
      people,
      channels: [...channels, channel("chn_slack", null, "slack", ["tell"])],
    });
    const run = await start(acc, prb);
    await using wf = await introspectWorkflowInstance(env.ESCALATE, run.id);
    await run.create();
    await wf.waitForStatus("complete");

    expect(((await wf.getOutput()) as EscalateResult).outcome).toBe("told");
    expect(await sendsOf(acc)).toEqual(["per_maya:push_ios:ok", "per_maya:slack:ok"]);
    const st = await account(acc).state();
    expect(st.deliveries.every((d) => d.level === "tell")).toBe(true);
  });

  it("#19: a payments tell with only the placeholder diagnosis sends the floor's plain words", async () => {
    const acc = uid("acc");
    const prb = uid("prb");
    const placeholder = {
      what: "The helper couldn't diagnose this problem.",
      why: "The helper couldn't work out the cause this time.",
      plan: [],
      confidence: 0,
      model: "none",
    };
    await seed(acc, { problem: { ...problem(prb, "tell"), diagnosis: placeholder }, ...team() });
    const run = await start(acc, prb);
    await using wf = await introspectWorkflowInstance(env.ESCALATE, run.id);
    await run.create();
    await wf.waitForStatus("complete");

    const push = (await account(acc).state()).deliveries[0];
    expect(push?.body).not.toContain("couldn't diagnose");
    expect(push?.body).not.toMatch(/no need to drop everything/i);
    expect(push?.body).toContain("People can't pay right now.");
  });

  it("tell in quiet hours waits until they end, then sends if still open", async () => {
    const acc = uid("acc");
    const prb = uid("prb");
    // Quiet all day except one minute; the sleep is skipped below.
    const quiet = { quietStart: "00:00", quietEnd: "23:59", tz: "UTC" };
    const now = new Date();
    now.setUTCHours(12, 0, 0, 0);
    await seed(acc, {
      problem: problem(prb, "tell"),
      people: [maya],
      channels: [channel("chn_maya_push", maya.id, "push_ios", ["tell"], quiet)],
    });
    const run = await start(acc, prb);
    await using wf = await introspectWorkflowInstance(env.ESCALATE, run.id);
    await wf.modify(async (m) => {
      await m.mockStepResult({ name: "clock:0" }, now.getTime());
      await m.disableSleeps();
    });
    await run.create();
    await wf.waitForStatus("complete");

    expect(await sendsOf(acc)).toEqual(["per_maya:push_ios:ok"]);
  });

  it("log level sends nothing", async () => {
    const acc = uid("acc");
    const prb = uid("prb");
    await seed(acc, { problem: problem(prb, "log"), ...team() });
    const run = await start(acc, prb);
    await using wf = await introspectWorkflowInstance(env.ESCALATE, run.id);
    await run.create();
    await wf.waitForStatus("complete");
    expect(((await wf.getOutput()) as EscalateResult).outcome).toBe("logged");
    expect(await sendsOf(acc)).toEqual([]);
  });

  it("reports every send to AccountDO once (pagedAt, timeline), with a unique key per send", async () => {
    const acc = uid("acc");
    const prb = uid("prb");
    await seed(acc, { problem: problem(prb), ...team(), script: { failChannels: ["chn_maya_push"] } });
    const run = await start(acc, prb);
    await using wf = await introspectWorkflowInstance(env.ESCALATE, run.id);
    await wf.modify(async (m) => {
      await m.disableSleeps();
    });
    await run.create();
    await wf.waitForStatus("complete");

    const st = await account(acc).state();
    expect(st.records.map((r) => `${r.personId}:${r.channelKind}:${r.ok ? "ok" : "fail"}`)).toEqual(
      await sendsOf(acc).then((all) => {
        // A failed send is retried once by the step, then reported once.
        const seen: string[] = [];
        for (const s of all) if (!(s.endsWith("fail") && seen.at(-1) === s)) seen.push(s);
        return seen;
      }),
    );
    expect(st.records.every((r) => r.problemId === prb)).toBe(true);
    expect(new Set(st.records.map((r) => r.key)).size).toBe(st.records.length);
    expect(st.records.every((r) => r.key?.startsWith(`${run.id}:`))).toBe(true);
  });

  it("a failing delivery report never stops paging", { timeout: 30_000 }, async () => {
    const acc = uid("acc");
    const prb = uid("prb");
    await seed(acc, { problem: problem(prb), ...team(), script: { recordFails: true } });
    const run = await start(acc, prb);
    await using wf = await introspectWorkflowInstance(env.ESCALATE, run.id);
    await wf.modify(async (m) => {
      await m.disableSleeps();
    });
    await run.create();
    await wf.waitForStatus("complete");
    expect(((await wf.getOutput()) as EscalateResult).outcome).toBe("exhausted");
    expect(await sendsOf(acc)).toHaveLength(4);
  });

  it("tell waits for the account's quiet hours when the channel has none of its own", async () => {
    const acc = uid("acc");
    const prb = uid("prb");
    const now = new Date();
    now.setUTCHours(12, 0, 0, 0);
    await seed(acc, {
      problem: problem(prb, "tell"),
      people: [maya],
      channels: [channel("chn_maya_push", maya.id, "push_ios", ["tell"])],
      alerts: { quietHours: { start: "00:00", end: "23:59", tz: "UTC" }, wakeFor: [], morningSummary: null },
    });
    const run = await start(acc, prb);
    await using wf = await introspectWorkflowInstance(env.ESCALATE, run.id);
    await wf.modify(async (m) => {
      await m.mockStepResult({ name: "clock:0" }, now.getTime());
      await m.disableSleeps();
    });
    await run.create();
    await wf.waitForStatus("complete");
    expect(await wf.waitForStepResult({ name: "quiet-hours" })).toEqual({ start: "00:00", end: "23:59", tz: "UTC" });
    // The send happened only after the quiet-hours sleep (until 23:59 UTC that day) and a re-check.
    const until = new Date(now);
    until.setUTCHours(23, 59, 0, 0);
    expect(await wf.waitForStepResult({ name: `check:0:quiet:${until.getTime()}` })).toMatchObject({ state: "open" });
    expect(await sendsOf(acc)).toEqual(["per_maya:push_ios:ok"]);
  });

  it("the channel's own quiet hours override the account's (here: none at night → sends now)", async () => {
    const acc = uid("acc");
    const prb = uid("prb");
    const now = new Date();
    now.setUTCHours(12, 0, 0, 0);
    await seed(acc, {
      problem: problem(prb, "tell"),
      people: [maya],
      channels: [
        channel("chn_maya_push", maya.id, "push_ios", ["tell"], { quietStart: "01:00", quietEnd: "02:00", tz: "UTC" }),
      ],
      alerts: { quietHours: { start: "00:00", end: "23:59", tz: "UTC" }, wakeFor: [], morningSummary: null },
    });
    const run = await start(acc, prb);
    await using wf = await introspectWorkflowInstance(env.ESCALATE, run.id);
    await wf.modify(async (m) => {
      await m.mockStepResult({ name: "clock:0" }, now.getTime());
    });
    await run.create();
    await wf.waitForStatus("complete");
    expect(await sendsOf(acc)).toEqual(["per_maya:push_ios:ok"]);
  });

  it("unreadable alert settings mean no quiet hours: the tell goes out now", { timeout: 30_000 }, async () => {
    const acc = uid("acc");
    const prb = uid("prb");
    await seed(acc, {
      problem: problem(prb, "tell"),
      people: [maya],
      channels: [channel("chn_maya_push", maya.id, "push_ios", ["tell"])],
      script: { alertsUnavailable: true },
    });
    const run = await start(acc, prb);
    await using wf = await introspectWorkflowInstance(env.ESCALATE, run.id);
    await run.create();
    await wf.waitForStatus("complete");
    expect(await sendsOf(acc)).toEqual(["per_maya:push_ios:ok"]);
  });
});
