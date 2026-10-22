import { env } from "cloudflare:test";
import { accountErrorCode, type Diagnosis } from "@pagerless/schema";
import { describe, expect, it } from "vitest";
import type { AccountDO } from "../src/account.js";
import { FLOOR_WAKE_FOR } from "../src/timeline.js";
import { event, inDO, makeAuthenticator, maya, msg, stub, T0, uid } from "./fixtures.js";

const MIN = 60_000;

async function setup(o: AccountDO, acc: string): Promise<string> {
  await o.upsertPerson(maya);
  await o.upsertPerson({ ...maya, id: "per_sam", name: "Sam", email: "sam@example.com", order: 1 });
  const r = await o.ingest(Array.from({ length: 3 }, () => msg(acc, event({ route: "/api/checkout" }))));
  return r.opened[0] ?? "";
}

const propose = (
  o: AccountDO,
  problemId: string,
  kind: "undo_update" | "pause" | "restart" | "custom",
  title: string,
) =>
  o.proposeAction({
    problemId,
    kind,
    title,
    params: {},
    target: { hostId: "fake", connectionId: "con_1", resource: "shop" },
    proposedBy: "helper",
    reversible: true,
  });

async function codeOf(p: Promise<unknown>): Promise<string | null> {
  try {
    await p;
    return null;
  } catch (err) {
    return accountErrorCode(err) ?? "unknown";
  }
}

describe("handleProblem ('I'll handle it')", () => {
  it("turns down every waiting fix and acks, in one transaction with one audit group", async () => {
    const acc = uid("acc");
    const out = await inDO(acc, async (o) => {
      const pid = await setup(o, acc);
      const undo = await propose(o, pid, "undo_update", "Undo the 3:08 update");
      const pause = await propose(o, pid, "pause", "Pause checkout");
      const restart = await propose(o, pid, "restart", "Restart the app"); // alone → approved, left alone
      await o.requestApproval(pause.id, "per_maya");
      const before = (await o.audit(0, 1000)).length;
      const handled = await o.handleProblem(pid, "per_maya");
      const audit = (await o.audit(0, 1000)).slice(before);
      const again = await o.handleProblem(pid, "per_maya");
      const late = await codeOf(o.approve(pause.id, "per_maya", { method: "tap", sessionId: "s" }));
      return { handled, audit, again, restart: await o.getAction(restart.id), undo, pause, late };
    });
    expect(out.handled.problem).toMatchObject({ state: "acked", ackedBy: "per_maya" });
    const waiting = [out.undo.id, out.pause.id].sort();
    expect(out.handled.actions.map((a) => a.id).sort()).toEqual(waiting);
    expect(out.handled.actions.every((a) => a.state === "rejected")).toBe(true);
    expect(out.restart?.state).toBe("approved");
    expect(out.audit.map((e) => e.kind)).toEqual([
      "action.rejected",
      "action.rejected",
      "problem.acked",
      "problem.handled",
    ]);
    expect(out.audit.slice(0, 3).every((e) => e.data.via === "handle")).toBe(true);
    expect([...((out.audit[3]?.data.rejected as string[]) ?? [])].sort()).toEqual(waiting);
    // Idempotent: nothing left to reject, already acked.
    expect(out.again.actions).toEqual([]);
    expect(out.again.problem.ackedBy).toBe("per_maya");
    // The open challenge was closed with the rejection.
    expect(out.late).toBe("invalid_state");
  });

  it("is refused for a resolved problem, and leaves no partial change behind", async () => {
    const acc = uid("acc");
    const out = await inDO(acc, async (o) => {
      const pid = await setup(o, acc);
      await o.resolve(pid, "per_maya", "Fixed it");
      const n = (await o.audit(0, 1000)).length;
      const code = await codeOf(o.handleProblem(pid, "per_maya"));
      return { code, grew: (await o.audit(0, 1000)).length - n, missing: await codeOf(o.handleProblem("prb_x", "p")) };
    });
    expect(out).toEqual({ code: "invalid_state", grew: 0, missing: "not_found" });
  });
});

