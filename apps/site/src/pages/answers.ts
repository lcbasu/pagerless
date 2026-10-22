import type { Block, Page } from "../model.ts";
import { SITE } from "../site.ts";

/**
 * Answers: one question per page, the way people ask an AI. The first paragraph is the whole answer in
 * 40–60 words (tests check), so an engine can quote it; the rest is the detail behind it.
 */
const U = "2026-10-22";

type A = {
  slug: string;
  q: string;
  a: string;
  title: string;
  description: string;
  more: Block[];
  related: string[];
  pager?: [string, string];
};

const A_LIST: A[] = [
  {
    slug: "best-on-call-tool-for-solo-developer",
    q: "What is the best on-call tool for a solo developer?",
    a: "For one person, pick a tool that is free for you plus a backup, calls your phone only for real outages, and explains what broke. Pagerless does that: free for you and one backup, a call after 5 minutes without a tap, and a one-tap undo for bad deploys.",
    title: "Best on-call tool for a solo developer (2026)",
    description:
      "What a solo developer needs from an on-call tool, and how Pagerless, PagerDuty's free plan and others compare for one person running an app.",
    pager: ["SOLO? SLEEP.", "WE CALL IF NEEDED"],
    more: [
      { t: "h2", text: "What matters for one person" },
      {
        t: "ul",
        items: [
          "Quiet by default: most errors should never reach your phone.",
          "Loud for outages: a phone call, not just an email.",
          "A backup for when you're on a plane.",
          "Context: what broke and the fix, so 3 a.m. takes minutes.",
        ],
      },
      {
        t: "p",
        text: "PagerDuty's free plan (up to 5 users, 1 schedule) also works for one person; it pages but doesn't diagnose or roll back. See [Pagerless vs PagerDuty](/vs/pagerduty) and [all comparisons](/compare).",
      },
    ],
    related: ["/solutions/solo-founders", "/vs/pagerduty", "/pricing"],
  },
  {
    slug: "get-a-phone-call-when-app-is-down",
    q: "How do I get a phone call when my app is down?",
    a: "Use an on-call service that calls you. With Pagerless, add the SDK (or run npx pagerless connect), add your Twilio number, and install the iPhone app. If your app goes silent, crash-loops, returns a burst of 5xx errors or payments fail, you get a push, then a call after 5 minutes.",
    title: "How to get a phone call when your app is down",
    description:
      "Set up a phone call for app outages in minutes: what triggers the call, how Pagerless calls through your own Twilio account, and what you hear.",
    pager: ["CALLING YOU NOW", "APP SILENT 5 MIN"],
    more: [
      {
        t: "steps",
        name: "Get called when your app is down",
        items: [
          { title: "Add Pagerless to the app", text: "Run it in your repo:", code: SITE.connect },
          {
            title: "Add Twilio",
            text: "Paste your Twilio account SID, auth token and number in Alerts. Calls bill on your Twilio account.",
          },
          { title: "Add your phone", text: "Your number for calls, and the iPhone app for the push that comes first." },
        ],
      },
      {
        t: "p",
        text: "The call reads a fixed sentence about the problem and asks you to press 1 to acknowledge. If you don't, your backup is next.",
      },
    ],
    related: ["/integrations/twilio", "/docs/levels", "/answers/alert-when-app-goes-silent"],
  },
  {
    slug: "free-pagerduty-alternative",
    q: "Is there a free PagerDuty alternative?",
    a: "Yes. Pagerless is free for you and one backup with up to 3 apps, and calls you through your own Twilio account at Twilio's price. PagerDuty itself has a free plan for up to 5 users with one schedule. Grafana Cloud IRM is free for 3 active users.",
    title: "Free PagerDuty alternatives in 2026, with limits",
    description:
      "Free PagerDuty alternatives compared: Pagerless, PagerDuty's own free plan, Grafana Cloud IRM, incident.io Basic and others, with limits from vendor pages.",
    pager: ["FREE: YOU + BACKUP", "CALLS AT COST"],
    more: [
      {
        t: "table",
        caption: "Free tiers, from vendor pages, checked October 22, 2026",
        head: ["Tool", "Free tier"],
        rows: [
          ["Pagerless", "You + 1 backup, 3 apps; calls on your own Twilio"],
          ["PagerDuty Free", "Up to 5 users, 1 schedule, 100 SMS or calls a month"],
          ["Grafana Cloud IRM", "Up to 3 active users a month"],
          ["incident.io Basic", "1 schedule, single-team on-call"],
          ["FireHydrant", "Up to 10 responders; on-call (Signals) on paid plans"],
          ["Better Stack", "10 monitors, Slack and email alerts"],
        ],
      },
      { t: "p", text: "Details and sources: [PagerDuty alternatives](/alternatives/pagerduty)." },
    ],
    related: ["/alternatives/pagerduty", "/vs/pagerduty", "/pricing"],
  },
  {
    slug: "opsgenie-replacement",
    q: "What should I replace Opsgenie with?",
    a: "Atlassian ended Opsgenie sales on June 4, 2025 and shuts it down on April 5, 2027. Atlassian points customers to Jira Service Management or Compass. If you want something not tied to Jira, Pagerless is free for you and a backup, and PagerDuty, incident.io and Grafana Cloud IRM also have free tiers.",
    title: "Opsgenie replacement before the April 2027 shutdown",
    description:
      "Opsgenie shuts down on April 5, 2027. Your options: Jira Service Management, Compass, Pagerless, PagerDuty, incident.io or Grafana IRM, and how to move.",
    pager: ["OPSGENIE ENDS", "APRIL 5, 2027"],
    more: [
      {
        t: "p",
        text: "Data not migrated by April 5, 2027 is deleted, per Atlassian's migration page. Full list and steps: [Opsgenie alternatives](/alternatives/opsgenie).",
      },
      {
        t: "sources",
        items: [
          { label: "Atlassian: Opsgenie migration", url: "https://www.atlassian.com/software/opsgenie/migration" },
        ],
      },
    ],
    related: ["/alternatives/opsgenie", "/vs/opsgenie"],
  },
  {
    slug: "monitor-app-built-with-lovable",
    q: "How do I monitor an app I built with Lovable or Bolt?",
    a: "Add a small error-reporting snippet and an on-call service that explains problems in plain words. With Pagerless, ask your AI builder to add the pagerless/browser snippet with your key. When errors spike, you get a plain-words alert and the exact steps to revert in Lovable or Bolt.",
    title: "How to monitor an app built with Lovable or Bolt",
    description:
      "Monitor a Lovable or Bolt app in production: add one snippet, get plain-words alerts when it breaks, and follow exact steps to revert to a working version.",
    pager: ["LOVABLE SITE ERRORS", "REVERT IN HISTORY"],
    more: [
      {
        t: "code",
        lang: "js",
        code: `import { init } from "pagerless/browser";

init({ key: import.meta.env.VITE_PAGERLESS_KEY, service: "web" });`,
      },
      {
        t: "p",
        text: "Lovable and Bolt have no public API to roll back, so Pagerless shows the clicks instead and checks the errors stop. See [Lovable](/integrations/lovable) and [Bolt](/integrations/bolt).",
      },
    ],
    related: ["/solutions/vibe-coded-apps", "/integrations/lovable", "/integrations/bolt"],
  },
  {
    slug: "know-when-vercel-app-is-down",
    q: "How do I know when my Vercel app is down?",
    a: "Vercel does not page you when your app breaks. Add an error and heartbeat reporter plus an on-call service. With Pagerless, one Next.js instrumentation file reports errors and 5xx per route; a 5xx burst or silence wakes you, and you can roll back to the previous deployment with one tap.",
    title: "How to know when your Vercel app is down",
    description:
      "Get alerted when a Vercel app breaks: errors, 5xx bursts and silence from a Next.js instrumentation file, and one-tap rollback to the last good deployment.",
    pager: ["VERCEL: 5XX AT 3:08", "ROLL BACK? [YES]"],
    more: [{ t: "p", text: "Setup: [Next.js on Vercel](/integrations/nextjs-vercel)." }],
    related: ["/integrations/nextjs-vercel", "/integrations/vercel"],
  },
  {
    slug: "alert-when-stripe-payments-fail",
    q: "How do I get alerted when Stripe payments fail in my app?",
    a: "Report errors from your checkout code and treat payment failures as an outage. Pagerless does this by default: failing Stripe calls are tagged automatically by the Node SDK, and 3 or more payment errors that are at least 2% of payment requests always wake someone with a push, then a call.",
    title: "Get alerted when Stripe payments fail in your app",
    description:
      "How to get a phone alert when Stripe payments fail: Pagerless treats failing payments as a floor that always wakes someone, with the cause and the fix.",
    pager: ["PAYMENTS DOWN", "STRIPE 5XX: 14"],
    more: [
      {
        t: "p",
        text: "No SDK? Point a [Stripe webhook](/integrations/stripe) at Pagerless instead: several failed payments within 5 minutes wake someone. Details: [payments down alerts](/solutions/payments-down-alerts).",
      },
    ],
    related: ["/solutions/payments-down-alerts", "/docs/levels"],
  },
  {
    slug: "monitor-cron-jobs-free",
    q: "How can I monitor cron jobs for free?",
    a: "Have each run ping a check-in URL, and alert when a ping is late, missing or reports failure. Pagerless check-ins are free on its free plan: up to 200 jobs per app, cron or interval schedules in any time zone, with a message by default or a phone call for critical jobs.",
    title: "How to monitor cron jobs for free (with alerts)",
    description:
      "Monitor cron jobs for free: one ping per run, alerts for late, missed or failed runs, cron or interval schedules in any time zone, with Pagerless check-ins.",
    pager: ["NIGHTLY BACKUP", "MISSED 3:30 RUN"],
    more: [
      {
        t: "code",
        lang: "bash",
        code: `curl -X POST ${SITE.events}/v1/checkins/nightly-backup -H "Authorization: Bearer $PAGERLESS_KEY"`,
      },
      { t: "p", text: "More: [check-ins](/docs/check-ins), [cron to check-in tool](/tools/cron-check-in)." },
    ],
    related: ["/docs/check-ins", "/solutions/cron-job-monitoring", "/tools/cron-check-in"],
  },
  {
    slug: "roll-back-bad-deploy-at-night",
    q: "How do I roll back a bad deploy quickly at night?",
    a: "Have the alert carry the rollback. Pagerless links each error spike to the deploy before it and offers to undo it: tap Approve on your phone, confirm with Face ID, and it rolls back through your host's API on Vercel, Netlify, Cloudflare, Railway, Render, Fly.io, Heroku, AWS, Google Cloud and Azure.",
    title: "How to roll back a bad deploy quickly at night",
    description:
      "Roll back a bad deploy from your phone: Pagerless ties the errors to the deploy, offers undo, and rolls back through your host's API after Face ID.",
    pager: ["UNDO 3:08 UPDATE?", "APPROVE WITH FACE ID"],
    more: [
      {
        t: "p",
        text: "Which hosts support what: [fixes and approvals](/docs/fixes-and-approvals) and [integrations](/integrations).",
      },
    ],
    related: ["/docs/fixes-and-approvals", "/how-it-works"],
  },
  {
    slug: "what-is-on-call",
    q: "What does being on call mean for a software developer?",
    a: "Being on call means you are the person who responds if a production system breaks during a set period, including nights and weekends. An alerting tool reaches you by push, call or message; you acknowledge, fix or escalate. Good on-call wakes people only for problems that need a human now.",
    title: "What does being on call mean for developers?",
    description:
      "On call explained in plain words: what it means for a developer, how alerts reach you, acknowledgement and escalation, and how to keep it humane.",
    more: [
      {
        t: "p",
        text: "Related terms: [escalation policy](/glossary/escalation-policy), [acknowledgement](/glossary/acknowledgement), [alert fatigue](/glossary/alert-fatigue).",
      },
    ],
    related: ["/glossary/on-call", "/guides/on-call-for-small-teams"],
  },
  {
    slug: "on-call-for-one-person",
    q: "How do I set up on-call when I'm the only developer?",
    a: "Decide what deserves a call (app down, crash loop, error burst, payments failing), make everything else a message or a weekly summary, name one backup, and use a tool that calls your phone. Pagerless sets this up with one command and ships with those four rules built in.",
    title: "How to set up on-call when you're the only developer",
    description:
      "On-call for one developer: what should wake you, what can wait, who your backup is, and how to set it up in one command with Pagerless.",
    more: [{ t: "p", text: "Guide: [on-call for small teams](/guides/on-call-for-small-teams)." }],
    related: ["/solutions/solo-founders", "/guides/on-call-for-small-teams"],
  },
  {
    slug: "reduce-alert-fatigue",
    q: "How do I reduce alert fatigue?",
    a: "Alert on symptoms users feel, not every error; group duplicates into one problem; send non-urgent things as messages during the day; and review every page that woke someone. Pagerless automates the first three: grouping, baselines, and wake, tell or log levels, with four floors that always wake.",
    title: "How to reduce alert fatigue without missing outages",
    description:
      "Practical ways to reduce alert fatigue: alert on symptoms, group duplicates, use levels, review pages. How Pagerless automates them without missing outages.",
    more: [
      {
        t: "p",
        text: "More: [alert noise reduction](/solutions/alert-noise-reduction), [alert fatigue](/glossary/alert-fatigue).",
      },
    ],
    related: ["/solutions/alert-noise-reduction", "/glossary/alert-fatigue"],
  },
  {
    slug: "cloudwatch-alarm-phone-call",
    q: "How do I get a phone call from an AWS CloudWatch alarm?",
    a: "CloudWatch alarms publish to SNS, which can't call you by itself. Subscribe the SNS topic to an on-call service. With Pagerless, add the HTTPS subscription with ?wake= and your alarm-name pattern: matching alarms push, then call you after 5 minutes, and the alarm's OK state closes the problem.",
    title: "Get a phone call from an AWS CloudWatch alarm",
    description:
      "Turn AWS CloudWatch alarms into phone calls: subscribe SNS to Pagerless, choose which alarms wake you by name, and let OK close the problem.",
    pager: ["RDS CPU ALARM", "CALLING YOU NOW"],
    more: [{ t: "p", text: "Setup: [AWS CloudWatch alarms](/integrations/aws-cloudwatch)." }],
    related: ["/integrations/aws-cloudwatch", "/solutions/aws"],
  },
  {
    slug: "do-i-need-pagerduty",
    q: "Do I need PagerDuty for a small app?",
    a: "Usually not. PagerDuty is built for teams with rotations, schedules and formal incident roles. A small app with one or two people needs reliable alerts, a phone call for real outages and a backup. Pagerless covers that for free; PagerDuty's own free plan is another option.",
    title: "Do you need PagerDuty for a small app?",
    description:
      "When a small app needs PagerDuty and when it doesn't: what one or two people need from on-call, and lighter options including Pagerless and PagerDuty Free.",
    more: [{ t: "p", text: "Compare: [Pagerless vs PagerDuty](/vs/pagerduty)." }],
    related: ["/vs/pagerduty", "/solutions/small-teams"],
  },
  {
    slug: "sentry-or-pagerduty",
    q: "Do I need Sentry or an on-call tool like PagerDuty?",
    a: "They do different jobs. Sentry tracks and helps debug errors; its free plan alerts by email only and it doesn't call your phone. On-call tools decide who to wake and reach them by push and phone. Many teams use both; Pagerless adds diagnosis and one-tap undo to the on-call side.",
    title: "Sentry or an on-call tool: which do you need?",
    description:
      "Sentry vs on-call tools like PagerDuty or Pagerless: error tracking versus waking a person, what each does, and when to use both together.",
    more: [
      {
        t: "p",
        text: "You can also send Sentry's alerts into Pagerless: [Sentry to Pagerless](/integrations/sentry). Compare: [Pagerless vs Sentry alerts](/vs/sentry).",
      },
    ],
    related: ["/vs/sentry", "/answers/uptime-vs-error-alerting"],
  },
  {
    slug: "alert-when-app-goes-silent",
    q: "How do I get alerted when my app stops responding entirely?",
    a: "Use heartbeats: the app sends a small signal every minute, and an alert fires when they stop. Pagerless SDKs send one every 60 seconds automatically, and 5 minutes without one is a floor: it always wakes someone, with a push and then a phone call.",
    title: "Alert when your app goes silent (heartbeats)",
    description:
      "Catch a dead app, not just errors: heartbeats every 60 seconds, and 5 minutes of silence always wakes someone with Pagerless.",
    pager: ["APP SILENT 5 MIN", "FLOOR: WAKING YOU"],
    more: [
      {
        t: "p",
        text: "More: [heartbeat monitoring](/glossary/heartbeat-monitoring), [levels and floors](/docs/levels).",
      },
    ],
    related: ["/glossary/heartbeat-monitoring", "/docs/levels"],
  },
  {
    slug: "ai-incident-response-tools",
    q: "Are there AI tools that diagnose production incidents?",
    a: "Yes. Several incident tools now add AI. Pagerless uses Claude to explain each problem in plain words from scrubbed samples and recent deploys, pick how loud the alert should be within fixed rules, and propose a fix such as undoing the last deploy, which waits for your approval.",
    title: "AI tools that diagnose production incidents",
    description:
      "How AI helps with production incidents: plain-words diagnosis, alert levels and fix proposals, and the guardrails Pagerless puts around its AI helper.",
    more: [{ t: "p", text: "Guardrails: [the AI helper](/docs/ai-helper)." }],
    related: ["/docs/ai-helper", "/mcp-server"],
  },
  {
    slug: "let-ai-agent-fix-production",
    q: "Can my AI coding agent fix production errors?",
    a: "It can help, with guardrails. Through the Pagerless MCP server, an agent like Claude Code or Cursor can read a production problem, propose a fix, ask you a yes/no question and verify the result. It never acts on production directly: your rules and a passkey approval decide.",
    title: "Can an AI coding agent fix production errors?",
    description:
      "Let Claude Code, Cursor or another agent work production problems through the Pagerless MCP server, with policy and passkey approvals in charge.",
    pager: ["AGENT PROPOSES UNDO", "APPROVE? [YES]"],
    more: [{ t: "p", text: "Setup: [MCP server](/mcp-server)." }],
    related: ["/mcp-server", "/docs/fixes-and-approvals"],
  },
  {
    slug: "monitor-cloudflare-workers-errors",
    q: "How do I get alerts for Cloudflare Workers errors?",
    a: "Wrap your Worker's default export with withPagerless from the pagerless npm package and store the key with wrangler secret put. Errors from fetch, scheduled and queue handlers are reported and re-thrown unchanged, and Pagerless can undo a bad Worker version with one tap.",
    title: "How to get alerts for Cloudflare Workers errors",
    description:
      "Alerts for Cloudflare Workers: wrap the export with withPagerless, store the key with wrangler, and undo a bad Worker version with one tap.",
    more: [{ t: "p", text: "Setup: [Cloudflare Workers](/integrations/cloudflare-workers)." }],
    related: ["/integrations/cloudflare-workers", "/integrations/hono-cloudflare-workers"],
  },
  {
    slug: "on-call-without-rotation",
    q: "Can I do on-call without a rotation schedule?",
    a: "Yes, for small teams. Use an escalation order instead: the first person gets the alert, and if they don't answer within a few minutes, the next person does. Pagerless works this way, with the first person called after 5 minutes without a tap and the next person after that.",
    title: "On-call without a rotation schedule: does it work?",
    description:
      "On-call without rotations: how an escalation order works for small teams, when you outgrow it, and how Pagerless handles it.",
    more: [{ t: "p", text: "When you need rotations: [Pagerless vs PagerDuty](/vs/pagerduty)." }],
    related: ["/solutions/small-teams", "/glossary/escalation-policy"],
  },
  {
    slug: "uptime-vs-error-alerting",
    q: "Is uptime monitoring enough, or do I need error alerting?",
    a: "Uptime monitoring checks from outside that a URL answers. It misses failing checkouts, broken background jobs and errors behind login. Error alerting watches from inside the app. Most apps need both signals; Pagerless covers the inside, plus heartbeats that catch a dead app.",
    title: "Uptime monitoring vs error alerting: do you need both?",
    description:
      "What uptime checks catch, what they miss (failing payments, jobs, errors behind login), and why in-app error alerting plus heartbeats closes the gap.",
    more: [{ t: "p", text: "Compare: [Pagerless vs Better Stack](/vs/better-stack)." }],
    related: ["/vs/better-stack", "/answers/alert-when-app-goes-silent"],
  },
];

export const ANSWERS = A_LIST;

export const answerPages: Page[] = A_LIST.map((x) => ({
  path: `/answers/${x.slug}`,
  family: "answers",
  title: x.title,
  description: x.description,
  h1: x.q,
  eyebrow: "Answer",
  lede: x.a,
  ...(x.pager ? { pager: { lines: x.pager, tone: "amber" as const } } : {}),
  updated: U,
  kind: "Article",
  summary: x.a,
  related: x.related,
  blocks: [...x.more, { t: "faq", items: [{ q: x.q, a: x.a }] }],
}));

export const answersHub: Page = {
  path: "/answers",
  family: "answers",
  title: "On-call answers: short, sourced, plain-words replies",
  description:
    "Short answers to common on-call questions: phone calls when your app is down, free PagerDuty alternatives, cron monitoring, Opsgenie shutdown and more.",
  h1: "Answers",
  eyebrow: "Questions people ask",
  lede: "Each page answers one question in a paragraph, then shows the detail.",
  kind: "CollectionPage",
  updated: U,
  summary: "Short answers to common on-call questions.",
  blocks: [{ t: "cards", items: A_LIST.map((x) => ({ href: `/answers/${x.slug}`, title: x.q, text: x.title })) }],
};
