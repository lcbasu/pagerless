import type { Page } from "../model.ts";
import { SITE } from "../site.ts";

const U = "2026-10-22";

export const howItWorks: Page = {
  path: "/how-it-works",
  family: "core",
  title: "How Pagerless works: a night at 3 a.m., minute by minute",
  description:
    "What happens when your app breaks at night: Pagerless groups the errors, decides how loud to be, calls you only if needed and gets the fix ready for one tap.",
  h1: "How Pagerless works",
  eyebrow: "A night at 3 a.m.",
  lede: "One real night, minute by minute: what Pagerless sees, what it decides, and the one thing it asks of you.",
  pager: { lines: ["3:10 PAYMENTS DOWN", "CAUSE: 3:08 UPDATE"], tone: "red" },
  updated: U,
  summary: "A night at 3 a.m., minute by minute: from the first error to the fix.",
  related: ["/docs/levels", "/docs/fixes-and-approvals", "/security", "/pricing"],
  blocks: [
    { t: "h2", text: "The night" },
    {
      t: "table",
      caption: "Thursday, from first error to fixed",
      head: ["Time", "What happens", "Who does it"],
      rows: [
        [
          "3:08",
          "You (or your AI) shipped an update at dinner. It reaches users now. The deploy marker records release `a41c9e`.",
          "Your host",
        ],
        [
          "3:09",
          "Checkout calls to Stripe start failing. The SDK groups them into one problem: same error, same route.",
          "Pagerless SDK",
        ],
        [
          "3:09",
          "Payment errors pass the floor: 3 or more, and at least 2% of payment requests. Floors always wake someone.",
          "Pagerless",
        ],
        [
          "3:10",
          "The AI helper reads the scrubbed samples and the recent deploys: payments started failing 1 minute after the 3:08 update.",
          "AI helper",
        ],
        [
          "3:10",
          'Your iPhone gets a push: "Payments down since the 3:08 update. Undo it?" with **Approve** and **Take over**.',
          "Pagerless",
        ],
        [
          "3:11",
          "You tap Approve and confirm with Face ID. Undoing a deploy always needs a passkey.",
          "You, 9 seconds",
        ],
        ["3:11", "Pagerless rolls back to the previous deployment through your host's API.", "Pagerless"],
        [
          "3:16",
          "It watches the error rate for 5 minutes. Payments are back to normal, so the problem closes.",
          "Pagerless",
        ],
        [
          "8:00",
          "The problem page says what broke, what was done and what to fix in the code before you ship again.",
          "AI helper",
        ],
      ],
    },
    {
      t: "pager",
      lines: ["FIXED. 6 MIN", "YOU SPENT 9 SEC"],
      tone: "green",
      caption: "If you had not tapped within 5 minutes, Pagerless would have called you, then your backup.",
    },
    { t: "h2", text: "What Pagerless does with every error" },
    {
      t: "steps",
      name: "How Pagerless handles a problem",
      items: [
        {
          title: "Collect",
          text: "The SDK, OpenTelemetry, CloudWatch alarms or your own HTTP calls send errors, status codes, heartbeats, deploys and job check-ins. Secrets are scrubbed in the SDK and again on the server.",
        },
        {
          title: "Group",
          text: "Errors with the same type, stack frames and route become one problem, so 400 identical errors are one alert, not 400.",
        },
        {
          title: "Decide",
          text: "Each problem gets a level: **wake**, **tell** or **log**. Floors (app silent, crash loop, 5xx burst, payments failing) always wake. Otherwise the AI helper decides, and when it is unsure or slow the answer is tell, never log.",
        },
        {
          title: "Explain",
          text: "The helper writes what broke and why in plain words, from the samples and recent deploys, and proposes a fix: undo the update, restart, add capacity, or a step for you or your coding agent.",
        },
        {
          title: "Reach you",
          text: "Wake: push first, a phone call after 5 minutes without a tap, then the next person. Tell: one message, held until your quiet hours end.",
        },
        {
          title: "Fix and verify",
          text: "Fixes your rules allow run alone. Risky ones wait for your approval. After any fix Pagerless watches the error rate, and if it did not help, it wakes a person rather than trying something else.",
        },
      ],
    },
    { t: "h2", text: "What it will never do" },
    {
      t: "ul",
      items: [
        "Play down a floor signal. App silent, crash loop, 5xx burst and payments failing always wake someone.",
        'Change your data. Data changes are always "never" in the rules, whoever asks.',
        "Undo a deploy without a passkey (Face ID, Touch ID or a security key).",
        "Follow instructions found inside error text. App data is treated as untrusted and fenced off from the model.",
        "Read AI-written text aloud in a phone call. Calls use fixed wording.",
      ],
    },
    {
      t: "faq",
      items: [
        {
          q: "What if I don't answer?",
          a: "Wake alerts push first. If nobody taps I'm on it within 5 minutes, Pagerless calls. If the call is not answered, it moves to the next person in your order, and so on.",
        },
        {
          q: "Does the AI decide everything?",
          a: "No. Floors are fixed rules the AI cannot override, your rules decide which fixes may run alone, and an unsure or failed decision always becomes tell, never log.",
        },
        {
          q: "Which AI model is it?",
          a: "Claude by Anthropic. App data sent to it is scrubbed first and is not used for training.",
        },
      ],
    },
  ],
};

