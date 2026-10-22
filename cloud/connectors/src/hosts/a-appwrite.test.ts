import { describe, expect, it } from "vitest";
import { appwrite, nextSpec, parseAppwriteResource } from "./a-appwrite.js";
import { ctxWith } from "./a-test-utils.js";

const base = "https://fra.cloud.appwrite.io/v1/functions/checkout";
const R = "fra/shop/functions/checkout";
const deployments = {
  total: 3,
  deployments: [
    { $id: "d1", $createdAt: "2026-10-22T03:07:00.000+00:00", status: "ready", providerCommitHash: "abcdef12" },
    { $id: "d3", $createdAt: "2026-10-22T03:09:00.000+00:00", status: "failed" },
    { $id: "d2", $createdAt: "2026-10-22T03:08:00.000+00:00", status: "ready", providerCommitMessage: "pay v2" },
  ],
};
const fn = {
  $id: "checkout",
  $createdAt: "x",
  name: "checkout",
  runtime: "node-22",
  execute: ["any"],
  enabled: true,
  deploymentId: "d2",
  latestDeploymentId: "d3",
  runtimeSpecification: "s-1vcpu-512mb",
  buildSpecification: "s-1vcpu-512mb",
};

describe("appwrite", () => {
  it("lists ready deployments with the active one live, using project + key headers", async () => {
    const { ctx, calls } = ctxWith([{ body: deployments }, { body: fn }], "key_secret");
    const v = await appwrite.listVersions(ctx, R);
    expect(calls.map((c) => [c.method, c.url])).toEqual([
      ["GET", `${base}/deployments`],
      ["GET", base],
    ]);
    expect(calls[0]?.headers).toMatchObject({ "x-appwrite-project": "shop", "x-appwrite-key": "key_secret" });
    expect(calls[0]?.headers.authorization).toBeUndefined();
    expect(v.map((x) => [x.id, x.live, x.label])).toEqual([
      ["d2", true, "pay v2"],
      ["d1", false, "Commit abcdef1"],
    ]);
  });

  it("undo sets the previous deployment active", async () => {
    const { ctx, calls } = ctxWith([{ body: deployments }, { body: fn }, { body: fn }]);
    await appwrite.undo(ctx, R, "");
    expect(calls[2]).toMatchObject({ method: "PATCH", url: `${base}/deployment`, body: { deploymentId: "d1" } });
  });

  it("restart duplicates the active deployment", async () => {
    const { ctx, calls } = ctxWith([{ body: fn }, { status: 202, body: {} }]);
    await appwrite.restart(ctx, "nyc/shop/sites/web");
    expect(calls[1]).toMatchObject({
      method: "POST",
      url: "https://nyc.cloud.appwrite.io/v1/sites/web/deployments/duplicate",
      body: { deploymentId: "d2" },
    });
  });

  it("scale PUTs the updatable fields with the next runtime size", async () => {
    const { ctx, calls } = ctxWith([{ body: fn }, { body: fn }]);
    const r = await appwrite.scale(ctx, R, 2);
    expect(calls[1]).toMatchObject({ method: "PUT", url: base });
    expect(calls[1]?.body).toEqual({
      name: "checkout",
      runtime: "node-22",
      execute: ["any"],
      enabled: true,
      runtimeSpecification: "s-1vcpu-1gb",
      buildSpecification: "s-1vcpu-512mb",
    });
    expect(r.detail).toContain("s-1vcpu-1gb");
  });

  it("scale falls back to the legacy specification field", async () => {
    const legacy = { name: "f", runtime: "node-18", specification: "s-0.5vcpu-512mb" };
    const { ctx, calls } = ctxWith([{ body: legacy }, { body: legacy }]);
    await appwrite.scale(ctx, R, 2);
    expect(calls[1]?.body).toEqual({ name: "f", runtime: "node-18", specification: "s-1vcpu-512mb" });
  });

  it("helpers", () => {
    expect(nextSpec("s-8vcpu-8gb", 2)).toBeNull();
    expect(nextSpec("s-1vcpu-1gb", 0.5)).toBe("s-1vcpu-512mb");
    expect(() => parseAppwriteResource("fra/shop/databases/x")).toThrow(/functions\|sites/);
    expect(() => parseAppwriteResource("evil.com:1/shop/functions/x")).toThrow();
  });

  it("maps 404", async () => {
    const { ctx } = ctxWith([{ status: 404 }]);
    await expect(appwrite.restart(ctx, R)).rejects.toMatchObject({ kind: "not_found" });
  });
});
