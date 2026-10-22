import { describe, expect, it } from "vitest";
import { connectB, getGuide, hostsB } from "../b.js";

/** Day-1 levels from the "Launch hosts (D-9), verified" matrix. Flags must match it honestly. */
const MATRIX: Record<string, { undo: boolean; restart: boolean; scale: boolean }> = {
  render: { undo: true, restart: true, scale: true },
  fly: { undo: true, restart: true, scale: true },
  northflank: { undo: true, restart: true, scale: true },
  coolify: { undo: true, restart: true, scale: false },
  neon: { undo: true, restart: true, scale: true },
  supabase: { undo: false, restart: true, scale: true },
  koyeb: { undo: true, restart: true, scale: true },
  expo: { undo: false, restart: false, scale: false },
  "aws-ecs": { undo: true, restart: true, scale: true },
  "aws-lambda": { undo: true, restart: false, scale: true },
  "aws-amplify": { undo: true, restart: false, scale: false },
  "gcp-cloud-run": { undo: true, restart: true, scale: true },
  "firebase-hosting": { undo: true, restart: false, scale: false },
  "azure-app-service": { undo: true, restart: true, scale: true },
  "azure-container-apps": { undo: true, restart: true, scale: true },
};

describe("agent-B registry", () => {
  it("has every host once, with the matrix's capabilities", () => {
    const ids = hostsB.map((c) => c.hostId);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids.sort()).toEqual(Object.keys(MATRIX).sort());
    for (const c of hostsB) {
      const { events: _e, ...caps } = c.capabilities;
      expect([c.hostId, caps]).toEqual([c.hostId, MATRIX[c.hostId]]);
    }
  });

  it("every host has connect info", () => {
    for (const c of hostsB) expect(connectB[c.hostId], c.hostId).toBeDefined();
  });

  it("a host that can't undo has a guided fix (or, for Supabase, a database reason)", () => {
    for (const c of hostsB.filter((h) => !h.capabilities.undo && h.hostId !== "supabase")) {
      expect(getGuide(c.hostId), c.hostId).toBeDefined();
    }
  });
});
