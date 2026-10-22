import { describe, expect, it } from "vitest";
import { pickUndoTarget, scaledCount, splitResource } from "./a-common.js";
import { createFakeHostConnector, fakeHost, parseFakeDeployments } from "./a-fake-host.js";
import { ctxWith } from "./a-test-utils.js";

const deployments = {
  deployments: [
    { id: "d1", createdAt: "2026-10-22T03:07:00Z", label: "v1", live: false },
    { id: "d2", createdAt: "2026-10-22T03:08:00Z", label: "v2", live: true },
  ],
};

describe("fake-host", () => {
  it("lists deployments newest first with live flag", async () => {
    const { ctx, calls } = ctxWith([{ body: deployments }]);
    const v = await fakeHost.listVersions(ctx, "maya-shop");
    expect(calls[0]).toMatchObject({ method: "GET", url: "http://localhost:3200/v1/projects/maya-shop/deployments" });
    expect(v.map((x) => [x.id, x.live])).toEqual([
      ["d2", true],
      ["d1", false],
    ]);
    expect(v[0]?.createdAt).toBe(Date.UTC(2026, 9, 22, 3, 8));
  });

  it("accepts a bare array and current/state flags", () => {
    expect(
      parseFakeDeployments([{ id: "a", created_at: 1, state: "live" }, { id: "b", current: true }, { x: 1 }]),
    ).toEqual([
      { id: "a", createdAt: 1000, label: "a", live: true },
      { id: "b", createdAt: 0, label: "b", live: true },
    ]);
  });

  it("undo to a given version posts rollback without listing", async () => {
    const { ctx, calls } = ctxWith([{ body: {} }]);
    const r = await createFakeHostConnector("http://127.0.0.1:9999/").undo(ctx, "p", "d1");
    expect(r.ok).toBe(true);
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ method: "POST", url: "http://127.0.0.1:9999/v1/projects/p/rollback/d1" });
  });

  it("undo with no version goes to the one before live", async () => {
    const { ctx, calls } = ctxWith([{ body: deployments }, { body: {} }]);
    const r = await fakeHost.undo(ctx, "p", "");
    expect(calls[1]?.url).toBe("http://localhost:3200/v1/projects/p/rollback/d1");
    expect(r.detail).toContain('"v1"');
  });

  it("undo with nothing earlier fails loudly", async () => {
    const { ctx } = ctxWith([{ body: { deployments: [deployments.deployments[1]] } }]);
    await expect(fakeHost.undo(ctx, "p", "")).rejects.toThrow(/no earlier working version/);
  });

  it("restart and scale", async () => {
    const { ctx, calls } = ctxWith([{ body: {} }, { body: {} }]);
    await fakeHost.restart(ctx, "p");
    await fakeHost.scale(ctx, "p", 2);
    expect(calls.map((c) => [c.method, c.url, c.body])).toEqual([
      ["POST", "http://localhost:3200/v1/projects/p/redeploy", undefined],
      ["POST", "http://localhost:3200/v1/projects/p/scale", { factor: 2 }],
    ]);
    await expect(fakeHost.scale(ctx, "p", 0)).rejects.toThrow(RangeError);
  });

  it("maps errors", async () => {
    const { ctx } = ctxWith([{ status: 404 }]);
    await expect(fakeHost.restart(ctx, "p")).rejects.toMatchObject({ kind: "not_found" });
  });
});

describe("a-common", () => {
  it("splitResource validates shape", () => {
    expect(splitResource("X", "a/b", ["acct", "name"] as const)).toEqual({ acct: "a", name: "b" });
    expect(() => splitResource("X", "a", ["acct", "name"] as const)).toThrow(/<acct>\/<name>/);
    expect(() => splitResource("X", "a//", ["acct", "name"] as const)).toThrow();
  });

  it("pickUndoTarget skips to the version after live", () => {
    const vs = [
      { id: "c", createdAt: 3, label: "", live: false },
      { id: "b", createdAt: 2, label: "", live: true },
      { id: "a", createdAt: 1, label: "", live: false },
    ];
    expect(pickUndoTarget("X", vs, "").id).toBe("a");
    expect(pickUndoTarget("X", vs, "zz").id).toBe("zz");
  });

  it("scaledCount rounds up and stays >= 1", () => {
    expect(scaledCount(1, 1.5)).toBe(2);
    expect(scaledCount(2, 2)).toBe(4);
    expect(scaledCount(4, 0.5)).toBe(2);
    expect(scaledCount(1, 0.5)).toBe(1);
    expect(scaledCount(0, 2)).toBe(2);
    expect(() => scaledCount(1, 0)).toThrow(RangeError);
  });
});
