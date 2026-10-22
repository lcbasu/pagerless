import { describe, expect, it } from "vitest";
import { DeliveryError } from "../adapter.js";
import { base64UrlDecode } from "../crypto.js";
import type { DeliverEnv } from "../env.js";
import { channel, ctxFor, ecKeyPair, fakeFetch, NOW, request } from "../testkit.js";
import { apnsAdapter, buildApnsPayload, buildApnsRequest, mintApnsJwt } from "./apns.js";

const TOKEN = "a".repeat(64);
const ios = (extra: Record<string, string> = {}) => channel("push_ios", { deviceToken: TOKEN, ...extra });

function decodePart(s: string | undefined): Record<string, unknown> {
  return JSON.parse(new TextDecoder().decode(base64UrlDecode(s ?? "")));
}

async function prodEnv(): Promise<{ env: DeliverEnv; publicKey: CryptoKey }> {
  const { pem, publicKey } = await ecKeyPair();
  return {
    publicKey,
    env: {
      PUSH_MODE: "prod",
      APNS_KEY_ID: "KEY1234567",
      APNS_TEAM_ID: "TEAM123456",
      SECRET_APNS_PRIVATE_KEY_PLATFORM: pem,
      APNS_BUNDLE_ID: "dev.pagerless.app",
      APNS_ENV: "production",
    },
  };
}

describe("APNs payload", () => {
  it("is time-sensitive for wake without the critical entitlement", () => {
    const p = buildApnsPayload(request(ios()), { critical: false });
    expect(p.aps["interruption-level"]).toBe("time-sensitive");
    expect(p.aps.sound).toBe("default");
    expect(p.aps.category).toBe("PL_APPROVE");
    expect(p.aps["thread-id"]).toBe("prb_1");
  });

  it("is critical with a critical sound when the channel has the entitlement", () => {
    const p = buildApnsPayload(request(ios()), { critical: true });
    expect(p.aps["interruption-level"]).toBe("critical");
    expect(p.aps.sound).toEqual({ critical: 1, name: "default", volume: 1 });
  });

  it("never goes critical for tell, and uses the alert category without approve buttons", () => {
    const p = buildApnsPayload(request(ios(), { level: "tell", buttons: ["ack", "open"] }), { critical: true });
    expect(p.aps["interruption-level"]).toBe("active");
    expect(p.aps.sound).toBe("default");
    expect(p.aps.category).toBe("PL_ALERT");
  });

  it("clips long text so the payload stays under 4 KB", () => {
    const p = buildApnsPayload(request(ios(), { title: "t".repeat(500), body: "b".repeat(5000) }), { critical: false });
    expect(Array.from(p.aps.alert.title)).toHaveLength(120);
    expect(new TextEncoder().encode(JSON.stringify(p)).length).toBeLessThan(4096);
  });
});

describe("APNs request", () => {
  it("matches the exact HTTP/2 request Apple expects", () => {
    const r = request(ios());
    const req = buildApnsRequest({
      payload: buildApnsPayload(r, { critical: false }),
      deviceToken: TOKEN,
      jwt: "JWT",
      bundleId: "dev.pagerless.app",
      host: "api.push.apple.com",
      level: "wake",
      collapseId: "prb_1",
      nowMs: NOW,
    });
    expect(req).toMatchSnapshot();
  });

  it("routes through the relay with the target host in a header", () => {
    const req = buildApnsRequest({
      payload: buildApnsPayload(request(ios()), { critical: false }),
      deviceToken: TOKEN,
      jwt: "JWT",
      bundleId: "b",
      host: "api.sandbox.push.apple.com",
      relayUrl: "https://relay.example/",
      level: "wake",
      collapseId: "prb_1",
      nowMs: NOW,
    });
    expect(req.url).toBe(`https://relay.example/3/device/${TOKEN}`);
    expect(req.headers["x-apns-host"]).toBe("api.sandbox.push.apple.com");
  });
});

