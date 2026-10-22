import { NotSupported } from "@pagerless/schema";
import { describe, expect, it } from "vitest";
import { netlify, netlifyConnect } from "./a-netlify.js";
import { ctxWith } from "./a-test-utils.js";

const deploys = [
  { id: "d3", state: "error", created_at: "2026-10-22T03:09:00Z", title: "broken" },
  { id: "d2", state: "ready", created_at: "2026-10-22T03:08:00Z", title: "Card payments v2", commit_ref: "abc" },
  { id: "d1", state: "ready", created_at: "2026-10-22T03:07:00Z", title: null, commit_ref: "1234567890" },
];
const siteInfo = { published_deploy: { id: "d2" } };

describe("netlify", () => {
  it("lists ready production deploys with the published one live", async () => {
    const { ctx, calls } = ctxWith([{ body: deploys }, { body: siteInfo }]);
    const v = await netlify.listVersions(ctx, "site-1");
    expect(calls.map((c) => [c.method, c.url])).toEqual([
      ["GET", "https://api.netlify.com/api/v1/sites/site-1/deploys?production=true&per_page=50"],
      ["GET", "https://api.netlify.com/api/v1/sites/site-1"],
    ]);
    expect(calls[0]?.headers.authorization).toBe("Bearer tok_test");
    expect(v).toEqual([
      { id: "d2", createdAt: Date.UTC(2026, 9, 22, 3, 8), label: "Card payments v2", live: true },
      { id: "d1", createdAt: Date.UTC(2026, 9, 22, 3, 7), label: "Commit 1234567", live: false },
    ]);
  });

  it("undo restores the previous deploy", async () => {
    const { ctx, calls } = ctxWith([{ body: deploys }, { body: siteInfo }, { body: { id: "d1" } }]);
    const r = await netlify.undo(ctx, "site-1", "");
    expect(calls[2]).toMatchObject({
      method: "POST",
      url: "https://api.netlify.com/api/v1/sites/site-1/deploys/d1/restore",
    });
    expect(r.ok).toBe(true);
  });

  it("undo to a named deploy and restart via build", async () => {
    const { ctx, calls } = ctxWith([{ body: {} }, { body: {} }]);
    await netlify.undo(ctx, "s", "dX");
    await netlify.restart(ctx, "s");
    expect(calls.map((c) => [c.method, c.url])).toEqual([
      ["POST", "https://api.netlify.com/api/v1/sites/s/deploys/dX/restore"],
      ["POST", "https://api.netlify.com/api/v1/sites/s/builds"],
    ]);
  });

  it("scale is not supported", async () => {
    const { ctx } = ctxWith([]);
    expect(netlify.capabilities.scale).toBe(false);
    await expect(netlify.scale(ctx, "s", 2)).rejects.toBeInstanceOf(NotSupported);
  });

  it("maps 403", async () => {
    const { ctx } = ctxWith([{ status: 403 }]);
    await expect(netlify.restart(ctx, "s")).rejects.toMatchObject({ kind: "forbidden" });
  });

  it("connect is OAuth without scopes", () => {
    expect(netlifyConnect).toMatchObject({
      kind: "oauth",
      scopes: [],
      tokenUrl: "https://api.netlify.com/oauth/token",
    });
  });
});
