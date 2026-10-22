import {
  createExecutionContext,
  createMessageBatch,
  env,
  getQueueResult,
  runDurableObjectAlarm,
} from "cloudflare:test";
import { accountErrorCode, type Problem, WorkflowIds } from "@pagerless/schema";
import { describe, expect, it } from "vitest";
import type { WorkflowStarter } from "../src/account.js";
import worker from "../src/index.js";
import { consume } from "../src/queue.js";
import { event, inDO, maya, msg, type Started, stub, T0, uid } from "./fixtures.js";

describe("audit chain", () => {
  it("chains every state change and verifies; editing or deleting an entry breaks it", async () => {
    const acc = uid("acc");
    const out = await inDO(acc, async (o, { state }) => {
      await o.upsertPerson(maya);
      await o.ingest([msg(acc, event())]);
      await o.applyPreset("careful", "per_maya");
      const entries = await o.audit(0, 100);
      const okBefore = await o.verifyAudit();
      state.storage.sql.exec("UPDATE audit SET data = ? WHERE seq = 2", JSON.stringify({ forged: true }));
      const tampered = await o.verifyAudit();
      return { entries, okBefore, tampered };
    });
    expect(out.entries.length).toBeGreaterThanOrEqual(4);
    expect(out.entries[0]?.prevHash).toBe("0".repeat(64));
    for (let i = 1; i < out.entries.length; i++) expect(out.entries[i]?.prevHash).toBe(out.entries[i - 1]?.hash);
    expect(out.okBefore).toEqual({ ok: true, brokenAt: null });
    expect(out.tampered).toEqual({ ok: false, brokenAt: 2 });

    const acc2 = uid("acc");
    const deleted = await inDO(acc2, async (o, { state }) => {
      await o.upsertPerson(maya);
      await o.upsertPerson({ ...maya, id: "per_2" });
      await o.upsertPerson({ ...maya, id: "per_3" });
      state.storage.sql.exec("DELETE FROM audit WHERE seq = 1");
      return o.verifyAudit();
    });
    expect(deleted).toEqual({ ok: false, brokenAt: 1 });
  });

  it("keeps PII, secrets and raw samples out of audit data", async () => {
    const acc = uid("acc");
    const audit = await inDO(acc, async (o) => {
      await o.upsertPerson(maya);
      await o.upsertChannel({
        id: "chn_slack",
        kind: "slack",
        personId: "per_maya",
        config: { botToken: "secret:slack_bot:con_s" },
        levels: ["tell"],
        lastTestAt: null,
        lastTestOk: null,
      });
      await o.putSecret("slack_bot", "con_s", "xoxb-super-secret-token-value", "per_maya");
      await o.ingest([msg(acc, event({ error: { type: "E", message: "card 4242 4242 4242 4242 declined" } }))]);
      return JSON.stringify(await o.audit(0, 100));
    });
    expect(audit).not.toContain("maya@example.com");
    expect(audit).not.toContain("+14155550100");
    expect(audit).not.toContain("xoxb-super-secret-token-value");
    expect(audit).not.toContain("4242");
    expect(audit).toContain("secret:slack_bot:con_s");
  });

  it("the nightly alarm copies new entries to R2 as JSONL, once", async () => {
    const acc = uid("acc");
    const clock = { t: T0 };
    await inDO(acc, (o) => o.ingest([msg(acc, event())]), { clock });
    clock.t = T0 + 86_400_000 + 1000;
    expect(await runDurableObjectAlarm(stub(acc))).toBe(true);
    const listed = await env.AUDIT.list({ prefix: `${acc}/` });
    expect(listed.objects).toHaveLength(1);
    const body = await (await env.AUDIT.get(listed.objects[0]?.key ?? ""))?.text();
    const lines = (body ?? "").trim().split("\n");
    expect(JSON.parse(lines[0] ?? "{}")).toMatchObject({ seq: 0, kind: "problem.opened" });
    const again = await inDO(acc, (o) => o.exportAudit(), { clock });
    expect(again).toBe(0);
  });
});

