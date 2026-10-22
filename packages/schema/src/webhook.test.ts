import { describe, expect, it } from "vitest";
import { signWebhook, verifyWebhook } from "./webhook.js";

const NOW = Date.UTC(2026, 9, 22, 3, 8, 0);
const T = Math.floor(NOW / 1000);
const SECRET = "whsec_test";

describe("signed webhooks", () => {
  it("round-trips within the 5-minute tolerance", async () => {
    const body = '{"type":"problem.alert"}';
    const header = await signWebhook(SECRET, body, NOW);
    expect(header.startsWith(`t=${T},v1=`)).toBe(true);
    expect(await verifyWebhook([SECRET], header, body, NOW + 300_000)).toEqual({ ok: true });
    expect(await verifyWebhook([SECRET], header, body, NOW - 300_000)).toEqual({ ok: true });
    expect(await verifyWebhook([SECRET], header, body, NOW + 301_000)).toEqual({ ok: false, reason: "stale" });
  });

  it("rejects a changed body, a wrong secret and a malformed header", async () => {
    const header = await signWebhook(SECRET, "a", NOW);
    expect(await verifyWebhook([SECRET], header, "b", NOW)).toEqual({ ok: false, reason: "mismatch" });
    expect(await verifyWebhook(["other"], header, "a", NOW)).toEqual({ ok: false, reason: "mismatch" });
    expect(await verifyWebhook([SECRET], "garbage", "a", NOW)).toEqual({ ok: false, reason: "malformed" });
    expect(await verifyWebhook([SECRET], null, "a", NOW)).toEqual({ ok: false, reason: "malformed" });
    expect(await verifyWebhook([], header, "a", NOW)).toEqual({ ok: false, reason: "malformed" });
  });

  it("supports rotation: several v1 values and several secrets", async () => {
    const body = "{}";
    const oldSig = (await signWebhook("old", body, NOW)).split("v1=")[1];
    const newSig = (await signWebhook("new", body, NOW)).split("v1=")[1];
    const header = `t=${T},v1=${oldSig},v1=${newSig}`;
    expect(await verifyWebhook(["new"], header, body, NOW)).toEqual({ ok: true });
    expect(await verifyWebhook(["old"], header, body, NOW)).toEqual({ ok: true });
    expect(await verifyWebhook(["x", "new"], `t=${T},v1=${newSig}`, body, NOW)).toEqual({ ok: true });
  });

  it("matches an independently computed HMAC", async () => {
    const key = await crypto.subtle.importKey(
      "raw",
      new TextEncoder().encode("Jefe"),
      { name: "HMAC", hash: "SHA-256" },
      false,
      ["sign"],
    );
    const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode("0.x"));
    const hex = [...new Uint8Array(sig)].map((b) => b.toString(16).padStart(2, "0")).join("");
    expect(await signWebhook("Jefe", "x", 0)).toBe(`t=0,v1=${hex}`);
  });
});
