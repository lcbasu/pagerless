import type { Block, Page } from "../model.ts";

/**
 * Comparisons and alternatives. Every competitor fact comes from the vendor's own pricing or docs page or a
 * press release, checked on CHECKED; each page lists its sources. Where a vendor page doesn't say, we write
 * "not stated" rather than guess. Pagerless's own column is the code's truth (plans in cloud/api, channels in
 * packages/schema, connectors in cloud/connectors).
 */
const CHECKED = "2026-10-22";
const CHECKED_WORDS = "October 22, 2026";

type Rival = {
  slug: string;
  name: string;
  short: string;
  what: string;
  audience: string;
  free: string;
  paid: string;
  phone: string;
  status?: string;
  /** Honest reasons someone should pick them over us. */
  pickThem: string[];
  pickUs: string[];
  migrate: string[];
  sources: { label: string; url: string }[];
  pager: [string, string];
};

const RIVALS: Rival[] = [
  {
    slug: "pagerduty",
    name: "PagerDuty",
    short: "PagerDuty",
    what: "an incident management and on-call platform with schedules, escalation policies and phone, SMS and push paging, plus a larger reliability platform sold in annual packages",
    audience: "engineering and operations teams, from small teams to large enterprises",
    free: "Up to 5 users, 1 on-call schedule, 1 escalation policy, 3 months of history",
    paid: "Professional: $21 per user per month billed annually, $25 monthly",
    phone: "Free: 100 SMS or phone notifications a month. Professional: included, no monthly cap stated",
    pickThem: [
      "You need on-call rotations and schedules across many people.",
      "You run a large team with formal incident roles and a big integration catalog.",
      "You want SMS paging.",
    ],
    pickUs: [
      "You are one person or a small team and want to sleep, not manage schedules.",
      "You want the alert to say what broke and why, in plain words, with the fix ready.",
      "You want one-tap undo of a bad deploy on your host.",
      "You'd rather pay Twilio's call price than per seat.",
    ],
    migrate: [
      "List the services that page you today and who is in each escalation policy.",
      "Run `npx pagerless connect` in each repo, or add the SDK by hand.",
      "Recreate the escalation order in Pagerless: you first, then your backup.",
      "Run both side by side for a week; Pagerless's weekly email shows what it would have woken you for.",
      "Turn off PagerDuty paging for those services.",
    ],
    sources: [
      {
        label: "PagerDuty pricing (incident management)",
        url: "https://www.pagerduty.com/pricing/incident-management/",
      },
    ],
    pager: ["PAGERDUTY OR US?", "DEPENDS ON TEAM SIZE"],
  },
  {
    slug: "opsgenie",
    name: "Opsgenie",
    short: "Opsgenie",
    what: "Atlassian's alerting and on-call tool. Its sale ended on June 4, 2025, and it shuts down on April 5, 2027; Atlassian moves customers to Jira Service Management or Compass",
    audience: "existing Atlassian customers only; new sign-ups are closed",
    free: "Listed but closed to new customers: up to 5 users, 100 SMS for the account, no voice",
    paid: "Essentials: $9.45 per user per month billed annually (existing customers only)",
    phone: "Essentials: 100 SMS or voice per user in the US and Canada, 25 elsewhere",
    status:
      "End of sale June 4, 2025. End of support and shutdown April 5, 2027; data not migrated by then is deleted.",
    pickThem: [
      "You are moving to Jira Service Management anyway and want alerting inside it.",
      "You still have time on a contract and need nothing new before April 2027.",
    ],
    pickUs: [
      "You need a replacement that isn't tied to Jira.",
      "You are a solo developer or small team that used Opsgenie's free plan.",
      "You want AI diagnosis and one-tap undo, not just routing.",
    ],
    migrate: [
      "Export your Opsgenie teams, escalations and integrations before April 5, 2027.",
      "Run `npx pagerless connect` in each repo; CloudWatch alarms move by pointing their SNS topic at Pagerless.",
      "Set the escalation order: you, then your backup.",
      "Run both for a week, then remove the Opsgenie integrations.",
    ],
    sources: [
      {
        label: "Atlassian: Opsgenie pricing and end of sales notice",
        url: "https://www.atlassian.com/software/opsgenie/pricing",
      },
      { label: "Atlassian: Opsgenie migration", url: "https://www.atlassian.com/software/opsgenie/migration" },
    ],
    pager: ["OPSGENIE ENDS", "APRIL 5, 2027"],
  },
  {
    slug: "incident-io",
    name: "incident.io",
    short: "incident.io",
    what: "a Slack- and Teams-native incident response platform with an on-call product (schedules, escalations, mobile app, phone and SMS paging) and status pages",
    audience: "software teams from startups to enterprises",
    free: "Basic: free, with 1 schedule, single-team on-call, 2 integrations and 1 status page",
    paid: "Team: $15 per user per month billed annually, plus $10 per user for on-call",
    phone: "Push, phone, SMS, email, Slack and WhatsApp paging; free-plan limits not stated",
    pickThem: [
      "Your incidents run in Slack with roles, channels and post-incident reviews.",
      "You need schedules, status pages and incident workflows in one tool.",
    ],
    pickUs: [
      "You don't run incidents as a team process; you want to be woken only when it matters.",
      "You want AI diagnosis and one-tap undo on your host.",
      "You want setup in one command and no per-seat price.",
    ],
    migrate: [
      "Run `npx pagerless connect` in each repo.",
      "Point alerts that page you today at Pagerless instead.",
      "Keep incident.io for incident write-ups if you like it; Pagerless doesn't replace that.",
    ],
    sources: [
      { label: "incident.io pricing", url: "https://incident.io/pricing" },
      { label: "incident.io on-call notification channels", url: "https://docs.incident.io/on-call/ios-notifications" },
    ],
    pager: ["INCIDENT.IO OR US?", "PROCESS VS SLEEP"],
  },
  {
    slug: "better-stack",
    name: "Better Stack",
    short: "Better Stack",
    what: "an observability suite with uptime monitoring, heartbeats, status pages, on-call scheduling and logs",
    audience: "developers and small-to-mid engineering teams",
    free: "10 monitors and heartbeats, 1 status page, Slack and email alerts",
    paid: "Responder license: $29 a month billed yearly, $34 monthly",
    phone: "Unlimited phone and SMS on paid responder licenses; not listed on the free tier",
    pickThem: [
      "You want outside-in uptime checks and a public status page.",
      "You also want logs and traces from the same vendor.",
    ],
    pickUs: [
      "You want alerts from inside the app (errors, failing payments, crash loops), not only from outside pings.",
      "You want AI diagnosis and one-tap undo.",
      "You want phone calls without a paid responder license (calls bill on your own Twilio).",
    ],
    migrate: [
      "Keep Better Stack uptime checks if you like them, and point a [Better Stack webhook](/integrations/better-stack) at Pagerless.",
      "Add Pagerless to the app with `npx pagerless connect` for in-app errors and floors.",
      "Move phone paging to Pagerless.",
    ],
    sources: [{ label: "Better Stack pricing", url: "https://betterstack.com/pricing" }],
    pager: ["UPTIME PING: OK", "PAYMENTS: FAILING"],
  },
  {
    slug: "rootly",
    name: "Rootly",
    short: "Rootly",
    what: "a Slack-native incident response and on-call platform, sold as separate per-user products",
    audience: "engineering and SRE teams at startups to enterprises",
    free: "No free plan; a trial, and a startup program with discounts",
    paid: "On-Call: $20 per user per month (billing basis not stated)",
    phone: "Push, phone, SMS, email, Slack and Teams; per-plan limits not stated",
    pickThem: [
      "You run structured incidents in Slack with retrospectives and roles.",
      "You want a mature on-call product with schedules for a larger team.",
    ],
    pickUs: [
      "You want a free plan for you and a backup.",
      "You want the alert itself to explain what broke and offer the fix.",
    ],
    migrate: [
      "Run `npx pagerless connect`.",
      "Route the alerts that page you to Pagerless.",
      "Keep Rootly for incident process if you use it.",
    ],
    sources: [
      { label: "Rootly pricing", url: "https://rootly.com/pricing" },
      { label: "Rootly on-call notifications", url: "https://docs.rootly.com/on-call/on-call-notifications" },
    ],
    pager: ["ROOTLY OR US?", "TEAM VS SOLO"],
  },
  {
    slug: "firehydrant",
    name: "FireHydrant",
    short: "FireHydrant",
    what: "an incident management and reliability platform with Signals for on-call; Freshworks closed its acquisition of FireHydrant in January 2026",
    audience: "engineering and SRE teams, with an enterprise focus",
    free: "Up to 10 responders and 2 runbooks; Signals on-call is listed on Pro and above",
    paid: "Pro: $25 per responder per month billed annually",
    phone: "SMS and voice available for purchase on Pro; prices not listed",
    status: "Acquired by Freshworks (agreement December 15, 2025; closed January 5, 2026).",
    pickThem: [
      "You want runbooks, a service catalog and incident process in one place.",
      "You already use Freshworks products.",
    ],
    pickUs: [
      "You want on-call that works on a free plan.",
      "You want AI diagnosis and one-tap undo, with calls on your own Twilio.",
    ],
    migrate: [
      "Run `npx pagerless connect`.",
      "Move paging for each service to Pagerless.",
      "Keep runbooks where they are; Pagerless links fixes to the problem.",
    ],
    sources: [
      { label: "FireHydrant pricing", url: "https://firehydrant.com/pricing/" },
      {
        label: "Freshworks: agreement to acquire FireHydrant",
        url: "https://www.freshworks.com/press-releases/freshworks-to-deepen-its-it-service-and-operations-portfolio-with-acquisition-of-firehydrants-ai-native-incident-management-and-reliability-platform/",
      },
      {
        label: "Freshworks: acquisition closed",
        url: "https://www.freshworks.com/theworks/company-news/freshworks-firehydrant-acquisition/",
      },
    ],
    pager: ["FIREHYDRANT IS NOW", "PART OF FRESHWORKS"],
  },
  {
    slug: "grafana-oncall",
    name: "Grafana OnCall",
    short: "Grafana OnCall",
    what: "Grafana's on-call tool. The open-source edition was archived on March 24, 2026, and its cloud phone, SMS and push stopped; Grafana Cloud IRM is the hosted successor",
    audience: "teams already on Grafana or Grafana Cloud",
    free: "Grafana Cloud Free: IRM limited to 3 active users a month",
    paid: "Pro: $19 a month platform fee including 3 active IRM users, then from $20 per active user",
    phone: "IRM: no extra cost for outgoing calls or SMS; whether the free tier includes them is not stated",
    status: "OnCall OSS: maintenance mode from March 11, 2025, archived March 24, 2026.",
    pickThem: [
      "Your alerts already live in Grafana and you want on-call next to your dashboards.",
      "You are on Grafana Cloud and within the free 3 users.",
    ],
    pickUs: [
      "You self-hosted OnCall OSS and lost phone and SMS when Cloud Connection ended.",
      "You want alerts from inside your app without running Grafana.",
      "You want AI diagnosis and one-tap undo.",
    ],
    migrate: [
      "Run `npx pagerless connect` in each repo.",
      "Point a Grafana webhook contact point at Pagerless: firing alerts open problems, resolved ones close them. See [Grafana](/integrations/grafana).",
      "Set the escalation order and turn off the old OnCall.",
    ],
    sources: [
      {
        label: "Grafana: OnCall OSS maintenance mode",
        url: "https://grafana.com/blog/2025/03/11/grafana-oncall-maintenance-mode",
      },
      {
        label: "Grafana OnCall OSS docs (archived)",
        url: "https://grafana.com/docs/oncall/latest/set-up/open-source/",
      },
      { label: "Grafana pricing", url: "https://grafana.com/pricing/" },
      {
        label: "Grafana IRM phone and SMS",
        url: "https://grafana.com/docs/grafana-cloud/alerting-and-irm/irm/notify-responders/phone-and-sms/",
      },
    ],
    pager: ["ONCALL OSS ARCHIVED", "MARCH 24, 2026"],
  },
  {
    slug: "squadcast",
    name: "Squadcast",
    short: "Squadcast",
    what: "an on-call and incident response platform acquired by SolarWinds in March 2025; its pricing page now redirects to SolarWinds Incident Response",
    audience: "SRE, DevOps and IT operations teams",
    free: "No free plan on the current SolarWinds page; a 14-day trial",
    paid: "Pro: from $15 per user per month billed annually",
    phone: "Pro: 100 SMS and voice per user in the US, India and Brazil, 25 elsewhere",
    status: "Acquired by SolarWinds (announced March 3, 2025).",
    pickThem: ["You use SolarWinds observability and want incident response in the same suite."],
    pickUs: [
      "You used Squadcast's free plan and need a free replacement.",
      "You want AI diagnosis and one-tap undo for an app you built.",
    ],
    migrate: ["Run `npx pagerless connect`.", "Move each alert source that pages you.", "Set the escalation order."],
    sources: [
      {
        label: "SolarWinds Incident Response pricing",
        url: "https://www.solarwinds.com/it-incident-response-software/pricing",
      },
      {
        label: "SolarWinds acquires Squadcast",
        url: "https://solarwinds.com/company/newsroom/press-releases/solarwinds-acquires-squadcast-unifying-observability-and-incident-response",
      },
    ],
    pager: ["SQUADCAST IS NOW", "SOLARWINDS IR"],
  },
  {
    slug: "splunk-on-call",
    name: "Splunk On-Call",
    short: "Splunk On-Call",
    what: "the on-call and incident alerting tool formerly called VictorOps, now part of Cisco through the Splunk acquisition",
    audience: "IT and DevOps teams, mostly existing Splunk and Cisco customers",
    free: "No free plan; a free trial",
    paid: "From $5 per user per month billed annually, for up to 10 seats",
    phone: "Not stated on the pricing page",
    status: "Still sold. Cisco completed its acquisition of Splunk on March 18, 2024.",
    pickThem: [
      "You already run Splunk and want on-call alongside it.",
      "You want a low per-seat price for a team of up to 10.",
    ],
    pickUs: [
      "You want a free plan for you and a backup.",
      "You want the alert to explain what broke and offer the fix.",
    ],
    migrate: [
      "Run `npx pagerless connect`.",
      "Move each routing key's alerts to Pagerless.",
      "Set the escalation order.",
    ],
    sources: [
      { label: "Splunk On-Call pricing", url: "https://www.splunk.com/en_us/products/pricing/devops.html" },
      {
        label: "Cisco completes acquisition of Splunk",
        url: "https://investor.cisco.com/files/doc_news/Cisco-Completes-Acquisition-of-Splunk-2024.pdf",
      },
    ],
    pager: ["SPLUNK ON-CALL", "OR PAGERLESS?"],
  },
  {
    slug: "zenduty",
    name: "Zenduty",
    short: "Zenduty",
    what: "an incident and alert management platform with on-call and escalations, acquired by Xurrent in 2025",
    audience: "small-to-mid DevOps and SRE teams",
    free: "No free plan; a 14-day trial",
    paid: "Starter: $6 per user per month (up to 5 users), apparently billed yearly",
    phone: "Starter appears to include 100 calls or SMS per user a month in the US, Canada and India, 25 elsewhere",
    status: "Acquired by Xurrent (announced February 27, 2025).",
    pickThem: ["You want low-cost on-call with schedules for a small team.", "You want SMS paging."],
    pickUs: ["You want it free for you and a backup.", "You want AI diagnosis and one-tap undo."],
    migrate: ["Run `npx pagerless connect`.", "Move each integration's alerts.", "Set the escalation order."],
    sources: [
      { label: "Zenduty pricing", url: "https://zenduty.com/pricing/" },
      {
        label: "Xurrent acquires Zenduty",
        url: "https://www.businesswire.com/news/home/20250227806255/en/Xurrent-Acquires-Zenduty-Completing-the-Incident-Response-and-Remediation-Loop",
      },
    ],
    pager: ["ZENDUTY OR US?", "SCHEDULES VS SLEEP"],
  },
  {
    slug: "sentry",
    name: "Sentry alerts",
    short: "Sentry",
    what: "application error and performance monitoring; its alerts notify by email or through integrations and it has no built-in phone paging",
    audience: "developers from solo to enterprise",
    free: "Developer: 1 user, 5,000 errors, alerts by email only",
    paid: "Team: $26 a month billed annually ($29 monthly), a flat plan price",
    phone: "No native phone paging; it needs a paging integration on Team and above",
    pickThem: [
      "You need deep error tracking: stack traces, releases, performance, session replay.",
      "Your team triages errors daily in an issue list.",
    ],
    pickUs: [
      "You need someone woken when it really matters, by phone, not an email.",
      "You want fewer, louder-when-needed alerts with the fix ready.",
      "Use both: keep Sentry for debugging, let Pagerless decide who to wake.",
    ],
    migrate: [
      "Keep Sentry, and send its alerts to Pagerless with an [internal integration](/integrations/sentry): fatal errors wake, resolved issues close the problem.",
      "Add Pagerless with `npx pagerless connect` for floors, phone calls and one-tap undo.",
      "Turn down Sentry's email alerts so you aren't told twice.",
    ],
    sources: [
      { label: "Sentry pricing", url: "https://sentry.io/pricing/" },
      { label: "Sentry alerts docs", url: "https://docs.sentry.io/product/alerts/" },
    ],
    pager: ["SENTRY: EMAIL SENT", "PAGERLESS: CALLING"],
  },
];

