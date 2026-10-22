import { JsonStore, type Res } from "@pagerless/dev-kit";
import { describe, expect, it } from "vitest";
import { buildApp } from "./app.js";
import { type Call, Calls, CallsState } from "./calls.js";
import { DEV_ACCOUNT_SID as SID, DEV_AUTH_TOKEN as TOKEN } from "./dev-account.js";
import { twilioSignature, validateTwilioSignature } from "./signature.js";
import { parseTwiml } from "./twiml.js";

describe("twilioSignature", () => {
  it("matches the vector from Twilio's own helper library tests (twilio-node webhooks spec)", () => {
    const params = new URLSearchParams({
      CallSid: "CA1234567890ABCDE",
      Caller: "+14158675309",
      Digits: "1234",
      From: "+14158675309",
      To: "+18005551212",
    });
    expect(twilioSignature("12345", "https://mycompany.com/myapp.php?foo=1&bar=2", params)).toBe(
      "RSOYDt4T1cUTdK1PDd93/VVr8B8=",
    );
  });

  it("is order-independent for params and rejects tampering", () => {
    const url = "https://x.test/hook";
    const a = new URLSearchParams([
      ["b", "2"],
      ["a", "1"],
    ]);
    const b = new URLSearchParams([
      ["a", "1"],
      ["b", "2"],
    ]);
    const sig = twilioSignature("tok", url, a);
    expect(twilioSignature("tok", url, b)).toBe(sig);
    expect(validateTwilioSignature("tok", sig, url, b)).toBe(true);
    expect(validateTwilioSignature("tok", sig, url, new URLSearchParams({ a: "1", b: "3" }))).toBe(false);
    expect(validateTwilioSignature("other", sig, url, b)).toBe(false);
  });
});

describe("parseTwiml", () => {
  it("extracts says, gather and decodes entities", () => {
    const doc = parseTwiml(
      `<?xml version="1.0"?><Response><Gather action="/v1/call/abc?x=1&amp;y=2" method="post" numDigits="1"><Say voice="alice">Payments stopped on Maya&apos;s Shop. Press 1.</Say></Gather><Say>Bye</Say></Response>`,
    );
    expect(doc.says).toEqual(["Payments stopped on Maya's Shop. Press 1.", "Bye"]);
    expect(doc.gather).toEqual({ action: "/v1/call/abc?x=1&y=2", method: "POST", numDigits: 1 });
    expect(doc.unsupported).toEqual([]);
  });

  it("flags verbs we do not play and rejects non-TwiML", () => {
    expect(parseTwiml("<Response><Dial>+1555</Dial></Response>").unsupported).toEqual(["Dial"]);
    expect(() => parseTwiml("<html>oops</html>")).toThrow(/Response/);
  });
});

type Hit = { method: string; url: string; params: URLSearchParams; signature: string };

/** Pagerless's side: validates every request exactly as a Twilio webhook receiver must. */
function customerApp(hits: Hit[]) {
  return (async (input: string, init: RequestInit) => {
    const method = init.method ?? "GET";
    const headers = init.headers as Record<string, string>;
    const params = new URLSearchParams(typeof init.body === "string" ? init.body : "");
    const signature = headers["X-Twilio-Signature"] ?? "";
    hits.push({ method, url: input, params, signature });
    const valid = validateTwilioSignature(TOKEN, signature, input, method === "GET" ? null : params);
    if (!valid) return new Response("bad signature", { status: 403 });
    const path = new URL(input).pathname;
    if (path === "/twiml") {
      return new Response(
        `<Response><Gather action="/press?alert=prb_1" numDigits="1"><Say>Payments stopped on Maya's Shop. Press 1 to take it.</Say></Gather></Response>`,
      );
    }
    if (path === "/press") return new Response("<Response><Say>Thanks, it's yours.</Say><Hangup/></Response>");
    if (path === "/status") return new Response("");
    return new Response("nope", { status: 404 });
  }) as unknown as typeof fetch;
}

