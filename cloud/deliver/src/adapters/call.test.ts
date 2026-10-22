import { describe, expect, it } from "vitest";
import { channel, ctxFor, fakeFetch, maya, request } from "../testkit.js";
import { buildTwiml, callAdapter, speakable, twilioError } from "./call.js";

const SID = `AC${"0".repeat(32)}`;
const call = (extra: Record<string, string> = {}) =>
  channel("call", { accountSid: SID, authToken: "secret:twilio_auth_token:con_x", from: "+14155550199", ...extra });
const env = { TWILIO_BASE_URL: "http://localhost:3300", API_BASE_URL: "http://localhost:8787" };

describe("TwiML", () => {
  it("says the problem twice inside a 1-digit gather pointing at the api", () => {
    const twiml = buildTwiml(request(call()), "http://localhost:8787/v1/hooks/twilio/gather?a=acc_1&p=prb_1");
    expect(twiml).toMatchSnapshot();
    expect(twiml).toContain('numDigits="1"');
    expect(twiml).toContain('action="http://localhost:8787/v1/hooks/twilio/gather?a=acc_1&amp;p=prb_1"');
  });

  it("escapes XML and drops links from spoken text", () => {
    const twiml = buildTwiml(request(call(), { title: "A <b> & B", body: "see https://x.y/z now" }), "https://a/b");
    expect(twiml).toContain("A &lt;b&gt; &amp; B");
    expect(twiml).not.toContain("https://x.y");
    expect(speakable("  a\n\n*b*  ")).toBe("a b");
  });

  it("stays under Twilio's 4000 character TwiML limit", () => {
    const twiml = buildTwiml(
      request(call(), { body: "word ".repeat(5000) }),
      "https://api.pagerless.dev/v1/hooks/twilio/gather",
    );
    expect(twiml.length).toBeLessThan(4000);
  });
});

describe("Twilio call", () => {
  it("creates a call on the customer's account (overridable base URL)", async () => {
    const f = fakeFetch([{ status: 201, body: { sid: "CA123" } }]);
    expect(await callAdapter.send(request(call()), ctxFor(env, f.fn))).toEqual({ providerId: "CA123" });
    const c = f.calls[0];
    expect(c?.url).toBe(`http://localhost:3300/2010-04-01/Accounts/${SID}/Calls.json`);
    expect(c?.headers.authorization).toBe(`Basic ${btoa(`${SID}:tw-auth-token-SUPERSECRET-123`)}`);
    const form = new URLSearchParams(c?.body);
    expect(form.get("To")).toBe(maya.phoneE164);
    expect(form.get("From")).toBe("+14155550199");
    expect(form.get("StatusCallback")).toBe(
      "http://localhost:8787/v1/hooks/twilio/status?a=acc_1&p=prb_1&c=chn_call&x=act_1",
    );
    expect(form.get("Twiml")).toContain("/v1/hooks/twilio/gather?a=acc_1&amp;p=prb_1&amp;c=chn_call&amp;x=act_1");
    expect({ ...c, headers: { ...c?.headers, authorization: "[redacted]" } }).toMatchSnapshot();
  });

  it("explains a missing phone number instead of calling", async () => {
    const f = fakeFetch();
    await expect(
      callAdapter.send(request(call(), { person: { ...maya, phoneE164: null } }), ctxFor(env, f.fn)),
    ).rejects.toThrow("Maya has no phone number to call. Add one in settings.");
    expect(f.calls).toHaveLength(0);
  });

  it("validates the SID and From number", async () => {
    await expect(callAdapter.send(request(call({ accountSid: "nope" })), ctxFor(env, fakeFetch().fn))).rejects.toThrow(
      /starts with AC/,
    );
    await expect(callAdapter.send(request(call({ from: "555" })), ctxFor(env, fakeFetch().fn))).rejects.toThrow(/From/);
  });

  it.each([
    [401, 20003, /SID or auth token/, false],
    [400, 21211, /not valid/, false],
    [400, 21219, /trial/, false],
    [400, 21215, /Geo Permissions/, false],
    [429, 20429, /limiting/, true],
    [503, null, /trouble/, true],
    [400, 99999, /Twilio refused the call \(400, error 99999\)/, false],
  ] as const)("maps %i/%s", (status, code, text, retryable) => {
    const e = twilioError(status, code);
    expect(e.message).toMatch(text);
    expect(e.retryable).toBe(retryable);
  });
});
