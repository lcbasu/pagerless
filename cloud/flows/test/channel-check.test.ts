import { env, introspectWorkflowInstance } from "cloudflare:test";
import { type Channel, WorkflowIds } from "@pagerless/schema";
import { describe, expect, it } from "vitest";
import { release } from "../src/env.js";
import type { ChannelCheckResult } from "../src/index.js";
import { account, channel, maya, problem, sam, seed, uid } from "./fixtures.js";

async function runCheck(acc: string): Promise<ChannelCheckResult> {
  const id = WorkflowIds.channelCheck(acc, Date.UTC(2026, 9, 22));
  await using wf = await introspectWorkflowInstance(env.CHANNEL_CHECK, id);
  await wf.modify(async (m) => {
    await m.disableRetryDelays();
  });
  release(await env.CHANNEL_CHECK.create({ id, params: { accountId: acc } }));
  await wf.waitForStatus("complete");
  return (await wf.getOutput()) as ChannelCheckResult;
}

/** Plain channels: the workflow passes accountId to testChannel. */
const ch = (_acc: string, id: string, personId: string | null, kind: Channel["kind"]) =>
  channel(id, personId, kind, ["wake", "tell"]);

describe("ChannelCheckWorkflow", () => {
  it("tests every channel, records the result, and reports a broken one on a working one", async () => {
    const acc = uid("acc");
    await seed(acc, {
      problem: problem(uid("prb")),
      people: [maya, sam],
      channels: [
        ch(acc, "chn_maya_push", maya.id, "push_ios"),
        ch(acc, "chn_maya_slack", maya.id, "slack"),
        ch(acc, "chn_sam_push", sam.id, "push_ios"),
      ],
      script: { failTestChannels: ["chn_maya_slack"] },
    });

    const out = await runCheck(acc);

    expect(out.tested.map((t) => `${t.channelId}:${t.ok}`)).toEqual([
      "chn_maya_push:true",
      "chn_maya_slack:false",
      "chn_sam_push:true",
    ]);
    const st = await account(acc).state();
    // Tested once each, plus one retry for the broken one.
    expect(st.tests.sort()).toEqual(["chn_maya_push", "chn_maya_slack", "chn_maya_slack", "chn_sam_push"]);
    const byId = new Map(st.channels.map((c) => [c.id, c]));
    expect(byId.get("chn_maya_slack")?.lastTestOk).toBe(false);
    expect(byId.get("chn_maya_push")?.lastTestOk).toBe(true);
    expect(byId.get("chn_maya_push")?.lastTestAt).toBeTypeOf("number");

    expect(out.notices).toEqual([
      { personId: maya.id, viaChannelId: "chn_maya_push", about: ["chn_maya_slack"], ok: true },
    ]);
    expect(st.deliveries).toHaveLength(1);
    expect(st.deliveries[0]).toMatchObject({
      channelId: "chn_maya_push",
      level: "tell",
      title: "Your alerts on Slack stopped working",
    });
    expect(st.deliveries[0]?.body).toContain("Slack says the app was removed");
  });

  it("a person nobody can reach is reported to a teammate", async () => {
    const acc = uid("acc");
    await seed(acc, {
      problem: problem(uid("prb")),
      people: [maya, sam],
      channels: [ch(acc, "chn_maya_push", maya.id, "push_ios"), ch(acc, "chn_sam_mail", sam.id, "email")],
      script: { failTestChannels: ["chn_sam_mail"] },
    });

    const out = await runCheck(acc);

    expect(out.notices).toEqual([
      { personId: maya.id, viaChannelId: "chn_maya_push", about: ["chn_sam_mail"], ok: true },
    ]);
    const st = await account(acc).state();
    expect(st.deliveries[0]?.title).toBe("We can't reach Sam");
  });

  it("#7: channel kinds deliver can't send (web) are not tested, so they never show as broken", async () => {
    const acc = uid("acc");
    await seed(acc, {
      problem: problem(uid("prb")),
      people: [maya],
      channels: [ch(acc, "chn_maya_web", maya.id, "web"), ch(acc, "chn_maya_push", maya.id, "push_ios")],
    });
    const out = await runCheck(acc);
    expect(out.tested.map((t) => t.channelId)).toEqual(["chn_maya_push"]);
    expect((await account(acc).state()).tests).toEqual(["chn_maya_push"]);
  });

  it("nothing broken: no messages", async () => {
    const acc = uid("acc");
    await seed(acc, {
      problem: problem(uid("prb")),
      people: [maya],
      channels: [ch(acc, "chn_maya_push", maya.id, "push_ios")],
    });
    const out = await runCheck(acc);
    expect(out.notices).toEqual([]);
    expect((await account(acc).state()).deliveries).toEqual([]);
  });
});
