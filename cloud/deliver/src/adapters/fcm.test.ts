import { beforeAll, describe, expect, it } from "vitest";
import { DeliveryError } from "../adapter.js";
import { base64UrlDecode } from "../crypto.js";
import type { DeliverEnv } from "../env.js";
import { channel, ctxFor, fakeFetch, NOW, request, rsaKeyPair } from "../testkit.js";
import { buildFcmMessage, buildFcmSendRequest, fcmAdapter, fcmError } from "./fcm.js";

const android = (extra: Record<string, string> = {}) =>
  channel("push_android", { deviceToken: "fcm-token-1", ...extra });

let env: DeliverEnv;
let publicKey: CryptoKey;

beforeAll(async () => {
  const kp = await rsaKeyPair();
  publicKey = kp.publicKey;
  env = {
    PUSH_MODE: "prod",
    SECRET_FCM_SERVICE_ACCOUNT_PLATFORM: JSON.stringify({
      client_email: "push@pagerless.iam.gserviceaccount.com",
      private_key: kp.pem,
      project_id: "pagerless-test",
    }),
  };
});

const tokenReply = { status: 200, body: { access_token: "ya29.ACCESS", expires_in: 3599, token_type: "Bearer" } };
const sendReply = { status: 200, body: { name: "projects/pagerless-test/messages/0:1" } };

describe("FCM message", () => {
  it("uses high priority and the DND-bypass channel for wake", () => {
    const m = buildFcmMessage(request(android()), "tok");
    expect(m.message.android.priority).toBe("HIGH");
    expect(m.message.android.notification.channel_id).toBe("pl_wake");
    expect(m.message.android.notification.notification_priority).toBe("PRIORITY_MAX");
  });

  it("uses the normal channel for tell and honours a channel override", () => {
    expect(buildFcmMessage(request(android(), { level: "tell" }), "t").message.android.notification.channel_id).toBe(
      "pl_tell",
    );
    expect(buildFcmMessage(request(android()), "t", "custom").message.android.notification.channel_id).toBe("custom");
  });

  it("sends string-only data", () => {
    const m = buildFcmMessage(request(android(), { actionId: undefined }), "t");
    for (const v of Object.values(m.message.data)) expect(typeof v).toBe("string");
  });

  it("matches the exact send request", () => {
    expect(
      buildFcmSendRequest("pagerless-test", "ACCESS", buildFcmMessage(request(android()), "tok")),
    ).toMatchSnapshot();
  });
});

describe("FCM send", () => {
  it("exchanges a signed service-account JWT for a token, then sends; token is cached", async () => {
    const f = fakeFetch([tokenReply, sendReply, sendReply]);
    const ctx = ctxFor(env, f.fn);
    expect(await fcmAdapter.send(request(android()), ctx)).toEqual({
      providerId: "projects/pagerless-test/messages/0:1",
    });
    await fcmAdapter.send(request(android()), ctx);
    expect(f.calls.map((c) => c.url)).toEqual([
      "https://oauth2.googleapis.com/token",
      "https://fcm.googleapis.com/v1/projects/pagerless-test/messages:send",
      "https://fcm.googleapis.com/v1/projects/pagerless-test/messages:send",
    ]);
    expect(f.calls[1]?.headers.authorization).toBe("Bearer ya29.ACCESS");

    const form = new URLSearchParams(f.calls[0]?.body);
    expect(form.get("grant_type")).toBe("urn:ietf:params:oauth:grant-type:jwt-bearer");
    const [h, c, s] = (form.get("assertion") ?? "").split(".");
    const dec = (p?: string) => JSON.parse(new TextDecoder().decode(base64UrlDecode(p ?? "")));
    expect(dec(h)).toEqual({ typ: "JWT", alg: "RS256" });
    const iat = Math.floor(NOW / 1000);
    expect(dec(c)).toEqual({
      iss: "push@pagerless.iam.gserviceaccount.com",
      scope: "https://www.googleapis.com/auth/firebase.messaging",
      aud: "https://oauth2.googleapis.com/token",
      iat,
      exp: iat + 3600,
    });
    const ok = await crypto.subtle.verify(
      "RSASSA-PKCS1-v1_5",
      publicKey,
      base64UrlDecode(s ?? ""),
      new TextEncoder().encode(`${h}.${c}`),
    );
    expect(ok).toBe(true);
  });

  it("refreshes the token once on 401", async () => {
    const f = fakeFetch([tokenReply, { status: 401, body: {} }, tokenReply, sendReply]);
    await fcmAdapter.send(request(android()), ctxFor(env, f.fn));
    expect(f.calls).toHaveLength(4);
  });

  it("reports a refused service account as our bug", async () => {
    const f = fakeFetch([{ status: 400, body: { error: "invalid_grant" } }]);
    await expect(fcmAdapter.send(request(android()), ctxFor(env, f.fn))).rejects.toThrow(/our bug/);
  });

  it.each([
    [404, { error: { status: "NOT_FOUND", details: [{ errorCode: "UNREGISTERED" }] } }, /pair it again/, false],
    [
      403,
      { error: { status: "PERMISSION_DENIED", details: [{ errorCode: "SENDER_ID_MISMATCH" }] } },
      /different app/,
      false,
    ],
    [429, { error: { status: "RESOURCE_EXHAUSTED", details: [{ errorCode: "QUOTA_EXCEEDED" }] } }, /limiting/, true],
    [503, { error: { status: "UNAVAILABLE" } }, /down right now/, true],
    [400, { error: { status: "INVALID_ARGUMENT" } }, /Google refused the alert \(400 INVALID_ARGUMENT\)/, false],
  ] as const)("maps %i to a plain error", (status, body, text, retryable) => {
    const e = fcmError(status, JSON.stringify(body));
    expect(e).toBeInstanceOf(DeliveryError);
    expect(e.message).toMatch(text);
    expect(e.retryable).toBe(retryable);
  });

  it("posts to the dev push bridge in dev-bridge mode", async () => {
    const f = fakeFetch([{ status: 200 }]);
    await fcmAdapter.send(
      request(android()),
      ctxFor({ PUSH_MODE: "dev-bridge", DEV_PUSH_BRIDGE_URL: "http://localhost:3400/" }, f.fn),
    );
    expect(f.calls[0]?.url).toBe("http://localhost:3400/push");
    const body = JSON.parse(f.calls[0]?.body ?? "{}");
    expect(body.platform).toBe("android");
    expect(body.deviceToken).toBe("fcm-token-1");
    expect(body.payload.message.android.priority).toBe("HIGH");
  });
});
