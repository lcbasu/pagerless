import type { Block, Page } from "../model.ts";

const U = "2026-10-22";
const SRE_SLO = {
  label: "Google SRE book, ch. 4: Service Level Objectives",
  url: "https://sre.google/sre-book/service-level-objectives/",
};
const SRE_RISK = {
  label: "Google SRE book, ch. 3: Embracing Risk",
  url: "https://sre.google/sre-book/embracing-risk/",
};
const DORA = { label: "DORA metrics guide", url: "https://dora.dev/guides/dora-metrics/" };

type Term = {
  slug: string;
  term: string;
  def: string;
  inPagerless?: string;
  see: string[];
  sources?: { label: string; url: string }[];
};

const TERMS: Term[] = [
  {
    slug: "on-call",
    term: "On call",
    def: "Being the person responsible for responding when a production system breaks during a set period, including outside working hours.",
    inPagerless:
      "Each app has an escalation order. Wake alerts go to the first person, then the next after 5 minutes without an answer.",
    see: ["escalation-policy", "acknowledgement", "alert-fatigue"],
  },
  {
    slug: "escalation-policy",
    term: "Escalation policy",
    def: "The rules for who is alerted, in what order, and how long to wait before moving to the next person when nobody acknowledges.",
    inPagerless: "An ordered list of people per account. Push, a call after 5 minutes, then the next person.",
    see: ["on-call", "acknowledgement", "paging"],
  },
  {
    slug: "acknowledgement",
    term: "Acknowledgement",
    def: "A responder's signal that they have seen an alert and are handling it, which stops further escalation.",
    inPagerless: "Tap I'm on it in the push, or press 1 during the call.",
    see: ["escalation-policy", "paging"],
  },
  {
    slug: "paging",
    term: "Paging",
    def: "Interrupting a person to demand attention now, usually by push notification, phone call or SMS, named after the pagers on-call engineers once carried.",
    inPagerless: "Called wake: push first, then a phone call through your own Twilio account.",
    see: ["on-call", "alert-fatigue"],
  },
  {
    slug: "alert-fatigue",
    term: "Alert fatigue",
    def: "When responders receive so many alerts, many not actionable, that they start ignoring or muting them and miss the ones that matter.",
    inPagerless: "Grouping, baselines and three levels (wake, tell, log) keep pages rare; four floors always wake.",
    see: ["paging", "alert-grouping", "noise"],
  },
  {
    slug: "alert-grouping",
    term: "Alert grouping",
    def: "Combining many related signals, such as the same error repeated, into one problem so a responder sees it once.",
    inPagerless: "Errors with the same type, top stack frames and route share a fingerprint and become one problem.",
    see: ["fingerprint", "alert-fatigue"],
  },
  {
    slug: "fingerprint",
    term: "Fingerprint",
    def: "A stable key computed from an error's type, stack and route, used to decide which events belong to the same problem.",
    inPagerless: "Computed in the SDK, or on the server if missing. You can send your own.",
    see: ["alert-grouping"],
  },
  {
    slug: "noise",
    term: "Alert noise",
    def: "Alerts that don't need anyone to act: duplicates, known background errors, bots probing dead URLs, flapping checks.",
    inPagerless: "Logged rather than sent, and counted in the weekly email.",
    see: ["alert-fatigue", "flapping"],
  },
  {
    slug: "flapping",
    term: "Flapping",
    def: "A check or alarm that switches between failing and healthy repeatedly in a short time, producing a stream of open and close alerts.",
    inPagerless: "One escalation per problem: a problem never pages twice in parallel.",
    see: ["noise"],
  },
  {
    slug: "incident",
    term: "Incident",
    def: "An unplanned interruption or degradation of a service that needs a response.",
    inPagerless: "Called a problem: a group of related signals with a level, a diagnosis and a fix.",
    see: ["postmortem", "mttr"],
  },
  {
    slug: "postmortem",
    term: "Postmortem",
    def: "A written review after an incident: what happened, the impact, the cause, and what will change so it doesn't recur. Usually blameless.",
    inPagerless:
      "The problem page keeps the timeline, diagnosis and fix. Use the [postmortem template](/tools/postmortem-template).",
    see: ["incident", "blameless"],
  },
  {
    slug: "blameless",
    term: "Blameless culture",
    def: "Reviewing incidents by asking how the system allowed the failure rather than who caused it, so people report problems honestly.",
    see: ["postmortem"],
  },
  {
    slug: "mttr",
    term: "MTTR",
    def: "Mean time to recovery (or restore, or resolve): the average time from an incident starting to service being restored. DORA now uses failed deployment recovery time for deploy-caused failures.",
    inPagerless:
      "Each problem records when it opened, when a person was reached and when it was fixed; the weekly email totals the human seconds.",
    see: ["mtta", "failed-deployment-recovery-time"],
    sources: [DORA],
  },
  {
    slug: "mtta",
    term: "MTTA",
    def: "Mean time to acknowledge: the average time from an alert being sent to a responder acknowledging it.",
    inPagerless: "The escalation step is 5 minutes, so an unanswered page reaches the next person within about 10.",
    see: ["acknowledgement", "mttr"],
  },
  {
    slug: "failed-deployment-recovery-time",
    term: "Failed deployment recovery time",
    def: "DORA's measure of how long it takes to recover from a deployment that fails and needs immediate intervention.",
    inPagerless: "One-tap undo of the last deploy is built for exactly this number.",
    see: ["mttr", "rollback"],
    sources: [DORA],
  },
  {
    slug: "rollback",
    term: "Rollback",
    def: "Returning a service to its previous known-good version after a bad deploy.",
    inPagerless: "Called undo the update. One tap with Face ID on 20+ hosts.",
    see: ["failed-deployment-recovery-time", "deploy-marker"],
  },
  {
    slug: "deploy-marker",
    term: "Deploy marker",
    def: "A record of when a new version went live, used to connect errors to the change that caused them.",
    inPagerless: "Sent by the SDK when the release is known from your host's variables.",
    see: ["rollback"],
  },
  {
    slug: "sli",
    term: "SLI",
    def: "Service level indicator: a carefully defined quantitative measure of some aspect of service, such as the share of requests served successfully.",
    see: ["slo", "sla", "error-budget"],
    sources: [SRE_SLO],
  },
  {
    slug: "slo",
    term: "SLO",
    def: "Service level objective: a target value or range for an SLI, such as 99.9% of requests succeeding over 30 days.",
    see: ["sli", "sla", "error-budget"],
    sources: [SRE_SLO],
  },
  {
    slug: "sla",
    term: "SLA",
    def: "Service level agreement: a contract with users that includes consequences for meeting or missing the SLOs it contains.",
    see: ["slo", "uptime"],
    sources: [SRE_SLO],
  },
  {
    slug: "error-budget",
    term: "Error budget",
    def: "The amount of unreliability an SLO allows over a period: with a 99.9% target, 0.1% of requests may fail. Spending it slows releases; saving it allows risk.",
    see: ["slo", "sli"],
    sources: [SRE_RISK],
  },
  {
    slug: "uptime",
    term: "Uptime",
    def: "The share of time a service is available. 99.9% allows about 43 minutes of downtime in 30 days; 99.99% about 4.3 minutes.",
    inPagerless: "Work it out with the [uptime calculator](/tools/uptime-calculator).",
    see: ["sla", "slo"],
  },
  {
    slug: "heartbeat-monitoring",
    term: "Heartbeat monitoring",
    def: "Detecting a dead service by expecting a regular signal from it and alerting when the signal stops.",
    inPagerless: "SDKs send a heartbeat every 60 seconds; 5 minutes of silence is a floor that always wakes.",
    see: ["check-in", "uptime"],
  },
  {
    slug: "check-in",
    term: "Check-in (cron monitoring)",
    def: "A ping a scheduled job sends when it runs, so a monitor can alert when a run is late, missed or failed.",
    inPagerless: "`POST /v1/checkins/<job>` or `monitor()` in the SDKs. See [check-ins](/docs/check-ins).",
    see: ["heartbeat-monitoring"],
  },
  {
    slug: "runbook",
    term: "Runbook",
    def: "Written steps for handling a known kind of problem, so whoever is on call can act without deep context.",
    inPagerless: "The AI helper writes a plan per problem; guided steps cover hosts without an API.",
    see: ["incident", "postmortem"],
  },
  {
    slug: "severity",
    term: "Severity",
    def: "A label for how bad an incident is, often SEV1 to SEV4, used to decide who responds and how fast.",
    inPagerless: "Three levels that say what happens: wake, tell, log.",
    see: ["alert-fatigue", "floor"],
  },
  {
    slug: "floor",
    term: "Floor signal",
    def: "A Pagerless term: a signal that always wakes someone and can never be played down by the AI. There are four: app silent, crash loop, 5xx burst and payments failing.",
    inPagerless: "Checked before anything else. See [levels](/docs/levels).",
    see: ["severity", "heartbeat-monitoring"],
  },
  {
    slug: "crash-loop",
    term: "Crash loop",
    def: "A process that starts, crashes and is restarted repeatedly, usually after a bad deploy or a missing configuration value.",
    inPagerless: "3 or more restarts is a floor.",
    see: ["floor", "rollback"],
  },
  {
    slug: "time-sensitive-notification",
    term: "Time-Sensitive notification",
    def: "An iPhone notification level that breaks through Focus modes and notification summaries, but not the ring/silent switch.",
    inPagerless: "Used for wake pushes; a phone call follows if you don't tap.",
    see: ["paging"],
  },
  {
    slug: "mcp",
    term: "MCP (Model Context Protocol)",
    def: "An open protocol that lets AI assistants and coding agents call tools on external services in a standard way.",
    inPagerless: "The [Pagerless MCP server](/mcp-server) lets agents read problems and propose fixes.",
    see: ["runbook"],
  },
  {
    slug: "observability",
    term: "Observability",
    def: "How well you can understand a system's internal state from what it emits: logs, metrics and traces.",
    inPagerless:
      "Pagerless is the alerting end: it reads errors, metrics, heartbeats and OTLP data and decides who needs to know.",
    see: ["opentelemetry"],
  },
  {
    slug: "opentelemetry",
    term: "OpenTelemetry",
    def: "A vendor-neutral standard and set of SDKs for producing logs, metrics and traces, sent over the OTLP protocol.",
    inPagerless: "Accepted as OTLP over HTTP, protobuf or JSON. See [OpenTelemetry](/docs/opentelemetry).",
    see: ["observability"],
  },
];