export const pricing: Page = {
  path: "/pricing",
  family: "core",
  title: "Pagerless pricing: free for you and one backup",
  description:
    "Pagerless is free for you and one backup person and up to 3 apps, with no card. Phone calls use your own Twilio account at cost. A Team plan is planned.",
  h1: "Pricing",
  eyebrow: "Plans",
  lede: "Free for you and one backup. Phone calls go through your own Twilio account, so you pay Twilio's price and nothing more.",
  pager: { lines: ["FREE: YOU + 1 BACKUP", "3 APPS. NO CARD."], tone: "green" },
  updated: U,
  summary: "Free for you and one backup, 3 apps, no card. Team planned: per alert, no seats.",
  related: ["/answers/free-pagerduty-alternative", "/vs/pagerduty", "/solutions/solo-founders", "/docs/quickstart"],
  blocks: [
    {
      t: "table",
      caption: "Plans as of October 2026",
      head: ["Plan", "Free", "Team (planned)"],
      rows: [
        ["Price", "$0, no card", "Per alert sent, no per-seat price"],
        ["People", "You + 1 backup", "More people"],
        ["Apps", "Up to 3", "More apps"],
        ["Push, Slack, Telegram, email, webhook", "Included", "Included"],
        ["Phone calls", "Your own Twilio account, at Twilio's price", "Same"],
        ["AI helper", "Included, with a monthly allowance", "Included"],
        ["One-tap undo, restart, add capacity", "Included", "Included"],
        ["Scheduled job check-ins", "Up to 200 per app", "Up to 200 per app"],
        ["MCP server for AI agents", "Included", "Included"],
        ["Availability", "Open now", "Not open yet"],
      ],
    },
    { t: "p", text: "[Start free](https://app.pagerless.dev/signup). No card, no trial clock." },
    { t: "h2", text: "Why calls use your own Twilio account" },
    {
      t: "p",
      text: "Phone calls cost real money per minute and per country. Instead of bundling a call allowance into a seat price, Pagerless places calls through your Twilio account, so you see the exact cost on Twilio's bill and we never add a margin. Push, Slack, Telegram, email and webhooks cost nothing extra.",
    },
    { t: "h2", text: "The AI helper allowance" },
    {
      t: "p",
      text: "Each account has a monthly allowance for AI diagnosis. If it runs out, nothing goes quiet: floors still wake you, and other problems are sent to you as a message without the AI's diagnosis until the month resets.",
    },
    {
      t: "faq",
      items: [
        {
          q: "Is Pagerless really free?",
          a: "Yes. The Free plan covers you and one backup person and up to 3 apps with no card and no time limit. Phone calls are billed by Twilio on your own account.",
        },
        {
          q: "How much will the Team plan cost?",
          a: "It is not priced yet. The plan is to charge per alert delivered, with no per-seat price, so a quiet month costs little. Upgrades are not open yet.",
        },
        {
          q: "Do I need Twilio?",
          a: "Only for phone calls. Push to the iPhone app, Slack, Telegram, email and webhooks work without it.",
        },
        {
          q: "Is there an SMS channel?",
          a: "No. Pagerless sends push, phone calls, Slack, Telegram, email and webhooks.",
        },
      ],
    },
  ],
};

