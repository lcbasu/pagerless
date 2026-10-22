import type { DeliveryRequest } from "@pagerless/schema";
import type { Adapter, AdapterContext, HttpRequest, SendOk } from "../adapter.js";
import { DeliveryError, execute, parseJson, readText, requireEnv } from "../adapter.js";
import { ButtonLabel, buttonLink, clip, Limits, levelLabel } from "../copy.js";
import { emailMode } from "../env.js";

/**
 * Email: Resend in production (P-6), the shared Mailpit HTTP API locally (EMAIL_MODE=mailpit,
 * POST {MAILPIT_URL}/api/v1/send, verified against Mailpit v1.31 swagger).
 * Channel config: to (optional, defaults to the person's email).
 */

const DEFAULT_FROM = "Pagerless <alerts@pagerless.local>";
const DEFAULT_MAILPIT = "http://localhost:8025";

export type EmailContent = { to: string; toName: string; subject: string; text: string; html: string };

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export function buildEmailContent(req: DeliveryRequest): EmailContent {
  const to = req.channel.config.to ?? req.person.email;
  const subject = clip(req.title.replace(/[\r\n]+/g, " "), Limits.emailSubject);
  const body = clip(req.body, Limits.emailBody);
  const links = (req.buttons.length > 0 ? req.buttons : (["open"] as const)).map((b) => ({
    label: ButtonLabel[b],
    url: buttonLink(req.deepLink, b),
  }));
  const text = [body, "", ...links.map((l) => `${l.label}: ${l.url}`), "", levelLabel(req.level)].join("\n");
  const html = [
    `<p style="font:16px/1.5 -apple-system,Segoe UI,sans-serif;white-space:pre-wrap">${escapeHtml(body)}</p>`,
    `<p>${links
      .map(
        (l) =>
          `<a href="${escapeHtml(l.url)}" style="display:inline-block;margin-right:8px;padding:8px 14px;border-radius:6px;background:#111;color:#fff;text-decoration:none">${escapeHtml(l.label)}</a>`,
      )
      .join("")}</p>`,
    `<p style="color:#666;font-size:13px">${escapeHtml(levelLabel(req.level))}</p>`,
  ].join("\n");
  return { to, toName: req.person.name, subject, text, html };
}

export function parseFrom(from: string): { Email: string; Name?: string } {
  const m = /^\s*(.*?)\s*<([^>]+)>\s*$/.exec(from);
  if (m?.[2]) return m[1] ? { Email: m[2], Name: m[1] } : { Email: m[2] };
  return { Email: from.trim() };
}

export function buildResendRequest(apiKey: string, from: string, c: EmailContent, req: DeliveryRequest): HttpRequest {
  return {
    method: "POST",
    url: "https://api.resend.com/emails",
    headers: { authorization: `Bearer ${apiKey}`, "content-type": "application/json" },
    body: JSON.stringify({
      from,
      to: [c.to],
      subject: c.subject,
      text: c.text,
      html: c.html,
      tags: [
        { name: "kind", value: "alert" },
        { name: "level", value: req.level },
      ],
    }),
  };
}

export function buildMailpitRequest(baseUrl: string, from: string, c: EmailContent, req: DeliveryRequest): HttpRequest {
  return {
    method: "POST",
    url: `${baseUrl.replace(/\/+$/, "")}/api/v1/send`,
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      From: parseFrom(from),
      To: [{ Email: c.to, Name: c.toName }],
      Subject: c.subject,
      Text: c.text,
      HTML: c.html,
      Tags: ["pagerless", req.level],
    }),
  };
}

export function emailError(provider: "Resend" | "Mailpit", status: number, message: string): DeliveryError {
  if (status === 429) return new DeliveryError("The email service is limiting messages right now.", true, status);
  if (status >= 500) return new DeliveryError("The email service is having trouble right now.", true, status);
  if (status === 401 || status === 403) {
    return new DeliveryError(`${provider} refused our email key. This is our bug, not yours.`, false, status);
  }
  if (status === 422 || status === 400) {
    return new DeliveryError(
      `The email could not be sent: ${clip(message || "the address looks wrong", 200)}`,
      false,
      status,
    );
  }
  return new DeliveryError(`${provider} refused the email (${status}).`, false, status);
}

export const emailAdapter: Adapter = {
  kind: "email",
  async send(req: DeliveryRequest, ctx: AdapterContext): Promise<SendOk> {
    const content = buildEmailContent(req);
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(content.to)) {
      throw new DeliveryError("The email address looks wrong. Check it in settings.", false);
    }
    const from = ctx.env.EMAIL_FROM ?? DEFAULT_FROM;
    if (emailMode(ctx.env) === "mailpit") {
      const res = await execute(ctx, buildMailpitRequest(ctx.env.MAILPIT_URL ?? DEFAULT_MAILPIT, from, content, req));
      const text = await readText(res);
      if (!res.ok) throw emailError("Mailpit", res.status, text);
      const j = parseJson(text) as { ID?: string } | null;
      return { providerId: j?.ID };
    }
    const key = requireEnv(ctx.env.RESEND_API_KEY, "RESEND_API_KEY");
    ctx.secrets.track(key);
    const res = await execute(ctx, buildResendRequest(key, from, content, req));
    const j = parseJson(await readText(res)) as { id?: string; message?: string } | null;
    if (!res.ok) throw emailError("Resend", res.status, j?.message ?? "");
    return { providerId: j?.id };
  },
};