function glossDesc(t: Term): string {
  let d = `${t.term}: ${t.def}`;
  if (d.length < 70) d = `${t.term}, explained in plain words for people on call: ${t.def}`;
  return d.length <= 160 ? d : `${d.slice(0, 157).replace(/[\s,;:]+\S*$/, "")}…`;
}

export const glossaryPages: Page[] = TERMS.map((t) => {
  const blocks: Block[] = [];
  if (t.inPagerless) blocks.push({ t: "h2", text: "In Pagerless" }, { t: "p", text: t.inPagerless });
  blocks.push(
    { t: "h2", text: "Related terms" },
    {
      t: "cards",
      items: t.see.map((s) => {
        const o = TERMS.find((x) => x.slug === s);
        return { href: `/glossary/${s}`, title: o?.term ?? s, text: o?.def.split(". ")[0] ?? "" };
      }),
    },
  );
  if (t.sources) blocks.push({ t: "sources", items: t.sources });
  const title = `What is ${t.term}? On-call glossary · Pagerless`;
  return {
    path: `/glossary/${t.slug}`,
    family: "glossary",
    title: title.length <= 60 ? title : `${t.term}: definition · Pagerless glossary`.slice(0, 60),
    description: glossDesc(t),
    h1: t.term,
    eyebrow: "Glossary",
    lede: t.def,
    kind: "DefinedTerm",
    updated: U,
    summary: t.def,
    blocks,
  };
});

