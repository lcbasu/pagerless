import { describe, expect, it } from "vitest";
import { digitalocean, scaleSpec } from "./a-digitalocean.js";
import { ctxWith } from "./a-test-utils.js";

const deployments = {
  deployments: [
    { id: "d3", phase: "ERROR", cause: "bad", created_at: "2026-10-22T03:09:00Z" },
    { id: "d2", phase: "ACTIVE", cause: "commit 9f1c pushed", created_at: "2026-10-22T03:08:00Z" },
    { id: "d1", phase: "SUPERSEDED", cause: "commit 1a2b pushed", created_at: "2026-10-22T03:07:00Z" },
  ],
};

describe("digitalocean", () => {
  it("lists active and superseded deployments", async () => {
    const { ctx, calls } = ctxWith([{ body: deployments }]);
    const v = await digitalocean.listVersions(ctx, "app-1");
    expect(calls[0]).toMatchObject({
      method: "GET",
      url: "https://api.digitalocean.com/v2/apps/app-1/deployments?page=1&per_page=30",
      headers: { authorization: "Bearer tok_test" },
    });
    expect(v.map((x) => [x.id, x.live, x.label])).toEqual([
      ["d2", true, "commit 9f1c pushed"],
      ["d1", false, "commit 1a2b pushed"],
    ]);
  });

  it("undo posts a pinned rollback to the previous deployment", async () => {
    const { ctx, calls } = ctxWith([{ body: deployments }, { body: { deployment: { id: "d4" } } }]);
    const r = await digitalocean.undo(ctx, "app-1", "");
    expect(calls[1]).toMatchObject({
      method: "POST",
      url: "https://api.digitalocean.com/v2/apps/app-1/rollback",
      body: { deployment_id: "d1", skip_pin: false },
    });
    expect(r.detail).toContain("paused");
  });

  it("restart", async () => {
    const { ctx, calls } = ctxWith([{ body: {} }]);
    await digitalocean.restart(ctx, "app-1");
    expect(calls[0]).toMatchObject({
      method: "POST",
      url: "https://api.digitalocean.com/v2/apps/app-1/restart",
      body: {},
    });
  });

  it("scale updates instance_count in the spec and keeps other fields", async () => {
    const spec = {
      name: "shop",
      region: "nyc",
      services: [
        { name: "web", instance_count: 2, instance_size_slug: "basic-xs" },
        { name: "api", autoscaling: { min_instance_count: 1, max_instance_count: 3 } },
      ],
    };
    const { ctx, calls } = ctxWith([{ body: { app: { spec } } }, { body: { app: {} } }]);
    const r = await digitalocean.scale(ctx, "app-1", 2);
    expect(calls[1]).toMatchObject({ method: "PUT", url: "https://api.digitalocean.com/v2/apps/app-1" });
    expect(calls[1]?.body).toEqual({
      update_all_source_versions: false,
      spec: {
        name: "shop",
        region: "nyc",
        services: [
          { name: "web", instance_count: 4, instance_size_slug: "basic-xs" },
          { name: "api", autoscaling: { min_instance_count: 1, max_instance_count: 3 } },
        ],
      },
    });
    expect(r.detail).toContain("web: 4");
  });

  it("scaleSpec reports nothing to do when all services autoscale", () => {
    expect(scaleSpec({ services: [{ name: "a", autoscaling: {} }] }, 2).changed).toEqual([]);
  });

  it("maps 429", async () => {
    const { ctx } = ctxWith([{ status: 429, headers: { "retry-after": "600" } }]);
    await expect(digitalocean.restart(ctx, "a")).rejects.toMatchObject({ kind: "rate_limited", retryAfterMs: 600_000 });
  });
});
