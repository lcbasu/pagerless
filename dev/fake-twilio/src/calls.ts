import type { JsonStore, Logger } from "@pagerless/dev-kit";
import { z } from "zod";
import { SIGNATURE_HEADER, twilioSignature } from "./signature.js";
import { type Gather, parseTwiml } from "./twiml.js";

export const CallStatus = z.enum(["queued", "ringing", "in-progress", "completed", "failed", "busy", "no-answer"]);
export type CallStatus = z.infer<typeof CallStatus>;

export const Call = z.object({
  sid: z.string(),
  accountSid: z.string(),
  to: z.string(),
  from: z.string(),
  /** The TwiML URL (absent when TwiML was passed inline). */
  url: z.string().nullable(),
  method: z.enum(["GET", "POST"]),
  statusCallback: z.string().nullable(),
  status: CallStatus,
  createdAt: z.number().int(),
  updatedAt: z.number().int(),
  /** Every <Say> the callee "heard", in order. */
  said: z.array(z.string()),
  /** The open <Gather>, with its action resolved to an absolute URL. */
  gather: z
    .object({ action: z.string(), method: z.enum(["GET", "POST"]), numDigits: z.number().nullable() })
    .nullable(),
  digits: z.array(z.string()),
  error: z.string().nullable(),
});
export type Call = z.infer<typeof Call>;

export const Message = z.object({
  sid: z.string(),
  accountSid: z.string(),
  to: z.string(),
  from: z.string(),
  body: z.string(),
  createdAt: z.number().int(),
});
export type Message = z.infer<typeof Message>;

export const CallsState = z.object({ calls: z.array(Call), messages: z.array(Message).default([]) });
export type CallsState = z.infer<typeof CallsState>;

export const API_VERSION = "2010-04-01";
const MAX_CALLS = 200;

export type CallsDeps = {
  store: JsonStore<CallsState>;
  /** AccountSid → auth token. */
  accounts: Map<string, string>;
  fetch: typeof fetch;
  now: () => number;
  callSid: () => string;
  log: Logger;
};

export type CreateInput = {
  accountSid: string;
  to: string;
  from: string;
  url: string | null;
  twiml: string | null;
  method: "GET" | "POST";
  statusCallback: string | null;
};

export class UnknownCall extends Error {}
export class NoGather extends Error {}

/** Holds calls and plays their TwiML the way Twilio's call engine would, minus the phone network. */
export class Calls {
  constructor(private readonly d: CallsDeps) {}

  list(accountSid?: string): Call[] {
    const all = this.d.store.get().calls;
    return accountSid ? all.filter((c) => c.accountSid === accountSid) : all;
  }

  get(sid: string): Call | undefined {
    return this.d.store.get().calls.find((c) => c.sid === sid);
  }

  reset(): void {
    this.d.store.reset();
  }

  /** SMS is recorded only (the watchdog texts on-call alongside its call). */
  sendMessage(input: Omit<Message, "sid" | "createdAt">, sid: string): Message {
    const msg: Message = { ...input, sid, createdAt: this.d.now() };
    this.d.store.update((s) => {
      s.messages.unshift(msg);
      s.messages.splice(MAX_CALLS);
    });
    this.d.log("sms recorded", { sid, to: msg.to });
    return { ...msg };
  }

  messages(accountSid?: string): Message[] {
    const all = this.d.store.get().messages;
    return accountSid ? all.filter((m) => m.accountSid === accountSid) : all;
  }

  /** Records the call (status queued) and returns at once; answering runs in `answer`. */
  create(input: CreateInput): Call {
    const now = this.d.now();
    const call: Call = {
      sid: this.d.callSid(),
      accountSid: input.accountSid,
      to: input.to,
      from: input.from,
      url: input.url,
      method: input.method,
      statusCallback: input.statusCallback,
      status: "queued",
      createdAt: now,
      updatedAt: now,
      said: [],
      gather: null,
      digits: [],
      error: null,
    };
    this.d.store.update((s) => {
      s.calls.unshift(call);
      s.calls.splice(MAX_CALLS);
    });
    this.d.log("call created", { sid: call.sid, to: call.to, from: call.from });
    return structuredClone(call);
  }

  /** "Picks up": fetches the TwiML (or uses the inline TwiML) and plays it. */
  async answer(sid: string, inlineTwiml: string | null): Promise<Call> {
    const call = this.mustGet(sid);
    this.patch(sid, { status: "ringing" });
    if (inlineTwiml !== null) {
      this.patch(sid, { status: "in-progress" });
      return this.play(sid, inlineTwiml, call.url ?? "http://fake-twilio.invalid/");
    }
    // Validated at create time: a call has either a url or inline TwiML.
    const url = call.url as string;
    const res = await this.request(call, url, call.method, this.baseParams(call, "in-progress"));
    if (!res) return this.mustGet(sid);
    this.patch(sid, { status: "in-progress" });
    return this.play(sid, res, url);
  }

  /** The callee presses keys: posts Digits to the open <Gather> action, signed like Twilio. */
  async press(sid: string, digits: string): Promise<Call> {
    const call = this.mustGet(sid);
    if (!call.gather || call.status !== "in-progress") throw new NoGather(`Call ${sid} is not waiting for keys`);
    const g = call.gather;
    this.patch(sid, { gather: null, digits: [...call.digits, digits] });
    const params = this.baseParams(call, "in-progress");
    params.set("Digits", digits);
    params.set("FinishedOnKey", "");
    params.set("msg", "Gather End");
    const res = await this.request(call, g.action, g.method, params);
    if (!res) return this.mustGet(sid);
    return this.play(sid, res, g.action);
  }

