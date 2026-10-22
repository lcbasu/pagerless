import { describe, expect, it } from "vitest";
import { hmacSha256Hex } from "../crypto.js";
import { channel, ctxFor, fakeFetch, NOW, request } from "../testkit.js";
import { signWebhook, verifyWebhook, webhookAdapter } from "./webhook.js";

const SECRET = "whsec_SUPERSECRET";
const wh = channel("webhook", { url: "https://hooks.example.com/pagerless", secret: "secret:webhook_secret:chn_w" });

describe("webhook signature", () => {
  it("matches a known HMAC-SHA256 vector", async () => {
    // RFC 4231 test case 2.
    expect(await hmacSha256Hex("Jefe", "what do ya want for nothing?")).toBe(
      "5bdcc146bf60754e6a042426089575c75a003f089d2739839dec58b964ec3843",
    );
  });

  it("signs t.body and verifies within tolerance", async () => {
    const body = '{"a":1}';
    const header = await signWebhook(SECRET, body, NOW);
    const t = Math.floor(NOW / 1000);
    expect(header).toBe(`t=${t},v1=${await hmacSha256Hex(SECRET, `${t}.${body}`)}`);
    expect(await verifyWebhook(SECRET, body, header, NOW + 299_000)).toEqual({ ok: true });
    expect(await verifyWebhook(SECRET, body, header, NOW + 301_000)).toEqual({ ok: false, reason: "stale" });
    expect(await verifyWebhook(SECRET, '{"a":2}', header, NOW)).toEqual({ ok: false, reason: "mismatch" });
    expect(await verifyWebhook("other", body, header, NOW)).toEqual({ ok: false, reason: "mismatch" });
    expect(await verifyWebhook(SECRET, body, "garbage", NOW)).toEqual({ ok: false, reason: "malformed" });
  });

  it("accepts any of several v1 signatures (secret rotation)", async () => {
    const body = "{}";
    const good = await signWebhook(SECRET, body, NOW);
    const v1 = good.split("v1=")[1];
    const header = `t=${Math.floor(NOW / 1000)},v1=${"0".repeat(64)},v1=${v1}`;
    expect(await verifyWebhook(SECRET, body, header, NOW)).toEqual({ ok: true });
  });
});

describe("webhook send", () => {
  it("posts a signed event the receiver can verify", async () => {
    const f = fakeFetch([{ status: 204, body: "" }]);
    const out = await webhookAdapter.send(request(wh), ctxFor({}, f.fn));
    expect(out).toEqual({ providerId: "whd_01TESTID" });
    expect(f.calls).toMatchSnapshot();
    const call = f.calls[0];
    expect(await verifyWebhook(SECRET, call?.body ?? "", call?.headers["pagerless-signature"] ?? "", NOW)).toEqual({
      ok: true,
    });
  });

  it("reports a non-2xx answer by status only", async () => {
    const f = fakeFetch([{ status: 500, body: "<html>stack trace with internal data</html>" }]);
    const err = await webhookAdapter.send(request(wh), ctxFor({}, f.fn)).catch((e: Error) => e);
    expect((err as Error).message).toBe("Your webhook answered 500. Pagerless expects a 2xx reply.");
  });

  it("refuses http:// unless insecure URLs are allowed (local dev)", async () => {
    const insecure = channel("webhook", { url: "http://localhost:9999/x", secret: "secret:webhook_secret:chn_w" });
    await expect(webhookAdapter.send(request(insecure), ctxFor({}, fakeFetch().fn))).rejects.toThrow(/https/);
    const f = fakeFetch([{ status: 200 }]);
    await webhookAdapter.send(request(insecure), ctxFor({ ALLOW_INSECURE_URLS: "1" }, f.fn));
    expect(f.calls).toHaveLength(1);
  });

  it("maps a network failure and a timeout to plain words", async () => {
    await expect(
      webhookAdapter.send(request(wh), ctxFor({}, fakeFetch([new TypeError("fetch failed")]).fn)),
    ).rejects.toThrow("Could not reach hooks.example.com.");
    const timeout = new Error("timed out");
    timeout.name = "TimeoutError";
    await expect(webhookAdapter.send(request(wh), ctxFor({}, fakeFetch([timeout]).fn))).rejects.toThrow(
      "hooks.example.com did not answer within 5 seconds.",
    );
  });
});
