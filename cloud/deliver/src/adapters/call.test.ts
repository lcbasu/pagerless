import { describe, expect, it } from "vitest";
import { channel, ctxFor, fakeFetch, maya, request } from "../testkit.js";
import { buildTwiml, callAdapter, speakable, twilioError } from "./call.js";

const SID = `AC${"0".repeat(32)}`;
const call = (extra: Record<string, string> = {}) =>
  channel("call", { accountSid: SID, authToken: "secret:twilio_auth_token:con_x", from: "+14155550199", ...extra });
const env = { TWILIO_BASE_URL: "http://localhost:3300", API_BASE_URL: "http://localhost:8787" };

describe("TwiML", () => {
  it("#8: says the message once, then only the call to action again after a pause", () => {
    const twiml = buildTwiml(
      request(call(), { title: "Payments are failing", body: "4 in 10 people who try to pay see an error." }),
      "https://a/b",
    );
    expect(twiml).toBe(
      '<Response><Gather input="dtmf" numDigits="1" timeout="8" method="POST" action="https://a/b">' +
        "<Say>Pagerless. Payments are failing. 4 in 10 people who try to pay see an error. Press 1 if you&apos;re on it.</Say>" +
        '<Pause length="2"/><Say>Press 1 if you&apos;re on it.</Say>' +
        "</Gather><Say>We did not hear a key. Goodbye.</Say></Response>",
    );
  });

  it("#8: a body that already carries the intro, title or call to action is not doubled", () => {
    const twiml = buildTwiml(
      request(call(), {
        title: "Payments are failing",
        body: "This is Pagerless. Payments are failing. 4 in 10 people who try to pay see an error. Press 1 if you're on it.",
      }),
      "https://a/b",
    );
    const count = (s: string) => twiml.split(s).length - 1;
    expect(count("Pagerless.")).toBe(1);
    expect(count("This is")).toBe(0);
    expect(count("Payments are failing")).toBe(1);
    expect(count("4 in 10 people")).toBe(1);
    expect(count("Press 1")).toBe(2);
  });

  // Demo (22 Oct): the call never said a yes was waiting, and read the whole diagnosis. Glance rule:
  // the first <Say> is at most 30 words, and names what broke, where, since when and what to do.
  it("Maya's call: what broke, where, since when, that a yes is waiting; at most 30 words", () => {
    const twiml = buildTwiml(
      request(call(), {
        title: "Payments are failing on Maya's Shop since the 10:17 update",
        body: "Your helper can undo it. Open the app to approve.",
      }),
      "https://a/b",
    );
    const said = /<Say>([^<]*)<\/Say>/.exec(twiml)?.[1]?.replace(/&apos;/g, "'") ?? "";
    expect(said).toBe(
      "Pagerless. Payments are failing on Maya's Shop since the 10:17 update. Your helper can undo it. Open the app to approve. Press 1 if you're on it.",
    );
    expect(said.split(/\s+/).length).toBeLessThanOrEqual(30);
  });

  it("a title-only call (no body) reads cleanly", () => {
    const twiml = buildTwiml(
      request(call(), { title: "Payments are failing on Maya's Shop", body: "" }),
      "https://a/b",
    );
    expect(twiml).toContain(
      "<Say>Pagerless. Payments are failing on Maya&apos;s Shop. Press 1 if you&apos;re on it.</Say>",
    );
  });

  it("says the problem once inside a 1-digit gather pointing at the api", () => {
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