describe("APNs JWT", () => {
  it("is ES256 with kid, iss and iat, and verifies with the public key", async () => {
    const { env, publicKey } = await prodEnv();
    const jwt = await mintApnsJwt(String(env.SECRET_APNS_PRIVATE_KEY_PLATFORM), "KEY1234567", "TEAM123456", NOW);
    const [h, c, s] = jwt.split(".");
    expect(decodePart(h)).toEqual({ kid: "KEY1234567", alg: "ES256" });
    expect(decodePart(c)).toEqual({ iss: "TEAM123456", iat: Math.floor(NOW / 1000) });
    const sig = base64UrlDecode(s ?? "");
    expect(sig.length).toBe(64); // raw r||s, not DER
    const ok = await crypto.subtle.verify(
      { name: "ECDSA", hash: "SHA-256" },
      publicKey,
      sig,
      new TextEncoder().encode(`${h}.${c}`),
    );
    expect(ok).toBe(true);
  });
});

describe("APNs send", () => {
  it("sends to Apple and returns apns-id; reuses the JWT for 50 minutes", async () => {
    const { env } = await prodEnv();
    const f = fakeFetch([{ status: 200, headers: { "apns-id": "uuid-1" } }]);
    const ctx = ctxFor(env, f.fn);
    expect(await apnsAdapter.send(request(ios()), ctx)).toEqual({ providerId: "uuid-1" });
    await apnsAdapter.send(request(ios()), ctx);
    expect(f.calls).toHaveLength(2);
    expect(f.calls[0]?.url).toBe(`https://api.push.apple.com/3/device/${TOKEN}`);
    expect(f.calls[0]?.headers.authorization).toBe(f.calls[1]?.headers.authorization);

    const later = { ...ctx, now: () => NOW + 51 * 60 * 1000 };
    await apnsAdapter.send(request(ios()), later);
    expect(f.calls[2]?.headers.authorization).not.toBe(f.calls[0]?.headers.authorization);
  });

  it("uses the sandbox host when the channel says so", async () => {
    const { env } = await prodEnv();
    const f = fakeFetch([{ status: 200 }]);
    await apnsAdapter.send(request(ios({ apnsEnv: "sandbox" })), ctxFor(env, f.fn));
    expect(f.calls[0]?.url).toContain("api.sandbox.push.apple.com");
  });

  it("re-mints the token once on ExpiredProviderToken", async () => {
    const { env } = await prodEnv();
    const f = fakeFetch([{ status: 403, body: { reason: "ExpiredProviderToken" } }, { status: 200 }]);
    const ctx = ctxFor(env, f.fn);
    let t = NOW;
    ctx.now = () => t++;
    await apnsAdapter.send(request(ios()), ctx);
    expect(f.calls).toHaveLength(2);
    expect(f.calls[0]?.headers.authorization).not.toBe(f.calls[1]?.headers.authorization);
  });

  it.each([
    [410, { reason: "Unregistered" }, /no longer set up/, false],
    [400, { reason: "BadDeviceToken" }, /pair it again/i, false],
    [429, { reason: "TooManyRequests" }, /limiting/, true],
    [503, { reason: "ServiceUnavailable" }, /down right now/, true],
    [500, "not json", /Apple refused the alert \(500\)/, true],
  ] as const)("maps %i %j to a plain error", async (status, body, text, retryable) => {
    const { env } = await prodEnv();
    const f = fakeFetch([{ status, body }]);
    const err = await apnsAdapter.send(request(ios()), ctxFor(env, f.fn)).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(DeliveryError);
    expect((err as DeliveryError).message).toMatch(text);
    expect((err as DeliveryError).retryable).toBe(retryable);
  });

  it("refuses a malformed device token without calling Apple", async () => {
    const { env } = await prodEnv();
    const f = fakeFetch();
    await expect(
      apnsAdapter.send(request(channel("push_ios", { deviceToken: "nope" })), ctxFor(env, f.fn)),
    ).rejects.toThrow(/looks wrong/);
    expect(f.calls).toHaveLength(0);
  });

  it("posts to the dev push bridge in dev-bridge mode, with the simulator bundle", async () => {
    const f = fakeFetch([{ status: 202 }]);
    const env: DeliverEnv = {
      PUSH_MODE: "dev-bridge",
      DEV_PUSH_BRIDGE_URL: "http://localhost:3400",
      APNS_BUNDLE_ID: "dev.pagerless.app",
    };
    const out = await apnsAdapter.send(request(ios()), ctxFor(env, f.fn));
    expect(out.providerId).toBe("dev-bridge:aaaaaaaa");
    expect(f.calls).toMatchSnapshot();
  });
});
