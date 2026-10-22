import { NotSupported } from "@pagerless/schema";
import { describe, expect, it } from "vitest";
import { convex } from "./a-convex.js";
import { lovable } from "./a-lovable.js";
import { ctxWith } from "./a-test-utils.js";

describe("convex", () => {
  it("contract operations are NotSupported", async () => {
    const { ctx, calls } = ctxWith([]);
    expect(convex.capabilities).toEqual({ undo: false, restart: false, scale: false, events: true });
    await expect(convex.listVersions(ctx, "happy-otter-123")).rejects.toBeInstanceOf(NotSupported);
    await expect(convex.undo(ctx, "happy-otter-123", "")).rejects.toBeInstanceOf(NotSupported);
    await expect(convex.restart(ctx, "happy-otter-123")).rejects.toBeInstanceOf(NotSupported);
    await expect(convex.scale(ctx, "happy-otter-123", 2)).rejects.toBeInstanceOf(NotSupported);
    expect(calls).toHaveLength(0);
  });

  it("pause and unpause use the deployment URL with Convex auth", async () => {
    const { ctx, calls } = ctxWith([{ status: 200, body: {} }, { status: 200 }]);
    await convex.pause(ctx, "happy-otter-123");
    await convex.unpause(ctx, "happy-otter-123");
    expect(calls.map((c) => [c.method, c.url, c.headers.authorization])).toEqual([
      ["POST", "https://happy-otter-123.convex.cloud/api/v1/pause_deployment", "Convex tok_test"],
      ["POST", "https://happy-otter-123.convex.cloud/api/v1/unpause_deployment", "Convex tok_test"],
    ]);
  });

  it("rejects a deployment name that could redirect the host", async () => {
    await expect(convex.pause(ctxWith([]).ctx, "evil.com/x")).rejects.toThrow(/deployment name/);
  });

  it("maps 401", async () => {
    const { ctx } = ctxWith([{ status: 401 }]);
    await expect(convex.pause(ctx, "a-1")).rejects.toMatchObject({ kind: "auth" });
  });
});

describe("lovable", () => {
  it("undo, restart, scale, listVersions are NotSupported", async () => {
    const { ctx } = ctxWith([]);
    expect(lovable.capabilities).toEqual({ undo: false, restart: false, scale: false, events: false });
    await expect(lovable.listVersions(ctx, "p")).rejects.toBeInstanceOf(NotSupported);
    await expect(lovable.undo(ctx, "p", "")).rejects.toBeInstanceOf(NotSupported);
    await expect(lovable.restart(ctx, "p")).rejects.toBeInstanceOf(NotSupported);
    await expect(lovable.scale(ctx, "p", 2)).rejects.toBeInstanceOf(NotSupported);
  });

  it("publish posts with the API version header and returns the deployment id", async () => {
    const { ctx, calls } = ctxWith([
      { status: 202, body: { id: "pub_1", status: "running" } },
      { body: { id: "pub_1", status: "completed", url: "https://x.lovable.app" } },
    ]);
    const r = await lovable.publish(ctx, "proj 1");
    expect(r).toMatchObject({ ok: true, deploymentId: "pub_1" });
    expect(await lovable.publishStatus(ctx, "proj 1", "pub_1")).toMatchObject({ status: "completed" });
    expect(calls.map((c) => [c.method, c.url, c.headers["lovable-version"], c.headers.authorization])).toEqual([
      ["POST", "https://api.lovable.dev/v1/projects/proj%201/publish", "2026-09-11", "Bearer tok_test"],
      ["GET", "https://api.lovable.dev/v1/projects/proj%201/publish/pub_1", "2026-09-11", "Bearer tok_test"],
    ]);
  });
});