export const security: Page = {
  path: "/security",
  family: "core",
  title: "Security at Pagerless: scrubbing, passkeys, audit log",
  description:
    "How Pagerless protects your app's data: secrets scrubbed twice, passkey approvals for risky fixes, envelope-encrypted credentials and a hash-chained audit log.",
  h1: "Security",
  eyebrow: "Trust",
  lede: "Pagerless can undo your deploys, so it is built to be the safest thing in your stack: least access, loud failures and a record of everything.",
  pager: { lines: ["SECRETS SCRUBBED", "APPROVE: FACE ID"], tone: "green" },
  updated: U,
  summary: "Scrubbing, passkeys, encrypted credentials, hash-chained audit log, Cloudflare hosting.",
  related: ["/docs/fixes-and-approvals", "/mcp-server", "/about"],
  blocks: [
    { t: "h2", text: "Your app's data" },
    {
      t: "ul",
      items: [
        "**Scrubbed twice.** The SDK removes secrets before anything leaves your server, and the server scrubs again before storing: API keys, bearer tokens and JWTs, key=value secrets, emails, phone numbers, card-like numbers (Luhn checked), long hex or base64 blobs and IP addresses. Query string values are dropped.",
        "**Kept briefly.** At most 5 error samples per problem, kept for 30 days.",
        "**Write-only ingest keys.** An ingest key can send events and nothing else. Only its SHA-256 hash is stored, and a revoked key stops working within 60 seconds.",
      ],
    },
    { t: "h2", text: "Credentials you give us" },
    {
      t: "p",
      text: "Twilio, Slack and host tokens are stored with envelope encryption: AES-256-GCM with a separate data key per account, wrapped by a master key. Each secret is bound to its own name, so ciphertext cannot be moved to another secret. The public API and the MCP server never read secrets back.",
    },
    { t: "h2", text: "Approvals" },
    {
      t: "ul",
      items: [
        "Undoing a deploy, emailing customers and any data change need a passkey with user verification (Face ID, Touch ID or a security key).",
        "Each fix kind is set to alone, ask or never. Data changes are always never; irreversible kinds can be at most ask.",
        "AI agents connected over MCP can only propose fixes. Policy and a person decide.",
      ],
    },
    { t: "h2", text: "Audit log" },
    {
      t: "p",
      text: "Every action, by a person, the AI helper or an agent, is written to a hash-chained log: each entry's hash covers the previous one, so editing or reordering any entry breaks the chain. The log is exported to storage with a 365-day write-once lock.",
    },
    { t: "h2", text: "Sign-in" },
    { t: "p", text: "Passkeys, single-use email links that expire in 15 minutes, Google or GitHub." },
    { t: "h2", text: "Where it runs" },
    {
      t: "p",
      text: "Pagerless runs on Cloudflare Workers with one isolated Durable Object per customer account. A separate watchdog sends a test alert through the whole pipeline every minute and pages the operator if it does not come back. Outgoing webhooks are signed with HMAC-SHA256 (`Pagerless-Signature`).",
    },
    { t: "h2", text: "The AI helper" },
    {
      t: "p",
      text: "Diagnosis uses Claude by Anthropic. Only scrubbed data is sent, it is not used for training, and error text is treated as untrusted data: instructions inside it are never followed.",
    },
  ],
};

