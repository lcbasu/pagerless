import { env, introspectWorkflowInstance } from "cloudflare:test";
import { accountErrorCode, type Diagnosis, type Helper, type HostConnection, WorkflowIds } from "@pagerless/schema";
import { describe, expect, it } from "vitest";
import type { AccountDO } from "../src/account.js";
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
