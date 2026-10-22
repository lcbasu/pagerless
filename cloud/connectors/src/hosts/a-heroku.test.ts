import { describe, expect, it } from "vitest";
import { fillAuthorizeUrl } from "./a-common.js";
import { heroku, herokuConnect } from "./a-heroku.js";
import { ctxWith } from "./a-test-utils.js";

const releases = [
  {
    id: "r3",
    version: 3,
    created_at: "2026-10-22T03:08:00Z",
    description: "Deploy 9f1c",
    status: "succeeded",
    current: true,
  },
  {
    id: "r2f",
    version: 2,
    created_at: "2026-10-22T02:00:00Z",
    description: "Deploy bad",
    status: "failed",
    current: false,
  },
  {
    id: "r1",
    version: 1,
    created_at: "2026-10-22T01:00:00Z",
    description: "Deploy 1a2b",
    status: "succeeded",
    current: false,
  },
];
const v3 = "application/vnd.heroku+json; version=3";

describe("heroku", () => {
  it("lists releases newest first, skipping failed ones", async () => {
    const { ctx, calls } = ctxWith([{ body: releases }]);
    const v = await heroku.listVersions(ctx, "maya shop");
    expect(calls[0]).toMatchObject({
      method: "GET",
      url: "https://api.heroku.com/apps/maya%20shop/releases",
      headers: { accept: v3, range: "version ..; order=desc, max=50", authorization: "Bearer tok_test" },
    });
    expect(v.map((x) => [x.id, x.live, x.label])).toEqual([
      ["r3", true, "Deploy 9f1c"],
      ["r1", false, "Deploy 1a2b"],
    ]);
  });

  it("undo with no target rolls back to the previous good release", async () => {
    const { ctx, calls } = ctxWith([{ body: releases }, { status: 201, body: { id: "r4" } }]);
    const r = await heroku.undo(ctx, "shop", "");
    expect(calls[1]).toMatchObject({
      method: "POST",
      url: "https://api.heroku.com/apps/shop/releases",
      body: { release: "r1" },
      headers: { accept: v3 },
    });
    expect(r).toEqual({ ok: true, detail: 'Heroku is rolling back to "Deploy 1a2b".' });
  });

  it("skips releases Heroku marks ineligible for rollback", async () => {
    const { ctx } = ctxWith([
      {
        body: [
          { ...releases[0], eligible_for_rollback: true },
          { ...releases[2], eligible_for_rollback: false },
        ],
      },
    ]);
    expect((await heroku.listVersions(ctx, "shop")).map((v) => v.id)).toEqual(["r3"]);
  });

  it("undo to a given release", async () => {
    const { ctx, calls } = ctxWith([{ status: 201, body: {} }]);
    await heroku.undo(ctx, "shop", "r1");
    expect(calls[0]?.body).toEqual({ release: "r1" });
  });

  it("restart deletes all dynos", async () => {
    const { ctx, calls } = ctxWith([{ status: 202, body: {} }]);
    await heroku.restart(ctx, "shop");
    expect(calls[0]).toMatchObject({ method: "DELETE", url: "https://api.heroku.com/apps/shop/dynos" });
  });

  it("scale multiplies the web formation", async () => {
    const { ctx, calls } = ctxWith([
      {
        body: [
          { type: "web", quantity: 2 },
          { type: "worker", quantity: 1 },
        ],
      },
      { body: [] },
    ]);
    const r = await heroku.scale(ctx, "shop", 1.5);
    expect(calls[1]).toMatchObject({
      method: "PATCH",
      url: "https://api.heroku.com/apps/shop/formation",
      body: { updates: [{ type: "web", quantity: 3 }] },
    });
    expect(r.detail).toBe("Heroku now runs 3 web.");
  });

  it("scale without web scales running process types", async () => {
    const { ctx, calls } = ctxWith([
      {
        body: [
          { type: "worker", quantity: 1 },
          { type: "clock", quantity: 0 },
        ],
      },
      { body: [] },
    ]);
    await heroku.scale(ctx, "shop", 2);
    expect(calls[1]?.body).toEqual({ updates: [{ type: "worker", quantity: 2 }] });
  });

  it("maps 401 to a reconnect message", async () => {
    const { ctx } = ctxWith([{ status: 401, body: { id: "unauthorized" } }]);
    await expect(heroku.restart(ctx, "shop")).rejects.toMatchObject({
      kind: "auth",
      message: expect.stringContaining("Reconnect Heroku"),
    });
  });

  it("connect metadata", () => {
    expect(
      fillAuthorizeUrl(herokuConnect as Extract<typeof herokuConnect, { kind: "oauth" }>, {
        client_id: "c",
        redirect_uri: "https://x",
        state: "s t",
      }),
    ).toBe("https://id.heroku.com/oauth/authorize?client_id=c&response_type=code&scope=write&state=s%20t");
  });
});
