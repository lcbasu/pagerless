import {
  type AccountSettings,
  type Action,
  type Channel,
  type CheckInView,
  type OutcomeCounts,
  type Person,
  type PolicyRule,
  PRESETS,
  type Problem,
} from "@pagerless/schema";
import type { AlertSettings, FeedItem, Home, Me, PlanInfo, Project, TimelineItem, Weekly } from "../api";

/**
 * Maya's sample data, matching the mock in docs/artifacts/pagerless.html#mock.
 * Times are local wall-clock times in the week of Thursday 22 October 2026, so the UI reads
 * "3:09 am" in any time zone.
 */
const at = (day: number, h: number, m: number, s = 0) => new Date(2026, 9, day, h, m, s).getTime();

export const SEED_NOW = at(22, 3, 10, 19);

/** A scheduled job on Maya's Shop that last ran fine. */
function job(slug: string, name: string, over: Partial<CheckInView>): CheckInView {
  return {
    projectId: "prj_shop",
    slug,
    name,
    expectEverySeconds: null,
    cron: null,
    tz: null,
    graceSeconds: 900,
    level: "tell",
    editedInApp: false,
    paused: false,
    createdAt: at(1, 0, 0),
    lastAt: null,
    lastStatus: "ok",
    lastDurationMs: 95_000,
    nextDueAt: null,
    state: "ok",
    problemId: null,
    ...over,
  };
}

export type MockState = {
  me: Me;
  people: Person[];
  channels: Channel[];
  projects: Project[];
  /** Scheduled jobs per app. */
  checkIns: CheckInView[];
  rules: PolicyRule[];
  problems: Problem[];
  actions: Action[];
  timelines: Record<string, TimelineItem[]>;
  appNames: Record<string, string>;
  feed: FeedItem[];
  stats: Home["stats"];
  fixedToday: number;
  today: OutcomeCounts;
  weekly: Weekly;
  alerts: AlertSettings;
  plan: PlanInfo;
  ingestKey: string;
  settings: AccountSettings;
};

const maya: Person = {
  id: "per_maya",
  name: "Maya",
  email: "maya@mayasshop.com",
  role: "owner",
  order: 0,
  phoneE164: "+15550100142",
};
const sam: Person = {
  id: "per_sam",
  name: "Sam",
  email: "sam@mayasshop.com",
  role: "member",
  order: 1,
  phoneE164: null,
};

const payments: Problem = {
  id: "prb_payments",
  projectId: "prj_shop",
  key: "payments_failing:checkout",
  title: "Payments stopped working",
  state: "open",
  decision: {
    level: "wake",
    confidence: 0.99,
    decidedBy: "floor",
    reason: "Payments failing always wakes someone.",
    floor: "payments_failing",
  },
  diagnosis: {
    what: "4 in 10 people who try to pay see an error. 37 people so far.",
    why: "It started right after the 3:08 update to your shop. That update changed how card payments are sent.",
    plan: [{ kind: "undo_update", title: "Undo the 3:08 update", params: { toVersion: "dpl_307" } }],
    confidence: 0.93,
    model: "claude-opus-5-5",
  },
  eventCount: 1912,
  openedAt: at(22, 3, 9, 50),
  lastSeenAt: at(22, 3, 10, 20),
  ackedAt: null,
  ackedBy: null,
  resolvedAt: null,
  summary: null,
};

const undo: Action = {
  id: "act_undo",
  problemId: "prb_payments",
  kind: "undo_update",
  title: "Undo the 3:08 update",
  params: {
    toVersion: "dpl_307",
    effect: "Your shop goes back to how it was at 3:07. Takes about 20 seconds.",
  },
  target: { hostId: "vercel", connectionId: "con_vercel", resource: "mayas-shop" },
  proposedBy: "helper",
  policy: "ask",
  state: "awaiting_approval",
  reversible: true,
  approval: null,
  result: null,
  createdAt: at(22, 3, 10),
  updatedAt: at(22, 3, 10),
};

/** A fix the helper ran alone (no one's yes): what makes a closed problem "handled alone". */
function helperFix(id: string, problemId: string, kind: Action["kind"], title: string, doneAt: number): Action {
  return {
    ...undo,
    id,
    problemId,
    kind,
    title,
    params: {},
    target: null,
    policy: "alone",
    state: "done",
    approval: null,
    createdAt: doneAt,
    updatedAt: doneAt,
  };
}

function resolvedProblem(id: string, title: string, openedAt: number, minutes: number, summary: string): Problem {
  return {
    id,
    projectId: "prj_shop",
    key: id,
    title,
    state: "resolved",
    decision: { level: "tell", confidence: 0.9, decidedBy: "baseline", reason: "Fixed by the helper.", floor: null },
    diagnosis: null,
    eventCount: 40,
    openedAt,
    lastSeenAt: openedAt + minutes * 60_000,
    ackedAt: null,
    ackedBy: null,
    resolvedAt: openedAt + minutes * 60_000,
    summary,
  };
}

