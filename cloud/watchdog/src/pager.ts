import type { Config } from "./config.js";

/**
 * The watchdog's own paging path. Deliberately independent of cloud/deliver and cloud/core:
 * when those are down this is the only thing that can still wake someone.
 */

export type Fetch = typeof fetch;
export type ChannelOutcome = { channel: "call" | "sms" | "email"; ok: boolean; detail: string };

/** Provider errors carry the HTTP status only; bodies can echo request data and are never stored. */
async function send(fetchFn: Fetch, channel: ChannelOutcome["channel"], req: Request): Promise<ChannelOutcome> {
  try {
    const res = await fetchFn(req);
    // Drain so the connection is released; the body itself is not kept.
    await res.body?.cancel();
    return { channel, ok: res.ok, detail: res.ok ? `sent (${res.status})` : `provider returned ${res.status}` };
  } catch (e) {
    return { channel, ok: false, detail: `network error: ${e instanceof Error ? e.name : "unknown"}` };
  }
}

const escapeXml = (s: string) =>
  s.replace(/[<>&'"]/g, (c) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", "'": "&apos;", '"': "&quot;" })[c] ?? c);

function twilioRequest(cfg: Config, resource: "Calls" | "Messages", form: Record<string, string>): Request {
  const { baseUrl, accountSid, authToken } = cfg.twilio;
  return new Request(`${baseUrl}/2010-04-01/Accounts/${encodeURIComponent(accountSid)}/${resource}.json`, {
    method: "POST",
    headers: {
      authorization: `Basic ${btoa(`${accountSid}:${authToken}`)}`,
      "content-type": "application/x-www-form-urlencoded",
    },
    body: new URLSearchParams(form),
  });
}

export function callTwiml(spoken: string, gatherUrl: string): string {
  const say = `<Say voice="alice">${escapeXml(spoken)}</Say>`;
  return (
    `<Response><Gather numDigits="1" action="${escapeXml(gatherUrl)}" method="POST">${say}` +
    `<Say voice="alice">Press 1 to acknowledge.</Say></Gather>${say}</Response>`
  );
}

export function placeCall(fetchFn: Fetch, cfg: Config, spoken: string): Promise<ChannelOutcome> {
  return send(
    fetchFn,
    "call",
    twilioRequest(cfg, "Calls", {
      To: cfg.oncallPhone,
      From: cfg.twilio.from,
      Twiml: callTwiml(spoken, `${cfg.publicUrl}/twilio/gather`),
    }),
  );
}

export function sendSms(fetchFn: Fetch, cfg: Config, text: string): Promise<ChannelOutcome> {
  return send(
    fetchFn,
    "sms",
    twilioRequest(cfg, "Messages", { To: cfg.oncallPhone, From: cfg.twilio.from, Body: text }),
  );
}

export async function sendEmail(fetchFn: Fetch, cfg: Config, subject: string, text: string): Promise<ChannelOutcome> {
  if (!cfg.resend || !cfg.oncallEmail) return { channel: "email", ok: false, detail: "not configured" };
  return send(
    fetchFn,
    "email",
    new Request(`${cfg.resend.baseUrl}/emails`, {
      method: "POST",
      headers: { authorization: `Bearer ${cfg.resend.apiKey}`, "content-type": "application/json" },
      body: JSON.stringify({ from: cfg.resend.from, to: [cfg.oncallEmail], subject, text }),
    }),
  );
}

export type Message = { spoken: string; sms: string; subject: string; email: string };

const hhmm = (ms: number) => new Date(ms).toISOString().slice(11, 16);

/** Plain words: what is wrong, since when, what to do. */
export function outageMessage(startedAt: number, timeoutMs: number, pageNumber: number, statusUrl: string): Message {
  const s = Math.round(timeoutMs / 1000);
  const again = pageNumber > 1 ? ` Reminder ${pageNumber}.` : "";
  const lead = `Pagerless alerts are not getting through. A test alert sent at ${hhmm(startedAt)} UTC was not delivered within ${s} seconds.`;
  return {
    spoken: `${lead}${again} Customers may not be woken up. Please check Pagerless now.`,
    sms: `${lead}${again} Customers may not be woken up. Check Pagerless now. Status: ${statusUrl}`,
    subject: `Pagerless alerts are not getting through (since ${hhmm(startedAt)} UTC)`,
    email: `${lead}${again}\n\nCustomers may not be woken up until this is fixed. Check ingest, core and deliver.\n\nTo stop reminders, answer the call and press 1.`,
  };
}

export function recoveryMessage(startedAt: number, recoveredAt: number): Omit<Message, "spoken"> {
  const mins = Math.max(1, Math.round((recoveredAt - startedAt) / 60_000));
  const text = `Pagerless alerts are getting through again since ${hhmm(recoveredAt)} UTC. They were not for about ${mins} minute${mins === 1 ? "" : "s"}.`;
  return { sms: text, subject: "Pagerless alerts are getting through again", email: text };
}

/** Call first, then SMS and email as backup. Every channel is tried even if an earlier one fails. */
export async function page(fetchFn: Fetch, cfg: Config, msg: Message): Promise<ChannelOutcome[]> {
  const call = await placeCall(fetchFn, cfg, msg.spoken);
  const [sms, email] = await Promise.all([
    sendSms(fetchFn, cfg, msg.sms),
    sendEmail(fetchFn, cfg, msg.subject, msg.email),
  ]);
  return [call, sms, email];
}

export async function notifyRecovery(
  fetchFn: Fetch,
  cfg: Config,
  msg: Omit<Message, "spoken">,
): Promise<ChannelOutcome[]> {
  return Promise.all([sendSms(fetchFn, cfg, msg.sms), sendEmail(fetchFn, cfg, msg.subject, msg.email)]);
}
