import { describe, expect, it } from "vitest";
import { ctxWith } from "../a-test-utils.js";
import { ulidTime } from "./common.js";
import { fly, imageLabel } from "./fly.js";

const IMG_NEW = "registry.fly.io/shop:deployment-01JB2";
const IMG_OLD = "registry.fly.io/shop:deployment-01JA1";
const cfg = (image: string) => ({ image, guest: { cpus: 1 }, services: [] });
const machines = [
  {
    id: "m1",
    state: "started",
    region: "iad",
    instance_id: "01JB2AAAAAAAAAAAAAAAAAAAAA",
    created_at: "2026-10-01T00:00:00Z",
    config: cfg(IMG_NEW),
  },
  {
    id: "m2",
    state: "started",
    region: "iad",
    instance_id: "01JB2BBBBBBBBBBBBBBBBBBBBB",
    created_at: "2026-10-02T00:00:00Z",
    config: cfg(IMG_NEW),
  },
  { id: "m3", state: "destroyed", config: cfg(IMG_OLD) },
];

describe("fly", () => {
  it("decodes ULID timestamps", () => {
    expect(ulidTime("01ARZ3NDEKTSV4RRFFQ69G5FAV")).toBe(Date.UTC(2016, 6, 30, 23, 54, 10, 259));
    expect(ulidTime("not-a-ulid")).toBe(0);
    expect(imageLabel("registry.fly.io/shop:deployment-01JB2@sha256:abc")).toBe("deployment-01JB2");
  });

  it("lists distinct images from a Machine's versions", async () => {
    const { ctx, calls } = ctxWith([
      { body: machines },
      {
        body: [
          { version: "01JB2AAAAAAAAAAAAAAAAAAAAA", user_config: cfg(IMG_NEW) },
          { version: "01JA1AAAAAAAAAAAAAAAAAAAAA", user_config: cfg(IMG_OLD) },
          { version: "01JA0AAAAAAAAAAAAAAAAAAAAA", user_config: cfg(IMG_OLD) },
        ],
      },
    ]);
    const v = await fly.listVersions(ctx, "shop");
    expect(calls.map((c) => c.url)).toEqual([
      "https://api.machines.dev/v1/apps/shop/machines",
      "https://api.machines.dev/v1/apps/shop/machines/m1/versions",
    ]);
    expect(v.map((x) => [x.id, x.live])).toEqual([
      [IMG_NEW, true],
      [IMG_OLD, false],
    ]);
    expect(v[0]?.createdAt).toBeGreaterThan(v[1]?.createdAt ?? 0);
  });

  it("undo updates each live Machine to the old image, one at a time", async () => {
    const { ctx, calls } = ctxWith([{ body: machines }, { body: {} }, { body: {} }]);
    const r = await fly.undo(ctx, "shop", IMG_OLD);
    expect(calls[1]).toMatchObject({
      method: "POST",
      url: "https://api.machines.dev/v1/apps/shop/machines/m1",
      headers: { authorization: "Bearer tok_test" },
      body: { config: cfg(IMG_OLD), current_version: "01JB2AAAAAAAAAAAAAAAAAAAAA" },
    });
    expect(calls[2]?.url).toBe("https://api.machines.dev/v1/apps/shop/machines/m2");
    expect(calls).toHaveLength(3);
    expect(r.detail).toBe("Fly.io moved 2 Machines back to deployment-01JA1.");
  });

  it("restart restarts started Machines only", async () => {
    const { ctx, calls } = ctxWith([{ body: machines }, { body: { ok: true } }, { body: { ok: true } }]);
    await fly.restart(ctx, "shop");
    expect(calls.slice(1).map((c) => [c.method, c.url])).toEqual([
      ["POST", "https://api.machines.dev/v1/apps/shop/machines/m1/restart"],
      ["POST", "https://api.machines.dev/v1/apps/shop/machines/m2/restart"],
    ]);
  });

  it("restart with nothing running is a plain not-ok", async () => {
    const { ctx } = ctxWith([{ body: [{ id: "m9", state: "stopped", config: cfg(IMG_NEW) }] }]);
    expect((await fly.restart(ctx, "shop")).ok).toBe(false);
  });

  it("scale up clones the config into new Machines", async () => {
    const { ctx, calls } = ctxWith([{ body: machines }, { body: { id: "m4" } }, { body: { id: "m5" } }]);
    const r = await fly.scale(ctx, "shop", 2);
    expect(calls.slice(1)).toMatchObject([
      {
        method: "POST",
        url: "https://api.machines.dev/v1/apps/shop/machines",
        body: { config: cfg(IMG_NEW), region: "iad" },
      },
      { method: "POST", url: "https://api.machines.dev/v1/apps/shop/machines" },
    ]);
    expect(r.detail).toBe("Fly.io now runs 4 Machines (added 2).");
  });

  it("scale down stops the newest Machines and never destroys", async () => {
    const { ctx, calls } = ctxWith([{ body: machines }, { body: { ok: true } }]);
    const r = await fly.scale(ctx, "shop", 0.5);
    expect(calls[1]).toMatchObject({ method: "POST", url: "https://api.machines.dev/v1/apps/shop/machines/m2/stop" });
    expect(calls.some((c) => c.method === "DELETE")).toBe(false);
    expect(r.detail).toBe("Fly.io now runs 1 Machine (stopped 1).");
  });
});
