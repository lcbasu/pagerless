import { nextRuns, toSchedule } from "../client/islands/cron.ts";
import { postmortem } from "../client/islands/postmortem.ts";
import { rotation } from "../client/islands/schedule.ts";
import { downtimeSeconds, human, PERIODS } from "../client/islands/uptime.ts";
import { esc, raw } from "../html.ts";
import type { Page } from "../model.ts";

/**
 * Free tools. Each page is complete without JavaScript (the static tables and template are rendered at
 * build time from the same functions), and a small module makes it interactive.
 */
const U = "2026-10-22";
const NINES = [99, 99.5, 99.9, 99.95, 99.99, 99.999];

const uptime: Page = {
  path: "/tools/uptime-calculator",
  family: "tools",
  title: "Uptime and SLA calculator: allowed downtime per nine",
  description:
    "Free uptime calculator: how much downtime 99%, 99.9%, 99.99% or any SLA allows per day, week, month, quarter and year.",
  h1: "Uptime and SLA calculator",
  eyebrow: "Free tool",
  lede: "Type an availability target and see how much downtime it allows. The table below has the common nines.",
  pager: { lines: ["99.9% = 43 MIN", "PER 30 DAYS"], tone: "green" },
  updated: U,
  kind: "WebApplication",
  island: "uptime",
  summary: "Allowed downtime for any availability percentage.",
  related: ["/guides/slos-for-small-apps", "/glossary/sla", "/glossary/error-budget"],
  blocks: [
    {
      t: "island",
      html: raw(
        `<div class="tool"><label for="sla">Availability target (%)</label><input id="sla" type="number" inputmode="decimal" min="0" max="100" step="0.001" value="99.9"><div class="out" id="sla-out" aria-live="polite"></div></div>`,
      ),
      md: "Interactive calculator at https://pagerless.dev/tools/uptime-calculator",
    },
    {
      t: "table",
      caption: "Allowed downtime for common targets",
      head: ["Target", ...PERIODS.map(([l]) => l)],
      rows: NINES.map((n) => [`${n}%`, ...PERIODS.map(([, s]) => human(downtimeSeconds(n, s)))]),
    },
    { t: "p", text: "Downtime is (100 − target) ÷ 100 × the period. A month here is 30 days." },
    {
      t: "faq",
      items: [
        {
          q: "How much downtime does 99.9% uptime allow?",
          a: `About ${human(downtimeSeconds(99.9, 30 * 86_400))} per 30 days, or ${human(downtimeSeconds(99.9, 365 * 86_400))} per year.`,
        },
        {
          q: "How much downtime does 99.99% uptime allow?",
          a: `About ${human(downtimeSeconds(99.99, 30 * 86_400))} per 30 days, or ${human(downtimeSeconds(99.99, 365 * 86_400))} per year.`,
        },
      ],
    },
  ],
};

const CRON_EXAMPLES = ["30 3 * * *", "*/15 * * * *", "0 9 * * 1-5", "cron(0 2 * * ? *)", "rate(1 hour)", "@daily"];
const FROM = new Date("2026-10-22T12:00:00Z");

const cron: Page = {
  path: "/tools/cron-check-in",
  family: "tools",
  title: "Cron expression to check-in: next runs and ping code",
  description:
    "Paste a cron, AWS cron() or rate() expression: see the next runs and get the check-in line for Node, Go or curl to monitor the job with Pagerless.",
  h1: "Cron to check-in helper",
  eyebrow: "Free tool",
  lede: "Paste a schedule. Get the next runs, the equivalent 5-field cron, and the line that makes the job report each run.",
  pager: { lines: ["CRON: DAILY 03:30", "NEXT RUN IN 15 HR"], tone: "green" },
  updated: U,
  kind: "WebApplication",
  island: "cron",
  summary: "Convert cron, AWS cron() and rate() to check-in code.",
  related: ["/docs/check-ins", "/solutions/cron-job-monitoring", "/guides/cron-monitoring"],
  blocks: [
    {
      t: "island",
      html: raw(
        `<div class="tool"><div class="grid2"><div><label for="cron-expr">Schedule</label><input id="cron-expr" value="cron(0 2 * * ? *)" spellcheck="false" autocomplete="off"></div><div><label for="cron-name">Job name</label><input id="cron-name" value="nightly-sync" spellcheck="false" autocomplete="off"></div></div><div class="out" id="cron-out" aria-live="polite"></div></div>`,
      ),
      md: "Interactive helper at https://pagerless.dev/tools/cron-check-in",
    },
    {
      t: "table",
      caption: "Examples (next run after 12:00 UTC on October 22, 2026)",
      head: ["You write", "Pagerless watches", "Next run"],
      rows: CRON_EXAMPLES.map((e) => {
        const s = toSchedule(e);
        const watch = !s ? "not exact" : "cron" in s ? `\`${s.cron}\`` : `every ${s.expectEverySeconds / 60} min`;
        const next =
          s && "cron" in s
            ? `${nextRuns(s.cron, FROM, 1)[0]?.toISOString().replace("T", " ").slice(0, 16) ?? ""} UTC`
            : "an hour after the last ping";
        return [`\`${e}\``, watch, next];
      }),
    },
    {
      t: "p",
      text: "AWS cron has six fields with `?` and weekdays 1 to 7 (Sunday is 1); it becomes standard cron with weekdays 0 to 6. AWS `L`, `W` and `#` can't be converted exactly, so such a job is watched without a schedule (failures still alert).",
    },
  ],
};

