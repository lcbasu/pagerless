import { describe, expect, it } from "vitest";
import { CANARY_ID, canaryEvent, findCanaryId, newCanaryId, sendCanary } from "./canary.js";
import { ConfigError, loadConfig } from "./config.js";
import { callTwiml, outageMessage, recoveryMessage } from "./pager.js";
import { twilioSignature, verifyTwilio } from "./signature.js";
import { T0 } from "./test-helpers.js";

describe("twilio signature", () => {
  it("does not depend on parameter order and binds the url", async () => {
    const a = new URLSearchParams([
      ["Digits", "1"],
      ["CallSid", "CA1"],
    ]);
    const b = new URLSearchParams([
      ["CallSid", "CA1"],
      ["Digits", "1"],
    ]);
    const sig = await twilioSignature("tok", "https://w.test/twilio/gather", a);
    expect(await verifyTwilio("tok", sig, "https://w.test/twilio/gather", b)).toBe(true);
    expect(await verifyTwilio("tok", sig, "https://evil.test/twilio/gather", b)).toBe(false);
    expect(await verifyTwilio("tok", null, "https://w.test/twilio/gather", b)).toBe(false);
  });
});

describe("canary ids", () => {
  it("are well-formed, time-sortable and found inside arbitrary webhook bodies", () => {
    const rnd = (n: number) => new Uint8Array(n).fill(7);
    const a = newCanaryId(T0, rnd);
    const b = newCanaryId(T0 + 1, rnd);
    expect(a).toMatch(new RegExp(`^${CANARY_ID.source}$`));
    expect(a < b).toBe(true);
    expect(findCanaryId(JSON.stringify({ problem: { title: `Canary ${a}` } }))).toBe(a);
    expect(findCanaryId("no id here")).toBeNull();
    expect(canaryEvent(a, T0).tags).toEqual({ canary_id: a });
  });
});

describe("messages", () => {
  it("speak plain words and escape TwiML", () => {
    const m = outageMessage(T0, 60_000, 1, "https://w.test/status");
    expect(m.spoken).toBe(
      "Pagerless alerts are not getting through. A test alert sent at 03:08 UTC was not delivered within 60 seconds. Customers may not be woken up. Please check Pagerless now.",
    );
    expect(outageMessage(T0, 60_000, 3, "x").sms).toContain("Reminder 3.");
    expect(callTwiml("a < b & c", "https://w.test/g?x=1&y=2")).toContain("a &lt; b &amp; c");
    expect(callTwiml("x", "https://w.test/g?x=1&y=2")).toContain('action="https://w.test/g?x=1&amp;y=2"');
    expect(recoveryMessage(T0, T0 + 7 * 60_000).sms).toBe(
      "Pagerless alerts are getting through again since 03:15 UTC. They were not for about 7 minutes.",
    );
  });
});

describe("config", () => {
  const base = {
    INGEST_URL: "https://ingest.test/v1/events",
    CANARY_INGEST_KEY: "k",
    CANARY_ACK_SECRET: "0123456789abcdef",
    ONCALL_PHONE: "+15555550100",
    PUBLIC_URL: "https://w.test/",
    TWILIO_ACCOUNT_SID: "AC1",
    TWILIO_AUTH_TOKEN: "super-secret-token",
    TWILIO_FROM: "+15005550006",
  };

  it("applies defaults and leaves email off when Resend is not configured", () => {
    const c = loadConfig(base);
    expect(c.ackTimeoutMs).toBe(60_000);
    expect(c.repageBaseMs).toBe(300_000);
    expect(c.twilio.baseUrl).toBe("https://api.twilio.com");
    expect(c.publicUrl).toBe("https://w.test");
    expect(c.resend).toBeNull();
    expect(c.locationHint).toBe("weur");
    const { INGEST_URL: _, ...noUrl } = base;
    expect(loadConfig(noUrl).ingestUrl).toBe("https://events.pagerless.dev/v1/events");
  });

  it("names bad fields without echoing their values", () => {
    try {
      loadConfig({ ...base, ONCALL_PHONE: "555-SECRET", REPAGE_BASE_S: "7200", REPAGE_MAX_S: "60" });
      expect.unreachable();
    } catch (e) {
      expect(e).toBeInstanceOf(ConfigError);
      const msg = (e as ConfigError).message;
      expect(msg).toContain("ONCALL_PHONE");
      expect(msg).toContain("REPAGE_MAX_S must be >= REPAGE_BASE_S");
      expect(msg).not.toContain("555-SECRET");
      expect(msg).not.toContain("super-secret-token");
    }
  });
});

describe("sendCanary", () => {
  it("gives up on an ingest that accepts the connection and never answers (core hung, not refused)", async () => {
    // Before: no timeout, so a hung core held the watchdog's Durable Object and the missed-ack check
    // (and the page) waited until core came back. Found by make drill (core frozen with SIGSTOP).
    const cfg = loadConfig({
      INGEST_URL: "https://ingest.test/v1/events",
      CANARY_INGEST_KEY: "k",
      CANARY_ACK_SECRET: "0123456789abcdef",
      ONCALL_PHONE: "+15555550100",
      PUBLIC_URL: "https://w.test/",
      TWILIO_ACCOUNT_SID: "AC1",
      TWILIO_AUTH_TOKEN: "super-secret-token",
      TWILIO_FROM: "+15005550006",
    });
    const hung = ((_url: unknown, init?: RequestInit) =>
      new Promise<Response>((_, reject) => {
        init?.signal?.addEventListener("abort", () => reject(init.signal?.reason));
      })) as typeof fetch;
    const started = Date.now();
    const r = await sendCanary(hung, cfg, "cnr_test", T0, 50);
    expect(r.ok).toBe(false);
    expect(Date.now() - started).toBeLessThan(2000);
  });
});
