import type { DeliveryRequest } from "@pagerless/schema";
import type { Adapter, AdapterContext, HttpRequest, SendOk } from "../adapter.js";
import { checkUrl, DeliveryError, execute, parseJson, readText, requireConfig } from "../adapter.js";
import { ButtonLabel, buttonLink, clip, Limits, levelLabel } from "../copy.js";

/**
 * Slack. Two modes, by channel config:
 * - webhookUrl: secret ref to an incoming-webhook URL (the URL is itself a credential).
 * - botToken (secret ref) + channel (Slack channel id): chat.postMessage.
 * Buttons are link buttons to the deep link, so they work without Slack interactivity; action_id and
 * value let cloud/api handle them in place once the Slack app has an interactivity URL.
 */

export function escapeMrkdwn(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

export function buildSlackMessage(req: DeliveryRequest): Record<string, unknown> {
  const blocks: unknown[] = [
    { type: "header", text: { type: "plain_text", text: clip(req.title, Limits.slackHeader), emoji: false } },
    { type: "section", text: { type: "mrkdwn", text: clip(escapeMrkdwn(req.body), Limits.slackSection) } },
    { type: "context", elements: [{ type: "mrkdwn", text: escapeMrkdwn(levelLabel(req.level)) }] },
  ];
  if (req.buttons.length > 0) {
    blocks.push({
      type: "actions",
      block_id: `pl_${req.problemId}`.slice(0, 255),
      elements: req.buttons.map((b) => ({
        type: "button",
        text: { type: "plain_text", text: ButtonLabel[b] },
        action_id: `pl_${b}`,
        url: buttonLink(req.deepLink, b),
        value: [req.accountId, req.problemId, req.actionId ?? ""].join("|"),
        ...(b === "approve" ? { style: "primary" } : {}),
      })),
    });
  }
  return {
    // Notification and screen-reader fallback.
    text: clip(`${req.title}: ${req.body}`, Limits.slackSection),
    blocks,
    unfurl_links: false,
    unfurl_media: false,
  };
}

export function buildSlackWebhookRequest(webhookUrl: string, req: DeliveryRequest): HttpRequest {
  return {
    method: "POST",
    url: webhookUrl,
    headers: { "content-type": "application/json" },
    body: JSON.stringify(buildSlackMessage(req)),
  };
}

export function buildSlackPostMessageRequest(
  baseUrl: string,
  botToken: string,
  channel: string,
  req: DeliveryRequest,
): HttpRequest {
  return {
    method: "POST",
    url: `${baseUrl.replace(/\/+$/, "")}/api/chat.postMessage`,
    headers: { authorization: `Bearer ${botToken}`, "content-type": "application/json; charset=utf-8" },
    body: JSON.stringify({ channel, ...buildSlackMessage(req) }),
  };
}

const ERROR_COPY: Record<string, { text: string; retryable: boolean }> = {
  invalid_auth: { text: "Slack no longer accepts Pagerless. Connect Slack again.", retryable: false },
  token_revoked: { text: "Slack no longer accepts Pagerless. Connect Slack again.", retryable: false },
  account_inactive: { text: "Slack no longer accepts Pagerless. Connect Slack again.", retryable: false },
  no_service: { text: "This Slack link was removed. Connect Slack again.", retryable: false },
  invalid_token: { text: "This Slack link was removed. Connect Slack again.", retryable: false },
  channel_not_found: { text: "The Slack channel was not found. Pick the channel again.", retryable: false },
  channel_is_archived: { text: "The Slack channel is archived. Pick another channel.", retryable: false },
  not_in_channel: {
    text: "Pagerless is not in that Slack channel. Invite it, or pick another channel.",
    retryable: false,
  },
  ratelimited: { text: "Slack is limiting messages right now.", retryable: true },
};

export function slackError(status: number, rawCode: string): DeliveryError {
  // Provider text is untrusted: only a short snake_case code is ever echoed.
  const code = /^[a-z_]{1,60}$/.test(rawCode) ? rawCode : "";
  const known = ERROR_COPY[code];
  if (known) return new DeliveryError(known.text, known.retryable, status);
  if (status === 429) return new DeliveryError("Slack is limiting messages right now.", true, status);
  if (status >= 500) return new DeliveryError("Slack is having trouble right now.", true, status);
  if (status === 403 || status === 404 || status === 410) {
    return new DeliveryError("This Slack link was removed. Connect Slack again.", false, status);
  }
  return new DeliveryError(`Slack refused the message (${status}${code ? ` ${code}` : ""}).`, false, status);
}

export const slackAdapter: Adapter = {
  kind: "slack",
  async send(req: DeliveryRequest, ctx: AdapterContext): Promise<SendOk> {
    const cfg = req.channel.config;
    if (cfg.webhookUrl) {
      const url = await ctx.secrets.ref(cfg.webhookUrl, "webhookUrl");
      checkUrl(url, "webhookUrl", ctx.env);
      const res = await execute(ctx, buildSlackWebhookRequest(url, req));
      const text = (await readText(res, 200)).trim();
      if (res.ok) return {};
      throw slackError(res.status, text);
    }
    const token = await ctx.secrets.ref(cfg.botToken, "botToken");
    const channel = requireConfig(cfg.channel, "channel");
    const base = ctx.env.SLACK_BASE_URL ?? "https://slack.com";
    const res = await execute(ctx, buildSlackPostMessageRequest(base, token, channel, req));
    const j = parseJson(await readText(res)) as { ok?: boolean; error?: string; ts?: string; channel?: string } | null;
    if (res.ok && j?.ok) return { providerId: j.ts ? `${j.channel ?? channel}:${j.ts}` : undefined };
    throw slackError(res.status, j?.error ?? "");
  },
};
