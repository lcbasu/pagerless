import { describe, expect, it } from "vitest";
import { HostHttpError } from "../../http.js";
import { ctxWith } from "../a-test-utils.js";
import { render } from "./render.js";

const deploys = [
  { deploy: { id: "dep-3", status: "build_failed", createdAt: "2026-10-22T03:09:00Z" }, cursor: "c3" },
  {
    deploy: {
      id: "dep-2",
      status: "live",
      finishedAt: "2026-10-22T03:08:00Z",
      commit: { id: "9f1c2d3", message: "Tax" },
    },
    cursor: "c2",
  },
  { deploy: { id: "dep-1", status: "deactivated", finishedAt: "2026-10-21T10:00:00Z", commit: { id: "1a2b3c4d5" } } },
];

describe("render", () => {
  it("lists deploys with bearer auth, skipping failed ones", async () => {
    const { ctx, calls } = ctxWith([{ body: deploys }]);
    const v = await render.listVersions(ctx, "srv-abc");
    expect(calls[0]).toMatchObject({
      method: "GET",
      url: "https://api.render.com/v1/services/srv-abc/deploys?limit=20",
      headers: { authorization: "Bearer tok_test", accept: "application/json" },
    });
    expect(v.map((x) => [x.id, x.live, x.label])).toEqual([
      ["dep-2", true, "Tax"],
      ["dep-1", false, "Commit 1a2b3c4"],
    ]);
  });

  it("undo rolls back to the previous live deploy", async () => {
    const { ctx, calls } = ctxWith([{ body: deploys }, { status: 201, body: { id: "dep-4" } }]);
    const r = await render.undo(ctx, "srv-abc", "");
    expect(calls[1]).toMatchObject({
      method: "POST",
      url: "https://api.render.com/v1/services/srv-abc/rollback",
      body: { deployId: "dep-1" },
    });
    expect(r).toEqual({ ok: true, detail: 'Render is rolling back to "Commit 1a2b3c4".' });
  });

  it("undo to an explicit id skips the listing", async () => {
    const { ctx, calls } = ctxWith([{ status: 201, body: {} }]);
    await render.undo(ctx, "srv-abc", "dep-1");
    expect(calls).toHaveLength(1);
  });

  it("restart", async () => {
    const { ctx, calls } = ctxWith([{ status: 202 }]);
    expect((await render.restart(ctx, "srv-abc")).ok).toBe(true);
    expect(calls[0]).toMatchObject({ method: "POST", url: "https://api.render.com/v1/services/srv-abc/restart" });
  });

  it("scale sets numInstances from the current count", async () => {
    const { ctx, calls } = ctxWith([{ body: { id: "srv-abc", serviceDetails: { numInstances: 2 } } }, { status: 202 }]);
    const r = await render.scale(ctx, "srv-abc", 2);
    expect(calls[1]).toMatchObject({
      method: "POST",
      url: "https://api.render.com/v1/services/srv-abc/scale",
      body: { numInstances: 4 },
    });
    expect(r.detail).toBe("Render now runs 4 instances.");
  });

  it("scale raises autoscaling limits when autoscaling is on", async () => {
    const criteria = { cpu: { enabled: true, percentage: 70 }, memory: { enabled: false, percentage: 0 } };
    const { ctx, calls } = ctxWith([
      {
        body: {
          id: "srv-abc",
          serviceDetails: { numInstances: 2, autoscaling: { enabled: true, min: 1, max: 3, criteria } },
        },
      },
      { body: {} },
    ]);
    await render.scale(ctx, "srv-abc", 2);
    expect(calls[1]).toMatchObject({
      method: "PUT",
      url: "https://api.render.com/v1/services/srv-abc/autoscaling",
      body: { enabled: true, min: 2, max: 6, criteria },
    });
  });

  it("maps 401 to a reconnect message", async () => {
    const { ctx } = ctxWith([{ status: 401, body: { message: "unauthorized" } }]);
    const err = await render.restart(ctx, "srv-abc").catch((e: unknown) => e);
    expect(err).toBeInstanceOf(HostHttpError);
    expect((err as HostHttpError).message).toBe("Render no longer accepts the saved connection. Reconnect Render.");
  });
});