const SAMPLE = rotation(["Maya", "Sam", "Priya"], "2026-11-02", 7, 6);

const schedule: Page = {
  path: "/tools/on-call-schedule",
  family: "tools",
  title: "On-call schedule maker: free weekly rotation builder",
  description:
    "Build a fair on-call rotation in seconds: names, start date and shift length in, a primary and backup per shift out, ready to copy as CSV.",
  h1: "On-call schedule maker",
  eyebrow: "Free tool",
  lede: "Names in, a fair rotation out: a primary and a backup for every shift, ready to paste into a calendar or spreadsheet.",
  pager: { lines: ["THIS WEEK: MAYA", "BACKUP: SAM"], tone: "green" },
  updated: U,
  kind: "WebApplication",
  island: "schedule",
  summary: "Make a fair weekly on-call rotation with backups.",
  related: ["/guides/on-call-for-small-teams", "/glossary/on-call", "/solutions/small-teams"],
  blocks: [
    {
      t: "island",
      html: raw(`<div class="tool"><label for="rot-names">People, one per line</label><textarea id="rot-names" rows="4">Maya
Sam
Priya</textarea><div class="grid2"><div><label for="rot-start">First shift starts</label><input id="rot-start" type="date" value="2026-11-02"></div><div><label for="rot-len">Shift length</label><select id="rot-len"><option value="7" selected>1 week</option><option value="14">2 weeks</option><option value="1">1 day</option><option value="3">3 days</option></select></div><div><label for="rot-count">Number of shifts</label><input id="rot-count" type="number" min="1" max="104" value="8"></div></div><div class="out" id="rot-out" aria-live="polite"></div></div>`),
      md: "Interactive maker at https://pagerless.dev/tools/on-call-schedule",
    },
    { t: "h2", text: "Example" },
    {
      t: "table",
      caption: "Three people, weekly shifts",
      head: ["Dates", "Primary", "Backup"],
      rows: SAMPLE.map((r) => [`${r.start} to ${r.end}`, r.primary, r.backup]),
    },
    {
      t: "p",
      text: "Each person is backup the week before they are primary, so they know what's going on when their week starts.",
    },
    {
      t: "note",
      text: "Pagerless itself uses an escalation order rather than rotations: change who is first when the week changes.",
    },
  ],
};

const blank = postmortem({ title: "", date: "", duration: "", impact: "", cause: "", fix: "" });

const pm: Page = {
  path: "/tools/postmortem-template",
  family: "tools",
  title: "Blameless postmortem template generator (free)",
  description:
    "Generate a blameless postmortem in Markdown: summary, impact, timeline, cause, what went well and action items with owners. Copy it into any doc.",
  h1: "Postmortem template generator",
  eyebrow: "Free tool",
  lede: "Fill in what you know; the template fills the rest with prompts. Copy the Markdown into your docs, issue tracker or wiki.",
  pager: { lines: ["POSTMORTEM: DRAFT", "BLAMELESS. SHORT."], tone: "green" },
  updated: U,
  kind: "WebApplication",
  island: "postmortem",
  summary: "Generate a blameless postmortem in Markdown.",
  related: ["/guides/postmortems", "/glossary/postmortem", "/glossary/blameless"],
  blocks: [
    {
      t: "island",
      html: raw(
        `<form class="tool" id="pm-form"><div class="grid2"><div><label for="pm-title">What broke</label><input id="pm-title" placeholder="Checkout failed for card payments"></div><div><label for="pm-date">Date</label><input id="pm-date" type="date"></div><div><label for="pm-duration">Duration</label><input id="pm-duration" placeholder="03:09 to 03:16 UTC (7 minutes)"></div></div><label for="pm-impact">Impact</label><input id="pm-impact" placeholder="About 40 customers could not pay"><label for="pm-cause">Cause</label><input id="pm-cause" placeholder="The 03:08 deploy shipped without the new Stripe key"><label for="pm-fix">Fix</label><input id="pm-fix" placeholder="Rolled back to the previous deployment"><label for="pm-out">Markdown</label><textarea id="pm-out" rows="18" readonly>${esc(blank)}</textarea><div class="row"><button type="button" class="btn sm" id="pm-copy">Copy Markdown</button></div></form>`,
      ),
      md: `\`\`\`markdown\n${blank}\`\`\``,
    },
    { t: "p", text: "Why each section is there: [how to write a blameless postmortem](/guides/postmortems)." },
  ],
};

export const toolPages: Page[] = [schedule, uptime, pm, cron];

export const toolsHub: Page = {
  path: "/tools",
  family: "tools",
  title: "Free on-call tools: schedules, SLA, postmortems, cron",
  description:
    "Free tools for on-call: an on-call schedule maker, an uptime and SLA calculator, a postmortem template generator and a cron to check-in helper.",
  h1: "Free tools",
  eyebrow: "No sign-up",
  lede: "Small tools for people on call. Free, no account, nothing leaves your browser.",
  kind: "CollectionPage",
  updated: U,
  summary: "Free on-call tools.",
  blocks: [{ t: "cards", items: toolPages.map((p) => ({ href: p.path, title: p.h1, text: p.summary ?? p.lede })) }],
};
