import { AccountError, type Channel, DELIVERABLE_CHANNEL_KINDS } from "@pagerless/schema";
import { describe, expect, it } from "vitest";
import { adapters, Deliverer } from "./deliver.js";
import type { DeliverEnv } from "./env.js";
import { customerSecretsFor } from "./resolver.js";
import { envBindingName, PlatformSecretResolver, parseSecretRef, ScopedSecrets } from "./secrets.js";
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

  it("#7: DELIVERABLE_CHANNEL_KINDS (what Escalate sends to) is exactly the kinds with an adapter", () => {
    expect(Object.keys(adapters).sort()).toEqual([...DELIVERABLE_CHANNEL_KINDS].sort());
  });

  it("#21: an Approve / Take over alert never tells the person to tap a button it doesn't have", async () => {
    const { d, f } = make([{ status: 200, body: "ok" }]);
    const r = await d.send(
      request(allChannels[0] as Channel, {
        body: `People can't pay right now. Tap "I'm on it" to stop the alerts. We'll call you in 5 min if no one does.`,
        buttons: ["approve", "take_over"],
      }),
    );
    expect(r.ok).toBe(true);
    const sent = f.calls[0]?.body ?? "";
    expect(sent).toContain("People can't pay right now.");
    expect(sent).not.toContain("I'm on it");
    expect(sent).toContain("call you in 5 min");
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
    const r = await d.testChannel({ channel: channel("email", {}), person: maya });
    expect(r).toEqual({ ok: true, providerId: "m1", at: NOW });
    const body = JSON.parse(f.calls[0]?.body ?? "{}");
    expect(body.Subject).toBe("Test from Pagerless");
    expect(body.Text).toContain("This is only a test. Nothing is wrong.");
  });

  it("labels test webhooks as channel.test and test calls with a confirm prompt", async () => {
    const { d, f } = make([{ status: 200 }, { status: 201, body: { sid: "CA1" } }]);
    await d.testChannel({ channel: allChannels[3] as Channel, person: maya });
    expect(JSON.parse(f.calls[0]?.body ?? "{}").type).toBe("channel.test");
    await d.testChannel({ channel: allChannels[4] as Channel, person: maya });
    const twiml = new URLSearchParams(f.calls[1]?.body).get("Twiml");
    expect(twiml).toContain("Test from Pagerless");
    expect(twiml).toContain("Press 1 to confirm you heard this.");
  });

  it("rejects a malformed channel", async () => {
    const { d } = make([]);
    const r = await d.testChannel({ channel: { id: "x" } as unknown as Channel, person: maya });
    expect(r.ok).toBe(false);
  });
});

describe("secrets", () => {
  it("parses references and maps platform ones to env binding names", () => {
    expect(parseSecretRef("secret:twilio_auth_token:con_x")).toEqual({ name: "twilio_auth_token", scope: "con_x" });
    expect(envBindingName({ name: "apns_private_key", scope: "platform" })).toBe("SECRET_APNS_PRIVATE_KEY_PLATFORM");
    expect(() => parseSecretRef("secret:bad name:x")).toThrow(/malformed/);
  });

  it("resolves platform secrets from plain env secrets and Secrets Store bindings", async () => {
    const r = new PlatformSecretResolver({
      SECRET_A_PLATFORM: "plain",
      SECRET_B_PLATFORM: { get: async () => "from-store" },
    });
    expect(await r.resolve({ name: "a", scope: "platform" })).toBe("plain");
    expect(await r.resolve({ name: "b", scope: "platform" })).toBe("from-store");
    await expect(r.resolve({ name: "c", scope: "platform" })).rejects.toThrow(/missing its c system secret/);
  });

  it("refuses non-platform scopes without reading env", async () => {
    const reads: string[] = [];
    const env = new Proxy({} as Record<string, unknown>, {
      get: (_t, k) => {
        reads.push(String(k));
        return "leak";
      },
    });
    await expect(new PlatformSecretResolver(env).resolve({ name: "x", scope: "con_1" })).rejects.toThrow(/system/);
    expect(reads).toEqual([]);
  });

  it("scrubs raw and URL-encoded forms, longest first", async () => {
    const s = new ScopedSecrets(
      new MapResolver({ "x:y": "a b/c", "x:z": "a b/c-long" }),
      new PlatformSecretResolver({}),
    );
    await s.ref("secret:x:y", "f");
    await s.ref("secret:x:z", "g");
    expect(s.scrub("1 a b/c-long 2 a%20b%2Fc 3 a b/c")).toBe("1 [secret] 2 [secret] 3 [secret]");
  });
});