const US = {
  free: "You + 1 backup, 3 apps, no card",
  paid: "Team planned: per alert sent, no per-seat price (not open yet)",
  phone: "Phone calls through your own Twilio at Twilio's price; no SMS",
};

function vsPage(r: Rival): Page {
  const blocks: Block[] = [
    {
      t: "p",
      text: `${r.name} is ${r.what}. It is built for ${r.audience}. Pagerless is on-call for people who build apps, often with AI: it decides whether a problem should wake you, explains what broke in plain words, and gets the fix ready for one tap.`,
    },
    ...(r.status ? [{ t: "note" as const, text: `**Status:** ${r.status}` }] : []),
    { t: "h2", text: "Side by side" },
    {
      t: "table",
      caption: `Prices and limits from each vendor's own pages, checked ${CHECKED_WORDS}`,
      head: ["Feature", "Pagerless", r.short],
      rows: [
        ["Free plan", US.free, r.free],
        ["Paid", US.paid, r.paid],
        ["Phone and SMS", US.phone, r.phone],
        [
          "Schedules and rotations",
          "No: an escalation order (you, then your backup)",
          r.slug === "sentry" ? "Not an on-call tool" : "Yes",
        ],
      ],
    },
    { t: "h2", text: "What Pagerless does differently" },
    {
      t: "ul",
      items: [
        "**Decides how loud to be.** Wake, tell or log for every problem; four floors (app silent, crash loop, 5xx burst, payments failing) always wake someone, and an unsure decision is never quieter than tell.",
        "**Explains what broke.** Every problem gets a plain-words diagnosis from the scrubbed samples and recent deploys.",
        "**Gets the fix ready.** Undo the update, restart or add capacity on 20+ hosts with one tap and Face ID.",
        "**Sets up in one command.** `npx pagerless connect` finds services, jobs and AWS alarms in your repo.",
      ],
    },
    { t: "h2", text: `Choose ${r.short} if` },
    { t: "ul", items: r.pickThem },
    { t: "h2", text: "Choose Pagerless if" },
    { t: "ul", items: r.pickUs },
    { t: "h2", text: `Moving from ${r.short} to Pagerless` },
    {
      t: "steps",
      name: `Move from ${r.short} to Pagerless`,
      items: r.migrate.map((m, i) => ({ title: `Step ${i + 1}`, text: m })),
    },
    {
      t: "faq",
      items: [
        {
          q: `Is Pagerless a good ${r.short} alternative?`,
          a: `For one person or a small team that wants to be woken only when it matters, yes: it is free for you and a backup, calls through your own Twilio and offers one-tap undo. For large teams that need rotations and schedules, ${r.short} fits better today.`,
        },
        {
          q: "Does Pagerless have on-call schedules?",
          a: "Not yet. Each app has an escalation order: you first, then your backup after 5 minutes without an answer.",
        },
        {
          q: "How current is this comparison?",
          a: `Every ${r.short} fact on this page comes from the sources below, checked on ${CHECKED_WORDS}. Prices change; check their page before deciding.`,
        },
      ],
    },
    { t: "sources", items: r.sources },
  ];
  return {
    path: `/vs/${r.slug}`,
    family: "vs",
    title: fitTitle(`Pagerless vs ${r.short}: honest comparison (2026)`, `Pagerless vs ${r.short} (2026)`),
    description: fitDesc(
      `Pagerless vs ${r.short}: free plans, prices, phone calls, schedules and setup side by side, from each vendor's own pages, checked October 2026.`,
    ),
    h1: `Pagerless vs ${r.short}`,
    eyebrow: "Compare",
    lede: `An honest side-by-side, with sources. Where ${r.short} is the better fit, we say so.`,
    pager: { lines: r.pager, tone: "amber" },
    updated: CHECKED,
    kind: "Article",
    summary: `${r.short} vs Pagerless: prices, phone calls, schedules, setup.`,
    related: [`/alternatives/${r.slug}`, "/pricing", "/how-it-works"],
    blocks,
  };
}