describe("per-problem reads", () => {
  it("listActions returns only this problem's actions, oldest first", async () => {
    const acc = uid("acc");
    const out = await inDO(acc, async (o, { clock }) => {
      const pid = await setup(o, acc);
      const other = (await o.ingest([msg(acc, event({ route: "/api/other", error: { type: "X", message: "y" } }))]))
        .opened[0];
      const a1 = await propose(o, pid, "undo_update", "Undo the 3:08 update");
      clock.t += 1000;
      const a2 = await propose(o, pid, "pause", "Pause checkout");
      if (other) await propose(o, other, "pause", "Pause other");
      return { list: await o.listActions(pid), ids: [a1.id, a2.id], none: await o.listActions("prb_none") };
    });
    expect(out.list.map((a) => a.id)).toEqual(out.ids);
    expect(out.none).toEqual([]);
  });

  it("the timeline tells the story in plain words, written at the source", async () => {
    const acc = uid("acc");
    const auth = await makeAuthenticator();
    const diagnosis: Diagnosis = {
      what: "4 in 10 people who try to pay see an error.",
      why: "The 3:08 update broke the price lookup.",
      plan: [],
      confidence: 0.8,
      model: "test",
    };
    const out = await inDO(acc, async (o, { clock }) => {
      const pid = await setup(o, acc);
      // Grow past 10 errors: one "grouped" entry, not one per event.
      await o.ingest(Array.from({ length: 9 }, () => msg(acc, event({ route: "/api/checkout" }))));
      await o.setDiagnosis(pid, diagnosis);
      const undo = await propose(o, pid, "undo_update", "Undo the 3:08 update");
      await o.recordDelivery(pid, { personId: "per_maya", channelKind: "push_ios", ok: true, at: clock.t, key: "k1" });
      await o.recordDelivery(pid, { personId: "per_maya", channelKind: "push_ios", ok: true, at: clock.t, key: "k1" });
      await o.recordDelivery(pid, { personId: "per_maya", channelKind: "slack", ok: false, at: clock.t });
      await o.recordDelivery(pid, { personId: "per_maya", channelKind: "call", ok: true, at: clock.t + MIN });
      clock.t += 2 * MIN; // the approval comes after the call
      await o.addPasskey({
        id: auth.credentialId,
        personId: "per_maya",
        publicKey: auth.publicKey,
        counter: 0,
        createdAt: T0,
      });
      const ch = await o.requestApproval(undo.id, "per_maya");
      await o.approve(undo.id, "per_maya", await auth.assert(ch.challenge));
      await o.setActionState(undo.id, "running");
      await o.setActionState(undo.id, "verifying", { ok: true, detail: "made 3:01 live" });
      await o.setActionState(undo.id, "done", { ok: true, detail: "errors back to normal" });
      await o.resolve(pid, "flow", "Undid the 3:08 update; payments work again.");
      return {
        timeline: await o.problemTimeline(pid),
        last2: await o.problemTimeline(pid, 2),
        detail: await o.problemDetail(pid),
      };
    });
    const texts = out.timeline.map((t) => t.text);
    expect(texts).toEqual([
      "Problem opened: Payments are failing",
      "Payments are failing: this always wakes someone",
      "Grouped 10 errors into this problem",
      "Likely cause: The 3:08 update broke the price lookup.",
      "Fix proposed: Undo the 3:08 update (waiting for a yes)",
      "Paged Maya by iPhone push",
      "Couldn't reach Maya by Slack",
      "Called Maya",
      "Approved by Maya with Face ID or fingerprint: Undo the 3:08 update",
      "Started: Undo the 3:08 update",
      "Done: Undo the 3:08 update. Watching the errors",
      "Verified: Undo the 3:08 update worked",
      "Resolved: Undid the 3:08 update; payments work again.",
    ]);
    expect(out.timeline.find((t) => t.text === "Called Maya")?.hot).toBe(true);
    expect(out.last2.map((t) => t.text)).toEqual(texts.slice(-2));
    expect(out.detail?.pagedAt).toBe(T0);
    expect(out.detail?.actions).toHaveLength(1);
    expect(out.detail?.timeline).toEqual(out.timeline);
  });

  it("pagedAt is the first ok delivery; failed sends and bad input don't set it", async () => {
    const acc = uid("acc");
    const out = await inDO(acc, async (o) => {
      const pid = await setup(o, acc);
      await o.recordDelivery(pid, { personId: "per_maya", channelKind: "push_ios", ok: false, at: T0 + 5 });
      const afterFail = (await o.problemDetail(pid))?.pagedAt;
      await o.recordDelivery(pid, { personId: "per_maya", channelKind: "call", ok: true, at: T0 + 50 });
      await o.recordDelivery(pid, { personId: "per_sam", channelKind: "push_ios", ok: true, at: T0 + 20 });
      const bad = await codeOf(
        o.recordDelivery(pid, { personId: "per_maya", channelKind: "pigeon" as "call", ok: true, at: T0 }),
      );
      const missing = await codeOf(
        o.recordDelivery("prb_none", { personId: "per_maya", channelKind: "call", ok: true, at: T0 }),
      );
      return { afterFail, pagedAt: (await o.problemDetail(pid))?.pagedAt, bad, missing };
    });
    expect(out).toEqual({ afterFail: null, pagedAt: T0 + 20, bad: "invalid_input", missing: "not_found" });
  });
});

