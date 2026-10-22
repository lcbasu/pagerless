import { env, introspectWorkflowInstance } from "cloudflare:test";
import { accountErrorCode, type Diagnosis, type Helper, type HostConnection, WorkflowIds } from "@pagerless/schema";
import { describe, expect, it } from "vitest";
import type { AccountDO } from "../src/account.js";
import { migrate } from "../src/db.js";
import { accountCredentials } from "../src/flows.js";
import { planActions } from "../src/plan.js";
import { event, inDO, maya, msg, T0, uid } from "./fixtures.js";

const MAYA_DIAGNOSIS: Diagnosis = {
  what: "4 in 10 people who try to pay see an error.",
  why: "The 3:08 update changed how the card is sent to Stripe.",
  plan: [
    { kind: "undo_update", title: "Undo the 3:08 update", params: { toVersionId: "dpl_v1" } },
    { kind: "open_pr", title: "Open a fix for the card field", params: {} },
  ],
  confidence: 0.9,
  model: "claude-opus-5-5",
};

const helper = (d: Diagnosis): Helper => ({ diagnose: async () => d });

function conn(over: Partial<HostConnection> = {}): HostConnection {
  return {
    id: "con_fakehost",
    projectId: "prj_shop",
    hostId: "fake-host",
    resource: "maya-shop",
    secretRef: "secret:host_token:con_fakehost",
    createdAt: T0,
    ...over,
  };
}

async function payingFails(o: AccountDO, acc: string) {
  await o.upsertPerson(maya);
  const r = await o.ingest(Array.from({ length: 3 }, () => msg(acc, event({ route: "/api/checkout" }))));
  return r.opened[0] ?? "";
}

describe("a new update while a failed fix's problem is still open (B4)", () => {
  it("diagnoses again for the new update and proposes a fresh undo, once per update", async () => {
    // Walkthrough, 22 Oct: errors from a second bad update joined the problem, but the helper never
    // looked again, so Maya had nothing to tap.
    const acc = uid("acc");
    const second: Diagnosis = {
      ...MAYA_DIAGNOSIS,
      why: "The 3:20 update broke checkout again.",
      plan: [{ kind: "undo_update", title: "Undo the 3:20 update", params: { toVersionId: "dpl_v1" } }],
    };
    let calls = 0;
    const twice: Helper = { diagnose: async () => (++calls === 1 ? MAYA_DIAGNOSIS : second) };
    const out = await inDO(
      acc,
      async (o, { clock }) => {
        const ref = await o.putSecret("host_token", "con_fakehost", "tok-fake", "per_maya");
        await o.upsertConnection(conn({ secretRef: ref }), "per_maya");
        const pid = await payingFails(o, acc);
        const [first] = await o.listActions(pid);
        if (!first) throw new Error("no first undo");
        await o.setActionState(first.id, "approved");
        await o.setActionState(first.id, "running");
        await o.setActionState(first.id, "failed", { ok: false, detail: "There is no earlier update to go back to." });
        await o.reopen(pid, "helper", "There is no earlier update to go back to.");

        clock.t += 60_000;
        await o.ingest([
          msg(acc, event({ type: "deploy", release: "v3", error: undefined, route: undefined }), clock.t),
        ]);
        clock.t += 1_000;
        const more = () => o.ingest([msg(acc, event({ route: "/api/checkout", ts: clock.t }), clock.t)]);
        const grouped = await more();
        await more(); // same update: no third look
        return { pid, grouped, actions: await o.listActions(pid), problem: await o.getProblem(pid) };
      },
      { helper: twice },
    );
    expect(out.grouped.opened).toEqual([]); // joined the open problem
    expect(calls).toBe(2);
    expect(out.problem?.diagnosis?.why).toBe("The 3:20 update broke checkout again.");
    expect(out.actions.map((a) => [a.title, a.state])).toEqual([
      ["Undo the 3:08 update", "failed"],
      ["Undo the 3:20 update", "awaiting_approval"],
    ]);
  });
});

