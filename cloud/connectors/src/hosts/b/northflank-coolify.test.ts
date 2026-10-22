import { NotSupported } from "@pagerless/schema";
import { describe, expect, it } from "vitest";
import { BadResource, HostHttpError } from "../../http.js";
import { ctxWith } from "../a-test-utils.js";
import { coolify, coolifyBase } from "./coolify.js";
import { northflank } from "./northflank.js";

const NF = "https://api.northflank.com/v1/projects/shop/services/web";

describe("northflank", () => {
  const deployments = [
    { id: "d3", createdAt: "2026-10-22T03:08:00Z", active: true, commit: { sha: "9f1c2d3e", message: "Tax change" } },
    { id: "d2", createdAt: "2026-10-21T03:08:00Z", active: false, image: { tag: "v41" } },
  ];

  it("rejects a resource without project/service", async () => {
    const { ctx } = ctxWith([]);
    await expect(northflank.restart(ctx, "web")).rejects.toBeInstanceOf(BadResource);
  });

  it("lists deployments and rolls back to the previous one", async () => {
    const { ctx, calls } = ctxWith([{ body: { data: { deployments } } }, { body: { data: { id: "d4" } } }]);
    const r = await northflank.undo(ctx, "shop/web", "");
    expect(calls[0]?.url).toBe(`${NF}/deployments?per_page=20`);
    expect(calls[1]).toMatchObject({
      method: "POST",
      url: `${NF}/rollout/rollback`,
      headers: { authorization: "Bearer tok_test", "content-type": "application/json" },
      body: { deployment: "d2" },
    });
    expect(r.detail).toBe('Northflank is rolling back to "Image v41".');
  });

  it("restart", async () => {
    const { ctx, calls } = ctxWith([{ body: { data: {} } }]);
    await northflank.restart(ctx, "shop/web");
    expect(calls[0]).toMatchObject({ method: "POST", url: `${NF}/restart` });
  });

  it("scale patches the right service kind", async () => {
    const { ctx, calls } = ctxWith([
      { body: { data: { serviceType: "deployment", deployment: { instances: 2 } } } },
      { body: { data: {} } },
    ]);
    const r = await northflank.scale(ctx, "shop/web", 1.5);
    expect(calls[1]).toMatchObject({
      method: "PATCH",
      url: "https://api.northflank.com/v1/projects/shop/services/deployment/web",
      body: { deployment: { instances: 3 } },
    });
    expect(r.detail).toBe("Northflank now runs 3 instances.");
  });

  it("scale refuses build services", async () => {
    const { ctx } = ctxWith([{ body: { data: { serviceType: "build" } } }]);
    const err = await northflank.scale(ctx, "shop/web", 2).catch((e: unknown) => e);
    expect((err as HostHttpError).kind).toBe("not_found");
  });
});

describe("coolify", () => {
  const images = {
    current: "abc1234def",
    images: [
      { tag: "abc1234def", created_at: "2026-10-22T03:08:00Z", is_current: true, source: "local" },
      { tag: "0ld0000aaa", created_at: "2026-10-20T03:08:00Z", is_current: false, source: "registry" },
      { tag: "0ld0000aaa", created_at: "2026-10-20T03:08:00Z", is_current: false, source: "local" },
    ],
  };

  it("uses the self-hosted base URL and refuses plain http", () => {
    const { ctx } = ctxWith([]);
    expect(coolifyBase(ctx)).toBe("https://app.coolify.io/api/v1");
    expect(coolifyBase({ ...ctx, baseUrl: "https://c.example.com/" })).toBe("https://c.example.com/api/v1");
    expect(coolifyBase({ ...ctx, baseUrl: "https://c.example.com/api/v1" })).toBe("https://c.example.com/api/v1");
    expect(coolifyBase({ ...ctx, baseUrl: "http://localhost:8000" })).toBe("http://localhost:8000/api/v1");
    expect(() => coolifyBase({ ...ctx, baseUrl: "http://c.example.com" })).toThrow(BadResource);
  });

  it("lists rollback images (deduped) and rolls back to the previous one", async () => {
    const { ctx, calls } = ctxWith([{ body: images }, { body: { message: "queued", deployment_uuid: "x" } }]);
    ctx.baseUrl = "https://coolify.shop.dev";
    const v = await coolify.listVersions(ctx, "app-uuid");
    expect(v.map((x) => [x.id, x.live])).toEqual([
      ["abc1234def", true],
      ["0ld0000aaa", false],
    ]);
    expect(calls[0]?.url).toBe("https://coolify.shop.dev/api/v1/applications/app-uuid/rollback-images");
    const again = ctxWith([{ body: images }, { body: { message: "queued" } }]);
    const r = await coolify.undo(again.ctx, "app-uuid", "");
    expect(again.calls[1]).toMatchObject({
      method: "POST",
      url: "https://app.coolify.io/api/v1/applications/app-uuid/rollback",
      body: { commit: "0ld0000aaa" },
    });
    expect(r.detail).toBe('Coolify is going back to "Build 0ld0000".');
  });

  it("restart is a POST", async () => {
    const { ctx, calls } = ctxWith([{ body: { message: "Restart request queued." } }]);
    await coolify.restart(ctx, "app-uuid");
    expect(calls[0]).toMatchObject({
      method: "POST",
      url: "https://app.coolify.io/api/v1/applications/app-uuid/restart",
    });
  });

  it("an old Coolify without rollback answers 404 as a typed error", async () => {
    const { ctx } = ctxWith([{ status: 404, body: { message: "Not found" } }]);
    const err = await coolify.undo(ctx, "app-uuid", "0ld").catch((e: unknown) => e);
    expect(err).toBeInstanceOf(HostHttpError);
    expect((err as HostHttpError).kind).toBe("not_found");
  });

  it("scale is not supported", async () => {
    const { ctx } = ctxWith([]);
    await expect(coolify.scale(ctx, "app-uuid", 2)).rejects.toBeInstanceOf(NotSupported);
  });
});
