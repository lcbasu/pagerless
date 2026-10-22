import { NotSupported } from "@pagerless/schema";
import { describe, expect, it } from "vitest";
import { cloudflare, parseCloudflareResource } from "./a-cloudflare.js";
import { ctxWith } from "./a-test-utils.js";

const base = "https://api.cloudflare.com/client/v4/accounts/acc";
const wrap = <T>(result: T) => ({ success: true, errors: [], messages: [], result });

const versions = wrap({
  items: [
    { id: "v1aaaaaaaa", number: 1, metadata: { created_on: "2026-10-22T03:07:00Z" }, annotations: {} },
    {
      id: "v2bbbbbbbb",
      number: 2,
      metadata: { created_on: "2026-10-22T03:08:00Z" },
      annotations: { "workers/message": "card flow" },
    },
  ],
});
const deployments = wrap({
  deployments: [
    { id: "dep2", created_on: "2026-10-22T03:08:00Z", versions: [{ version_id: "v2bbbbbbbb", percentage: 100 }] },
    {
      id: "dep1",
      created_on: "2026-10-22T03:07:00Z",
      versions: [
        { version_id: "v1aaaaaaaa", percentage: 90 },
        { version_id: "v0", percentage: 10 },
      ],
    },
  ],
});

describe("cloudflare workers", () => {
  it("lists versions with the deployed one live", async () => {
    const { ctx, calls } = ctxWith([{ body: versions }, { body: deployments }]);
    const v = await cloudflare.listVersions(ctx, "workers/acc/shop");
    expect(calls.map((c) => c.url)).toEqual([
      `${base}/workers/scripts/shop/versions`,
      `${base}/workers/scripts/shop/deployments`,
    ]);
    expect(v).toEqual([
      { id: "v2bbbbbbbb", createdAt: Date.UTC(2026, 9, 22, 3, 8), label: "card flow", live: true },
      { id: "v1aaaaaaaa", createdAt: Date.UTC(2026, 9, 22, 3, 7), label: "Version 1", live: false },
    ]);
  });

  it("undo to a version deploys it at 100%", async () => {
    const { ctx, calls } = ctxWith([{ body: wrap({ id: "dep3" }) }]);
    await cloudflare.undo(ctx, "workers/acc/shop", "v1aaaaaaaa");
    expect(calls[0]).toMatchObject({
      method: "POST",
      url: `${base}/workers/scripts/shop/deployments`,
      body: {
        strategy: "percentage",
        versions: [{ version_id: "v1aaaaaaaa", percentage: 100 }],
        annotations: { "workers/message": "Undo by Pagerless" },
      },
    });
  });

  it("undo with no version re-deploys the previous deployment verbatim", async () => {
    const { ctx, calls } = ctxWith([{ body: deployments }, { body: wrap({ id: "dep3" }) }]);
    const r = await cloudflare.undo(ctx, "workers/acc/shop", "");
    expect((calls[1]?.body as { versions?: unknown } | undefined)?.versions).toEqual([
      { version_id: "v1aaaaaaaa", percentage: 90 },
      { version_id: "v0", percentage: 10 },
    ]);
    expect(r.detail).toContain("previous deployment");
  });

  it("success:false is an error", async () => {
    const { ctx } = ctxWith([{ body: { success: false, errors: [{ message: "bad" }], result: null } }]);
    await expect(cloudflare.undo(ctx, "workers/acc/shop", "v1")).rejects.toMatchObject({
      kind: "host",
      hostBody: "bad",
    });
  });
});

describe("cloudflare pages", () => {
  const list = wrap([
    { id: "p3", created_on: "2026-10-22T03:09:00Z", latest_stage: { status: "failure" } },
    {
      id: "p2",
      created_on: "2026-10-22T03:08:00Z",
      latest_stage: { status: "success" },
      deployment_trigger: { metadata: { commit_message: "pay v2" } },
    },
    {
      id: "p1",
      created_on: "2026-10-22T03:07:00Z",
      latest_stage: { status: "success" },
      deployment_trigger: { metadata: { commit_hash: "abcdef123" } },
    },
  ]);

  it("lists production deployments with the canonical one live, then rolls back", async () => {
    const { ctx, calls } = ctxWith([
      { body: list },
      { body: wrap({ canonical_deployment: { id: "p2" } }) },
      { body: wrap({ id: "p1" }) },
    ]);
    await cloudflare.undo(ctx, "pages/acc/site", "");
    expect(calls.map((c) => [c.method, c.url])).toEqual([
      ["GET", `${base}/pages/projects/site/deployments?env=production`],
      ["GET", `${base}/pages/projects/site`],
      ["POST", `${base}/pages/projects/site/deployments/p1/rollback`],
    ]);
  });
});

describe("cloudflare common", () => {
  it("restart and scale are not supported", async () => {
    const { ctx } = ctxWith([]);
    await expect(cloudflare.restart(ctx, "workers/a/b")).rejects.toBeInstanceOf(NotSupported);
    await expect(cloudflare.scale(ctx, "workers/a/b", 2)).rejects.toBeInstanceOf(NotSupported);
    expect(cloudflare.capabilities).toEqual({ undo: true, restart: false, scale: false, events: false });
  });

  it("validates resources", () => {
    expect(parseCloudflareResource("pages/a/b")).toEqual({ kind: "pages", account: "a", name: "b" });
    expect(() => parseCloudflareResource("lambda/a/b")).toThrow(/workers\/<accountId>/);
  });
});