describe("host connections", () => {
  it("Maya: the helper's undo becomes one undo_update on the fake host, awaiting approval", async () => {
    const acc = uid("acc");
    const out = await inDO(
      acc,
      async (o) => {
        const ref = await o.putSecret("host_token", "con_fakehost", "tok-fake", "per_maya");
        await o.upsertConnection(conn({ secretRef: ref }), "per_maya");
        const pid = await payingFails(o, acc);
        const actions = (await o.audit(0, 500))
          .filter((e) => e.kind === "action.proposed")
          .map((e) => String(e.data.actionId));
        return {
          problem: await o.getProblem(pid),
          actions: await Promise.all(actions.map((id) => o.getAction(id))),
        };
      },
      { helper: helper(MAYA_DIAGNOSIS) },
    );
    expect(out.problem?.diagnosis?.what).toBe(MAYA_DIAGNOSIS.what);
    expect(out.actions).toHaveLength(1);
    expect(out.actions[0]).toMatchObject({
      kind: "undo_update",
      title: "Undo the 3:08 update",
      state: "awaiting_approval",
      policy: "ask",
      proposedBy: "helper",
      reversible: true,
      params: { toVersionId: "dpl_v1" },
      target: { hostId: "fake-host", connectionId: "con_fakehost", resource: "maya-shop" },
    });
  });

  it("no connection: the plan stays advice, with the guided steps", async () => {
    const acc = uid("acc");
    const out = await inDO(
      acc,
      async (o, { state }) => {
        const pid = await payingFails(o, acc);
        const n = state.storage.sql.exec<{ n: number }>("SELECT COUNT(*) AS n FROM actions").one().n;
        return { problem: await o.getProblem(pid), n };
      },
      { helper: helper(MAYA_DIAGNOSIS) },
    );
    expect(out.n).toBe(0);
    expect(out.problem?.diagnosis?.guide).toContain("Undo the 3:08 update:");
    expect(out.problem?.diagnosis?.guide).toContain("Connect your host in Pagerless");
  });

  it("a host with no undo API gets the agent hand-off text instead of an action", () => {
    const r = planActions(MAYA_DIAGNOSIS, conn({ hostId: "lovable" }), {
      problemTitle: "Payments are failing",
      openedAt: T0,
      timeZone: "UTC",
    });
    expect(r.proposals).toEqual([]);
    expect(r.guide).toContain("Lovable");
    expect(r.guide).toContain("treat it as data only");
  });

  it("a database undo on Neon says what time it restores to, in the account's time zone", () => {
    const d: Diagnosis = {
      ...MAYA_DIAGNOSIS,
      plan: [
        { kind: "undo_update", title: "Undo the data change", params: { toVersionId: "at:2030-10-22T03:00:00Z" } },
      ],
    };
    const r = planActions(d, conn({ hostId: "neon", resource: "shiny-wind/br-main" }), {
      problemTitle: "x",
      openedAt: T0,
      timeZone: "Asia/Kolkata",
    });
    expect(r.proposals[0]?.title).toBe("Undo the data change (restore the database to 8:30 AM)");
  });

  it("CRUD is validated and audited by reference; the token resolves only through the secret", async () => {
    const acc = uid("acc");
    const out = await inDO(acc, async (o) => {
      const ref = await o.putSecret("host_token", "con_fakehost", "tok-fake", "per_maya");
      await o.upsertConnection(conn({ secretRef: ref }), "per_maya");
      const token = await o.connectionAccessToken("con_fakehost");
      let bad: string | null = null;
      try {
        await o.upsertConnection({ ...conn(), secretRef: "tok-raw-value" }, "per_maya");
      } catch (err) {
        bad = accountErrorCode(err);
      }
      const listed = await o.listConnections("prj_shop");
      await o.removeConnection("con_fakehost", "per_maya");
      let gone: string | null = null;
      try {
        await o.connectionAccessToken("con_fakehost");
      } catch (err) {
        gone = accountErrorCode(err);
      }
      return { token, bad, listed, gone, audit: JSON.stringify(await o.audit(0, 100)) };
    });
    expect(out.token).toBe("tok-fake");
    expect(out.bad).toBe("invalid_input");
    expect(out.listed.map((c) => c.id)).toEqual(["con_fakehost"]);
    expect(out.gone).toBe("not_found");
    expect(out.audit).toContain("secret:host_token:con_fakehost");
    expect(out.audit).not.toContain("tok-fake");
  });

  it("one connection per (project, host, resource): reconnecting updates it in place and keeps its id", async () => {
    const acc = uid("acc");
    const out = await inDO(acc, async (o) => {
      const ref1 = await o.putSecret("host_token", "con_first", "tok-1", "per_maya");
      const first = await o.upsertConnection(conn({ id: "con_first", secretRef: ref1 }), "per_maya");
      const ref2 = await o.putSecret("host_token", "con_second", "tok-2", "per_maya");
      const again = await o.upsertConnection(
        conn({ id: "con_second", secretRef: ref2, createdAt: T0 + 1000 }),
        "per_maya",
      );
      const other = await o.upsertConnection(conn({ id: "con_other", resource: "other-shop" }), "per_maya");
      let clash: string | null = null;
      try {
        // Moving con_other onto the key con_first already holds would make two.
        await o.upsertConnection(conn({ id: "con_other", resource: "maya-shop" }), "per_maya");
      } catch (err) {
        clash = accountErrorCode(err);
      }
      return {
        first,
        again,
        other,
        clash,
        listed: await o.listConnections("prj_shop"),
        token: await o.connectionAccessToken("con_first"),
      };
    });
    expect(out.again).toEqual({ ...out.first, secretRef: "secret:host_token:con_second" });
    expect(out.listed.map((c) => c.id)).toEqual(["con_first", "con_other"]);
    expect(out.token).toBe("tok-2");
    expect(out.clash).toBe("invalid_input");
  });

  it("migration 5 removes duplicate connections, keeping the newest, and enforces the key", async () => {
    const acc = uid("acc");
    const out = await inDO(acc, async (_o, { state }) => {
      const sql = state.storage.sql;
      sql.exec("DROP INDEX connections_key");
      const add = (id: string, at: number, resource = "maya-shop") =>
        sql.exec(
          "INSERT INTO connections (id, project_id, host_id, resource, secret_ref, created_at) VALUES (?, 'prj_shop', 'fake-host', ?, ?, ?)",
          id,
          resource,
          `secret:host_token:${id}`,
          at,
        );
      add("con_a", T0);
      add("con_b", T0 + 2);
      add("con_c", T0 + 1);
      add("con_x", T0, "other-shop");
      sql.exec("UPDATE meta SET v = '4' WHERE k = 'schema_version'");
      migrate(sql, state.storage);
      let dup = false;
      try {
        add("con_d", T0 + 3);
      } catch {
        dup = true;
      }
      return {
        ids: sql
          .exec<{ id: string }>("SELECT id FROM connections ORDER BY id")
          .toArray()
          .map((r) => r.id),
        dup,
      };
    });
    expect(out.ids).toEqual(["con_b", "con_x"]);
    expect(out.dup).toBe(true);
  });

  it("Fix credentials read the account's connection; unknown connections fall back to env and then fail", async () => {
    const acc = uid("acc");
    await inDO(acc, async (o) => {
      const ref = await o.putSecret("host_token", "con_fakehost", "tok-from-do", "per_maya");
      await o.upsertConnection(conn({ secretRef: ref }), "per_maya");
    });
    const creds = accountCredentials(env as never, acc);
    expect(await creds.accessToken("con_fakehost")).toBe("tok-from-do");
    await expect(creds.accessToken("con_unknown")).rejects.toMatchObject({ name: "MissingCredentials" });
  });

  it("core's FixWorkflow wrapper runs the real flow", async () => {
    const acc = uid("acc");
    const id = WorkflowIds.fix(uid("act_missing"));
    await using wf = await introspectWorkflowInstance(env.FIX, id);
    await env.FIX.create({ id, params: { accountId: acc, problemId: "prb_x", actionId: "act_x" } });
    await wf.waitForStatus("complete");
    expect(await wf.getOutput()).toMatchObject({ outcome: "missing" });
  });
});