export const glossaryHub: Page = {
  path: "/glossary",
  family: "glossary",
  title: "On-call and incident glossary: terms in plain words",
  description:
    "Plain-words definitions of on-call and incident terms: escalation policy, MTTA, MTTR, SLO, error budget, alert fatigue, heartbeat monitoring and more.",
  h1: "Glossary",
  eyebrow: "On-call terms, plainly",
  lede: "Every term you meet in on-call and incident response, in one or two sentences, with how Pagerless uses it.",
  kind: "CollectionPage",
  updated: U,
  summary: "Definitions of on-call and incident terms.",
  blocks: [
    {
      t: "cards",
      items: [...TERMS]
        .sort((a, b) => a.term.localeCompare(b.term))
        .map((t) => ({ href: `/glossary/${t.slug}`, title: t.term, text: t.def.split(". ")[0] ?? t.def })),
    },
  ],
};

type Guide = {
  slug: string;
  title: string;
  description: string;
  h1: string;
  lede: string;
  blocks: Block[];
  related: string[];
  pager?: [string, string];
};

const GUIDES: Guide[] = [
  {
    slug: "on-call-for-small-teams",
    title: "On-call for small teams: a practical guide (2026)",
    description:
      "How to run on-call with one to ten people: what should wake someone, escalation order, backups, quiet hours, weekly reviews, and humane limits.",
    h1: "On-call for small teams",
    lede: "A practical setup for one to ten people, in the order you'd do it.",
    pager: ["WHO WAKES FIRST?", "THEN WHO, WHEN?"],
    related: ["/guides/escalation-policies", "/solutions/small-teams", "/tools/on-call-schedule"],
    blocks: [
      {
        t: "steps",
        name: "Set up on-call for a small team",
        items: [
          {
            title: "Decide what wakes someone",
            text: "Only what users feel right now: the app down, crash loops, a burst of server errors, payments failing. Everything else is a message or a weekly summary.",
          },
          {
            title: "Choose the order",
            text: "One person first, one backup. Five minutes is a reasonable wait before moving on.",
          },
          {
            title: "Give the alert context",
            text: 'What broke, since when, what changed. An alert that says only "error rate high" costs 20 minutes at 3 a.m.',
          },
          { title: "Set quiet hours for everything else", text: "Non-urgent messages wait for the morning." },
          {
            title: "Review every page",
            text: "Weekly: did it need a human? If not, make it quieter. If something was missed, make it louder.",
          },
          {
            title: "Rotate fairly",
            text: "With more than two people, rotate who is first each week. Use the [on-call schedule maker](/tools/on-call-schedule) to draft it.",
          },
        ],
      },
      {
        t: "note",
        text: "Pagerless does steps 1 to 5 out of the box; it has no rotation schedules yet, so rotate the first person by hand.",
      },
    ],
  },
  {
    slug: "escalation-policies",
    title: "Escalation policies: how to design one that works",
    description:
      "Design an escalation policy: who is first, how long to wait, which channels, when to call, and the mistakes that cause missed pages or alert fatigue.",
    h1: "Designing an escalation policy",
    lede: "Who gets the alert, by what channel, how long before the next person, and what never escalates.",
    related: ["/glossary/escalation-policy", "/guides/on-call-for-small-teams", "/docs/alert-channels"],
    blocks: [
      { t: "h2", text: "The parts" },
      {
        t: "table",
        caption: "Decisions in an escalation policy",
        head: ["Decision", "A good default"],
        rows: [
          ["First channel", "A push to a phone app with an acknowledge button"],
          ["Wait before calling", "5 minutes"],
          ["Second channel", "A phone call, because pushes get missed in sleep"],
          ["Wait before the next person", "One more step (5 minutes) after the call"],
          ["Who is last", "Someone senior who would rather be woken than not"],
        ],
      },
      { t: "h2", text: "Common mistakes" },
      {
        t: "ul",
        items: [
          "Paging a whole channel: everyone assumes someone else has it.",
          "Escalating noise: if it shouldn't wake person one, it shouldn't wake person two.",
          "No floor: a rule that can turn off alerts for a dead app will, eventually.",
        ],
      },
      { t: "p", text: "Pagerless's defaults are the table above. See [levels](/docs/levels)." },
    ],
  },
  {
    slug: "postmortems",
    title: "How to write a blameless postmortem, with a template",
    description:
      "Write a useful, blameless postmortem: summary, impact, timeline, cause, what went well, action items with owners. Includes a free template generator.",
    h1: "Writing a blameless postmortem",
    lede: "A postmortem is for the next incident, not the last one. Keep it short, specific and blameless.",
    related: ["/tools/postmortem-template", "/glossary/postmortem", "/glossary/blameless"],
    blocks: [
      { t: "h2", text: "The sections" },
      {
        t: "ol",
        items: [
          "**Summary**: two sentences a customer could read.",
          "**Impact**: who was affected, for how long, how badly.",
          "**Timeline**: times in one time zone, from first signal to resolved.",
          "**Cause**: the chain of conditions, not a person.",
          "**What went well**: keep doing these.",
          "**What to change**: each item with an owner and a date.",
        ],
      },
      { t: "h2", text: "Blameless, concretely" },
      {
        t: "p",
        text: 'Write "the deploy had no check for the missing variable", not "Sam forgot the variable". The first leads to a fix; the second leads to people hiding mistakes.',
      },
      { t: "p", text: "Generate a filled-in draft with the [postmortem template tool](/tools/postmortem-template)." },
    ],
  },
  {
    slug: "slos-for-small-apps",
    title: "SLOs for small apps: a simple, useful starting point",
    description:
      "Set your first SLOs without an SRE team: pick two indicators users feel, choose realistic targets, and use the error budget to decide when to slow down.",
    h1: "SLOs for small apps",
    lede: "You don't need a reliability team to use SLOs. Two indicators and one honest target are enough to start.",
    related: ["/glossary/slo", "/glossary/error-budget", "/tools/uptime-calculator"],
    blocks: [
      {
        t: "steps",
        name: "Set your first SLOs",
        items: [
          {
            title: "Pick what users feel",
            text: "Share of requests that succeed, and share of checkouts that succeed.",
          },
          {
            title: "Pick a realistic target",
            text: "99.5% or 99.9% over 30 days. Each extra nine costs far more than the one before.",
          },
          {
            title: "Know your budget",
            text: "99.9% over 30 days allows about 43 minutes of failure. Use the [uptime calculator](/tools/uptime-calculator).",
          },
          { title: "Use it", text: "Budget left: ship. Budget gone: slow down and fix reliability first." },
        ],
      },
      {
        t: "p",
        text: "The Google SRE book notes that users on an imperfect phone network often can't tell 99.99% from 99.999%.",
      },
      { t: "sources", items: [SRE_SLO, SRE_RISK] },
    ],
  },
  {
    slug: "alerting-for-ai-built-apps",
    title: "Alerting for apps built with AI: a checklist",
    description:
      "A production checklist for apps built with Lovable, Bolt, Cursor or Claude Code: errors, silence, payments, jobs, rollback and who gets woken.",
    h1: "Alerting checklist for apps built with AI",
    lede: "Ten minutes of setup that saves your first bad night.",
    pager: ["CHECKLIST: 6 OF 6", "READY TO SLEEP"],
    related: ["/solutions/vibe-coded-apps", "/docs/quickstart", "/mcp-server"],
    blocks: [
      {
        t: "ol",
        items: [
          "**Errors are reported** from the server and, if it matters, the browser.",
          "**Silence is caught**: heartbeats, so a dead app is noticed in minutes.",
          "**Payments are watched** as their own signal.",
          "**Scheduled jobs check in**, so a stopped job is noticed.",
          "**You know how to undo** a deploy on your host, or the tool does it for you.",
          "**Someone is second**: a backup who gets called if you don't answer.",
        ],
      },
      { t: "p", text: "`npx pagerless connect` does 1 to 4 in one command; the app walks you through 5 and 6." },
    ],
  },
  {
    slug: "cron-monitoring",
    title: "Cron monitoring: catch late, missed and failed jobs",
    description:
      "How to monitor cron jobs properly: ping on success and failure, set schedules and grace periods, pick time zones, and decide which jobs should wake you.",
    h1: "Monitoring scheduled jobs",
    lede: "Jobs fail silently. Here is how to make them fail loudly, without a pager for every hiccup.",
    related: ["/docs/check-ins", "/tools/cron-check-in", "/solutions/cron-job-monitoring"],
    blocks: [
      {
        t: "ul",
        items: [
          "**Ping at the end, not the start**, so a job that crashes halfway counts as missed.",
          "**Report failures explicitly** with the error, so you're not waiting for the grace period.",
          "**Set a grace period** a little longer than normal run-time variation.",
          "**Use the job's time zone**, so daylight saving doesn't create false alarms.",
          "**Wake only for jobs with real cost**: billing, backups, data syncs customers depend on.",
        ],
      },
      { t: "p", text: "Pagerless check-ins do all five: [docs](/docs/check-ins)." },
    ],
  },
];

export const guidePages: Page[] = GUIDES.map((g) => ({
  path: `/guides/${g.slug}`,
  family: "guides",
  title: g.title,
  description: g.description,
  h1: g.h1,
  eyebrow: "Guide",
  lede: g.lede,
  ...(g.pager ? { pager: { lines: g.pager, tone: "green" as const } } : {}),
  updated: U,
  kind: "TechArticle",
  summary: g.lede,
  related: g.related,
  blocks: g.blocks,
}));

export const guidesHub: Page = {
  path: "/guides",
  family: "guides",
  title: "On-call guides: escalation, postmortems, SLOs, cron",
  description:
    "Practical guides to on-call for small teams: escalation policies, blameless postmortems, SLOs for small apps, cron monitoring and alerting for AI-built apps.",
  h1: "Guides",
  eyebrow: "Learn on-call",
  lede: "Short, practical guides for people running apps without an ops team.",
  kind: "CollectionPage",
  updated: U,
  summary: "Practical on-call guides.",
  blocks: [{ t: "cards", items: GUIDES.map((g) => ({ href: `/guides/${g.slug}`, title: g.h1, text: g.lede })) }],
};
