import type { Block, Page, Tone } from "../model.ts";
import { SITE } from "../site.ts";

const U = "2026-10-22";

type Sol = {
  slug: string;
  title: string;
  description: string;
  h1: string;
  lede: string;
  pager: [string, string];
  tone?: Tone;
  blocks: Block[];
  related: string[];
};

const S: Sol[] = [
  {
    slug: "vibe-coded-apps",
    title: "On-call for apps built with AI: Lovable, Bolt, Cursor",
    description:
      "You built it with Lovable, Bolt, Replit, Cursor or Claude Code. Pagerless watches it in production, explains what broke in plain words and helps you undo it.",
    h1: "On-call for apps you built with AI",
    lede: "You shipped a real app without being an ops team. Pagerless is the ops team: it watches, explains in plain words, and wakes you only when it must.",
    pager: ["SIGNUPS FAILING", "SINCE 9:40 CHANGE"],
    related: ["/integrations/lovable", "/integrations/replit", "/mcp-server", "/docs/quickstart"],
    blocks: [
      { t: "h2", text: "Why apps built with AI need this" },
      {
        t: "ul",
        items: [
          "Changes ship fast and in big pieces, so a break is usually caused by the last change. Pagerless ties errors to the deploy right before them.",
          'Error messages are written for engineers. Pagerless says what broke in plain words: "Signups fail since the 9:40 change: the email service rejects the new sender."',
          "You may not know how to roll back. On hosts with an API, Pagerless does it with one tap; on Lovable, Bolt and Replit it shows the exact clicks.",
        ],
      },
      { t: "h2", text: "Set it up by asking your AI" },
      { t: "p", text: "In Cursor, Claude Code or any coding agent, say:" },
      { t: "code", lang: "text", code: "Run npx pagerless connect in this repo and follow what it asks." },
      {
        t: "p",
        text: "On Lovable or Bolt, ask it to add Pagerless's browser snippet and paste your key; see [Lovable](/integrations/lovable) and [Bolt](/integrations/bolt).",
      },
      { t: "h2", text: "Let your coding agent fix it" },
      {
        t: "p",
        text: "Connect your agent to the [Pagerless MCP server](/mcp-server). It can read the problem, propose a fix and check it worked. Your rules and your Face ID stay in charge.",
      },
    ],
  },
  {
    slug: "solo-founders",
    title: "On-call for solo founders: sleep, and still catch outages",
    description:
      "One person, one app, no on-call rotation. Pagerless is free for you and one backup, wakes you only for real outages and gets the fix ready.",
    h1: "On-call for solo founders",
    lede: "You are the whole on-call rotation. Pagerless makes that survivable: quiet by default, loud for the four things that really matter, and one tap to fix.",
    pager: ["7 PROBLEMS THIS WEEK", "YOU WERE NEEDED 1"],
    tone: "green",
    related: ["/pricing", "/answers/best-on-call-tool-for-solo-developer", "/solutions/payments-down-alerts"],
    blocks: [
      { t: "h2", text: "What a week looks like" },
      {
        t: "table",
        caption: "How problems are handled for one person",
        head: ["Problem", "Level", "What you get"],
        rows: [
          ["A bot hits a dead URL 300 times", "Log", "Nothing. It appears in Sunday's email."],
          ["A new error on the settings page", "Tell", "One message in the morning, after quiet hours."],
          ["Stripe calls failing after a deploy", "Wake", "A push now, a call in 5 minutes, undo ready."],
        ],
      },
      { t: "h2", text: "Your backup" },
      {
        t: "p",
        text: "Free includes one backup: a co-founder, a friend, a contractor. If you don't answer a wake alert within 5 minutes of the call, they get it. On holiday, put them first.",
      },
      { t: "h2", text: "Cost" },
      {
        t: "p",
        text: "Free for you and one backup, up to 3 apps. Phone calls bill on your own Twilio account at Twilio's price.",
      },
    ],
  },
  {
    slug: "small-teams",
    title: "On-call for small teams without a rotation tool",
    description:
      "On-call for teams of two to ten: an escalation order instead of schedules, alerts that explain themselves, and fixes anyone on the team can approve.",
    h1: "On-call for small teams",
    lede: "Small teams don't need an incident command system. They need the right person woken, with enough context to fix it in minutes.",
    pager: ["CALLING MAYA NOW", "THEN SAM IN 5 MIN"],
    tone: "red",
    related: ["/vs/pagerduty", "/docs/alert-channels", "/integrations/slack"],
    blocks: [
      { t: "h2", text: "How it works for a team" },
      {
        t: "ul",
        items: [
          "Each person has a place in the escalation order (0 to 10). Wake goes to the first, then the next after 5 minutes without an answer.",
          "Tell alerts go to the first person who can be reached, or to a Slack or Telegram channel.",
          "Anyone signed in can approve a fix; undoing a deploy needs their passkey.",
          "Everyone gets a weekly email: problems, what the helper fixed, and how many seconds people spent.",
        ],
      },
      {
        t: "note",
        text: "Pagerless has no rotation schedules yet. If you need weekly rotations across many people, [PagerDuty](/vs/pagerduty) or [incident.io](/vs/incident-io) fit better today.",
      },
      { t: "h2", text: "Plans" },
      {
        t: "p",
        text: "Free covers two people. A Team plan for more people is planned, priced per alert sent rather than per seat; it is not open yet.",
      },
    ],
  },
  {
    slug: "shopify-apps",
    title: "Alerts for Shopify apps: webhooks, billing and checkout",
    description:
      "Pagerless for Shopify app developers: catch failing webhooks, billing and API calls in your Remix or React Router app, and get called before merchants notice.",
    h1: "On-call for Shopify apps",
    lede: "Merchants notice before you do when a Shopify app breaks. Pagerless notices first.",
    pager: ["SHOP APP: WEBHOOKS", "500 SINCE 2:14"],
    tone: "red",
    related: ["/integrations/remix", "/solutions/payments-down-alerts", "/integrations/railway"],
    blocks: [
      { t: "h2", text: "Set up" },
      {
        t: "p",
        text: "`npx pagerless connect` recognises apps built on Shopify's Remix or React Router template and adds one import to the server entry. Or do it by hand:",
      },
      { t: "code", lang: "ts", code: 'import "pagerless/auto"; // app/entry.server.tsx' },
      { t: "h2", text: "What it watches" },
      {
        t: "ul",
        items: [
          "5xx bursts on your webhook and app routes (a floor: always wakes).",
          'Failing outbound calls, tagged by service, so "Stripe failing" reads differently from "your database is down".',
          "Silence: no heartbeat for 5 minutes wakes you.",
          "Crash loops after a deploy, with one-tap undo on hosts like Railway, Render, Fly.io and Heroku.",
        ],
      },
    ],
  },
  {
    slug: "saas-on-vercel-supabase",
    title: "Alerts for SaaS on Vercel and Supabase, with rollback",
    description:
      "On-call for a SaaS on Vercel and Supabase: Next.js errors, failing database calls and payments, one-tap Vercel rollback and Supabase restart.",
    h1: "SaaS on Vercel and Supabase",
    lede: "The most common stack for new SaaS. Pagerless covers both halves: roll back the deploy on Vercel, restart or add compute on Supabase.",
    pager: ["DB CALLS TIMING OUT", "RESTART SUPABASE?"],
    tone: "amber",
    related: ["/integrations/nextjs-vercel", "/integrations/supabase", "/integrations/vercel"],
    blocks: [
      { t: "h2", text: "Set up" },
      { t: "code", lang: "bash", code: SITE.connect },
      {
        t: "p",
        text: "It adds the Next.js instrumentation file and puts the key in Vercel. Then connect Vercel and Supabase in the app with access tokens so fixes can run.",
      },
      { t: "h2", text: "Who's to blame, in plain words" },
      {
        t: "p",
        text: 'Calls to Supabase are tagged by name in the SDK, so the diagnosis can say "Supabase is timing out" instead of "500 on /api/projects", and offer a restart rather than a rollback that wouldn\'t help.',
      },
      {
        t: "table",
        caption: "Fixes on this stack",
        head: ["Where", "Fixes"],
        rows: [
          ["Vercel", "Roll back to the previous deployment; redeploy"],
          ["Supabase", "Restart the project; add compute (billed, so it always asks)"],
        ],
      },
    ],
  },
  {
    slug: "aws",
    title: "On-call for AWS: CloudWatch alarms, ECS and Lambda",
    description:
      "Pagerless for AWS shops: CloudWatch alarms over SNS, ECS and Lambda rollback through an IAM role, Terraform setup in one command, and phone calls that matter.",
    h1: "On-call for AWS",
    lede: "Your alarms already exist. Pagerless decides which ones should wake someone, explains them, and can roll back ECS or Lambda through a least-privilege role.",
    pager: ["ALB 5XX ALARM", "UNDO TASK DEF 41?"],
    tone: "red",
    related: ["/integrations/aws-cloudwatch", "/integrations/terraform-aws", "/integrations/aws-ecs"],
    blocks: [
      { t: "h2", text: "Three ways in" },
      {
        t: "table",
        caption: "AWS sources",
        head: ["Source", "How"],
        rows: [
          ["CloudWatch alarms", "[SNS subscription](/integrations/aws-cloudwatch); ALARM opens, OK closes"],
          ["Your services", "Node, Go or Python SDK in the container or function"],
          ["Terraform", "[`npx pagerless connect`](/integrations/terraform-aws) writes `pagerless.tf`"],
        ],
      },
      { t: "h2", text: "Fixes" },
      {
        t: "p",
        text: "Through an IAM role you create from a CloudFormation link, with an external ID: ECS back to the previous task definition, force a new deployment or change desired count; Lambda alias back to the previous version or change reserved concurrency; Amplify re-runs the last good build.",
      },
    ],
  },
  {
    slug: "payments-down-alerts",
    title: "Payments down alerts: know when Stripe calls fail",
    description:
      "Get a phone call when payments fail in your app. Pagerless treats failing payments as a floor: 3 or more errors and 2% of payment requests always wake someone.",
    h1: "Payments down alerts",
    lede: "Failing payments are one of four floors in Pagerless: the AI is never allowed to call them noise. If checkout breaks at 3 a.m., someone gets a call.",
    pager: ["PAYMENTS DOWN", "STRIPE 5XX: 14"],
    tone: "red",
    related: ["/docs/levels", "/how-it-works", "/answers/get-a-phone-call-when-app-is-down"],
    blocks: [
      { t: "h2", text: "What counts as payments failing" },
      {
        t: "p",
        text: "3 or more payment errors, and at least 2% of payment requests when request counts are known. An error counts as a payment error when its route or tags mention payment, checkout, billing, pay, Stripe, PayPal, Braintree, Adyen, Razorpay or Paddle. Failing calls to Stripe and PayPal are tagged by name by the Node SDK, so they count with no extra code.",
      },
      { t: "h2", text: "What happens" },
      {
        t: "steps",
        name: "When payments fail",
        items: [
          { title: "Wake", text: "Push to your phone at once, then a call after 5 minutes without a tap." },
          {
            title: "Explain",
            text: '"Payments failing since the 3:08 update" or "Stripe is returning errors; nothing changed on your side."',
          },
          {
            title: "Fix",
            text: "If your deploy caused it, undo with one tap. If Stripe is down, there is nothing to undo, and the alert says so.",
          },
        ],
      },
      { t: "h2", text: "Or straight from Stripe" },
      {
        t: "p",
        text: "Add a [Stripe webhook](/integrations/stripe) to Pagerless: failed payments count toward the floor and successes are the baseline, with or without the SDK. One decline never wakes anyone.",
      },
      { t: "h2", text: "Report your own payment errors" },
      {
        t: "code",
        lang: "js",
        code: `import { capture } from "pagerless";

capture(err, { route: "POST /checkout", tags: { dependency: "stripe" } });`,
      },
    ],
  },
  {
    slug: "cron-job-monitoring",
    title: "Cron job monitoring with phone alerts when jobs fail",
    description:
      "Know when a cron job, scheduled Worker, EventBridge schedule or Temporal workflow is late, missed or failed. Free with Pagerless check-ins.",
    h1: "Cron job monitoring",
    lede: "The job that silently stopped three weeks ago is the most expensive bug there is. One ping per run, and Pagerless tells you when a run is late, missed or failed.",
    pager: ["NIGHTLY BACKUP", "MISSED 3:30 RUN"],
    tone: "amber",
    related: ["/docs/check-ins", "/tools/cron-check-in", "/integrations/temporal"],
    blocks: [
      { t: "h2", text: "One line per job" },
      { t: "code", lang: "js", code: 'await monitor("nightly-backup", { cron: "30 3 * * *" }, () => backup());' },
      {
        t: "code",
        lang: "bash",
        code: `0 3 * * * /usr/local/bin/backup.sh && curl -fsS -X POST ${SITE.events}/v1/checkins/nightly-backup -H "Authorization: Bearer $PAGERLESS_KEY"`,
      },
      { t: "h2", text: "Found for you" },
      {
        t: "p",
        text: "`npx pagerless connect` finds Wrangler cron triggers, EventBridge rules, AWS Scheduler schedules and Temporal schedules, and suggests the check-in line for each.",
      },
      { t: "h2", text: "How loud" },
      {
        t: "p",
        text: "Missed or failed runs tell you by default. Set a job to wake for the ones that matter, like billing runs or backups.",
      },
    ],
  },
  {
    slug: "alert-noise-reduction",
    title: "Reduce alert noise without missing real outages",
    description:
      "Cut alert fatigue: Pagerless groups errors into problems, logs the background noise, tells you about the rest and wakes you only for floors and real outages.",
    h1: "Less alert noise, nothing missed",
    lede: "Alert fatigue comes from treating every error as an alert. Pagerless treats every error as evidence and decides, per problem, whether anyone needs to know.",
    pager: ["213 ERRORS TODAY", "YOU WERE NEEDED 0"],
    tone: "green",
    related: ["/docs/levels", "/glossary/alert-fatigue", "/guides/escalation-policies"],
    blocks: [
      { t: "h2", text: "Four ways it stays quiet" },
      {
        t: "ol",
        items: [
          "**Grouping.** 400 identical errors are one problem.",
          "**Baselines.** An error rate that is normal for your app is logged, not sent.",
          "**Levels.** Most problems are tell (one message, after quiet hours) or log (weekly email only).",
          "**One escalation per problem.** A problem never pages twice in parallel.",
        ],
      },
      { t: "h2", text: "And the one way it never does" },
      {
        t: "p",
        text: "Floors: app silent, crash loop, 5xx burst, payments failing. They always wake someone, and a failed or unsure decision is never quieter than tell.",
      },
    ],
  },
  {
    slug: "side-projects",
    title: "Free uptime and error alerts for side projects",
    description:
      "Keep side projects alive without watching them: Pagerless is free for you and a backup, up to 3 apps, with a weekly email and a call only when it's really down.",
    h1: "Alerts for side projects",
    lede: "Three apps, free. You hear about a side project once a week in an email, unless it is really down.",
    pager: ["SIDE PROJECT: OK", "WEEKLY EMAIL SUN"],
    tone: "green",
    related: ["/pricing", "/solutions/solo-founders", "/docs/quickstart"],
    blocks: [
      {
        t: "ul",
        items: [
          "Free: you plus one backup, 3 apps, no card.",
          "Silence for 5 minutes wakes you, so a crashed server doesn't sit dead for a week.",
          "Everything else waits for the weekly email.",
        ],
      },
      { t: "code", lang: "bash", code: SITE.connect },
    ],
  },
];

export const solutionPages: Page[] = S.map((s) => ({
  path: `/solutions/${s.slug}`,
  family: "solutions",
  title: s.title,
  description: s.description,
  h1: s.h1,
  eyebrow: "Use case",
  lede: s.lede,
  pager: { lines: s.pager, tone: s.tone ?? "red" },
  updated: U,
  summary: s.lede,
  related: s.related,
  blocks: s.blocks,
}));

export const solutionsHub: Page = {
  path: "/solutions",
  family: "solutions",
  title: "Pagerless use cases: who it's for and what it catches",
  description:
    "How Pagerless works for apps built with AI, solo founders, small teams, Shopify apps, Vercel and Supabase SaaS, AWS, payments, cron jobs and alert noise.",
  h1: "Use cases",
  eyebrow: "Who it's for",
  lede: "Pagerless is built for people who run apps without an ops team. Here is how it fits each situation.",
  kind: "CollectionPage",
  updated: U,
  summary: "Every use case page.",
  blocks: [
    {
      t: "cards",
      items: S.map((s) => ({ href: `/solutions/${s.slug}`, title: s.h1, text: s.lede.split(". ")[0] ?? s.lede })),
    },
  ],
};
