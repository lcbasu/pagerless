import { describe, expect, it } from "vitest";
import { RAILWAY_GRAPHQL, railway, railwayConnect } from "./a-railway.js";
import { ctxWith } from "./a-test-utils.js";

const list = {
  data: {
    deployments: {
      edges: [
        { node: { id: "dep3", status: "FAILED", createdAt: "2026-10-22T03:09:00Z", canRollback: false, meta: {} } },
        {
          node: {
            id: "dep2",
            status: "SUCCESS",
            createdAt: "2026-10-22T03:08:00Z",
            canRollback: false,
            meta: { commitMessage: "Change card payments\n\nlong body" },
          },
        },
        {
          node: {
            id: "dep1",
            status: "REMOVED",
            createdAt: "2026-10-22T03:07:00Z",
            canRollback: true,
            meta: { commitHash: "0123456789" },
          },
        },
      ],
    },
  },
};

describe("railway", () => {
  it("lists deployments via GraphQL", async () => {
    const { ctx, calls } = ctxWith([{ body: list }]);
    const v = await railway.listVersions(ctx, "svc/env");
    expect(calls[0]).toMatchObject({
      method: "POST",
      url: RAILWAY_GRAPHQL,
      headers: { authorization: "Bearer tok_test" },
    });
    const body = calls[0]?.body as { query: string; variables: unknown };
    expect(body.query).toContain("deployments(input: $input, first: $first)");
    expect(body.variables).toEqual({ input: { serviceId: "svc", environmentId: "env" }, first: 30 });
    expect(v).toEqual([
      { id: "dep2", createdAt: Date.UTC(2026, 9, 22, 3, 8), label: "Change card payments", live: true },
      { id: "dep1", createdAt: Date.UTC(2026, 9, 22, 3, 7), label: "Commit 0123456", live: false },
    ]);
  });

  it("undo rolls back to the previous deployment", async () => {
    const { ctx, calls } = ctxWith([{ body: list }, { body: { data: { deploymentRollback: true } } }]);
    await railway.undo(ctx, "svc/env", "");
    const body = calls[1]?.body as { query: string; variables: unknown };
    expect(body.query).toContain("deploymentRollback(id: $id)");
    expect(body.variables).toEqual({ id: "dep1" });
  });

  it("restart restarts the live deployment", async () => {
    const { ctx, calls } = ctxWith([{ body: list }, { body: { data: { deploymentRestart: true } } }]);
    await railway.restart(ctx, "svc/env");
    const body = calls[1]?.body as { query: string; variables: unknown };
    expect(body.query).toContain("deploymentRestart(id: $id)");
    expect(body.variables).toEqual({ id: "dep2" });
  });

  it("rejects a malformed resource before calling", async () => {
    const { ctx, calls } = ctxWith([]);
    await expect(railway.listVersions(ctx, "svc")).rejects.toThrow(/<serviceId>\/<environmentId>/);
    expect(calls).toHaveLength(0);
  });

  it("maps GraphQL errors", async () => {
    const { ctx } = ctxWith([{ body: { errors: [{ message: "Not Authorized" }] } }]);
    await expect(railway.undo(ctx, "svc/env", "dep1")).rejects.toMatchObject({ kind: "forbidden" });
  });
});

describe("railway scale", () => {
  it("updates replicas in the service's region then redeploys the live image", async () => {
    const { ctx, calls } = ctxWith([
      { body: list },
      { body: { data: { serviceInstance: { numReplicas: 2, region: "us-west2" } } } },
      { body: { data: { serviceInstanceUpdate: true } } },
      { body: { data: { deploymentRedeploy: { id: "dep4" } } } },
    ]);
    const r = await railway.scale(ctx, "svc/env", 2);
    const bodies = calls.map((c) => c.body as { query: string; variables: Record<string, unknown> });
    expect(bodies[1]?.query).toContain("serviceInstance(serviceId: $serviceId, environmentId: $environmentId)");
    expect(bodies[2]?.query).toContain("serviceInstanceUpdate(");
    expect(bodies[2]?.variables).toEqual({
      serviceId: "svc",
      environmentId: "env",
      input: { multiRegionConfig: { "us-west2": { numReplicas: 4 } } },
    });
    expect(bodies[3]?.query).toContain("usePreviousImageTag: true");
    expect(bodies[3]?.variables).toEqual({ id: "dep2" });
    expect(r.detail).toContain("4 copies");
  });

  it("connect asks for project:member with PKCE and consent", () => {
    expect(railwayConnect).toMatchObject({
      kind: "oauth",
      pkce: true,
      scopes: ["openid", "offline_access", "project:member"],
    });
  });
});
