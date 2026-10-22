import { env, introspectWorkflowInstance } from "cloudflare:test";
import { WorkflowIds } from "@pagerless/schema";
import { describe, expect, it } from "vitest";
import type { DigestResult } from "../src/index.js";
import { account, channel, maya, problem, sam, seed, uid } from "./fixtures.js";

describe("DigestWorkflow", () => {
  it("sends the weekly counts by email to everyone, using their email channel or their address", async () => {
    const acc = uid("acc");
    const weekEndMs = Date.UTC(2026, 9, 25);
    const stats = {
      fromMs: weekEndMs - 7 * 86_400_000,
      toMs: weekEndMs,
      problems: 230,
      fixedByHelper: 213,
      told: 16,
      neededYou: 1,
      humanSeconds: 9,
    };
    await seed(acc, {
      problem: problem(uid("prb")),
      people: [maya, sam],
      channels: [channel("chn_maya_mail", maya.id, "email", ["tell"]), channel("chn_maya_push", maya.id, "push_ios")],
      script: { stats },
    });
    const id = WorkflowIds.digest(acc, weekEndMs);
    await using wf = await introspectWorkflowInstance(env.DIGEST, id);
    await env.DIGEST.create({ id, params: { accountId: acc, weekEndMs } });
    await wf.waitForStatus("complete");

    const out = (await wf.getOutput()) as DigestResult;
    expect(out.stats).toEqual(stats);
    expect(out.sent.map((s) => `${s.personId}:${s.channelId}:${s.ok}`)).toEqual([
      "per_maya:chn_maya_mail:true",
      `per_sam:chn_digest_per_sam:true`,
    ]);
    const st = await account(acc).state();
    expect(st.deliveries.every((d) => d.kind === "email" && d.level === "log")).toBe(true);
    expect(st.deliveries[0]?.title).toBe("Your week with Pagerless");
    expect(st.deliveries[0]?.body).toBe(
      [
        "Your helper fixed 213 problems.",
        "You were needed 1 time, for 9 seconds in all.",
        "16 more were worth a look but didn't need you right away.",
      ].join("\n"),
    );
  });

  it("rejects malformed stats from the account instead of sending nonsense", async () => {
    const acc = uid("acc");
    await seed(acc, {
      problem: problem(uid("prb")),
      people: [maya],
      channels: [],
      // biome-ignore lint/suspicious/noExplicitAny: deliberately malformed input
      script: { stats: { fromMs: 0, toMs: 1, problems: -1 } as any },
    });
    const id = uid("dig");
    await using wf = await introspectWorkflowInstance(env.DIGEST, id);
    await wf.modify(async (m) => {
      await m.disableRetryDelays();
    });
    await env.DIGEST.create({ id, params: { accountId: acc, weekEndMs: 1 } });
    await wf.waitForStatus("errored");
    expect((await account(acc).state()).deliveries).toEqual([]);
  });
});
