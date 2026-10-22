import { randomBytes, timingSafeEqual } from "node:crypto";
import { escapeHtml, formBody, HttpError, html, jsonBody, type Logger, type Req, Router } from "@pagerless/dev-kit";
import { z } from "zod";
import {
  API_VERSION,
  type Call,
  type Calls,
  callResource,
  type Message,
  messageResource,
  NoGather,
  UnknownCall,
} from "./calls.js";

export type AppDeps = {
  calls: Calls;
  accounts: Map<string, string>;
  /** Runs the call's "answer" off the request path, like Twilio dialing after it returns 201. */
  schedule: (job: () => Promise<unknown>) => void;
  log: Logger;
};

function twilioError(status: number, code: number, message: string): HttpError {
  return new HttpError(status, { code, message, more_info: `https://www.twilio.com/docs/errors/${code}`, status });
}

/** HTTP Basic with AccountSid:AuthToken; the account must match the one in the path (Twilio error 20003). */
function authenticate(req: Req, accounts: Map<string, string>): string {
  const m = /^Basic (.+)$/.exec(req.headers.authorization ?? "");
  const decoded = m?.[1] ? Buffer.from(m[1], "base64").toString("utf8") : "";
  const i = decoded.indexOf(":");
  const sid = i > 0 ? decoded.slice(0, i) : "";
  const token = i > 0 ? decoded.slice(i + 1) : "";
  const want = accounts.get(sid);
  const ok =
    want !== undefined &&
    Buffer.byteLength(want) === Buffer.byteLength(token) &&
    timingSafeEqual(Buffer.from(want), Buffer.from(token));
  if (!ok || sid !== req.params.sid) throw twilioError(401, 20003, "Authenticate");
  return sid;
}

const E164 = /^\+[1-9]\d{6,14}$/;

function isHttpUrl(s: string): boolean {
  try {
    const u = new URL(s);
    return u.protocol === "http:" || u.protocol === "https:";
  } catch {
    return false;
  }
}

