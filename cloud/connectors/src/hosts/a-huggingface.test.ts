import { describe, expect, it } from "vitest";
import { huggingface, nextFlavor } from "./a-huggingface.js";
import { ctxWith } from "./a-test-utils.js";

const base = "https://huggingface.co/api/spaces/maya/shop";
const commits = [
  { id: "c3333333", title: "Card flow v2", date: "2026-10-22T03:08:00.000Z" },
  { id: "c2222222", title: "Copy tweak", date: "2026-10-22T03:07:00.000Z" },
  { id: "c1111111", message: "init", date: "2026-10-21T03:07:00.000Z" },
];

describe("huggingface", () => {
  it("lists commits on main, head live", async () => {
    const { ctx, calls } = ctxWith([{ body: commits }]);
    const v = await huggingface.listVersions(ctx, "maya/shop");
    expect(calls[0]).toMatchObject({
      method: "GET",
      url: `${base}/commits/main`,
      headers: { authorization: "Bearer tok_test" },
    });
    expect(v.map((x) => [x.id, x.live, x.label])).toEqual([
      ["c3333333", true, "Card flow v2"],
      ["c2222222", false, "Copy tweak"],
      ["c1111111", false, "init"],
    ]);
  });

  it("undo backs up head then resets main to the previous commit", async () => {
    const { ctx, calls } = ctxWith([{ body: commits }, { body: {} }, { body: {} }]);
    const r = await huggingface.undo(ctx, "maya/shop", "");
    const backup = `pagerless-before-undo-${ctx.now()}`;
    expect(calls.slice(1).map((c) => [c.method, c.url, c.body])).toEqual([
      ["POST", `${base}/branch/${backup}`, { startingPoint: "c3333333" }],
      ["POST", `${base}/branch/main`, { startingPoint: "c2222222", overwrite: true }],
    ]);
    expect(r.detail).toContain(backup);
  });

  it("undo to the live commit is a no-op", async () => {
    const { ctx, calls } = ctxWith([{ body: commits }]);
    expect((await huggingface.undo(ctx, "maya/shop", "c3333333")).detail).toContain("already live");
    expect(calls).toHaveLength(1);
  });

  it("restart", async () => {
    const { ctx, calls } = ctxWith([{ body: {} }]);
    await huggingface.restart(ctx, "maya/shop");
    expect(calls[0]).toMatchObject({ method: "POST", url: `${base}/restart` });
  });

  it("scale requests the next hardware flavor", async () => {
    const { ctx, calls } = ctxWith([
      { body: { stage: "RUNNING", hardware: { current: "t4-small", requested: "t4-small" } } },
      { body: {} },
    ]);
    await huggingface.scale(ctx, "maya/shop", 2);
    expect(calls.map((c) => [c.method, c.url, c.body])).toEqual([
      ["GET", `${base}/runtime`, undefined],
      ["POST", `${base}/hardware`, { flavor: "t4-medium" }],
    ]);
  });

  it("nextFlavor moves one step and stops at the ends", () => {
    expect(nextFlavor("cpu-basic", 2)).toBe("cpu-upgrade");
    expect(nextFlavor("cpu-upgrade", 2)).toBeNull();
    expect(nextFlavor("t4-medium", 0.5)).toBe("t4-small");
    expect(nextFlavor("zero-a10g", 2)).toBeNull();
  });

  it("rejects a bad resource", async () => {
    await expect(huggingface.restart(ctxWith([]).ctx, "shop")).rejects.toThrow(/<owner>\/<name>/);
  });
});