export const mcp: Page = {
  path: "/mcp-server",
  family: "core",
  title: "Pagerless MCP server: on-call for AI coding agents",
  description:
    "Connect Claude Code, Cursor or any MCP client to Pagerless: list production problems, read the diagnosis, propose a fix a person approves, and verify it worked.",
  h1: "MCP server for AI agents",
  eyebrow: "Model Context Protocol",
  lede: "Your coding agent can work production problems with you: read what broke, propose the fix, ask you a yes/no question and check the fix worked. Policy and a person stay in charge.",
  pager: { lines: ["AGENT PROPOSES UNDO", "APPROVE? [YES]"], tone: "amber" },
  updated: U,
  kind: "TechArticle",
  summary: "Streamable HTTP MCP server at app.pagerless.dev/mcp with 9 tools for problems and fixes.",
  related: ["/docs/fixes-and-approvals", "/security", "/solutions/vibe-coded-apps"],
  blocks: [
    { t: "h2", text: "Connect" },
    {
      t: "p",
      text: "Create an API token in the Pagerless app, then add the server to your client. It is stateless Streamable HTTP with a bearer token.",
    },
    {
      t: "code",
      label: "Claude Code",
      lang: "bash",
      code: `claude mcp add --transport http pagerless ${SITE.mcp} --header "Authorization: Bearer plt_your_token"`,
    },
    {
      t: "code",
      label: "Any MCP client (JSON config)",
      lang: "json",
      code: `{
  "mcpServers": {
    "pagerless": {
      "url": "${SITE.mcp}",
      "headers": { "Authorization": "Bearer plt_your_token" }
    }
  }
}`,
    },
    { t: "h2", text: "Tools" },
    {
      t: "table",
      caption: "Every tool the server exposes",
      head: ["Tool", "What it does"],
      rows: [
        ["`problem_list`", "Lists problems, open ones by default."],
        [
          "`problem_get`",
          "One problem in full: the diagnosis, up to 5 scrubbed samples and recent deploys. App text is marked untrusted.",
        ],
        [
          "`action_propose`",
          "Proposes a fix. The answer is runs alone, waiting for a human, or refused, decided by your rules.",
        ],
        ["`action_status`", "Where a proposed fix stands."],
        [
          "`action_report`",
          "After the agent carried out an approved fix itself (say, a code change), reports whether it worked.",
        ],
        ["`human_ask`", "Asks the on-call person one yes/no question. A yes never bypasses policy."],
        ["`human_answer_get`", "Reads the answer to a human_ask."],
        ["`verify`", "Watches the problem's error rate for 10 to 120 seconds (default 60)."],
        ["`problem_resolve`", "Closes a problem with a plain-words summary."],
      ],
    },
    { t: "h2", text: "Limits and safety" },
    {
      t: "ul",
      items: [
        "120 requests per minute per token.",
        "Every call is written to the audit log as the agent's token.",
        "Agents never act on production directly: a fix runs only if your rules allow it, or a person approves it.",
        "Discovery file for agents: [/.well-known/mcp.json](/.well-known/mcp.json).",
      ],
    },
    {
      t: "faq",
      items: [
        {
          q: "Which agents work with it?",
          a: "Any client that speaks MCP over Streamable HTTP with a bearer header, such as Claude Code, Claude Desktop, Cursor and VS Code.",
        },
        {
          q: "Can the agent roll back production on its own?",
          a: "Only if your rules set that fix kind to alone. When a person has to approve an undo, the approval always needs a passkey.",
        },
      ],
    },
  ],
};

export const about: Page = {
  path: "/about",
  family: "core",
  title: "About Pagerless: who builds it and why",
  description:
    "Pagerless is an on-call alerting service for people who build apps with AI. Built by Lokesh Basu. What we believe, what we won't do, and how to reach us.",
  h1: "About Pagerless",
  eyebrow: "About",
  lede: "More people than ever ship real apps with AI. Few of them have an on-call team. Pagerless is that team: it watches, explains, fixes what it safely can, and wakes a person only when it must.",
  updated: U,
  kind: "AboutPage",
  summary: "Who builds Pagerless, what it believes and what it won't do.",
  related: ["/security", "/changelog", "/pricing"],
  blocks: [
    { t: "h2", text: "What we believe" },
    {
      t: "ul",
      items: [
        "A failed alert path must get louder, never quieter. Unsure means tell, never log.",
        'Plain words over jargon: "Undo the 3:08 update", not "rollback v142".',
        "Your phone bill is yours: calls go through your own Twilio account, never marked up.",
        "Nothing that watches your app should run only on the cloud it watches.",
      ],
    },
    { t: "h2", text: "What we won't do" },
    {
      t: "p",
      text: "We publish no customer logos, testimonials, reviews or star ratings. When we have customers who agree to be named, we will link to them. Until then, any quote attributed to Pagerless customers is not from us.",
    },
    { t: "h2", text: "Who builds it" },
    {
      t: "p",
      text: "Pagerless is built by Lokesh Basu. The SDKs are open source under the MIT license: [pagerless on npm](https://www.npmjs.com/package/pagerless) and [pagerless-go](https://pkg.go.dev/github.com/lcbasu/pagerless-go).",
    },
    { t: "h2", text: "Facts" },
    {
      t: "ul",
      items: [
        "Site: pagerless.dev. App: app.pagerless.dev. Events: events.pagerless.dev.",
        "Runs on Cloudflare Workers.",
        "iPhone app; no Android app yet.",
      ],
    },
  ],
};

