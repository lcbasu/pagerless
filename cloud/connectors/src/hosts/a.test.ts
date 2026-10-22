import { NotSupported } from "@pagerless/schema";
import { describe, expect, it } from "vitest";
import { connectA, fillAuthorizeUrl, hostsA } from "./a.js";
import { ctxWith } from "./a-test-utils.js";

/** Capabilities exactly as the D-9 verified matrix (docs/artifacts/pagerless.html, "Launch hosts"). */
const MATRIX: Record<string, { undo: boolean; restart: boolean; scale: boolean; events: boolean }> = {
  "fake-host": { undo: true, restart: true, scale: true, events: true },
  vercel: { undo: true, restart: true, scale: false, events: true },
  netlify: { undo: true, restart: true, scale: false, events: true },
  cloudflare: { undo: true, restart: false, scale: false, events: false },
  railway: { undo: true, restart: true, scale: true, events: true },
  heroku: { undo: true, restart: true, scale: true, events: true },
  digitalocean: { undo: true, restart: true, scale: true, events: false },
  huggingface: { undo: true, restart: true, scale: true, events: true },
  convex: { undo: false, restart: false, scale: false, events: true },
  lovable: { undo: false, restart: false, scale: false, events: false },
  appwrite: { undo: true, restart: true, scale: true, events: true },
};

describe("agent-A registry", () => {
  it("has every host once, with matrix capabilities and connect metadata", () => {
    expect(hostsA.map((c) => c.hostId).sort()).toEqual(Object.keys(MATRIX).sort());
    for (const c of hostsA) {
      expect(c.capabilities, c.hostId).toEqual(MATRIX[c.hostId]);
      expect(connectA[c.hostId], c.hostId).toBeDefined();
    }
  });

  it("every op a host can't do throws NotSupported without calling the host", async () => {
    for (const c of hostsA) {
      const { ctx, calls } = ctxWith([]);
      if (!c.capabilities.undo) await expect(c.undo(ctx, "x", ""), c.hostId).rejects.toBeInstanceOf(NotSupported);
      if (!c.capabilities.restart) await expect(c.restart(ctx, "x"), c.hostId).rejects.toBeInstanceOf(NotSupported);
      if (!c.capabilities.scale) await expect(c.scale(ctx, "x", 2), c.hostId).rejects.toBeInstanceOf(NotSupported);
      expect(calls, c.hostId).toHaveLength(0);
    }
  });

  it("OAuth templates fill every placeholder", () => {
    for (const [id, info] of Object.entries(connectA)) {
      if (info.kind !== "oauth") continue;
      const url = fillAuthorizeUrl(info, { client_id: "cid", redirect_uri: "https://app/cb", state: "st", slug: "pl" });
      expect(url, id).not.toMatch(/\{\w+\}/);
      expect(url.startsWith("https://"), id).toBe(true);
      expect(info.tokenUrl.startsWith("https://"), id).toBe(true);
    }
  });
});
