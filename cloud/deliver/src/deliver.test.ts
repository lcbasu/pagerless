import type { Channel } from "@pagerless/schema";
import { describe, expect, it } from "vitest";
import { Deliverer } from "./deliver.js";
import type { DeliverEnv } from "./env.js";
import { EnvSecretResolver, envBindingName, parseSecretRef, ScopedSecrets } from "./secrets.js";
import { channel, fakeFetch, MapResolver, maya, NOW, recordingLogger, request, SECRET_VALUES } from "./testkit.js";

const SID = `AC${"0".repeat(32)}`;
const env: DeliverEnv = {
  EMAIL_MODE: "mailpit",
  TWILIO_BASE_URL: "http://localhost:3300",
  API_BASE_URL: "http://localhost:8787",
};

function make(replies: Parameters<typeof fakeFetch>[0], extraEnv: DeliverEnv = {}) {
  const f = fakeFetch(replies);
  const logger = recordingLogger();
  const d = new Deliverer({
    env: { ...env, ...extraEnv },
    secrets: new MapResolver(),
    fetch: f.fn,
    now: () => NOW,
    randomId: () => "01TESTID",
    log: logger.log,
  });
  return { d, f, lines: logger.lines };
}

function expectNoSecrets(texts: string[]) {
  const all = texts.join("\n");
  for (const v of Object.values(SECRET_VALUES)) {
    expect(all).not.toContain(v);
    expect(all).not.toContain(encodeURIComponent(v));
  }
}

const allChannels: Channel[] = [
  channel("slack", { webhookUrl: "secret:slack_webhook:con_s" }),
  channel("slack", { botToken: "secret:slack_bot:con_s", channel: "C1" }),
  channel("telegram", { botToken: "secret:telegram_bot:con_t", chatId: "1" }),
  channel("webhook", { url: "https://hooks.example.com/x", secret: "secret:webhook_secret:chn_w" }),
  channel("call", { accountSid: SID, authToken: "secret:twilio_auth_token:con_x", from: "+14155550199" }),
];

describe("Deliverer.send", () => {
  it("returns ok with the provider id and logs only non-secret fields", async () => {
    const { d, lines } = make([{ status: 201, body: { sid: "CA1" } }]);
    const r = await d.send(request(allChannels[4] as Channel));
    expect(r).toEqual({ ok: true, providerId: "CA1", at: NOW });
    expect(lines).toEqual([
      JSON.stringify({
        event: "deliver.ok",
        channelId: "chn_call",
        kind: "call",
        problemId: "prb_1",
        level: "wake",
        ms: 0,
      }),
    ]);
  });

  it.each(allChannels.map((c) => [c.kind, c] as const))(
    "never puts a resolved secret in results or logs when %s fails",
    async (_kind, ch) => {
      // The provider echoes the request URL and auth back in its error body, as some do.
      const echo = Object.values(SECRET_VALUES).join(" ");
      const { d, lines } = make([
        { status: 400, body: { ok: false, error: echo, description: echo, message: echo, code: 1 } },
      ]);
      const r = await d.send(request(ch));
      expect(r.ok).toBe(false);
      expectNoSecrets([JSON.stringify(r), ...lines]);
    },
  );

  it("scrubs secrets from errors that include them (Telegram puts the token in the URL)", async () => {
    const ch = allChannels[2] as Channel;
    const err = new TypeError(`fetch failed for https://api.telegram.org/bot${SECRET_VALUES["telegram_bot:con_t"]}/x`);
    const { d, lines } = make([err]);
    const r = await d.send(request(ch));
    expect(r).toEqual({ ok: false, error: "Could not reach api.telegram.org.", at: NOW });
    expectNoSecrets(lines);
  });

  it("fails loudly with plain words when a secret is missing", async () => {
    const { d, f } = make([{ status: 200 }]);
    const ch = channel("telegram", { botToken: "secret:telegram_bot:con_missing", chatId: "1" });
    const r = await d.send(request(ch));
    expect(r.ok).toBe(false);
    expect(f.calls).toHaveLength(0);
    expect(r.error).toBe("Pagerless hit an unexpected error sending this alert. This is our bug, not yours.");
  });

  it("refuses a malformed request with the field name", async () => {
    const { d, lines } = make([]);
    const r = await d.send({ ...request(allChannels[0] as Channel), deepLink: "not a url" });
    expect(r).toEqual({ ok: false, error: "The alert was malformed (deepLink). This is our bug, not yours.", at: NOW });
    expect(lines[0]).toContain("deliver.invalid");
  });

  it("says plainly when a channel kind has no adapter (web push)", async () => {
    const { d } = make([]);
    const r = await d.send(request(channel("web", {})));
    expect(r).toEqual({ ok: false, error: "Pagerless cannot send web alerts yet.", at: NOW });
  });

  it("does not echo unexpected error text", async () => {
    const { d, lines } = make([{ status: 200 }]);
    const ch = channel("slack", { botToken: "secret:slack_bot:con_s", channel: "C1" });
    // A Response whose body throws on read is handled; an adapter bug (non-DeliveryError) is masked.
    const broken = new Deliverer({
      env,
      secrets: { resolve: async () => Promise.reject(new RangeError("internal detail xyz")) },
      log: (e, f) => lines.push(JSON.stringify({ e, ...f })),
      now: () => NOW,
    });
    const r = await broken.send(request(ch));
    expect(r.error).not.toContain("xyz");
    expect(lines.join()).toContain("RangeError");
    expect(lines.join()).not.toContain("xyz");
    void d;
  });
});