function setup() {
  const hits: Hit[] = [];
  const jobs: Promise<unknown>[] = [];
  let n = 0;
  const accounts = new Map([[SID, TOKEN]]);
  const calls = new Calls({
    store: new JsonStore(
      null,
      () => ({ calls: [], messages: [] }),
      (r) => CallsState.parse(r),
    ),
    accounts,
    fetch: customerApp(hits),
    now: () => 1_700_000_000_000 + n,
    callSid: () => `CA${String(++n).padStart(32, "0")}`,
    log: () => {},
  });
  const app = buildApp({ calls, accounts, schedule: (j) => jobs.push(j()), log: () => {} });
  const call = (
    method: string,
    path: string,
    opts: { form?: Record<string, string>; json?: unknown; auth?: string } = {},
  ) => {
    const url = new URL(path, "http://localhost:3300");
    const headers: Record<string, string> = {};
    if (opts.auth !== "")
      headers.authorization = `Basic ${Buffer.from(opts.auth ?? `${SID}:${TOKEN}`).toString("base64")}`;
    const rawBody = opts.form ? new URLSearchParams(opts.form).toString() : opts.json ? JSON.stringify(opts.json) : "";
    return app.handle({ method, path: url.pathname, query: url.searchParams, headers, rawBody, url: url.toString() });
  };
  return { app, call, hits, jobs, calls };
}

const createForm = {
  To: "+15551234567",
  From: "+15005550006",
  Url: "http://pagerless.test/twiml",
  StatusCallback: "http://pagerless.test/status",
};

describe("Calls.json", () => {
  it("authenticates like Twilio: 401 code 20003 for no, wrong or mismatched credentials", async () => {
    const t = setup();
    for (const auth of ["", `${SID}:wrong`, `ACother:${TOKEN}`]) {
      const r = await t.call("POST", `/2010-04-01/Accounts/${SID}/Calls.json`, { form: createForm, auth });
      expect(r).toMatchObject({ status: 401, body: { code: 20003 } });
    }
    const otherPath = await t.call("POST", "/2010-04-01/Accounts/ACother/Calls.json", { form: createForm });
    expect(otherPath.status).toBe(401);
  });

  it("validates To, From and Url with Twilio error codes", async () => {
    const t = setup();
    const post = (form: Record<string, string>) => t.call("POST", `/2010-04-01/Accounts/${SID}/Calls.json`, { form });
    expect((await post({ ...createForm, To: "" })).body).toMatchObject({ code: 21201 });
    expect((await post({ ...createForm, To: "5551234" })).body).toMatchObject({ code: 21211 });
    expect((await post({ ...createForm, From: "" })).body).toMatchObject({ code: 21603 });
    const { Url: _u, ...noUrl } = createForm;
    expect((await post(noUrl)).body).toMatchObject({ code: 21205 });
  });

  it("plays the whole alert call: signed TwiML fetch, Press 1 to the gather action, signed status callback", async () => {
    const t = setup();
    const r = await t.call("POST", `/2010-04-01/Accounts/${SID}/Calls.json`, { form: createForm });
    expect(r.status).toBe(201);
    const sid = (r.body as { sid: string }).sid;
    expect(r.body).toMatchObject({ status: "queued", account_sid: SID, to: createForm.To, direction: "outbound-api" });
    await Promise.all(t.jobs);

    const listed = (await t.call("GET", "/_e2e/calls")).body as { calls: Call[] };
    expect(listed.calls[0]).toMatchObject({
      sid,
      status: "in-progress",
      said: ["Payments stopped on Maya's Shop. Press 1 to take it."],
      gather: { action: "http://pagerless.test/press?alert=prb_1", method: "POST", numDigits: 1 },
    });
    expect(t.hits[0]?.params.get("CallSid")).toBe(sid);

    const pressed = await t.call("POST", `/_e2e/calls/${sid}/press`, { json: { digit: "1" } });
    expect(pressed.status).toBe(200);
    expect((pressed.body as { call: Call }).call).toMatchObject({ status: "completed", digits: ["1"], error: null });

    expect(t.hits.map((h) => `${h.method} ${new URL(h.url).pathname}`)).toEqual([
      "POST /twiml",
      "POST /press",
      "POST /status",
    ]);
    const press = t.hits[1] as Hit;
    expect(press.url).toBe("http://pagerless.test/press?alert=prb_1");
    expect(press.params.get("Digits")).toBe("1");
    expect(validateTwilioSignature(TOKEN, press.signature, press.url, press.params)).toBe(true);
    expect(t.hits[2]?.params.get("CallStatus")).toBe("completed");

    // Pressing again is refused: the call is no longer waiting for keys.
    expect((await t.call("POST", `/_e2e/calls/${sid}/press`, { json: { digit: "1" } })).status).toBe(409);
  });

  it("signs GET TwiML fetches over the full URL with the params in the query", async () => {
    const t = setup();
    await t.call("POST", `/2010-04-01/Accounts/${SID}/Calls.json`, { form: { ...createForm, Method: "GET" } });
    await Promise.all(t.jobs);
    const h = t.hits[0] as Hit;
    expect(h.method).toBe("GET");
    expect(new URL(h.url).searchParams.get("CallStatus")).toBe("in-progress");
    expect(validateTwilioSignature(TOKEN, h.signature, h.url, null)).toBe(true);
  });

  it("marks the call failed (loudly) when the TwiML URL errors", async () => {
    const t = setup();
    await t.call("POST", `/2010-04-01/Accounts/${SID}/Calls.json`, {
      form: { ...createForm, Url: "http://pagerless.test/missing" },
    });
    await Promise.all(t.jobs);
    const c = ((await t.call("GET", "/_e2e/calls")).body as { calls: Call[] }).calls[0];
    expect(c).toMatchObject({ status: "failed" });
    expect(c?.error).toMatch(/HTTP 404/);
  });

  it("serves the phone page with a Press 1 form that redirects back", async () => {
    const t = setup();
    const r = await t.call("POST", `/2010-04-01/Accounts/${SID}/Calls.json`, { form: createForm });
    await Promise.all(t.jobs);
    const sid = (r.body as { sid: string }).sid;
    const page = (await t.call("GET", "/")) as Res & { body: string };
    expect(page.body).toContain(`action="/calls/${sid}/press"`);
    expect(page.body).toContain("Press 1");
    expect(page.body).toContain("Maya&#39;s Shop");
    const pressed = await t.call("POST", `/calls/${sid}/press`, { form: { digit: "1" } });
    expect(pressed).toMatchObject({ status: 303, headers: { location: "/" } });
  });

  it("lists and fetches calls through the authenticated REST API", async () => {
    const t = setup();
    const r = await t.call("POST", `/2010-04-01/Accounts/${SID}/Calls.json`, { form: createForm });
    const sid = (r.body as { sid: string }).sid;
    const list = await t.call("GET", `/2010-04-01/Accounts/${SID}/Calls.json`);
    expect((list.body as { calls: unknown[] }).calls).toHaveLength(1);
    expect((await t.call("GET", `/2010-04-01/Accounts/${SID}/Calls/${sid}.json`)).status).toBe(200);
    expect((await t.call("GET", `/2010-04-01/Accounts/${SID}/Calls/CAnope.json`)).status).toBe(404);
  });
});

