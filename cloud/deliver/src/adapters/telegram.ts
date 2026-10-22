import type { DeliveryRequest } from "@pagerless/schema";
import type { Adapter, AdapterContext, HttpRequest, SendOk } from "../adapter.js";
import { DeliveryError, execute, parseJson, readText, requireConfig } from "../adapter.js";
import { ButtonLabel, buttonLink, clip, Limits, levelLabel } from "../copy.js";

/**
 * Telegram Bot API sendMessage with an inline keyboard of link buttons.
 * Channel config: botToken (secret ref), chatId.
 * Telegram rejects button URLs on localhost, so local deep links are put in the text instead.
 */

export function escapeHtml(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function buttonsAllowed(deepLink: string): boolean {
  try {
    const u = new URL(deepLink);
    const local = u.hostname === "localhost" || u.hostname.endsWith(".localhost") || /^[\d.]+$|^\[/.test(u.hostname);
    return (u.protocol === "https:" || u.protocol === "http:") && !local;
  } catch {
    return false;
  }
}

export function buildTelegramMessage(req: DeliveryRequest, chatId: string): Record<string, unknown> {
  const withButtons = req.buttons.length > 0 && buttonsAllowed(req.deepLink);
  // Clip the raw text before escaping so entities are never cut in half. Title + body + footer < 4096.
  const parts = [
    `<b>${escapeHtml(clip(req.title, 200))}</b>`,
    escapeHtml(clip(req.body, Limits.telegramText - 600)),
    `<i>${escapeHtml(levelLabel(req.level))}</i>`,
  ];
  if (!withButtons) parts.push(escapeHtml(clip(req.deepLink, 300)));
  const msg: Record<string, unknown> = {
    chat_id: chatId,
    text: parts.join("\n\n"),
    parse_mode: "HTML",
    link_preview_options: { is_disabled: true },
  };
  if (withButtons) {
    msg.reply_markup = {
      inline_keyboard: [req.buttons.map((b) => ({ text: ButtonLabel[b], url: buttonLink(req.deepLink, b) }))],
    };
  }
  return msg;
}

export function buildTelegramRequest(
  baseUrl: string,
  botToken: string,
  chatId: string,
  req: DeliveryRequest,
): HttpRequest {
  return {
    method: "POST",
    url: `${baseUrl.replace(/\/+$/, "")}/bot${botToken}/sendMessage`,
    headers: { "content-type": "application/json" },
    body: JSON.stringify(buildTelegramMessage(req, chatId)),
  };
}

export function telegramError(status: number, description: string): DeliveryError {
  const d = description.toLowerCase();
  if (status === 401 || status === 404) {
    return new DeliveryError("Telegram no longer accepts this bot. Connect Telegram again.", false, status);
  }
  if (status === 403 || d.includes("blocked") || d.includes("kicked")) {
    return new DeliveryError("The Telegram chat blocked or removed the Pagerless bot. Add it back.", false, status);
  }
  if (d.includes("chat not found")) {
    return new DeliveryError("The Telegram chat was not found. Connect Telegram again.", false, status);
  }
  if (status === 429) return new DeliveryError("Telegram is limiting messages right now.", true, status);
  if (status >= 500) return new DeliveryError("Telegram is having trouble right now.", true, status);
  return new DeliveryError(`Telegram refused the message (${status}).`, false, status);
}

export const telegramAdapter: Adapter = {
  kind: "telegram",
  async send(req: DeliveryRequest, ctx: AdapterContext): Promise<SendOk> {
    const cfg = req.channel.config;
    const token = await ctx.secrets.ref(cfg.botToken, "botToken");
    const chatId = requireConfig(cfg.chatId, "chatId");
    const base = ctx.env.TELEGRAM_BASE_URL ?? "https://api.telegram.org";
    const res = await execute(ctx, buildTelegramRequest(base, token, chatId, req));
    const j = parseJson(await readText(res)) as {
      ok?: boolean;
      description?: string;
      result?: { message_id?: number };
    } | null;
    if (res.ok && j?.ok) {
      const id = j.result?.message_id;
      return { providerId: id === undefined ? undefined : `${chatId}:${id}` };
    }
    throw telegramError(res.status, j?.description ?? "");
  },
};