function altPage(r: Rival): Page {
  const others = RIVALS.filter((o) => o.slug !== r.slug && o.slug !== "sentry" && o.slug !== "opsgenie").slice(0, 6);
  return {
    path: `/alternatives/${r.slug}`,
    family: "alternatives",
    title: fitTitle(`${r.short} alternatives in 2026, compared honestly`, `${r.short} alternatives (2026)`),
    description: fitDesc(
      `The best ${r.short} alternatives in 2026 for solo developers and small teams: free plans, prices and phone calls compared, with sources and a migration guide.`,
    ),
    h1: `${r.short} alternatives`,
    eyebrow: "Alternatives",
    lede: r.status
      ? `${r.status} Here is what to move to, with prices from each vendor's own page.`
      : `What else to look at if ${r.short} is too much, too expensive or not the right shape, with prices from each vendor's own page.`,
    pager: { lines: r.pager, tone: "amber" },
    updated: CHECKED,
    kind: "Article",
    summary: `Alternatives to ${r.short}, with prices and a migration guide.`,
    related: [`/vs/${r.slug}`, "/compare", "/answers/free-pagerduty-alternative"],
    blocks: [
      {
        t: "note",
        text: "Pagerless makes this page, and lists itself first. Every other vendor's facts come from their own pages, linked below.",
      },
      { t: "h2", text: "At a glance" },
      {
        t: "table",
        caption: `Checked ${CHECKED_WORDS}`,
        head: ["Tool", "Free plan", "Lowest paid", "Phone and SMS"],
        rows: [
          [`[Pagerless](/vs/${r.slug})`, US.free, US.paid, US.phone],
          ...others.map((o) => [`[${o.short}](/vs/${o.slug})`, o.free, o.paid, o.phone]),
        ],
      },
      { t: "h2", text: "1. Pagerless" },
      {
        t: "p",
        text: "Best for one person or a small team running an app, often built with AI. It wakes you only for what matters (four floors always do), explains what broke, and undoes a bad deploy with one tap on 20+ hosts. No schedules or rotations yet.",
      },
      ...others.flatMap((o, i): Block[] => [
        { t: "h2", text: `${i + 2}. ${o.short}` },
        { t: "p", text: `${cap(o.what)}. Best for ${o.audience}. ${o.status ?? ""}`.trim() },
      ]),
      { t: "h2", text: `Moving from ${r.short}` },
      {
        t: "steps",
        name: `Move from ${r.short} to Pagerless`,
        items: r.migrate.map((m, i) => ({ title: `Step ${i + 1}`, text: m })),
      },
      {
        t: "faq",
        items: [
          {
            q: `What is the best free ${r.short} alternative?`,
            a: "For a solo developer or a pair, Pagerless is free for you and one backup with up to 3 apps, and phone calls cost only Twilio's price on your own account. For bigger teams that need free schedules, compare the free plans in the table above.",
          },
          {
            q: `Which ${r.short} alternative has phone calls?`,
            a: "Most on-call tools do. Pagerless calls through your own Twilio account; the table shows each vendor's phone and SMS terms from their pricing page.",
          },
        ],
      },
      { t: "sources", items: [...r.sources, ...others.flatMap((o) => o.sources.slice(0, 1))] },
    ],
  };
}