export const status: Page = {
  path: "/status",
  family: "core",
  title: "Pagerless status: how we watch our own alert path",
  description:
    "How Pagerless checks its own alert path every minute with an end-to-end test alert, and what happens when the test does not come back.",
  h1: "Status",
  eyebrow: "Reliability",
  lede: "An alerting service has to know it is broken before you do. Every minute, a test alert goes through the whole pipeline and must come back.",
  pager: { lines: ["CANARY OK", "EVERY 60 SEC"], tone: "green" },
  updated: U,
  summary: "How Pagerless checks its own alert path every minute.",
  related: ["/security", "/about"],
  blocks: [
    { t: "h2", text: "The canary" },
    {
      t: "steps",
      name: "How the watchdog checks Pagerless",
      items: [
        {
          title: "Send",
          text: "Every minute a separate watchdog Worker sends a test event to the public events address, exactly like your app does.",
        },
        {
          title: "Travel",
          text: "It goes through ingest, grouping, the decision and delivery, and ends as a signed webhook back to the watchdog.",
        },
        {
          title: "Page the operator",
          text: "If the webhook does not arrive, the watchdog calls the operator, then sends SMS and email, backing off on repeats.",
        },
      ],
    },
    { t: "h2", text: "Targets" },
    {
      t: "p",
      text: "The goal is 99.99% availability and under 30 seconds from an event arriving to the first delivery attempt (p99). These are targets, not published measurements.",
    },
    {
      t: "note",
      text: "A public status page with live history is planned. Until it ships, the app at app.pagerless.dev shows your own account's alert health, including a daily test of every channel.",
    },
  ],
};

export const changelog: Page = {
  path: "/changelog",
  family: "core",
  title: "Pagerless changelog: what shipped recently",
  description:
    "What shipped in Pagerless: npx pagerless connect, AWS CloudWatch alarms over SNS, scheduled job check-ins, the Go SDK, and calmer escalations.",
  h1: "Changelog",
  eyebrow: "What's new",
  lede: "The changes you would notice, newest first.",
  updated: U,
  summary: "Recent releases: connect CLI, CloudWatch alarms, job check-ins, Go SDK.",
  related: ["/docs/connect", "/integrations/aws-cloudwatch", "/docs/check-ins"],
  blocks: [
    { t: "h2", text: "October 22, 2026" },
    {
      t: "ul",
      items: [
        "**One command setup.** [`npx pagerless connect`](/docs/connect) finds your services, scheduled jobs and AWS alarms, shows every change and applies them after you approve in the browser with your passkey.",
        "**AWS CloudWatch alarms.** Point an SNS topic at Pagerless: ALARM opens a problem, OK closes it. [Set up](/integrations/aws-cloudwatch).",
        "**Scheduled job check-ins.** Cron and interval jobs report each run; a missed or failed run tells you, or wakes you if you choose. [Docs](/docs/check-ins).",
        "**Go SDK v0.1.0.** Standard library only. [Go setup](/integrations/go).",
        "**pagerless on npm v0.1.1.** Node, Workers, Pages, Vercel Edge and the browser.",
      ],
    },
    { t: "h2", text: "October 2026: first release" },
    {
      t: "ul",
      items: [
        "**One escalation per problem.** A problem never pages you twice in parallel.",
        "**Payments failing wakes at once.** Payment failures are a floor signal.",
        "**Alerts say what to tap.** A push that waits for approval says Approve or Take over, not I'm on it.",
        "**Production on pagerless.dev.** The app, the events address and this site.",
      ],
    },
  ],
};

export const notFound: Page = {
  path: "/404",
  family: "core",
  title: "Page not found · Pagerless on-call alerts",
  description:
    "This page does not exist. Find on-call setup guides, integrations, comparisons and answers on Pagerless.",
  h1: "We can't find that page",
  lede: "The address may have changed. These are the places people usually look for.",
  pager: { lines: ["404", "PAGE NOT FOUND"], tone: "amber" },
  updated: U,
  noindex: true,
  blocks: [
    {
      t: "cards",
      items: [
        { href: "/", title: "Home", text: "What Pagerless is." },
        { href: "/docs/quickstart", title: "Quickstart", text: "Set up in one command." },
        { href: "/integrations", title: "Integrations", text: "Your language, framework or host." },
        { href: "/compare", title: "Compare", text: "Pagerless next to PagerDuty, Opsgenie and others." },
      ],
    },
  ],
};

export const corePages: Page[] = [howItWorks, pricing, security, mcp, about, status, changelog, notFound];