describe("outbox", () => {
  it("keeps a row whose Workflow start failed and retries it from the alarm", async () => {
    const acc = uid("acc");
    const clock = { t: T0 };
    const started: Started = [];
    let fail = true;
    const flaky: WorkflowStarter = async (binding, id, params) => {
      if (fail) throw new Error("workflows unavailable");
      started.push({ binding, id, params });
    };
    const pending = await inDO(
      acc,
      async (o, { state }) => {
        await o.ingest(Array.from({ length: 3 }, () => msg(acc, event({ route: "/api/checkout" }))));
        return state.storage.sql
          .exec<{ kind: string; attempts: number; last_error: string | null }>(
            "SELECT kind, attempts, last_error FROM outbox WHERE dispatched_at IS NULL",
          )
          .toArray();
      },
      { clock, start: flaky },
    );
    expect(pending.find((r) => r.kind === "escalate")).toMatchObject({
      attempts: 1,
      last_error: "workflows unavailable",
    });
    expect(started).toHaveLength(0);

    fail = false;
    clock.t = T0 + 5000;
    expect(await runDurableObjectAlarm(stub(acc))).toBe(true);
    expect(started.map((s) => s.binding)).toEqual(["ESCALATE"]);
    expect(started[0]?.id).toMatch(/^esc_prb_/);
  });

  it("the alarm starts the weekly digest and the daily channel check with WorkflowIds", async () => {
    const acc = uid("acc");
    const clock = { t: T0 };
    const started: Started = [];
    await inDO(
      acc,
      async (o) => {
        await o.upsertPerson(maya);
        await o.upsertChannel({
          id: "chn_web",
          kind: "web",
          personId: "per_maya",
          config: {},
          levels: ["wake", "tell"],
          lastTestAt: null,
          lastTestOk: null,
        });
        await o.alarm(); // first run only schedules
      },
      { clock, started },
    );
    expect(started).toHaveLength(0);
    clock.t = T0 + 8 * 86_400_000;
    await inDO(acc, (o) => o.alarm(), { clock, started });
    const day = Math.floor(clock.t / 86_400_000) * 86_400_000;
    expect(started).toEqual([
      { binding: "DIGEST", id: WorkflowIds.digest(acc, day), params: { accountId: acc, weekEndMs: day } },
      { binding: "CHANNEL_CHECK", id: WorkflowIds.channelCheck(acc, day), params: { accountId: acc } },
    ]);
    await inDO(acc, (o) => o.alarm(), { clock, started });
    expect(started).toHaveLength(2);
  });

  it("the default starter is idempotent: starting the same Workflow id twice is fine", async () => {
    const acc = uid("acc");
    const id = WorkflowIds.fix(uid("act_missing"));
    await inDO(acc, async (o) => {
      o.startWorkflow = (o as unknown as { startWorkflowDefault: typeof o.startWorkflow }).startWorkflowDefault.bind(o);
      const params = { accountId: acc, problemId: "prb_x", actionId: "act_x" };
      await o.startWorkflow("FIX", id, params);
      await o.startWorkflow("FIX", id, params);
    });
    const instance = await env.FIX.get(id);
    expect(instance.id).toBe(id);
  });
});

describe("secrets", () => {
  it("encrypts at rest and resolves by reference", async () => {
    const acc = uid("acc");
    const out = await inDO(acc, async (o, { state }) => {
      const ref = await o.putSecret("twilio_auth_token", "con_x", "tw-secret-123456", "per_maya");
      const value = await o.resolveSecret(ref);
      const raw = JSON.stringify(state.storage.sql.exec("SELECT * FROM secrets").toArray());
      const meta = JSON.stringify(state.storage.sql.exec("SELECT * FROM meta WHERE k = 'data_key'").toArray());
      let missing: string | null = null;
      try {
        await o.resolveSecret("secret:nope:con_x");
      } catch (err) {
        missing = accountErrorCode(err);
      }
      return { ref, value, raw, meta, missing };
    });
    expect(out.ref).toBe("secret:twilio_auth_token:con_x");
    expect(out.value).toBe("tw-secret-123456");
    expect(out.raw).not.toContain("tw-secret-123456");
    expect(out.meta).toContain("ct");
    expect(out.missing).toBe("not_found");
  });

  it("resolves over RPC from another Worker's point of view", async () => {
    const acc = uid("acc");
    const s = stub(acc);
    const ref = await s.putSecret("slack_bot", "con_s", "xoxb-1", "per_maya");
    expect(await s.resolveSecret(ref)).toBe("xoxb-1");
  });
});

describe("queue consumer", () => {
  it("groups by account, calls each AccountDO once, acks good and poison messages", async () => {
    const a = uid("acc");
    const b = uid("acc");
    const batch = createMessageBatch<unknown>("pl-ingest-events-test", [
      { id: "m1", timestamp: T0, attempts: 1, body: msg(a, event()) },
      { id: "m2", timestamp: T0, attempts: 1, body: msg(a, event()) },
      { id: "m3", timestamp: T0, attempts: 1, body: msg(b, event()) },
      { id: "m4", timestamp: T0, attempts: 1, body: { not: "a message" } },
    ]);
    const ctx = createExecutionContext();
    await worker.queue(batch, env as never);
    const result = await getQueueResult(batch, ctx);
    expect(result.explicitAcks.sort()).toEqual(["m1", "m2", "m3", "m4"]);
    expect(result.retryMessages).toEqual([]);
    const count = async (id: string) => ((await stub(id).listProblems({})) as Problem[])[0]?.eventCount;
    expect(await count(a)).toBe(2);
    expect(await count(b)).toBe(1);
  });

  it("retries only the messages of the account whose call failed", async () => {
    const batch = createMessageBatch("pl-ingest-events-test", [
      { id: "ok1", timestamp: T0, attempts: 1, body: msg("acc_ok", event()) },
      { id: "bad1", timestamp: T0, attempts: 2, body: msg("acc_bad", event()) },
    ]);
    const calls: string[] = [];
    const summary = await consume(batch, (accountId) => ({
      async ingest(messages) {
        calls.push(`${accountId}:${messages.length}`);
        if (accountId === "acc_bad") throw new Error("DO overloaded");
        return { opened: [], updated: [], ignored: 0 };
      },
    }));
    const ctx = createExecutionContext();
    const result = await getQueueResult(batch, ctx);
    expect(calls.sort()).toEqual(["acc_bad:1", "acc_ok:1"]);
    expect(summary).toEqual({ accounts: 2, acked: 1, retried: 1, poison: 0 });
    expect(result.explicitAcks).toEqual(["ok1"]);
    expect(result.retryMessages.map((m) => m.msgId)).toEqual(["bad1"]);
  });
});