export function seed(): MockState {
  return {
    me: { person: maya, account: { id: "acc_maya", name: "Maya's Shop" }, hasPasskey: true },
    people: [maya, sam],
    channels: [
      {
        id: "chn_app",
        kind: "push_ios",
        personId: "per_maya",
        config: {},
        levels: ["wake", "tell"],
        lastTestAt: at(22, 0, 5),
        lastTestOk: true,
      },
      {
        id: "chn_call",
        kind: "call",
        personId: "per_maya",
        config: { twilioRef: "secret:twilio" },
        levels: ["wake"],
        lastTestAt: at(22, 0, 5),
        lastTestOk: true,
      },
      {
        id: "chn_slack",
        kind: "slack",
        personId: null,
        config: { channel: "#shop" },
        levels: [],
        lastTestAt: null,
        lastTestOk: null,
      },
    ],
    projects: [
      { id: "prj_shop", name: "Maya's Shop", host: "vercel", state: "up", since: at(15, 3, 0) },
      { id: "prj_gift", name: "Gift card site", host: "railway", state: "up", since: at(22, 3, 0) - 30 * 86_400_000 },
      { id: "prj_blog", name: "Old blog", host: null, state: "paused", since: null },
    ],
    checkIns: [
      job("nightly-backup", "Nightly backup", { cron: "30 3 * * *", lastAt: at(22, 3, 31), nextDueAt: at(23, 3, 30) }),
      job("weekly-report", "Weekly report", {
        expectEverySeconds: 7 * 86_400,
        lastAt: at(19, 9, 0),
        nextDueAt: at(26, 9, 0),
      }),
    ],
    rules: PRESETS.balanced.map((r) => ({ ...r })),
    problems: [
      payments,
      resolvedProblem(
        "prb_slow",
        "Shop got slow during a sale",
        at(21, 19, 40),
        120,
        "Helper added capacity for 2 hours, then removed it.",
      ),
      resolvedProblem(
        "prb_email",
        "Order emails stuck",
        at(20, 11, 2),
        3,
        "Helper restarted the email sender. 31 emails went out.",
      ),
    ],
    actions: [
      undo,
      helperFix("act_slow", "prb_slow", "add_capacity", "Add capacity for 2 hours", at(21, 19, 41)),
      helperFix("act_email_restart", "prb_email", "restart", "Restart the email sender", at(20, 11, 3)),
    ],
    timelines: {
      prb_payments: [
        { at: at(22, 3, 8), text: "You (via your AI) updated the shop", hot: false },
        { at: at(22, 3, 9), text: "Payments started failing", hot: false },
        { at: at(22, 3, 9, 20), text: "1,912 errors grouped into this one problem", hot: false },
        { at: at(22, 3, 10), text: "Helper compared the update with the version before", hot: false },
        { at: at(22, 3, 10, 5), text: "Helper found the cause and suggested a fix", hot: false },
        { at: at(22, 3, 10, 10), text: "Phone rang Maya. Calls at 3:15 if no answer", hot: true },
      ],
    },
    appNames: { prj_shop: "Maya's Shop", prj_gift: "Gift card site", prj_blog: "Old blog" },
    feed: [
      {
        id: "f1",
        kind: "fixed",
        title: "Shop got slow during a sale",
        detail: "Helper added capacity for 2 hours, then removed it.",
        at: at(21, 19, 40),
        problemId: "prb_slow",
      },
      {
        id: "f2",
        kind: "fixed",
        title: "Order emails stuck",
        detail: "Helper restarted the email sender. 31 emails went out.",
        at: at(20, 11, 2),
        problemId: "prb_email",
      },
      {
        id: "f3",
        kind: "told",
        title: "Nightly backup ran 12 minutes late",
        detail: "It finished fine. No action.",
        at: at(19, 2, 15),
        problemId: null,
      },
    ],
    stats: { fixed: 148, told: 4, needed: 0, resolved: 148, fixedByHelper: 148, neededYou: 0 },
    fixedToday: 12,
    today: { resolved: 12, fixedByHelper: 12, neededYou: 0 },
    weekly: { fixed: 213, needed: 1, resolved: 214, fixedByHelper: 213, neededYou: 1, secondsSpent: 9 },
    alerts: {
      wakeFor: ["Payments down", "Shop down", "Can't log in"],
      quietHours: { from: "11 pm", to: "7 am" },
      summary: { at: "8 am", where: "Slack" },
    },
    plan: { plan: "free", people: { used: 2, limit: 2 }, apps: 3, limits: { people: 2, apps: 3 } },
    ingestKey: "pl_live_8f2c4e7d1b9a0c3e5f6a7b8c9d0e1a91",
    settings: { timeZone: null },
  };
}