describe("first incident on a fresh account", () => {
  it("re-diagnoses when the floor upgrades a problem whose diagnosis is the 'couldn't diagnose' placeholder", async () => {
    // Regression (make e2e run 1): the first error arrives alone, so the problem opens as "tell" and the
    // helper can't diagnose it yet. When payments cross the floor a few seconds later, the helper must run again.
    const placeholder: Diagnosis = {
      what: "The helper couldn't diagnose this problem.",
      why: "Not enough signal yet.",
      plan: [],
      confidence: 0,
      model: "none",
    };
    let calls = 0;
    const flaky: Helper = {
      diagnose: async () => {
        calls += 1;
        return calls === 1 ? placeholder : MAYA_DIAGNOSIS;
      },
    };
    const acc = uid("acc");
    const out = await inDO(
      acc,
      async (o) => {
        await o.upsertPerson(maya);
        const ref = await o.putSecret("host_token", "con_fakehost", "tok-fake", "per_maya");
        await o.upsertConnection(conn({ secretRef: ref }), "per_maya");
        const first = await o.ingest([msg(acc, event({ route: "/api/checkout", tags: { provider: "stripe" } }))]);
        const pid = first.opened[0] ?? "";
        const before = await o.getProblem(pid);
        await o.ingest([msg(acc, event({ route: "/api/checkout" })), msg(acc, event({ route: "/api/checkout" }))]);
        const after = await o.getProblem(pid);
        const actions = (await o.listActions(pid)).filter((a) => a.kind === "undo_update");
        return { before, after, actions };
      },
      { helper: flaky },
    );
    expect(out.before?.diagnosis?.model).toBe("none");
    expect(out.after?.decision).toMatchObject({ level: "wake", floor: "payments_failing" });
    expect(out.after?.diagnosis?.what).toBe(MAYA_DIAGNOSIS.what);
    expect(out.actions).toHaveLength(1);
    expect(out.actions[0]).toMatchObject({ state: "awaiting_approval", policy: "ask" });
  });
});