function cap(s: string): string {
  return s.charAt(0).toUpperCase() + s.slice(1);
}
function fitTitle(t: string, fallback: string): string {
  return t.length <= 60 ? t : fallback;
}
function fitDesc(d: string): string {
  return d.length <= 160 ? d : `${d.slice(0, 157).replace(/[\s,]+\S*$/, "")}…`;
}

export const vsPages = RIVALS.map(vsPage);
export const altPages = RIVALS.filter((r) => r.slug !== "sentry").map(altPage);

export const compareHub: Page = {
  path: "/compare",
  family: "vs",
  title: "Compare Pagerless with PagerDuty, Opsgenie and more",
  description:
    "Honest, sourced comparisons of Pagerless with PagerDuty, Opsgenie, incident.io, Better Stack, Rootly, FireHydrant, Grafana OnCall and others.",
  h1: "Compare",
  eyebrow: "Pagerless next to the alternatives",
  lede: `Side-by-side pages with every number linked to the vendor's own page, checked ${CHECKED_WORDS}. Where another tool fits you better, the page says so.`,
  kind: "CollectionPage",
  updated: CHECKED,
  summary: "Every Pagerless comparison page.",
  blocks: [
    { t: "h2", text: "Pagerless vs" },
    {
      t: "cards",
      items: RIVALS.map((r) => ({
        href: `/vs/${r.slug}`,
        title: `Pagerless vs ${r.short}`,
        text: r.status ?? `${cap(r.audience)}.`,
      })),
    },
    { t: "h2", text: "Status changes to know about" },
    {
      t: "table",
      caption: `From vendor announcements, checked ${CHECKED_WORDS}`,
      head: ["Tool", "What changed"],
      rows: RIVALS.filter((r) => r.status).map((r) => [`[${r.short}](/vs/${r.slug})`, r.status ?? ""]),
    },
  ],
};

export const alternativesHub: Page = {
  path: "/alternatives",
  family: "alternatives",
  title: "On-call tool alternatives for small teams (2026)",
  description:
    "Alternatives to PagerDuty, Opsgenie, incident.io, Better Stack, Rootly and other on-call tools, with free plans, prices and migration steps.",
  h1: "Alternatives",
  eyebrow: "Looking to switch?",
  lede: "Each page lists the realistic options, their free plans and prices from their own pages, and how to move.",
  kind: "CollectionPage",
  updated: CHECKED,
  summary: "Alternatives to each major on-call tool.",
  blocks: [
    {
      t: "cards",
      items: RIVALS.filter((r) => r.slug !== "sentry").map((r) => ({
        href: `/alternatives/${r.slug}`,
        title: `${r.short} alternatives`,
        text: r.status ?? `Options if ${r.short} doesn't fit.`,
      })),
    },
  ],
};
