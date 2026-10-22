import { NotSupported } from "@pagerless/schema";
import { describe, expect, it } from "vitest";
import { ctxWith } from "./a-test-utils.js";
import { parseVercelResource, vercel } from "./a-vercel.js";

const deployments = {
  deployments: [
    { uid: "dpl_3", created: Date.UTC(2026, 9, 22, 3, 9), readyState: "ERROR" },
    {
      uid: "dpl_2",
      created: Date.UTC(2026, 9, 22, 3, 8),
      readyState: "READY",
      meta: { githubCommitMessage: "New card flow" },
    },
    { uid: "dpl_1", created: Date.UTC(2026, 9, 22, 3, 7), state: "READY" },
  ],
};
const project = { id: "prj_1", name: "maya-shop", targets: { production: { id: "dpl_2" } } };

describe("vercel", () => {
  it("lists ready production deployments with the production target live", async () => {
    const { ctx, calls } = ctxWith([{ body: deployments }, { body: project }]);
    const v = await vercel.listVersions(ctx, "team_9/prj_1");
    expect(calls.map((c) => [c.method, c.url])).toEqual([
      ["GET", "https://api.vercel.com/v7/deployments?projectId=prj_1&target=production&limit=30&teamId=team_9"],
      ["GET", "https://api.vercel.com/v9/projects/prj_1?teamId=team_9"],
    ]);
    expect(calls[0]?.headers.authorization).toBe("Bearer tok_test");
    expect(v).toEqual([
      { id: "dpl_2", createdAt: Date.UTC(2026, 9, 22, 3, 8), label: "New card flow", live: true },
      { id: "dpl_1", createdAt: Date.UTC(2026, 9, 22, 3, 7), label: "Deployment dpl_1", live: false },
    ]);
  });

  it("undo rolls production back to the previous deployment", async () => {
    const { ctx, calls } = ctxWith([{ body: deployments }, { body: project }, { status: 201, body: {} }]);
    await vercel.undo(ctx, "prj_1", "");
    expect(calls[2]).toMatchObject({ method: "POST", url: "https://api.vercel.com/v1/projects/prj_1/rollback/dpl_1" });
  });

  it("restart redeploys the live deployment to production", async () => {
    const { ctx, calls } = ctxWith([{ body: project }, { body: { id: "dpl_4" } }]);
    await vercel.restart(ctx, "team_9/prj_1");
    expect(calls[1]).toMatchObject({
      method: "POST",
      url: "https://api.vercel.com/v13/deployments?teamId=team_9",
      body: { name: "maya-shop", deploymentId: "dpl_2", target: "production", withLatestCommit: false },
    });
  });

  it("scale is not supported", async () => {
    await expect(vercel.scale(ctxWith([]).ctx, "prj_1", 2)).rejects.toBeInstanceOf(NotSupported);
  });

  it("parses resources", () => {
    expect(parseVercelResource("prj_1")).toEqual({ projectId: "prj_1" });
    expect(() => parseVercelResource("a/b/c")).toThrow(/teamId/);
  });

  it("maps 404", async () => {
    const { ctx } = ctxWith([{ status: 404 }]);
    await expect(vercel.restart(ctx, "prj_x")).rejects.toMatchObject({ kind: "not_found" });
  });
});
