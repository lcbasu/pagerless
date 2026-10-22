import { html, raw } from "../html.ts";
import type { Page } from "../model.ts";
import { cmd, pager } from "../render.ts";
import { SITE } from "../site.ts";

const UPDATED = "2026-10-22";

const heroHtml = html`<section class="hero"><div class="wrap"><div>
<p class="eyebrow">On-call for apps built with AI</p>
<h1>Your app has a night shift now.</h1>
<p class="lede">Pagerless watches the app you built, works out what broke and gets the fix ready. It wakes you only when it really needs you, and then it takes one tap.</p>
<div class="row">${cmd(SITE.connect)}</div>
<div class="row"><a class="btn hot" href="${SITE.signup}">Start free</a><a class="arrow" href="/how-it-works">See a night at 3 a.m.</a></div>
<p class="fine">Free for you and one backup, 3 apps. No card.</p>
</div><div class="stage">${pager(["PAYMENTS DOWN", "UNDO 3:08 UPDATE?"], "red", undefined, "lg")}</div></div></section>
<div class="wrap"><dl class="spec">
<div><dt>Wake</dt><dd>Push first, a phone call after 5 minutes</dd></div>
<div><dt>Floors</dt><dd>4 signals the AI can never play down</dd></div>
<div><dt>Undo</dt><dd>One tap on 20+ hosts, with Face ID</dd></div>
<div><dt>Price</dt><dd>Free for you and one backup</dd></div>
</dl></div>
<section class="sec" aria-labelledby="how-h"><div class="wrap">
<p class="label">How it works</p>
<div><h2 id="how-h">Three steps, then go to sleep.</h2>
<div class="cells">
<div><span class="num" aria-hidden="true">1</span><h3>Add it</h3><p>Run the command in your repo, or ask your AI to add Pagerless. It finds your services, jobs and alarms and shows every change first.</p></div>
<div><span class="num" aria-hidden="true">2</span><h3>Pick who to wake</h3><p>You, and one backup to call if you don't answer within 5 minutes.</p></div>
<div><span class="num" aria-hidden="true">3</span><h3>Sleep</h3><p>Small things are logged or sent as a message. Real outages wake you, with what broke, why, and the fix ready.</p></div>
</div></div></div></section>
<section class="sec dark" aria-labelledby="night-h"><div class="wrap">
<p class="label">3:10 a.m., Thursday</p>
<div class="night">
${pager(["CALL OFFICE", "555-0142"], "off", "1996", "sm")}
<div class="mid"><h2 id="night-h">A pager used to say "call the office."</h2><p>Pagerless says what broke, why, and what to do: payments failing since the 3:08 update, undo it? One tap, Face ID, back to sleep. Fixed in 6 minutes. You spent 9 seconds.</p><p><a class="arrow" href="/how-it-works">The whole night, minute by minute</a></p></div>
${pager(["FIXED IN 6 MIN", "YOU SPENT 9 SEC"], "green", undefined, "sm")}
</div></div></section>`;

export const home: Page = {
  path: "/",
  family: "core",
  title: "Pagerless: on-call alerts for apps built with AI",
  description:
    "Pagerless watches your app, explains what broke in plain words and calls you only when it really needs you. Free for you and one backup. One command to set up.",
  h1: "Your app has a night shift now.",
  lede: "Pagerless watches the app you built and only wakes you when it really needs you.",
  pager: { lines: ["PAYMENTS DOWN", "UNDO 3:08 UPDATE?"], tone: "red" },
  heroHtml: raw(heroHtml.value),
  updated: UPDATED,
  summary: "On-call alerts for apps built with AI: a call when it really breaks, a fix ready to approve.",
  blocks: [
    { t: "h2", text: "What wakes you, and what never does" },
    {
      t: "table",
      caption: "Every problem gets one of three levels",
      head: ["Level", "What happens", "Used for"],
      rows: [
        [
          "Wake",
          "iPhone push with **I'm on it**. No tap in 5 minutes: a phone call. Still nothing: the next person.",
          "App down, crash loop, a burst of 5xx errors, payments failing",
        ],
        [
          "Tell",
          "One message (Slack, Telegram, email, push or webhook). No call. Waits for your quiet hours to end.",
          "New errors that hurt a few users, a scheduled job that ran late",
        ],
        [
          "Log",
          "Recorded in the app and counted in your weekly email. Nothing sent.",
          "Noise: a bot hitting a dead URL, one-off timeouts",
        ],
      ],
    },
    {
      t: "p",
      text: "Four signals are **floors**: app silent, crash loop, a 5xx burst and payments failing always wake someone. The AI can make an alert louder, never quieter, and when it is unsure the answer is tell, never log. [How it decides](/docs/levels).",
    },
    { t: "h2", text: "Works with what you already run" },
    {
      t: "cards",
      items: [
        {
          href: "/integrations/nextjs",
          title: "Next.js",
          text: "One instrumentation file. Errors, 5xx and slow failures from every route.",
        },
        {
          href: "/integrations/cloudflare-workers",
          title: "Cloudflare Workers",
          text: "Wrap your handler with withPagerless. Undo a bad version deploy.",
        },
        { href: "/integrations/vercel", title: "Vercel", text: "Roll back to the last good deployment with one tap." },
        {
          href: "/integrations/go",
          title: "Go",
          text: "Standard library only. net/http middleware, panics, check-ins.",
        },
        {
          href: "/integrations/aws-cloudwatch",
          title: "AWS CloudWatch",
          text: "Alarms over SNS: ALARM opens a problem, OK closes it.",
        },
        {
          href: "/integrations/supabase",
          title: "Supabase",
          text: "Restart or add compute when the database is the problem.",
        },
      ],
    },
    {
      t: "p",
      text: "[See all integrations](/integrations): Node, Python, Go, Next.js, Django, Workers, Vercel, Railway, Render, Fly.io, AWS, Sentry, Datadog, Grafana, Stripe, OpenTelemetry and more.",
    },
    { t: "h2", text: "Pricing" },
    {
      t: "table",
      caption: "Plans",
      head: ["Plan", "Who", "Price"],
      rows: [
        ["Free", "You and one backup, up to 3 apps", "$0, no card"],
        ["Team (planned)", "More people and apps", "Per alert sent, no per-seat price. Not open yet."],
      ],
    },
    {
      t: "p",
      text: "Phone calls go through your own Twilio account, so you pay Twilio's price and we never mark it up. [Pricing details](/pricing).",
    },
    {
      t: "faq",
      items: [
        {
          q: "What is Pagerless?",
          a: "Pagerless is an on-call alerting service for apps, built for people who ship with AI tools. It groups errors into problems, decides whether to wake you, tell you or just log it, explains what broke in plain words and gets a fix ready for one-tap approval.",
        },
        {
          q: "Is Pagerless a PagerDuty alternative?",
          a: "Yes, for solo developers and small teams. It covers the core of on-call (push, phone calls, escalation to a backup) and adds AI diagnosis and one-tap undo. It has no rotations or schedules yet. [Pagerless vs PagerDuty](/vs/pagerduty).",
        },
        {
          q: "How do I set it up?",
          a: 'Run `npx pagerless connect` in your repo. It finds your services, scheduled jobs and AWS alarms, shows the exact changes and applies them after you say yes. Or add `import "pagerless/auto"` to a Node app by hand. [Quickstart](/docs/quickstart).',
        },
        {
          q: "Does it cost anything?",
          a: "Free covers you and one backup person and up to 3 apps, with no card. Phone calls use your own Twilio account at Twilio's price.",
        },
      ],
    },
  ],
};