describe("alert settings", () => {
  it("defaults to the floor list; saves quiet hours and summary; floors can't be removed", async () => {
    const acc = uid("acc");
    const out = await inDO(acc, async (o) => {
      const defaults = await o.getAlertSettings();
      const saved = await o.setAlertSettings(
        {
          quietHours: { start: "22:00", end: "07:00", tz: "Europe/London" },
          wakeFor: ["Signups broken"],
          morningSummary: { at: "08:30", channelKind: "email" },
        },
        "per_maya",
      );
      const badTz = await codeOf(
        o.setAlertSettings({ ...saved, quietHours: { start: "22:00", end: "07:00", tz: "Mars/Olympus" } }, "per_maya"),
      );
      const badTime = await codeOf(
        o.setAlertSettings({ ...saved, quietHours: { start: "25:00", end: "07:00", tz: "UTC" } }, "per_maya"),
      );
      return { defaults, saved, read: await o.getAlertSettings(), badTz, badTime, audit: await o.audit(0, 100) };
    });
    expect(out.defaults).toEqual({ quietHours: null, wakeFor: [...FLOOR_WAKE_FOR], morningSummary: null });
    expect(out.saved.wakeFor).toEqual([...FLOOR_WAKE_FOR, "Signups broken"]);
    expect(out.read).toEqual(out.saved);
    expect(out.badTz).toBe("invalid_input");
    expect(out.badTime).toBe("invalid_input");
    expect(out.audit.filter((e) => e.kind === "settings.alerts")).toHaveLength(1);
  });
});

describe("app status from heartbeats", () => {
  const beat = (acc: string, at: number) =>
    msg(acc, event({ type: "heartbeat", error: undefined, route: undefined }), at);

  it("online with upDays since the first beat; down while silent; up again counts from the outage end", async () => {
    const acc = uid("acc");
    const clock = { t: T0 };
    const DAY = 86_400_000;
    const first = await inDO(
      acc,
      async (o) => {
        await o.ingest(Array.from({ length: 5 }, (_, i) => beat(acc, T0 + i * MIN)));
        clock.t = T0 + 3 * DAY;
        await o.ingest([beat(acc, clock.t)]);
        return o.heartbeatStatus();
      },
      { clock },
    );
    expect(first[0]).toMatchObject({ online: true, firstAt: T0, upSince: T0, upDays: 3 });

    const silent = await inDO(
      acc,
      async (o) => {
        // Steady again, then quiet past the silence window.
        await o.ingest(Array.from({ length: 12 }, (_, i) => beat(acc, clock.t + (i + 1) * MIN)));
        clock.t += 20 * MIN;
        o.checkSilent();
        return o.heartbeatStatus();
      },
      { clock },
    );
    expect(silent[0]).toMatchObject({ online: false, upSince: null, upDays: null });

    const back = await inDO(
      acc,
      async (o) => {
        clock.t += 2 * DAY;
        await o.ingest([beat(acc, clock.t)]);
        clock.t += DAY;
        await o.ingest([beat(acc, clock.t)]);
        return o.heartbeatStatus();
      },
      { clock },
    );
    expect(back[0]).toMatchObject({ online: true, firstAt: T0, upDays: 1 });
    expect(back[0]?.upSince).toBe(clock.t - DAY);
  });

  it("traces ingest → queue → core: right after a heartbeat the app is online (not 'waiting')", async () => {
    const acc = uid("acc");
    const now = Date.now();
    await env.INGEST_QUEUE.send({
      accountId: acc,
      projectId: "prj_shop",
      receivedAt: now,
      event: { ...event({ type: "heartbeat", ts: now, error: undefined, route: undefined }) },
    });
    // The real queue consumer (max_batch_timeout 1 s) delivers it to the AccountDO.
    let status: Awaited<ReturnType<AccountDO["heartbeatStatus"]>> = [];
    for (let i = 0; i < 50 && status.length === 0; i++) {
      await new Promise((r) => setTimeout(r, 100));
      status = await stub(acc).heartbeatStatus();
    }
    expect(status).toHaveLength(1);
    expect(status[0]).toMatchObject({ projectId: "prj_shop", service: "shop", online: true, upDays: 0 });
  });
});