  private async play(sid: string, xml: string, docUrl: string): Promise<Call> {
    let doc: ReturnType<typeof parseTwiml>;
    try {
      doc = parseTwiml(xml);
    } catch (e) {
      return this.fail(sid, `Bad TwiML: ${(e as Error).message}`);
    }
    if (doc.unsupported.length) this.d.log("WARN unsupported TwiML verbs ignored", { sid, verbs: doc.unsupported });
    const call = this.mustGet(sid);
    const gather = doc.gather && !doc.hangup ? resolveGather(doc.gather, docUrl) : null;
    this.patch(sid, { said: [...call.said, ...doc.says], gather });
    if (!gather) await this.complete(sid);
    return this.mustGet(sid);
  }

  private async complete(sid: string): Promise<void> {
    const call = this.patch(sid, { status: "completed", gather: null });
    this.d.log("call completed", { sid, digits: call.digits });
    if (call.statusCallback) {
      await this.request(call, call.statusCallback, "POST", this.baseParams(call, "completed"), false);
    }
  }

  private fail(sid: string, error: string): Call {
    this.d.log("ERROR call failed", { sid, error });
    return this.patch(sid, { status: "failed", gather: null, error });
  }

  /** Signed request to the customer's app. Returns the body, or null after marking the call failed. */
  private async request(
    call: Call,
    url: string,
    method: "GET" | "POST",
    params: URLSearchParams,
    failCall = true,
  ): Promise<string | null> {
    const token = this.d.accounts.get(call.accountSid);
    if (!token) return this.failed(call, failCall, `No auth token for ${call.accountSid}`);
    let target = url;
    let body: string | undefined;
    let signed: string;
    if (method === "GET") {
      const u = new URL(url);
      for (const [k, v] of params) u.searchParams.append(k, v);
      target = u.toString();
      signed = twilioSignature(token, target, null);
    } else {
      body = params.toString();
      signed = twilioSignature(token, url, params);
    }
    try {
      const res = await this.d.fetch(target, {
        method,
        headers: {
          [SIGNATURE_HEADER]: signed,
          "user-agent": "TwilioProxy/1.1",
          accept: "*/*",
          ...(body !== undefined ? { "content-type": "application/x-www-form-urlencoded" } : {}),
        },
        ...(body !== undefined ? { body } : {}),
      });
      const text = await res.text();
      if (!res.ok) return this.failed(call, failCall, `${method} ${url} answered HTTP ${res.status}`);
      return text;
    } catch (e) {
      return this.failed(call, failCall, `${method} ${url} failed: ${(e as Error).message}`);
    }
  }

  private failed(call: Call, failCall: boolean, error: string): null {
    if (failCall) this.fail(call.sid, error);
    else this.d.log("ERROR status callback failed", { sid: call.sid, error });
    return null;
  }

  private baseParams(call: Call, status: CallStatus): URLSearchParams {
    return new URLSearchParams({
      AccountSid: call.accountSid,
      ApiVersion: API_VERSION,
      CallSid: call.sid,
      CallStatus: status,
      Called: call.to,
      Caller: call.from,
      Direction: "outbound-api",
      From: call.from,
      To: call.to,
    });
  }

  private mustGet(sid: string): Call {
    const c = this.get(sid);
    if (!c) throw new UnknownCall(`No call ${sid}`);
    return c;
  }

  private patch(sid: string, p: Partial<Call>): Call {
    return this.d.store.update((s) => {
      const c = s.calls.find((x) => x.sid === sid);
      if (!c) throw new UnknownCall(`No call ${sid}`);
      Object.assign(c, p, { updatedAt: this.d.now() });
      return { ...c };
    });
  }
}

/** Twilio posts to the current document URL when <Gather> has no action; relative actions resolve against it. */
function resolveGather(g: Gather, docUrl: string): NonNullable<Call["gather"]> {
  return { action: new URL(g.action ?? docUrl, docUrl).toString(), method: g.method, numDigits: g.numDigits };
}

/** Twilio's REST representation of a call. */
const rfc2822 = (ms: number) => new Date(ms).toUTCString().replace("GMT", "+0000");

/** Twilio's REST representation of a message. */
export function messageResource(m: Message) {
  return {
    sid: m.sid,
    account_sid: m.accountSid,
    to: m.to,
    from: m.from,
    body: m.body,
    status: "queued",
    direction: "outbound-api",
    api_version: API_VERSION,
    num_segments: "1",
    date_created: rfc2822(m.createdAt),
    date_updated: rfc2822(m.createdAt),
    date_sent: null,
    price: null,
    error_code: null,
    error_message: null,
    uri: `/${API_VERSION}/Accounts/${m.accountSid}/Messages/${m.sid}.json`,
  };
}

export function callResource(c: Call) {
  return {
    sid: c.sid,
    account_sid: c.accountSid,
    to: c.to,
    to_formatted: c.to,
    from: c.from,
    from_formatted: c.from,
    status: c.status,
    direction: "outbound-api",
    api_version: API_VERSION,
    date_created: rfc2822(c.createdAt),
    date_updated: rfc2822(c.updatedAt),
    start_time: null,
    end_time: c.status === "completed" ? rfc2822(c.updatedAt) : null,
    duration: null,
    price: null,
    price_unit: "USD",
    answered_by: null,
    parent_call_sid: null,
    uri: `/${API_VERSION}/Accounts/${c.accountSid}/Calls/${c.sid}.json`,
  };
}