describe("Deliverer.test", () => {
  it("sends a clearly labelled test message", async () => {
    const { d, f } = make([{ status: 200, body: { ID: "m1" } }]);
    const r = await d.test(channel("email", {}), maya);
    expect(r).toEqual({ ok: true, providerId: "m1", at: NOW });
    const body = JSON.parse(f.calls[0]?.body ?? "{}");
    expect(body.Subject).toBe("Test from Pagerless");
    expect(body.Text).toContain("This is only a test. Nothing is wrong.");
  });

  it("labels test webhooks as channel.test and test calls with a confirm prompt", async () => {
    const { d, f } = make([{ status: 200 }, { status: 201, body: { sid: "CA1" } }]);
    await d.test(allChannels[3] as Channel, maya);
    expect(JSON.parse(f.calls[0]?.body ?? "{}").type).toBe("channel.test");
    await d.test(allChannels[4] as Channel, maya);
    const twiml = new URLSearchParams(f.calls[1]?.body).get("Twiml");
    expect(twiml).toContain("Test from Pagerless");
    expect(twiml).toContain("Press 1 to confirm you heard this.");
  });

  it("rejects a malformed channel", async () => {
    const { d } = make([]);
    const r = await d.test({ id: "x" } as unknown as Channel, maya);
    expect(r.ok).toBe(false);
  });
});

describe("secrets", () => {
  it("parses references and maps them to env binding names", () => {
    expect(parseSecretRef("secret:twilio_auth_token:con_x")).toEqual({ name: "twilio_auth_token", scope: "con_x" });
    expect(envBindingName({ name: "twilio_auth_token", scope: "con_x" })).toBe("SECRET_TWILIO_AUTH_TOKEN_CON_X");
    expect(() => parseSecretRef("secret:bad name:x")).toThrow(/malformed/);
  });

  it("resolves plain env secrets and Secrets Store bindings", async () => {
    const r = new EnvSecretResolver({
      SECRET_A_CON_1: "plain",
      SECRET_B_CON_1: { get: async () => "from-store" },
    });
    expect(await r.resolve({ name: "a", scope: "con_1" })).toBe("plain");
    expect(await r.resolve({ name: "b", scope: "con_1" })).toBe("from-store");
    await expect(r.resolve({ name: "c", scope: "con_1" })).rejects.toThrow("Secret c for con_1 is not set.");
  });

  it("scrubs raw and URL-encoded forms, longest first", async () => {
    const s = new ScopedSecrets(new MapResolver({ "x:y": "a b/c", "x:z": "a b/c-long" }));
    await s.ref("secret:x:y", "f");
    await s.ref("secret:x:z", "g");
    expect(s.scrub("1 a b/c-long 2 a%20b%2Fc 3 a b/c")).toBe("1 [secret] 2 [secret] 3 [secret]");
  });
});