describe("watchdog-style use", () => {
  it("plays inline Twiml with an absolute gather action and signs the Press 1 post", async () => {
    const t = setup();
    const twiml = `<Response><Gather numDigits="1" action="http://pagerless.test/press" method="POST"><Say>Pagerless is down.</Say></Gather></Response>`;
    const { Url: _u, ...rest } = createForm;
    const r = await t.call("POST", `/2010-04-01/Accounts/${SID}/Calls.json`, { form: { ...rest, Twiml: twiml } });
    expect(r.status).toBe(201);
    await Promise.all(t.jobs);
    expect(t.hits).toHaveLength(0);
    const sid = (r.body as { sid: string }).sid;
    const pressed = await t.call("POST", `/_e2e/calls/${sid}/press`, { json: { digit: "1" } });
    expect((pressed.body as { call: Call }).call.status).toBe("completed");
    const press = t.hits[0] as Hit;
    expect(press.url).toBe("http://pagerless.test/press");
    expect(validateTwilioSignature(TOKEN, press.signature, press.url, press.params)).toBe(true);
  });

  it("records SMS sent through Messages.json", async () => {
    const t = setup();
    const r = await t.call("POST", `/2010-04-01/Accounts/${SID}/Messages.json`, {
      form: { To: "+15555550100", From: "+15005550006", Body: "Pagerless is down" },
    });
    expect(r).toMatchObject({ status: 201, body: { status: "queued", body: "Pagerless is down" } });
    expect((r.body as { sid: string }).sid).toMatch(/^SM[0-9a-f]{32}$/);
    const bad = await t.call("POST", `/2010-04-01/Accounts/${SID}/Messages.json`, {
      form: { To: "+15555550100", From: "+15005550006" },
    });
    expect(bad.body).toMatchObject({ code: 21602 });
    const list = (await t.call("GET", "/_e2e/messages")).body as { messages: unknown[] };
    expect(list.messages).toHaveLength(1);
  });
});
