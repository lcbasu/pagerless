import type { ChannelKind, DeliveryRequest } from "@pagerless/schema";

/**
 * Per-channel length limits (characters unless noted). We clip well inside the provider limits
 * so the whole message, buttons and metadata always fit.
 * - APNs payload 4096 bytes; FCM data+notification 4096 bytes: title 120, body 1000.
 * - Slack header block plain_text 150; section text 3000.
 * - Telegram message text 4096.
 * - Email subject: kept short so it reads on a lock screen.
 * - Twilio TwiML 4000 chars total: spoken text 600.
 */
export const Limits = {
  pushTitle: 120,
  pushBody: 1000,
  slackHeader: 150,
  slackSection: 3000,
  telegramText: 4096,
  emailSubject: 150,
  emailBody: 20000,
  callSpoken: 600,
  webhookBody: 4000,
} as const;

/** Clips by code point so emoji are never split, ending with an ellipsis when clipped. */
export function clip(text: string, max: number): string {
  const chars = Array.from(text);
  if (chars.length <= max) return text;
  return `${chars
    .slice(0, Math.max(0, max - 1))
    .join("")
    .trimEnd()}…`;
}

export type Button = DeliveryRequest["buttons"][number];

export const ButtonLabel: Record<Button, string> = {
  approve: "Approve",
  ack: "I'm on it",
  open: "Open",
  take_over: "Take over",
};

/**
 * Drops sentences that tell the person to tap a button this alert doesn't carry (e.g. 'Tap "I'm on it"'
 * on an Approve / Take over push, #21). The body must match the buttons whatever the caller wrote.
 */
export function bodyForButtons(body: string, buttons: readonly Button[]): string {
  let out = body;
  for (const b of Object.keys(ButtonLabel) as Button[]) {
    if (buttons.includes(b)) continue;
    const label = ButtonLabel[b].replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/'/g, "['\u2019]");
    out = out.replace(new RegExp(`\\s*Tap ["\u201c]${label}["\u201d][^.!?\\n]*[.!?]?`, "gi"), "");
  }
  return out.trim();
}

/** Link for a button: the deep link with `do=<button>` so the app/web opens on the right step. */
export function buttonLink(deepLink: string, button: Button): string {
  try {
    const u = new URL(deepLink);
    if (button !== "open") u.searchParams.set("do", button);
    return u.toString();
  } catch {
    return deepLink;
  }
}

export const ChannelLabel: Record<ChannelKind, string> = {
  push_ios: "iPhone alerts",
  push_android: "Android alerts",
  web: "browser alerts",
  slack: "Slack",
  telegram: "Telegram",
  email: "email",
  webhook: "your webhook",
  call: "phone calls",
};

/** problemId used for channel tests; adapters label test sends with it. */
export const TEST_PROBLEM_ID = "prb_test";

export function testCopy(kind: ChannelKind): { title: string; body: string } {
  return {
    title: "Test from Pagerless",
    body: `This is only a test. Nothing is wrong. If you got this, ${ChannelLabel[kind]} will reach you when something breaks.`,
  };
}

export function levelLabel(level: DeliveryRequest["level"]): string {
  return level === "wake" ? "Needs you now" : level === "tell" ? "For your attention" : "For the record";
}