const PressBody = z.object({ digit: z.string().regex(/^[0-9*#]{1,10}$/) });

export function buildApp(d: AppDeps): Router {
  const { calls, accounts, schedule, log } = d;
  const r = new Router();

  const press = async (sid: string, digit: string): Promise<Call> => {
    try {
      return await calls.press(sid, digit);
    } catch (e) {
      if (e instanceof UnknownCall) throw new HttpError(404, { error: { code: "not_found", message: e.message } });
      if (e instanceof NoGather) throw new HttpError(409, { error: { code: "not_waiting", message: e.message } });
      throw e;
    }
  };

  r.get("/health", () => ({ status: 200, body: { ok: true } }));

  // ---- Twilio REST (subset) ----
  r.post(`/${API_VERSION}/Accounts/:sid/Calls.json`, (req) => {
    const accountSid = authenticate(req, accounts);
    const p = formBody(req);
    const to = p.get("To") ?? "";
    const from = p.get("From") ?? "";
    const url = p.get("Url");
    const twiml = p.get("Twiml");
    const method = (p.get("Method") ?? "POST").toUpperCase();
    const statusCallback = p.get("StatusCallback");
    if (!to) throw twilioError(400, 21201, "No 'To' number is specified");
    if (!E164.test(to)) throw twilioError(400, 21211, `The 'To' number ${to} is not a valid phone number.`);
    if (!from) throw twilioError(400, 21603, "A 'From' phone number is required.");
    if (!url && !twiml) throw twilioError(400, 21205, "Either Url or Twiml is required.");
    if (url && !isHttpUrl(url)) throw twilioError(400, 21205, `Url is not a valid URL: ${url}`);
    if (statusCallback && !isHttpUrl(statusCallback)) throw twilioError(400, 21609, "Invalid StatusCallback URL");
    if (method !== "GET" && method !== "POST") throw twilioError(400, 21207, "Method must be GET or POST");
    const call = calls.create({ accountSid, to, from, url, twiml, method, statusCallback });
    schedule(() => calls.answer(call.sid, twiml));
    return { status: 201, body: callResource(call) };
  });

  r.get(`/${API_VERSION}/Accounts/:sid/Calls.json`, (req) => {
    const accountSid = authenticate(req, accounts);
    const list = calls.list(accountSid).map(callResource);
    return {
      status: 200,
      body: { calls: list, page: 0, page_size: list.length, start: 0, end: Math.max(list.length - 1, 0) },
    };
  });

  r.get(`/${API_VERSION}/Accounts/:sid/Calls/:callSid`, (req) => {
    const accountSid = authenticate(req, accounts);
    const c = calls.get((req.params.callSid ?? "").replace(/\.json$/, ""));
    if (!c || c.accountSid !== accountSid) throw twilioError(404, 20404, "The requested resource was not found");
    return { status: 200, body: callResource(c) };
  });

  r.post(`/${API_VERSION}/Accounts/:sid/Messages.json`, (req) => {
    const accountSid = authenticate(req, accounts);
    const p = formBody(req);
    const to = p.get("To") ?? "";
    const from = p.get("From") ?? p.get("MessagingServiceSid") ?? "";
    const body = p.get("Body") ?? "";
    if (!to) throw twilioError(400, 21604, "A 'To' phone number is required.");
    if (!E164.test(to)) throw twilioError(400, 21211, `The 'To' number ${to} is not a valid phone number.`);
    if (!from) throw twilioError(400, 21603, "A 'From' phone number is required.");
    if (!body) throw twilioError(400, 21602, "Message body is required.");
    const msg = calls.sendMessage({ accountSid, to, from, body }, `SM${randomBytes(16).toString("hex")}`);
    return { status: 201, body: messageResource(msg) };
  });

  // ---- JSON API for e2e ----
  r.get("/_e2e/calls", () => ({ status: 200, body: { calls: calls.list() } }));
  r.get("/_e2e/messages", () => ({ status: 200, body: { messages: calls.messages() } }));
  r.post("/_e2e/calls/:sid/press", async (req) => {
    const parsed = PressBody.safeParse(jsonBody(req));
    if (!parsed.success)
      throw new HttpError(400, { error: { code: "bad_request", message: "digit must be 0-9, * or #" } });
    return { status: 200, body: { call: await press(req.params.sid ?? "", parsed.data.digit) } };
  });
  r.post("/_e2e/reset", () => {
    calls.reset();
    log("reset");
    return { status: 200, body: { ok: true } };
  });

  // ---- Browser page: the "phone" ----
  r.get("/", () => html(200, page(calls.list(), calls.messages())));
  r.post("/calls/:sid/press", async (req) => {
    const digit = formBody(req).get("digit") ?? "";
    if (!PressBody.safeParse({ digit }).success) return html(400, "digit must be 0-9, * or #");
    await press(req.params.sid ?? "", digit);
    return { status: 303, headers: { location: "/" } };
  });

  return r;
}

function page(calls: Call[], messages: Message[]): string {
  const sms = messages
    .map(
      (m) =>
        `<li><div class="meta"><b>${escapeHtml(m.to)}</b> from ${escapeHtml(m.from)} · SMS · ${new Date(m.createdAt).toLocaleTimeString()}</div><p class="say">${escapeHtml(m.body)}</p></li>`,
    )
    .join("");
  const rows = calls
    .map((c) => {
      const said = c.said.map((s) => `<p class="say">“${escapeHtml(s)}”</p>`).join("");
      const button =
        c.gather && c.status === "in-progress"
          ? `<form method="post" action="/calls/${encodeURIComponent(c.sid)}/press"><input type="hidden" name="digit" value="1"><button>Press 1</button></form>`
          : "";
      const err = c.error ? `<p class="err">${escapeHtml(c.error)}</p>` : "";
      return `<li><div class="meta"><b>${escapeHtml(c.to)}</b> from ${escapeHtml(c.from)} · <span class="st st-${escapeHtml(c.status)}">${escapeHtml(c.status)}</span> · ${new Date(c.createdAt).toLocaleTimeString()}${c.digits.length ? ` · pressed ${escapeHtml(c.digits.join(", "))}` : ""}</div>${said}${err}${button}</li>`;
    })
    .join("");
  return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="refresh" content="3"><title>Fake Twilio</title><style>
body{font:15px/1.45 system-ui,sans-serif;margin:0;padding:24px 16px;background:#f6f3ec;color:#222}
h1{font-size:18px;margin:0 0 4px}.sub{color:#666;margin:0 0 20px}ul{list-style:none;padding:0;max-width:720px}
li{background:#fff;border:1px solid #ddd6c8;border-radius:10px;padding:14px 16px;margin:0 0 12px}
.meta{color:#555;font-size:13px}.say{margin:8px 0}.err{color:#b3261e}.st{font-weight:600}.st-in-progress{color:#1f7a3a}
button{font:inherit;background:#222;color:#fff;border:0;border-radius:8px;padding:8px 16px;cursor:pointer}
</style></head><body><h1>Fake Twilio · calls</h1><p class="sub">Local stand-in. No real call is placed.</p>
<ul>${rows || "<li>No calls yet.</li>"}</ul>${sms ? `<h1>Texts</h1><ul>${sms}</ul>` : ""}</body></html>`;
}
