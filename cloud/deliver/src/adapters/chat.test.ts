import { describe, expect, it } from "vitest";
import { channel, ctxFor, fakeFetch, request } from "../testkit.js";
import { buildSlackMessage, slackAdapter } from "./slack.js";
import { buildTelegramMessage, telegramAdapter } from "./telegram.js";

describe("Slack", () => {
  const hook = channel("slack", { webhookUrl: "secret:slack_webhook:con_s" });
  const bot = channel("slack", { botToken: "secret:slack_bot:con_s", channel: "C123" });

  it("posts blocks with link buttons to the incoming webhook", async () => {
    const f = fakeFetch([{ status: 200, body: "ok" }]);
    expect(await slackAdapter.send(request(hook), ctxFor({}, f.fn))).toEqual({});
    expect(f.calls).toMatchSnapshot();
  });

  it("uses chat.postMessage with the bot token and returns channel:ts", async () => {
    const f = fakeFetch([{ status: 200, body: { ok: true, channel: "C123", ts: "1.2" } }]);
    expect(await slackAdapter.send(request(bot), ctxFor({}, f.fn))).toEqual({ providerId: "C123:1.2" });
    expect(f.calls[0]?.url).toBe("https://slack.com/api/chat.postMessage");
    expect(f.calls[0]?.headers.authorization).toBe("Bearer xoxb-SECRET-bot-token");
    expect(JSON.parse(f.calls[0]?.body ?? "{}").channel).toBe("C123");
  });

  it("escapes mrkdwn control characters and clips the header to 150", () => {
    const m = buildSlackMessage(request(hook, { title: "x".repeat(400), body: "<!channel> & <@U1>" }));
    const blocks = m.blocks as Array<{ text?: { text: string } }>;
    expect(Array.from(blocks[0]?.text?.text ?? "")).toHaveLength(150);
    expect(blocks[1]?.text?.text).toBe("&lt;!channel&gt; &amp; &lt;@U1&gt;");
  });

  it.each([
    [{ status: 200, body: { ok: false, error: "not_in_channel" } }, /Invite it/],
    [{ status: 200, body: { ok: false, error: "invalid_auth" } }, /Connect Slack again/],
    [{ status: 429, body: { ok: false, error: "ratelimited" } }, /limiting/],
  ])("maps bot errors %j", async (reply, text) => {
    await expect(slackAdapter.send(request(bot), ctxFor({}, fakeFetch([reply]).fn))).rejects.toThrow(text);
  });

  it("maps a removed webhook (404 no_service)", async () => {
    const f = fakeFetch([{ status: 404, body: "no_service" }]);
    await expect(slackAdapter.send(request(hook), ctxFor({}, f.fn))).rejects.toThrow(/removed/);
  });

  it("refuses a raw webhook URL in config", async () => {
    const raw = channel("slack", { webhookUrl: "https://hooks.slack.com/services/T/B/X" });
    await expect(slackAdapter.send(request(raw), ctxFor({}, fakeFetch().fn))).rejects.toThrow(/saved secret/);
  });
});

describe("Telegram", () => {
  const tg = channel("telegram", { botToken: "secret:telegram_bot:con_t", chatId: "-1001" });

  it("sends HTML text with an inline keyboard", async () => {
    const f = fakeFetch([{ status: 200, body: { ok: true, result: { message_id: 7 } } }]);
    expect(await telegramAdapter.send(request(tg), ctxFor({}, f.fn))).toEqual({ providerId: "-1001:7" });
    expect(f.calls).toMatchSnapshot();
  });

  it("puts localhost links in the text instead of buttons Telegram would reject", () => {
    const m = buildTelegramMessage(request(tg, { deepLink: "http://localhost:5180/p/prb_1" }), "1");
    expect(m.reply_markup).toBeUndefined();
    expect(m.text).toContain("http://localhost:5180/p/prb_1");
  });

  it("escapes HTML and stays under 4096 characters", () => {
    const m = buildTelegramMessage(request(tg, { title: "<b>&", body: "y".repeat(10_000) }), "1");
    expect(m.text).toContain("&lt;b&gt;&amp;");
    expect(Array.from(String(m.text)).length).toBeLessThanOrEqual(4096);
  });

  it.each([
    [
      { status: 403, body: { ok: false, error_code: 403, description: "Forbidden: bot was blocked by the user" } },
      /blocked/,
    ],
    [{ status: 400, body: { ok: false, error_code: 400, description: "Bad Request: chat not found" } }, /not found/],
    [{ status: 401, body: { ok: false, error_code: 401, description: "Unauthorized" } }, /Connect Telegram again/],
    [{ status: 429, body: { ok: false, error_code: 429, description: "Too Many Requests" } }, /limiting/],
  ])("maps %j", async (reply, text) => {
    await expect(telegramAdapter.send(request(tg), ctxFor({}, fakeFetch([reply]).fn))).rejects.toThrow(text);
  });
});