describe("customer channel config can never reach platform or env secrets (regression)", () => {
  const PLATFORM_KEY = "re_PLATFORM_RESEND_KEY";

  /** Env that records every read, holding a platform key and a customer-looking value. */
  function spyEnv() {
    const reads: string[] = [];
    const values: Record<string, string> = {
      SECRET_RESEND_API_KEY_PLATFORM: PLATFORM_KEY,
      SECRET_TELEGRAM_BOT_CON_T: "env-telegram-token",
      EMAIL_MODE: "mailpit",
      API_BASE_URL: "http://localhost:8787",
    };
    const env = new Proxy(values, {
      get: (t, k) => {
        if (typeof k === "string" && k.startsWith("SECRET_")) reads.push(k);
        return t[k as string];
      },
    });
    return { env: env as DeliverEnv, reads };
  }

  function deliverer(env: DeliverEnv, account: { calls: string[] }) {
    const f = fakeFetch([{ status: 200, body: { ok: true, result: { message_id: 1 } } }]);
    const logger = recordingLogger();
    const d = new Deliverer({
      env,
      secrets: (accountId) =>
        customerSecretsFor(
          {
            ACCOUNT: {
              idFromName: (n: string) => n,
              get: () => ({
                resolveSecret: async (ref: string) => {
                  account.calls.push(ref);
                  throw new AccountError("not_found", "no such secret");
                },
              }),
            },
          },
          accountId,
        ),
      fetch: f.fn,
      now: () => NOW,
      log: logger.log,
    });
    return { d, f, lines: logger.lines };
  }

  it.each([
    "secret:resend_api_key:platform",
    "secret:apns_private_key:platform",
    "secret:fcm_service_account:platform",
  ])("refuses %s in channel config and never reads env", async (ref) => {
    const { env, reads } = spyEnv();
    const account = { calls: [] as string[] };
    const { d, f, lines } = deliverer(env, account);
    const r = await d.send(request(channel("telegram", { botToken: ref, chatId: "1" })));
    expect(r.ok).toBe(false);
    expect(r.error).toBe('Channel setting "botToken" points at a Pagerless system secret. Save your own instead.');
    expect(reads).toEqual([]);
    expect(account.calls).toEqual([]);
    expect(f.calls).toHaveLength(0);
    expect(JSON.stringify(r) + lines.join()).not.toContain(PLATFORM_KEY);
  });

  it("resolves other refs only through the account, even when env has a matching name", async () => {
    const { env, reads } = spyEnv();
    const account = { calls: [] as string[] };
    const { d, f } = deliverer(env, account);
    const r = await d.send(request(channel("telegram", { botToken: "secret:telegram_bot:con_t", chatId: "1" })));
    expect(r.ok).toBe(false);
    expect(r.error).toBe("Secret telegram_bot for con_t is not saved. Save it again in settings.");
    expect(account.calls).toEqual(["secret:telegram_bot:con_t"]);
    expect(reads).toEqual([]);
    expect(f.calls).toHaveLength(0);
  });

  it("a channel test without an account resolves nothing from env", async () => {
    const { env, reads } = spyEnv();
    const account = { calls: [] as string[] };
    const { d } = deliverer(env, account);
    const r = await d.testChannel({
      channel: channel("telegram", { botToken: "secret:telegram_bot:con_t", chatId: "1" }),
      person: maya,
    });
    expect(r.error).toBe("This channel's saved secrets can only be read for its account.");
    expect(reads).toEqual([]);
    expect(account.calls).toEqual([]);
  });
});
