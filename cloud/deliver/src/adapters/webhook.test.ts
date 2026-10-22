import { verifyWebhook } from "@pagerless/schema";
import { describe, expect, it } from "vitest";
import { channel, ctxFor, fakeFetch, NOW, request } from "../testkit.js";
import { webhookAdapter } from "./webhook.js";

const SECRET = "whsec_SUPERSECRET";
const wh = channel("webhook", { url: "https://hooks.example.com/pagerless", secret: "secret:webhook_secret:chn_w" });

describe("webhook send", () => {
  it("posts a signed event the receiver can verify", async () => {
    const f = fakeFetch([{ status: 204, body: "" }]);
    const out = await webhookAdapter.send(request(wh), ctxFor({}, f.fn));
    expect(out).toEqual({ providerId: "whd_01TESTID" });
    expect(f.calls).toMatchSnapshot();
    const call = f.calls[0];
    expect(await verifyWebhook([SECRET], call?.headers["pagerless-signature"], call?.body ?? "", NOW)).toEqual({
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
