import { DurableObject } from "cloudflare:workers";
import { createDecide } from "@pagerless/decide";
import {
  type AccountAlertsApi,
  type AccountApi,
  type AccountCheckInsApi,
  type AccountConnectionsApi,
  AccountError,
  type AccountEscalationApi,
  type AccountPasskeysApi,
  type AccountProblemsApi,
  type AccountProjectNamesApi,
  type AccountSecretsApi,
  type AccountServicesApi,
  type AccountSettings,
  type AccountSettingsApi,
  type AccountStatusApi,
  type AccountTrafficApi,
  type Action,
  ActionKind,
  ActionNotReportable,
  ActionResult,
  type ActionState,
  Activity,
  type AgentLoopApi,
  AlertSettings,
  type ApprovalChallenge,
  type ApprovalProof,
  type AskHumanInput,
  type AuditEntry,
  Channel,
  ChannelKind,
  CheckInEdit,
  CheckInSlug,
  type CheckInView,
  checkInName,
  type DecideInput,
  type Decider,
  type Decision,
  type DeliveryRecord,
  type DiagnoseInput,
  Diagnosis,
  type EscalationClaim,
  evaluatePolicy,
  type FloorKind,
  followingCheckInDue,
  type HeartbeatStatus,
  type Helper,
  HostConnection,
  type HumanAnswer,
  type HumanQuestion,
  type IngestEvent,
  type IngestResult,
  jobKey,
  Level,
  nextCheckInDue,
  PasskeyCredential,
  Person,
  PolicyPreset,
  PolicyRule,
  PRESETS,
  type Problem,
  type ProblemDetail,
  type ProblemRate,
  type ProblemSignal,
  type ProblemState,
  type ProblemTraffic,
  type ProposeActionInput,
  QuestionClosed,
  QueueMessage,
  SECRET_REF_RE,
  type ServiceFacts,
  type ServiceSignal,
  SignalKind,
  type TimelineItem,
  TimeZone,
  Timing,
  type WeekStats,
  WorkflowIds,
  whyNotReportable,
} from "@pagerless/schema";
import {
  activityServiceOf,
  capTags,
  isLoggedSignal,
  OVERFLOW_SERVICE,
  parseWatchers,
  platformOf,
  RUNNING_STEADY_MS,
  runningAgainText,
  signalKindOf,
  signalLevel,
  signalTitle,
  watcherOf,
  withWatcher,
} from "./activity.js";
import { appendAudit, readAudit, verifyChain } from "./audit.js";
import {
  type CheckInRow,
  checkInKey,
  failedRunText,
  failedTitle,
  levelReason,
  MAX_CHECKINS_PER_PROJECT,
  missedAgainText,
  missedTitle,
  ranText,
  timingOf,
  toCheckInView,
} from "./checkins.js";
import { migrate } from "./db.js";
import { decideSafely, rulesDecider } from "./decider.js";
import type { Env } from "./env.js";
import { base64url, canonicalJson } from "./hash.js";
import { cryptoRandom, newId, type Random } from "./ids.js";
import { DEFAULT_MONTHLY_ALLOWANCE_MICRO_USD, SqlMeter } from "./meter.js";
import { challengeOf, verifyPasskey } from "./passkey.js";
import { planActions } from "./plan.js";
import {
  type ActionRow,
  type ConnectionRow,
  type CounterRow,
  type OutboxKind,
  type OutboxRow,
  type PatternRow,
  type ProblemRow,
  type QuestionRow,
  toAction,
  toConnection,
  toProblem,
  toQuestion,
} from "./rows.js";
import { scrub, scrubRoute } from "./scrub.js";
import { DATA_KEY_AAD, decodeText, encodeText, open, parseMasterKey, type Sealed, seal } from "./secrets.js";
import {
  bucketStart,
  type Counter,
  crashLoopOverThreshold,
  crashRestarts,
  FLOOR_TITLES,
  Floor,
  fingerprintOf,
  floorKey,
  floorMinimum,
  http5xxOverThreshold,
  is5xx,
  isErrorLike,
  isPaymentEvent,
  isPaymentRoute,
  isProcessExit,
  isRequestMetric,
  isStartupCrash,
  nextCadence,
  patternKey,
  patternTitle,
  paymentsOverThreshold,
  paymentsShareBelowFloor,
  rollCounter,
  silentKey,
  windowCount,
} from "./signals.js";
import {
  actionStateText,
  clip,
  DEFAULT_ALERT_SETTINGS,
  decidedText,
  deliveryText,
  groupedMilestone,
  groupedText,
  HOT_ACTION_STATES,
  proposedText,
  TIMELINE_DEFAULT_LIMIT,
  TIMELINE_MAX_LIMIT,
  wholeDays,
  withFloors,
} from "./timeline.js";

const DAY_MS = 86_400_000;
/** Kinds whose approval needs a passkey (Face ID / fingerprint); a plain tap is not enough. */
export const PASSKEY_REQUIRED: ReadonlySet<ActionKind> = new Set<ActionKind>([
  "undo_update",
  "email_customers",
  "data_change",
]);
const PROCESSED_EVENT_TTL_MS = 7 * DAY_MS;
const PROBLEM_MINUTES_TTL_MS = DAY_MS;
/** Per-second traffic rows are only read by Fix's verify (minutes): keep one hour. */
const TRAFFIC_TTL_MS = 60 * 60_000;
const QUESTION_TTL_MS = 30 * 60_000;
const DECIDE_TIMEOUT_MS = 15_000;
const OUTBOX_BATCH = 50;
const AUDIT_EXPORT_CHUNK = 5000;
/** The activity log is trimmed back to Activity.keepPerService once a service is this many over it. */
const ACTIVITY_TRIM_SLACK = 20;
/** Most service names one serviceActivity call may ask for (a unit's keys). */
const ACTIVITY_MAX_KEYS = 30;

/** Where a problem came from: the service of its first signal and that signal's kind. */
type Origin = { service: string | null; kind: SignalKind | null };

const ACTION_TRANSITIONS: Record<ActionState, readonly ActionState[]> = {
  proposed: ["awaiting_approval", "approved", "refused", "rejected"],
  awaiting_approval: ["approved", "rejected"],
  approved: ["running", "failed", "rejected"],
  running: ["verifying", "done", "failed", "reverted"],
  verifying: ["done", "failed", "reverted"],
  failed: ["reverted"],
  done: ["reverted"],
  rejected: [],
  refused: [],
  reverted: [],
};

export type WorkflowBinding = "ESCALATE" | "FIX" | "DIGEST" | "CHANNEL_CHECK";

/** Starts a Workflow instance; resolves when it exists (created now or earlier). */
export type WorkflowStarter = (
  binding: WorkflowBinding,
  id: string,
  params: Record<string, string | number>,
) => Promise<void>;

/** Backoff for undispatched outbox rows: 1 s, 2 s, 4 s … capped at 5 minutes. */
export function outboxBackoffMs(attempts: number): number {
  return Math.min(300_000, 1000 * 2 ** Math.max(0, attempts - 1));
}

function errText(err: unknown): string {
  return (err instanceof Error ? err.message : String(err)).slice(0, 500);
}

/**
 * One per customer: the single writer for everything about that account (D-4).
 * Every state change and its audit entry and outbox row commit in one SQLite transaction (P-4);
 * side effects (Workflows, deliveries, the decider) run after commit from the outbox.
 */
export class AccountDO
  extends DurableObject<Env>
  implements
    AccountApi,
    AgentLoopApi,
    AccountCheckInsApi,
    AccountPasskeysApi,
    AccountSecretsApi,
    AccountServicesApi,
    AccountConnectionsApi,
    AccountProblemsApi,
    AccountAlertsApi,
    AccountEscalationApi,
    AccountSettingsApi,
    AccountProjectNamesApi,
    AccountStatusApi,
    AccountTrafficApi
{
  private readonly sql: SqlStorage;
  /** Injectable for tests: clock, randomness, AI and workflow starter. Null AI = built on first use. */
  now: () => number = () => Date.now();
  random: Random = cryptoRandom;
  decider: Decider | null = null;
  /** What `ai()` built last and with which zone; injected (test) clients are never rebuilt. */
  private aiBuilt: { zone: string | null; decider: Decider; helper: Helper } | null = null;
  helper: Helper | null = null;
  startWorkflow: WorkflowStarter = (binding, id, params) => this.startWorkflowDefault(binding, id, params);
  private draining: Promise<void> | null = null;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    void ctx.blockConcurrencyWhile(async () => {
      migrate(this.sql, ctx.storage);
      if (this.sql.exec("SELECT COUNT(*) AS n FROM rules").one().n === 0) this.writeRules(PRESETS.balanced);
    });
  }

  // ───────────────────────────── helpers ─────────────────────────────

  /** Builds the decider and helper from @pagerless/decide; rules only if AI config is broken. */
  private ai(): { decider: Decider; helper: Helper | null } {
    const zone = this.timeZone();
    // The zone can come from alert settings or a channel, so rebuild when it changes.
    const built0 = this.aiBuilt;
    if (built0 && built0.zone !== zone) {
      if (this.decider === built0.decider) this.decider = null;
      if (this.helper === built0.helper) this.helper = null;
      this.aiBuilt = null;
    }
    if (this.decider) return { decider: this.decider, helper: this.helper };
    try {
      const meter = new SqlMeter(
        this.sql,
        () => this.now(),
        this.envInt(this.env.AI_MONTHLY_ALLOWANCE_MICRO_USD, DEFAULT_MONTHLY_ALLOWANCE_MICRO_USD),
      );
      const built = createDecide(this.env, { meter, now: () => this.now(), timeZone: zone });
      this.decider = built.decider;
      this.helper = this.helper ?? built.helper;
      this.aiBuilt = { zone, decider: built.decider, helper: built.helper };
    } catch (err) {
      console.error(JSON.stringify({ msg: "AI unavailable; rules only", error: errText(err) }));
      this.decider = rulesDecider;
    }
    return { decider: this.decider, helper: this.helper };
  }

  /**
   * IANA time zone for plain-words times ("the 3:08 update"): the account setting, else the quiet
   * hours zone, else the first channel with a `tz`. Null when none is known: then text says "the
   * latest update" or names UTC, never a bare UTC clock time that reads as local.
   */
  private timeZone(): string | null {
    const candidates = [this.meta("time_zone"), this.storedQuietHoursZone(), ...this.channelZones()];
    for (const tz of candidates) if (tz && isKnownZone(tz)) return tz;
    return null;
  }

  private storedQuietHoursZone(): string | null {
    const raw = this.meta("alert_settings");
    if (!raw) return null;
    try {
      const parsed = AlertSettings.safeParse(JSON.parse(raw));
      return parsed.success ? (parsed.data.quietHours?.tz ?? null) : null;
    } catch {
      return null;
    }
  }

  private channelZones(): string[] {
    const zones: string[] = [];
    for (const r of this.rows<{ json: string }>("SELECT json FROM channels ORDER BY id")) {
      try {
        const tz = (JSON.parse(r.json) as { config?: Record<string, unknown> }).config?.tz;
        if (typeof tz === "string" && tz.trim()) zones.push(tz.trim());
      } catch {
        // A broken row has no zone to offer; the rest still count.
      }
    }
    return zones;
  }

  async getSettings(): Promise<AccountSettings> {
    return { timeZone: this.timeZone() };
  }

  async setTimeZone(timeZone: string, personId: string): Promise<AccountSettings> {
    const parsed = TimeZone.safeParse(timeZone);
    if (!parsed.success) throw new AccountError("invalid_input", `unknown time zone ${String(timeZone).slice(0, 60)}`);
    this.tx(() => {
      this.setMeta("time_zone", parsed.data);
      this.audit_(personId, "settings.time_zone", { timeZone: parsed.data });
    });
    // ai() rebuilds its clients on next use: the resolved zone changed.
    return { timeZone: parsed.data };
  }

  /** api copies the project's name here so alerts can say which app broke ("· Maya's Shop"). */
  async setProjectName(projectId: string, name: string): Promise<void> {
    const id = String(projectId).trim();
    if (!id || id.length > 64) throw new AccountError("invalid_input", "project id must be 1-64 characters");
    const clean = plainName(name);
    if (clean) this.setMeta(`project_name:${id}`, clean);
    else this.sql.exec("DELETE FROM meta WHERE k = ?", `project_name:${id}`);
  }

  async projectName(projectId: string): Promise<string | null> {
    return this.meta(`project_name:${String(projectId).trim()}`);
  }

  async getAlertSettings(): Promise<AlertSettings> {
    const raw = this.meta("alert_settings");
    if (!raw) return { ...DEFAULT_ALERT_SETTINGS, wakeFor: [...DEFAULT_ALERT_SETTINGS.wakeFor] };
    const parsed = AlertSettings.safeParse(JSON.parse(raw));
    // A stored value that no longer parses must not silence alerts: fall back to the defaults, loudly.
    if (!parsed.success) {
      console.error(JSON.stringify({ msg: "stored alert settings are invalid; using defaults" }));
      return { ...DEFAULT_ALERT_SETTINGS, wakeFor: [...DEFAULT_ALERT_SETTINGS.wakeFor] };
    }
    return parsed.data;
  }

  /** Saves quiet hours, the wake-for list (floor signals always stay in it) and the morning summary. */
  async setAlertSettings(s: AlertSettings, personId: string): Promise<AlertSettings> {
    const parsed = AlertSettings.safeParse(s);
    if (!parsed.success) throw new AccountError("invalid_input", "alert settings do not match the schema");
    const tz = parsed.data.quietHours?.tz;
    if (tz !== undefined) {
      try {
        new Intl.DateTimeFormat("en-US", { timeZone: tz });
      } catch {
        throw new AccountError("invalid_input", `unknown time zone ${tz.slice(0, 60)}`);
      }
    }
    const next: AlertSettings = { ...parsed.data, wakeFor: withFloors(parsed.data.wakeFor) };
    this.tx(() => {
      this.setMeta("alert_settings", JSON.stringify(next));
      this.audit_(personId, "settings.alerts", {
        quietHours: next.quietHours,
        wakeFor: next.wakeFor,
        morningSummary: next.morningSummary,
      });
    });
    return next;
  }

  private rows<T extends Record<string, SqlStorageValue>>(query: string, ...args: SqlStorageValue[]): T[] {
    return this.sql.exec<T>(query, ...args).toArray();
  }

  private first<T extends Record<string, SqlStorageValue>>(query: string, ...args: SqlStorageValue[]): T | null {
    return this.rows<T>(query, ...args)[0] ?? null;
  }

  private tx<T>(fn: () => T): T {
    return this.ctx.storage.transactionSync(fn);
  }

  private audit_(actor: string, kind: string, data: Record<string, unknown>): AuditEntry {
    return appendAudit(this.sql, this.now(), actor, kind, data);
  }

  /**
   * Appends a plain-words timeline entry for a problem. Call inside the transaction that makes the
   * change. With `dedupe`, a second entry with the same key is ignored (retried reports).
   */
  private event_(
    problemId: string,
    kind: string,
    text: string,
    opts: { hot?: boolean; at?: number; dedupe?: string } = {},
  ): void {
    this.sql.exec(
      "INSERT OR IGNORE INTO problem_events (problem_id, at, kind, text, hot, dedupe) VALUES (?, ?, ?, ?, ?, ?)",
      problemId,
      opts.at ?? this.now(),
      kind.slice(0, 40),
      clip(scrub(text, 2000)),
      opts.hot ? 1 : 0,
      opts.dedupe ?? null,
    );
  }

  /** A person's display name for the timeline; agents, the helper and the system get plain labels. */
  private nameOf(actor: string): string {
    if (actor.startsWith("agent:")) return "Your agent";
    if (actor === "helper") return "The helper";
    if (actor === "system" || actor === "flow" || actor === "decider") return "Pagerless";
    const row = this.first<{ json: string }>("SELECT json FROM people WHERE id = ?", actor);
    return row ? (JSON.parse(row.json) as Person).name : "Someone";
  }

  private meta(k: string): string | null {
    return this.first<{ v: string }>("SELECT v FROM meta WHERE k = ?", k)?.v ?? null;
  }

  private setMeta(k: string, v: string): void {
    this.sql.exec("INSERT OR REPLACE INTO meta (k, v) VALUES (?, ?)", k, v);
  }

  private accountId(): string {
    const id = this.meta("account_id") ?? this.ctx.id.name;
    if (!id) throw new AccountError("invalid_state", "account id unknown: the Durable Object was not created by name");
    return id;
  }

  private envInt(v: string | undefined, fallback: number): number {
    const n = v === undefined ? Number.NaN : Number(v);
    return Number.isFinite(n) && n > 0 ? n : fallback;
  }

  private silentAfterMs(): number {
    return this.envInt(this.env.HEARTBEAT_SILENT_S, Floor.silentAfterS) * 1000;
  }

  private approvalTtlMs(): number {
    return this.envInt(this.env.APPROVAL_TTL_S, Timing.approvalTtlS) * 1000;
  }

  private problemRow(id: string): ProblemRow {
    const row = this.first<ProblemRow>("SELECT * FROM problems WHERE id = ?", id);
    if (!row) throw new AccountError("not_found", `problem ${id} not found`);
    return row;
  }

  private actionRow(id: string): ActionRow {
    const row = this.first<ActionRow>("SELECT * FROM actions WHERE id = ?", id);
    if (!row) throw new AccountError("not_found", `action ${id} not found`);
    return row;
  }

  private personOrThrow(id: string): Person {
    const row = this.first<{ json: string }>("SELECT json FROM people WHERE id = ?", id);
    if (!row) throw new AccountError("not_found", `person ${id} not found`);
    return JSON.parse(row.json) as Person;
  }

  private enqueue(kind: OutboxKind, ref: string, workflowId: string | null, payload: Record<string, unknown>): void {
    const now = this.now();
    this.sql.exec(
      `INSERT INTO outbox (kind, ref, workflow_id, payload, created_at, next_attempt_at)
       VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT DO NOTHING`,
      kind,
      ref,
      workflowId,
      JSON.stringify(payload),
      now,
      now,
    );
  }

  /**
   * Starts Fix for an approved action, except an agent's own target-less action: the agent does that
   * one itself and reports back (reportActionResult), which then starts Fix to verify.
   */
  private enqueueFix(actionId: string, problemId: string): void {
    const a = this.actionRow(actionId);
    if (a.proposed_by === "agent" && a.target === null) return;
    this.enqueue("fix", actionId, WorkflowIds.fix(actionId), { problemId });
  }

  /**
   * One helper diagnosis per problem: helper calls cost allowance. One exception: when the floor upgrades a
   * problem whose only diagnosis is the "couldn't diagnose" placeholder (the first error arrived alone, before
   * there was enough signal), it gets exactly one more try.
   */
  private enqueueDiagnose(problemId: string, opts: { floorUpgrade?: boolean } = {}): void {
    const queued = this.first<{ n: number }>(
      "SELECT COUNT(*) AS n FROM outbox WHERE kind = 'diagnose' AND ref = ?",
      problemId,
    );
    const n = queued?.n ?? 0;
    if (n > 0) {
      if (!opts.floorUpgrade || n >= 2) return;
      const row = this.problemRow(problemId);
      if (row.diagnosis !== null && !isPlaceholderDiagnosis(row.diagnosis)) return;
    }
    this.enqueue("diagnose", problemId, null, { problemId });
  }

  private enqueueEscalate(problemId: string): void {
    const existing = this.first<{ n: number }>(
      "SELECT COUNT(*) AS n FROM outbox WHERE kind = 'escalate' AND ref = ?",
      problemId,
    );
    // A tell that is later upgraded to wake gets a second, distinct run (the first may have finished).
    const id = existing && existing.n > 0 ? `${WorkflowIds.escalate(problemId)}_wake` : WorkflowIds.escalate(problemId);
    this.enqueue("escalate", problemId, id, { problemId });
  }

  private async startWorkflowDefault(binding: WorkflowBinding, id: string, params: Record<string, string | number>) {
    const wf: Workflow<unknown> | undefined = this.env[binding];
    if (!wf) throw new Error(`${binding} binding missing; will retry`);
    try {
      await wf.create({ id, params: params as never });
    } catch (err) {
      // Idempotent start: if the instance already exists, the earlier attempt went through.
      try {
        await wf.get(id);
      } catch {
        throw err;
      }
    }
  }

  // ───────────────────────────── ingest ─────────────────────────────

  async ingest(messages: QueueMessage[]): Promise<IngestResult> {
    const valid: QueueMessage[] = [];
    let ignored = 0;
    for (const m of messages) {
      const parsed = QueueMessage.safeParse(m);
      if (parsed.success) valid.push(parsed.data);
      else ignored++;
    }
    const opened = new Set<string>();
    const updated = new Set<string>();
    this.tx(() => {
      for (const msg of valid) {
        const known = this.meta("account_id");
        if (known === null) this.setMeta("account_id", msg.accountId);
        else if (known !== msg.accountId) {
          ignored++;
          continue;
        }
        const dedupe = `${msg.projectId}:${msg.event.id}`;
        if (this.first("SELECT 1 AS x FROM processed_events WHERE id = ?", dedupe)) {
          ignored++;
          continue;
        }
        this.sql.exec("INSERT INTO processed_events (id, at) VALUES (?, ?)", dedupe, this.now());
        const r = this.ingestLogged(msg);
        if (r === null) ignored++;
        else for (const [id, isNew] of r) (isNew ? opened : updated).add(id);
      }
      this.settleRecoveries(this.now());
    });
    for (const id of opened) updated.delete(id);
    await this.afterCommit();
    return { opened: [...opened], updated: [...updated], ignored };
  }

  /**
   * ingestOne, then the signal goes in its service's activity log (heartbeats and successful request
   * metrics aside) with the problem it opened, joined or closed, or none. A repeated deploy (a restart
   * or cold start announcing the same release) is not logged: it would crowd out the rest.
   */
  private ingestLogged(msg: QueueMessage): Map<string, boolean> | null {
    const e = msg.event;
    if (!isLoggedSignal(e)) return this.ingestOne(msg, null);
    const kind = signalKindOf(e);
    const repeat =
      e.type === "deploy" &&
      e.release !== undefined &&
      this.first<{ release: string }>(
        "SELECT release FROM deploys WHERE project_id = ? AND COALESCE(service, '') = ? ORDER BY at DESC LIMIT 1",
        msg.projectId,
        e.service,
      )?.release === e.release;
    const r = this.ingestOne(msg, kind);
    if (!repeat) {
      const problemId = r === null ? null : (r.keys().next().value ?? null);
      this.recordSignal(msg.projectId, e, kind, msg.receivedAt, problemId);
    }
    return r;
  }

  /** Returns touched problems (id → opened now), or null when the event carries no problem signal. */
  private ingestOne(msg: QueueMessage, kind: SignalKind | null): Map<string, boolean> | null {
    const { projectId, event: e } = msg;
    const at = msg.receivedAt;
    this.touchProject(projectId, at);
    const touched = new Map<string, boolean>();
    const origin: Origin = { service: activityServiceOf(e), kind };

    if (e.type === "heartbeat") {
      this.recordHeartbeat(projectId, e, at, touched);
      this.addTraffic(projectId, "hb", at, 1);
      return touched;
    }

    if (e.type === "checkin") return this.recordCheckIn(projectId, e, at, touched) ? touched : null;

    if (e.type === "deploy") {
      if (!e.release) return null;
      const last = this.first<{ release: string }>(
        "SELECT release FROM deploys WHERE project_id = ? AND COALESCE(service, '') = ? ORDER BY at DESC LIMIT 1",
        projectId,
        e.service,
      );
      if (last?.release === e.release) {
        // Same release announced again: a restart. On its own it never counts toward crash_loop
        // (healthy restarts and cold starts look the same); see crashRestarts.
        return touched;
      }
      this.sql.exec(
        "INSERT INTO deploys (project_id, service, release, at) VALUES (?, ?, ?, ?)",
        projectId,
        e.service,
        e.release.slice(0, 100),
        at,
      );
      this.audit_("system", "deploy.seen", { projectId, release: e.release.slice(0, 100), service: e.service });
      return touched;
    }

    if (e.type === "resolve") {
      // The source says it is healthy again (e.g. a CloudWatch alarm back to OK). Floors are never
      // closed this way: only the pattern this fingerprint opened, and a stopped task on this service.
      const open = e.fingerprint ? this.openProblemByKey(patternKey(projectId, e.fingerprint)) : null;
      if (open) {
        this.resolveRow(open, "system", e.title ?? "The source says it is healthy again.");
        touched.set(open.id, false);
      }
      if (kind === "alarm_ok") this.recoverService(projectId, e.service, at, touched);
      if (kind === "task_running") this.noteTaskRunning(projectId, e.service, at);
      return touched.size > 0 ? touched : null;
    }

    // A custom event saying the service is healthy is no problem of its own. Errors and metrics never
    // take this path, so a stray tag can't hide a failure.
    if (e.type === "custom" && (kind === "task_running" || kind === "alarm_ok" || kind === "resolved")) {
      if (kind === "alarm_ok") this.recoverService(projectId, e.service, at, touched);
      if (kind === "task_running") this.noteTaskRunning(projectId, e.service, at);
      return touched;
    }
    // Another task stopped: whatever started before it has not proven the service steady.
    if (kind === "task_stopped") {
      this.sql.exec(
        "DELETE FROM task_recoveries WHERE project_id = ? AND service = ?",
        projectId,
        e.service.slice(0, 100),
      );
    }

    if (isRequestMetric(e)) {
      this.addToCounter(projectId, "req", at, e.count);
      if (isPaymentRoute(e)) this.addToCounter(projectId, "pay_req", at, e.count);
      if (!isErrorLike(e)) {
        this.addTraffic(projectId, "ok", at, e.count);
        if (isPaymentRoute(e)) this.addTraffic(projectId, "pay_ok", at, e.count);
      }
    }

    const errorish = e.type === "error" || e.type === "custom" || is5xx(e);
    if (!errorish) return e.type === "metric" ? touched : null;

    if (e.type === "error") this.addToCounter(projectId, "errors", at, e.count);
    const fp = fingerprintOf(e);
    this.recordPattern(projectId, fp, e, at);

    if (isPaymentEvent(e)) {
      this.bumpFloor(projectId, "payments_failing", e, at, e.count, touched, origin, fp);
      return touched;
    }
    if (
      (isStartupCrash(e) || isProcessExit(e)) &&
      this.bumpFloor(projectId, "crash_loop", e, at, e.count, touched, origin, fp)
    ) {
      return touched;
    }
    if (is5xx(e)) {
      const c = this.addToCounter(projectId, "5xx", at, e.count);
      const req = this.counter(projectId, "req", at);
      const floorOpen = this.openProblemByKey(floorKey(projectId, "http_5xx"));
      if (floorOpen || http5xxOverThreshold(windowCount(c), windowCount(req), c.ewma)) {
        this.openOrUpdate(projectId, floorKey(projectId, "http_5xx"), FLOOR_TITLES.http_5xx, at, e.count, fp, touched, {
          floor: "http_5xx",
          origin,
        });
        return touched;
      }
    }

    const custom = e.type === "custom" && e.severity !== undefined ? e.severity : undefined;
    this.openOrUpdate(projectId, patternKey(projectId, fp), patternTitle(e), at, e.count, fp, touched, {
      floor: null,
      origin,
      ...(custom ? { severity: custom } : {}),
    });
    return touched;
  }

  /** Learns the heartbeat cadence; resolves app_silent when beats come back. Dropped counts are kept, never a problem. */
  private recordHeartbeat(projectId: string, e: IngestEvent, at: number, touched: Map<string, boolean>): void {
    const row = this.first<{ last_at: number; streak: number; armed: number }>(
      "SELECT last_at, streak, armed FROM heartbeats WHERE project_id = ? AND service = ? AND env = ?",
      projectId,
      e.service,
      e.env,
    );
    const silent = this.openProblemByKey(silentKey(projectId, e.service, e.env));
    // Back online: its first beat, or the first after a silence. Beats from tasks that kept running
    // while another one stopped are not a recovery.
    const backOnline = row === null || at - row.last_at > this.silentAfterMs() || silent !== null;
    const next = nextCadence(
      row
        ? { lastAt: row.last_at, streak: row.streak, armed: row.armed === 1 }
        : { lastAt: null, streak: 0, armed: false },
      at,
    );
    const dropped = Number(e.tags?.dropped ?? 0);
    const droppedN = Number.isFinite(dropped) && dropped > 0 ? Math.floor(dropped) : 0;
    this.sql.exec(
      `INSERT INTO heartbeats (project_id, service, env, last_at, streak, armed, dropped_total, last_dropped_at, first_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(project_id, service, env) DO UPDATE SET last_at = excluded.last_at, streak = excluded.streak,
         armed = excluded.armed, dropped_total = dropped_total + excluded.dropped_total,
         last_dropped_at = COALESCE(excluded.last_dropped_at, last_dropped_at),
         first_at = MIN(COALESCE(first_at, excluded.first_at), excluded.first_at)`,
      projectId,
      e.service,
      e.env,
      next.lastAt ?? at,
      next.streak,
      next.armed ? 1 : 0,
      droppedN,
      droppedN > 0 ? at : null,
      at,
    );
    if (silent) this.resolveRow(silent, "system", "Heartbeats are back.");
    if (backOnline) this.recoverService(projectId, e.service, at, touched);
  }

  /**
   * Heartbeat health per service: cadence, events the SDK dropped, whether it is online now, and how
   * long it has been up (since the later of its first heartbeat and the end of its last outage).
   */
  async heartbeatStatus(): Promise<HeartbeatStatus[]> {
    const now = this.now();
    const silentAfter = this.silentAfterMs();
    return this.rows<{
      project_id: string;
      service: string;
      env: string;
      last_at: number;
      first_at: number | null;
      armed: number;
      dropped_total: number;
    }>("SELECT * FROM heartbeats ORDER BY project_id, service, env").map((r) => {
      const key = silentKey(r.project_id, r.service, r.env);
      const down = this.openProblemByKey(key) !== null;
      // problems_by_key(key, resolved_at): one index seek per service.
      const lastOutageEnd =
        this.first<{ t: number | null }>(
          "SELECT MAX(resolved_at) AS t FROM problems WHERE key = ? AND state = 'resolved'",
          key,
        )?.t ?? null;
      const firstAt = r.first_at ?? r.last_at;
      const online = !down && now - r.last_at <= silentAfter;
      const upSince = online ? Math.max(firstAt, lastOutageEnd ?? 0) : null;
      return {
        projectId: r.project_id,
        service: r.service,
        env: r.env,
        lastAt: r.last_at,
        firstAt,
        armed: r.armed === 1,
        droppedTotal: r.dropped_total,
        online,
        upSince,
        upDays: upSince === null ? null : wholeDays(upSince, now),
      };
    });
  }

  // ───────────────────────────── services and activity ─────────────────────────────

  /**
   * The service is running again (a task_running signal, its heartbeat back online, an alarm on it
   * back to OK): every open problem a stopped task on it opened resolves itself, and fixes still
   * waiting for a yes (such as undoing the latest update) are withdrawn, so nothing asks for a tap
   * once it recovered. Call inside a transaction.
   */
  private recoverService(projectId: string, service: string, at: number, touched: Map<string, boolean>): void {
    const name = service.slice(0, 100);
    const stopped = this.rows<ProblemRow>(
      `SELECT * FROM problems WHERE project_id = ? AND service = ? AND state != 'resolved'
       AND opened_kind = 'task_stopped' AND opened_at <= ?`,
      projectId,
      name,
      at,
    );
    if (stopped.length > 0) {
      this.sql.exec("DELETE FROM task_recoveries WHERE project_id = ? AND service = ?", projectId, name);
    }
    for (const row of stopped) {
      const text = runningAgainText(name);
      this.withdrawWaitingActions(row.id);
      this.resolveRow(row, "system", `${text}.`, text);
      if (!touched.has(row.id)) touched.set(row.id, false);
    }
  }

  /**
   * A task of the service started. ECS starts a replacement within a minute of a crash, so one start
   * proves nothing: the stopped-task problem closes only once no task stopped for RUNNING_STEADY_MS
   * after it (settleRecoveries). Only the first start since the last stop counts. Call inside a
   * transaction.
   */
  private noteTaskRunning(projectId: string, service: string, at: number): void {
    const name = service.slice(0, 100);
    const open = this.first(
      `SELECT 1 AS x FROM problems WHERE project_id = ? AND service = ? AND state != 'resolved'
       AND opened_kind = 'task_stopped' LIMIT 1`,
      projectId,
      name,
    );
    if (!open) return;
    this.sql.exec(
      `INSERT INTO task_recoveries (project_id, service, running_at) VALUES (?, ?, ?)
       ON CONFLICT(project_id, service) DO UPDATE SET running_at = MIN(running_at, excluded.running_at)`,
      projectId,
      name,
      at,
    );
  }

  /**
   * Closes stopped-task problems whose service has been running for RUNNING_STEADY_MS with no task
   * stopping since. Runs on every ingest and every alarm. Call inside a transaction.
   */
  private settleRecoveries(now: number): void {
    const due = this.rows<{ project_id: string; service: string }>(
      "SELECT project_id, service FROM task_recoveries WHERE running_at <= ?",
      now - RUNNING_STEADY_MS,
    );
    for (const r of due) {
      this.sql.exec("DELETE FROM task_recoveries WHERE project_id = ? AND service = ?", r.project_id, r.service);
      this.recoverService(r.project_id, r.service, now, new Map());
    }
  }

  /** Turns down fixes still waiting for a yes on a problem that fixed itself. Call inside a transaction. */
  private withdrawWaitingActions(problemId: string): void {
    const now = this.now();
    const waiting = this.rows<ActionRow>(
      "SELECT * FROM actions WHERE problem_id = ? AND state IN ('proposed', 'awaiting_approval') ORDER BY created_at, id",
      problemId,
    );
    for (const a of waiting) {
      this.sql.exec("UPDATE actions SET state = 'rejected', updated_at = ? WHERE id = ?", now, a.id);
      this.sql.exec("UPDATE approvals SET used_at = ? WHERE action_id = ? AND used_at IS NULL", now, a.id);
      this.audit_("system", "action.rejected", { actionId: a.id, problemId, via: "recovered" });
      this.event_(problemId, "withdrawn", `No longer needed: ${a.title}`);
    }
  }

  /**
   * Adds one signal to its service's activity log and summary. Bounded (Activity): a new name past
   * maxServicesPerProject goes under "other"; a service's log is trimmed back to keepPerService once
   * it is ACTIVITY_TRIM_SLACK over (amortized); the 14-day TTL runs with daily maintenance. Call
   * inside a transaction.
   */
  private recordSignal(
    projectId: string,
    e: IngestEvent,
    kind: SignalKind,
    at: number,
    problemId: string | null,
  ): void {
    const named = activityServiceOf(e);
    let service = named;
    const summaryOf = (s: string) =>
      this.first<{ watched_by: string; kept: number }>(
        "SELECT watched_by, kept FROM services WHERE project_id = ? AND service = ?",
        projectId,
        s,
      );
    let summary = summaryOf(service);
    if (!summary && service !== OVERFLOW_SERVICE) {
      const n = this.first<{ n: number }>("SELECT COUNT(*) AS n FROM services WHERE project_id = ?", projectId)?.n ?? 0;
      // One slot is kept for "other" itself.
      if (n >= Activity.maxServicesPerProject - 1) {
        service = OVERFLOW_SERVICE;
        summary = summaryOf(service);
      }
    }
    const tags = capTags(service === named ? e.tags : { service: named, ...e.tags });
    this.sql.exec(
      `INSERT INTO service_signals (project_id, service, env, at, kind, title, level, count, tags, problem_id)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      projectId,
      service,
      e.env.slice(0, 40),
      at,
      kind,
      signalTitle(e, kind),
      signalLevel(e),
      e.count,
      JSON.stringify(tags),
      problemId,
    );
    const watchedBy = withWatcher(parseWatchers(summary?.watched_by ?? null), watcherOf(e.tags));
    const kept = (summary?.kept ?? 0) + 1;
    // SQLite evaluates every SET expression against the old row, so last_kind sees the old last_at.
    // A plain "aws" (any CloudWatch alarm) never overwrites a platform a signal named more precisely.
    this.sql.exec(
      `INSERT INTO services (project_id, service, first_at, last_at, last_kind, platform, watched_by, kept)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(project_id, service) DO UPDATE SET first_at = MIN(first_at, excluded.first_at),
         last_kind = CASE WHEN excluded.last_at >= last_at THEN excluded.last_kind ELSE last_kind END,
         last_at = MAX(last_at, excluded.last_at),
         platform = CASE WHEN excluded.platform IS NULL OR (excluded.platform = 'aws' AND platform IS NOT NULL)
           THEN platform ELSE excluded.platform END,
         watched_by = excluded.watched_by, kept = excluded.kept`,
      projectId,
      service,
      at,
      at,
      kind,
      platformOf(e.tags),
      JSON.stringify(watchedBy),
      kept,
    );
    if (kept > Activity.keepPerService + ACTIVITY_TRIM_SLACK) {
      this.sql.exec(
        `DELETE FROM service_signals WHERE project_id = ? AND service = ? AND id NOT IN (
           SELECT id FROM service_signals WHERE project_id = ? AND service = ? ORDER BY at DESC, id DESC LIMIT ?)`,
        projectId,
        service,
        projectId,
        service,
        Activity.keepPerService,
      );
      this.sql.exec(
        "UPDATE services SET kept = ? WHERE project_id = ? AND service = ?",
        Activity.keepPerService,
        projectId,
        service,
      );
    }
  }

  /** Daily: drops signals past the TTL and services with nothing left in it. Call inside a transaction. */
  private pruneActivity(now: number): void {
    const cutoff = now - Activity.ttlDays * DAY_MS;
    this.sql.exec("DELETE FROM service_signals WHERE at < ?", cutoff);
    this.sql.exec("DELETE FROM services WHERE last_at < ?", cutoff);
    this.sql.exec(
      `UPDATE services SET kept = (SELECT COUNT(*) FROM service_signals s
         WHERE s.project_id = services.project_id AND s.service = services.service)`,
    );
  }

  /**
   * What core has seen of each service of one app: its activity summary, open problems that came from
   * it, signals in the last 24 hours and its heartbeats (any instance online is the service online).
   */
  async serviceFacts(projectId: string): Promise<ServiceFacts[]> {
    const pid = projectIdOf(projectId);
    const now = this.now();
    const out = new Map<string, ServiceFacts>();
    const facts = (service: string, firstAt: number, lastAt: number, times = true): ServiceFacts => {
      const f = out.get(service);
      if (!f) {
        const created: ServiceFacts = {
          projectId: pid,
          service,
          firstAt,
          lastAt,
          lastKind: null,
          openProblems: 0,
          signals24h: 0,
          platform: null,
          watchedBy: [],
          heartbeat: null,
        };
        out.set(service, created);
        return created;
      }
      if (times) {
        f.firstAt = Math.min(f.firstAt, firstAt);
        f.lastAt = Math.max(f.lastAt, lastAt);
      }
      return f;
    };
    for (const r of this.rows<{
      service: string;
      first_at: number;
      last_at: number;
      last_kind: string | null;
      platform: string | null;
      watched_by: string;
    }>("SELECT service, first_at, last_at, last_kind, platform, watched_by FROM services WHERE project_id = ?", pid)) {
      const f = facts(r.service, r.first_at, r.last_at);
      const k = SignalKind.safeParse(r.last_kind);
      f.lastKind = k.success ? k.data : null;
      f.platform = r.platform;
      f.watchedBy = parseWatchers(r.watched_by);
    }
    for (const r of this.rows<{ service: string; n: number }>(
      "SELECT service, COUNT(*) AS n FROM service_signals WHERE project_id = ? AND at >= ? GROUP BY service",
      pid,
      now - DAY_MS,
    )) {
      const f = out.get(r.service);
      if (f) f.signals24h = r.n;
    }
    const silentAfter = this.silentAfterMs();
    for (const r of this.rows<{ service: string; env: string; last_at: number; first_at: number | null }>(
      "SELECT service, env, last_at, first_at FROM heartbeats WHERE project_id = ?",
      pid,
    )) {
      const online = now - r.last_at <= silentAfter && this.openProblemByKey(silentKey(pid, r.service, r.env)) === null;
      const f = facts(r.service, r.first_at ?? r.last_at, r.last_at);
      f.heartbeat = {
        lastAt: Math.max(f.heartbeat?.lastAt ?? 0, r.last_at),
        online: (f.heartbeat?.online ?? false) || online,
      };
    }
    for (const r of this.rows<{ service: string; n: number; first: number; last: number }>(
      `SELECT service, COUNT(*) AS n, MIN(opened_at) AS first, MAX(last_seen_at) AS last FROM problems
       WHERE project_id = ? AND state != 'resolved' AND service IS NOT NULL GROUP BY service`,
      pid,
    )) {
      // A problem's times (an app gone quiet is "seen" when the silence is called) are not signals:
      // they only date a service core has no other record of.
      facts(r.service, r.first, r.last, false).openProblems = r.n;
    }
    return [...out.values()].sort((a, b) => a.service.localeCompare(b.service));
  }

  /** Newest first: signals under any of `services` (a unit may arrive under several names). */
  async serviceActivity(projectId: string, services: string[], limit?: number): Promise<ServiceSignal[]> {
    const pid = projectIdOf(projectId);
    if (!Array.isArray(services)) throw new AccountError("invalid_input", "services must be a list of names");
    const keys = [
      ...new Set(services.filter((s): s is string => typeof s === "string" && s.length > 0 && s.length <= 100)),
    ].slice(0, ACTIVITY_MAX_KEYS);
    if (keys.length === 0) return [];
    const asked = Math.floor(Number(limit ?? Activity.readDefault));
    const n = Math.min(Activity.readMax, Math.max(1, Number.isFinite(asked) ? asked : Activity.readDefault));
    return this.rows<SignalRow>(
      `SELECT * FROM service_signals WHERE project_id = ? AND service IN (${keys.map(() => "?").join(", ")})
       ORDER BY at DESC, id DESC LIMIT ?`,
      pid,
      ...keys,
      n,
    ).map(toServiceSignal);
  }

  private touchProject(projectId: string, at: number): void {
    this.sql.exec(
      `INSERT INTO projects (id, created_at, last_event_at) VALUES (?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET last_event_at = MAX(last_event_at, excluded.last_event_at)`,
      projectId,
      at,
      at,
    );
  }

  /** Per-second traffic for verify; old rows are trimmed here so the table stays an hour long. */
  private addTraffic(projectId: string, kind: "ok" | "pay_ok" | "hb", at: number, n: number): void {
    const sec = Math.floor(at / 1000);
    this.sql.exec(
      `INSERT INTO traffic (project_id, kind, sec, count) VALUES (?, ?, ?, ?)
       ON CONFLICT(project_id, kind, sec) DO UPDATE SET count = count + excluded.count`,
      projectId,
      kind,
      sec,
      n,
    );
    this.sql.exec("DELETE FROM traffic WHERE sec < ?", Math.floor((at - TRAFFIC_TTL_MS) / 1000));
  }

  private counter(projectId: string, signal: string, at: number): Counter {
    const row = this.first<CounterRow>("SELECT * FROM counters WHERE project_id = ? AND signal = ?", projectId, signal);
    const c: Counter = row
      ? { bucketStart: row.bucket_start, count: row.count, prevCount: row.prev_count, ewma: row.ewma }
      : { bucketStart: bucketStart(at), count: 0, prevCount: 0, ewma: null };
    return rollCounter(c, at);
  }

  private addToCounter(projectId: string, signal: string, at: number, n: number): Counter {
    const rolled = this.counter(projectId, signal, at);
    const c = { ...rolled, count: rolled.count + n };
    this.sql.exec(
      `INSERT OR REPLACE INTO counters (project_id, signal, bucket_start, count, prev_count, ewma)
       VALUES (?, ?, ?, ?, ?, ?)`,
      projectId,
      signal,
      c.bucketStart,
      c.count,
      c.prevCount,
      c.ewma,
    );
    return c;
  }

  private recordPattern(projectId: string, fp: string, e: IngestEvent, at: number): void {
    const row = this.first<PatternRow>(
      "SELECT * FROM patterns WHERE project_id = ? AND fingerprint = ?",
      projectId,
      fp,
    );
    const base: Counter = row
      ? { bucketStart: row.bucket_start, count: row.bucket_count, prevCount: row.prev_count, ewma: row.ewma }
      : { bucketStart: bucketStart(at), count: 0, prevCount: 0, ewma: null };
    const c = rollCounter(base, at);
    this.sql.exec(
      `INSERT OR REPLACE INTO patterns
       (project_id, fingerprint, title, total_count, first_seen, last_seen, bucket_start, bucket_count, prev_count, ewma)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      projectId,
      fp,
      row?.title ?? scrub(patternTitle(e), 200),
      (row?.total_count ?? 0) + e.count,
      row?.first_seen ?? at,
      Math.max(row?.last_seen ?? 0, at),
      c.bucketStart,
      c.count + e.count,
      c.prevCount,
      c.ewma,
    );
    this.addSample(projectId, fp, e, at);
  }

  private addSample(projectId: string, fp: string, e: IngestEvent, at: number): void {
    const type = e.error?.type ?? (e.status !== undefined ? `HTTP ${e.status}` : e.type);
    const message =
      e.error?.message ?? e.title ?? (e.status !== undefined ? `${e.count} request(s) failed with ${e.status}` : "");
    this.sql.exec(
      "INSERT INTO samples (project_id, fingerprint, at, type, message, route, stack) VALUES (?, ?, ?, ?, ?, ?, ?)",
      projectId,
      fp,
      at,
      scrub(type, 200),
      scrub(message, 2000),
      scrubRoute(e.route) ?? null,
      e.error?.stack ? scrub(e.error.stack, 8000) : null,
    );
    // Keep the newest Timing.maxSamplesPerPattern (D-10).
    this.sql.exec(
      `DELETE FROM samples WHERE project_id = ? AND fingerprint = ? AND id NOT IN (
         SELECT id FROM samples WHERE project_id = ? AND fingerprint = ? ORDER BY at DESC, id DESC LIMIT ?)`,
      projectId,
      fp,
      projectId,
      fp,
      Timing.maxSamplesPerPattern,
    );
  }

  /**
   * Counts a floor-candidate event; the problem is "wake" once the floor threshold is crossed.
   * Returns false when the event isn't this floor's to handle (a lone process exit mid-run is an
   * ordinary error until exits repeat), so the caller groups it as a pattern instead.
   */
  private bumpFloor(
    projectId: string,
    kind: Extract<FloorKind, "payments_failing" | "crash_loop">,
    e: IngestEvent,
    at: number,
    n: number,
    touched: Map<string, boolean>,
    origin: Origin,
    fp?: string,
  ): boolean {
    let crossed: boolean;
    if (kind === "payments_failing") {
      const c = this.addToCounter(projectId, "payments", at, n);
      const requests = windowCount(this.counter(projectId, "pay_req", at));
      // C5: a payment failure wakes at once. The error-count threshold never delays the first wake;
      // only request metrics proving a tiny failure share hold it back (then it is told, never logged).
      crossed = paymentsOverThreshold(windowCount(c), requests) || !paymentsShareBelowFloor(windowCount(c), requests);
    } else {
      // Restarts proven by crashes (startup errors, process exits), never by deploy markers.
      const c = this.addToCounter(projectId, "crash_restarts", at, crashRestarts(e));
      crossed = crashLoopOverThreshold(windowCount(c));
    }
    const key = floorKey(projectId, kind);
    if (!crossed && kind === "crash_loop" && !isStartupCrash(e) && !this.openProblemByKey(key)) return false;
    this.openOrUpdate(projectId, key, FLOOR_TITLES[kind], at, n, fp ?? null, touched, {
      floor: crossed ? kind : null,
      origin,
    });
    return true;
  }

  private openProblemByKey(key: string): ProblemRow | null {
    return this.first<ProblemRow>("SELECT * FROM problems WHERE key = ? AND state != 'resolved'", key);
  }

  private openOrUpdate(
    projectId: string,
    key: string,
    title: string,
    at: number,
    n: number,
    fp: string | null,
    touched: Map<string, boolean>,
    opts: {
      floor: FloorKind | null;
      severity?: Decision["level"];
      /** Plain-words reason for a `severity` decision. */
      reason?: string;
      /** False: no helper diagnosis (nothing to diagnose, e.g. a job that didn't run). Default true. */
      diagnose?: boolean;
      /** The service and signal kind of the first event; stored when the problem opens. */
      origin: Origin;
    },
  ): void {
    const now = this.now();
    let row = this.openProblemByKey(key);
    let isNew = false;
    if (!row) {
      isNew = true;
      const id = newId("problem", now, this.random);
      const decision: Decision = opts.floor
        ? { level: "wake", confidence: 1, decidedBy: "floor", reason: `Floor signal: ${opts.floor}`, floor: opts.floor }
        : opts.severity
          ? {
              level: opts.severity,
              confidence: 1,
              decidedBy: "rules",
              reason: opts.reason ?? `The app sent this with level ${opts.severity}`,
              floor: null,
            }
          : { level: "tell", confidence: 0.5, decidedBy: "rules", reason: "New problem; deciding", floor: null };
      this.sql.exec(
        `INSERT INTO problems (id, project_id, key, title, state, decision, event_count, opened_at, last_seen_at,
         service, opened_kind) VALUES (?, ?, ?, ?, 'open', ?, 0, ?, ?, ?, ?)`,
        id,
        projectId,
        key,
        scrub(title, 200),
        JSON.stringify(decision),
        at,
        at,
        opts.origin.service?.slice(0, 100) ?? null,
        opts.origin.kind,
      );
      this.audit_("system", "problem.opened", {
        problemId: id,
        projectId,
        key,
        level: decision.level,
        decidedBy: decision.decidedBy,
        floor: decision.floor,
      });
      this.event_(id, "opened", `Problem opened: ${title}`, { hot: decision.level === "wake", at });
      if (opts.floor)
        this.event_(id, "floor", `${FLOOR_TITLES[opts.floor]}: this always wakes someone`, { hot: true, at });
      if (decision.decidedBy === "floor" || opts.severity) {
        if (decision.level !== "log") {
          this.enqueueEscalate(id);
          if (opts.diagnose !== false) this.enqueueDiagnose(id);
        }
      } else {
        this.enqueue("decide", id, null, { problemId: id });
      }
      row = this.problemRow(id);
    } else if (opts.floor) {
      const d = JSON.parse(row.decision) as Decision;
      if (d.decidedBy !== "floor" || d.level !== "wake") {
        // Upgrade only. The floor is never demoted.
        const decision: Decision = {
          level: "wake",
          confidence: 1,
          decidedBy: "floor",
          reason: `Floor signal: ${opts.floor}`,
          floor: opts.floor,
        };
        this.sql.exec("UPDATE problems SET decision = ? WHERE id = ?", JSON.stringify(decision), row.id);
        this.audit_("system", "problem.floor", { problemId: row.id, floor: opts.floor, from: d.level });
        this.event_(row.id, "floor", `${FLOOR_TITLES[opts.floor]}: this always wakes someone`, { hot: true });
        this.enqueueEscalate(row.id);
        this.enqueueDiagnose(row.id, { floorUpgrade: true });
      }
    }
    this.sql.exec(
      "UPDATE problems SET event_count = event_count + ?, last_seen_at = MAX(last_seen_at, ?) WHERE id = ?",
      n,
      at,
      row.id,
    );
    if (!isNew) {
      this.maybeRediagnose(row);
      this.retryPlaceholderDiagnosis(row);
    }
    const grouped = groupedMilestone(row.event_count, row.event_count + n);
    if (grouped !== null) this.event_(row.id, "grouped", groupedText(grouped), { at });
    const minute = Math.floor(at / 60_000) * 60_000;
    this.sql.exec(
      `INSERT INTO problem_minutes (problem_id, minute, count) VALUES (?, ?, ?)
       ON CONFLICT(problem_id, minute) DO UPDATE SET count = count + excluded.count`,
      row.id,
      minute,
      n,
    );
    if (fp) {
      this.sql.exec(
        "INSERT OR IGNORE INTO problem_patterns (problem_id, project_id, fingerprint) VALUES (?, ?, ?)",
        row.id,
        projectId,
        fp,
      );
    }
    if (!touched.has(row.id)) touched.set(row.id, isNew);
  }

  // ───────────────────────────── outbox ─────────────────────────────

  private async afterCommit(): Promise<void> {
    await this.drainOutbox();
    await this.scheduleAlarm();
  }

  /** Dispatches due outbox rows. Single-flight: concurrent callers share one drain. */
  async drainOutbox(): Promise<void> {
    if (this.draining) return this.draining;
    this.draining = (async () => {
      // Yield first: otherwise an empty drain finishes synchronously, its `finally` runs before the
      // assignment below, and `draining` stays set forever (every later drain would be skipped).
      await Promise.resolve();
      try {
        for (let round = 0; round < 10; round++) {
          const due = this.rows<OutboxRow>(
            `SELECT * FROM outbox WHERE dispatched_at IS NULL AND next_attempt_at <= ?
             ORDER BY CASE kind WHEN 'escalate' THEN 0 WHEN 'fix' THEN 1 ELSE 2 END, id LIMIT ?`,
            this.now(),
            OUTBOX_BATCH,
          );
          if (due.length === 0) return;
          for (const row of due) await this.dispatchRow(row);
        }
      } finally {
        this.draining = null;
      }
    })();
    return this.draining;
  }

  private async dispatchRow(row: OutboxRow): Promise<void> {
    try {
      await this.dispatch(row);
      this.sql.exec("UPDATE outbox SET dispatched_at = ?, attempts = attempts + 1 WHERE id = ?", this.now(), row.id);
    } catch (err) {
      const attempts = row.attempts + 1;
      this.sql.exec(
        "UPDATE outbox SET attempts = ?, next_attempt_at = ?, last_error = ? WHERE id = ?",
        attempts,
        this.now() + outboxBackoffMs(attempts),
        errText(err),
        row.id,
      );
      console.error(JSON.stringify({ msg: "outbox dispatch failed", kind: row.kind, ref: row.ref, attempts }));
    }
  }

  private async dispatch(row: OutboxRow): Promise<void> {
    const payload = JSON.parse(row.payload) as Record<string, string>;
    switch (row.kind) {
      case "escalate":
        return this.startWorkflow("ESCALATE", row.workflow_id ?? WorkflowIds.escalate(row.ref), {
          accountId: this.accountId(),
          problemId: row.ref,
        });
      case "fix":
        return this.startWorkflow("FIX", row.workflow_id ?? WorkflowIds.fix(row.ref), {
          accountId: this.accountId(),
          problemId: payload.problemId ?? "",
          actionId: row.ref,
          ...(payload.mode === "verify" ? { mode: "verify" } : {}),
        });
      case "decide":
        return this.runDecide(row.ref);
      case "question":
        return this.deliverQuestion(row.ref);
      case "diagnose":
        return this.runDiagnose(row.ref, typeof payload.redo === "string" ? payload.redo : null);
      case "digest":
        return this.startWorkflow("DIGEST", row.workflow_id ?? row.ref, {
          accountId: this.accountId(),
          weekEndMs: Number(payload.weekEndMs),
        });
      case "channel_check":
        return this.startWorkflow("CHANNEL_CHECK", row.workflow_id ?? row.ref, { accountId: this.accountId() });
    }
  }

  private async runDecide(problemId: string): Promise<void> {
    const before = this.first<ProblemRow>("SELECT * FROM problems WHERE id = ?", problemId);
    if (!before || before.state === "resolved") return;
    if ((JSON.parse(before.decision) as Decision).decidedBy === "floor") return; // escalation already queued
    const input = this.decideInput(toProblem(before));
    let decision: Decision;
    let failed: string | null = null;
    try {
      decision = await decideSafely(this.ai().decider, input, DECIDE_TIMEOUT_MS);
    } catch (err) {
      failed = errText(err);
      decision = await rulesDecider.decide(input);
      decision = { ...decision, reason: "The decider failed; unsure means tell" };
    }
    decision = floorMinimum(before.key, decision);
    this.tx(() => {
      const row = this.problemRow(problemId);
      const current = JSON.parse(row.decision) as Decision;
      if (current.decidedBy === "floor") return; // the floor won the race
      this.sql.exec("UPDATE problems SET decision = ? WHERE id = ?", JSON.stringify(decision), problemId);
      this.audit_("decider", failed ? "problem.decide_failed" : "problem.decided", {
        problemId,
        level: decision.level,
        decidedBy: decision.decidedBy,
        confidence: decision.confidence,
        ...(failed ? { error: failed } : {}),
      });
      this.event_(problemId, "decided", decidedText(decision));
      if (decision.level !== "log" && row.state !== "resolved") {
        this.enqueueEscalate(problemId);
        this.enqueueDiagnose(problemId);
      }
    });
  }

  /**
   * B4 (walkthrough, 22 Oct): a new update went out while a problem was still open after its fix
   * failed; its errors joined the problem but nobody looked again, so Maya had nothing to tap. When
   * errors arrive for an open problem whose fixes are all over (failed or done) and an update came
   * after the last fix, diagnose once more for that update. Once per update. Call inside a transaction.
   */
  /** The first diagnosis was the placeholder: look once more when more errors arrive (C5). */
  private retryPlaceholderDiagnosis(row: ProblemRow): void {
    if (row.state === "resolved" || row.diagnosis === null || !isPlaceholderDiagnosis(row.diagnosis)) return;
    const key = `rediagnosed:${row.id}:placeholder`;
    if (this.meta(key) !== null) return;
    this.setMeta(key, String(this.now()));
    this.enqueue("diagnose", row.id, null, { problemId: row.id });
  }

  private maybeRediagnose(row: ProblemRow): void {
    if (row.state !== "open" || row.diagnosis === null || isPlaceholderDiagnosis(row.diagnosis)) return;
    const deploy = this.first<{ release: string; at: number }>(
      "SELECT release, at FROM deploys WHERE project_id = ? ORDER BY at DESC LIMIT 1",
      row.project_id,
    );
    if (!deploy) return;
    const acts = this.rows<{ state: string; created_at: number }>(
      "SELECT state, created_at FROM actions WHERE problem_id = ?",
      row.id,
    );
    if (acts.length === 0 || acts.some((a) => a.state !== "failed" && a.state !== "done")) return;
    if (deploy.at <= Math.max(...acts.map((a) => a.created_at))) return;
    const key = `rediagnosed:${row.id}:${deploy.release}`;
    if (this.meta(key) !== null) return;
    this.setMeta(key, String(this.now()));
    this.enqueue("diagnose", row.id, null, { problemId: row.id, redo: deploy.release });
  }

  /**
   * Helper diagnosis for an escalated problem. The helper never throws; it returns "unavailable".
   * `redo`: a new update came after the last fix failed (maybeRediagnose); replace the old diagnosis.
   */
  private async runDiagnose(problemId: string, redo: string | null = null): Promise<void> {
    const row = this.first<ProblemRow>("SELECT * FROM problems WHERE id = ?", problemId);
    if (!row || row.state === "resolved") return;
    if (!redo && row.diagnosis !== null && !isPlaceholderDiagnosis(row.diagnosis)) return;
    const helper = this.ai().helper;
    if (!helper) return;
    const p = toProblem(row);
    const deploys = this.rows<{ release: string; at: number }>(
      "SELECT release, at FROM deploys WHERE project_id = ? ORDER BY at DESC LIMIT 5",
      p.projectId,
    );
    const input: DiagnoseInput = {
      ...this.decideInput(p),
      deploys,
      allowedKinds: ActionKind.options.filter((k) => k !== "data_change"),
    };
    const parsed = Diagnosis.safeParse(await helper.diagnose(input));
    if (!parsed.success) throw new Error("helper returned an invalid diagnosis");
    this.tx(() => {
      const current = this.problemRow(problemId);
      if (current.state === "resolved") return;
      if (!redo && current.diagnosis !== null && !isPlaceholderDiagnosis(current.diagnosis)) return;
      // A placeholder never overwrites a diagnosis: nothing new to show.
      if (current.diagnosis !== null && parsed.data.model === "none") return;
      this.landDiagnosis(current, parsed.data, "helper");
    });
  }

  /**
   * Stores a diagnosis and turns its host fixes into actions (target = the project's connection);
   * the rest stays advice in `guide`. Call inside a transaction.
   */
  private landDiagnosis(current: ProblemRow, d: Diagnosis, actor: string): void {
    const problemId = current.id;
    const { proposals, guide } = planActions(d, this.connectionFor(current.project_id), {
      problemTitle: current.title,
      openedAt: current.opened_at,
      timeZone: this.timeZone(),
    });
    const diagnosis: Diagnosis = { ...d, ...(guide ? { guide } : {}) };
    this.sql.exec("UPDATE problems SET diagnosis = ? WHERE id = ?", JSON.stringify(diagnosis), problemId);
    this.audit_(actor, "problem.diagnosed", {
      problemId,
      model: d.model,
      confidence: d.confidence,
      plan: d.plan.map((s) => s.kind),
    });
    // The cause is `why`; `what` is the symptom, already in the title. A placeholder has no cause to name.
    // The placeholder ("couldn't work out the cause") is not news: only a real cause goes on the timeline.
    if (d.model !== "none") this.event_(problemId, "diagnosis", `Likely cause: ${d.why}`);
    // Each host fix the helper suggests becomes an action; policy decides alone / ask / never.
    for (const p of proposals) {
      const dup = this.first<{ id: string }>(
        `SELECT id FROM actions WHERE problem_id = ? AND kind = ?
         AND state IN ('proposed', 'awaiting_approval', 'approved', 'running', 'verifying')`,
        problemId,
        p.kind,
      );
      if (!dup) this.proposeInTx({ ...p, problemId });
    }
  }

  /** The project's host connection; the newest wins when there are several. */
  private connectionFor(projectId: string): HostConnection | null {
    const row = this.first<ConnectionRow>(
      "SELECT * FROM connections WHERE project_id = ? ORDER BY created_at DESC LIMIT 1",
      projectId,
    );
    return row ? toConnection(row) : null;
  }

  // ───────────────────────────── connections ─────────────────────────────

  /**
   * One connection per (projectId, hostId, resource). Connecting the same app to the same host
   * resource again updates that connection in place (keeps its id, takes the new secret ref) and
   * returns it, so callers must use the returned id.
   */
  async upsertConnection(c: HostConnection, actor: string): Promise<HostConnection> {
    const parsed = HostConnection.safeParse(c);
    if (!parsed.success) throw new AccountError("invalid_input", "connection does not match the schema");
    const d = parsed.data;
    return this.tx(() => {
      const byId = this.first<ConnectionRow>("SELECT * FROM connections WHERE id = ?", d.id);
      if (byId && byId.project_id !== d.projectId) {
        throw new AccountError("invalid_input", "a connection can't move to another project");
      }
      const byKey = this.first<ConnectionRow>(
        "SELECT * FROM connections WHERE project_id = ? AND host_id = ? AND resource = ?",
        d.projectId,
        d.hostId,
        d.resource,
      );
      if (byId && byKey && byKey.id !== byId.id) {
        throw new AccountError("invalid_input", "this app is already connected to that host resource");
      }
      const existing = byKey ?? byId;
      const id = existing?.id ?? d.id;
      this.sql.exec(
        `INSERT OR REPLACE INTO connections (id, project_id, host_id, resource, secret_ref, created_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
        id,
        d.projectId,
        d.hostId,
        d.resource,
        d.secretRef,
        existing?.created_at ?? d.createdAt,
      );
      this.audit_(actor, "connection.upserted", {
        connectionId: id,
        projectId: d.projectId,
        hostId: d.hostId,
        secretRef: d.secretRef,
      });
      return toConnection(this.first<ConnectionRow>("SELECT * FROM connections WHERE id = ?", id) as ConnectionRow);
    });
  }

  async listConnections(projectId?: string): Promise<HostConnection[]> {
    const rows =
      projectId === undefined
        ? this.rows<ConnectionRow>("SELECT * FROM connections ORDER BY created_at")
        : this.rows<ConnectionRow>("SELECT * FROM connections WHERE project_id = ? ORDER BY created_at", projectId);
    return rows.map(toConnection);
  }

  async removeConnection(connectionId: string, actor: string): Promise<void> {
    this.tx(() => {
      const row = this.first<ConnectionRow>("SELECT * FROM connections WHERE id = ?", connectionId);
      if (!row) throw new AccountError("not_found", `connection ${connectionId} not found`);
      this.sql.exec("DELETE FROM connections WHERE id = ?", connectionId);
      this.audit_(actor, "connection.removed", { connectionId, projectId: row.project_id, hostId: row.host_id });
    });
  }

  async connectionAccessToken(connectionId: string): Promise<string> {
    const row = this.first<ConnectionRow>("SELECT * FROM connections WHERE id = ?", String(connectionId));
    if (!row) throw new AccountError("not_found", `connection ${connectionId} not found`);
    return this.resolveSecret(row.secret_ref);
  }

  private decideInput(p: Problem): DecideInput {
    const fps = this.rows<{ project_id: string; fingerprint: string }>(
      "SELECT project_id, fingerprint FROM problem_patterns WHERE problem_id = ?",
      p.id,
    );
    let nowRate = 0;
    let baseline: number | null = null;
    for (const f of fps) {
      const pat = this.first<PatternRow>(
        "SELECT * FROM patterns WHERE project_id = ? AND fingerprint = ?",
        f.project_id,
        f.fingerprint,
      );
      if (!pat) continue;
      const c = rollCounter(
        { bucketStart: pat.bucket_start, count: pat.bucket_count, prevCount: pat.prev_count, ewma: pat.ewma },
        this.now(),
      );
      nowRate += c.count;
      if (c.ewma !== null) baseline = (baseline ?? 0) + c.ewma;
    }
    const deploy = this.first<{ release: string; at: number }>(
      "SELECT release, at FROM deploys WHERE project_id = ? ORDER BY at DESC LIMIT 1",
      p.projectId,
    );
    const samples = this.samplesFor(p.id).map((s) => ({
      type: s.type,
      message: s.message,
      ...(s.route ? { route: s.route } : {}),
    }));
    return {
      problemKey: p.key,
      title: p.title,
      floor: p.decision.floor,
      rate: { now: nowRate, baseline },
      recentDeploy: deploy && this.now() - deploy.at < DAY_MS ? deploy : null,
      samples,
    };
  }

  private samplesFor(problemId: string): Array<{ type: string; message: string; route: string | null; at: number }> {
    return this.rows<{ type: string; message: string; route: string | null; at: number }>(
      `SELECT s.type, s.message, s.route, s.at FROM samples s
       JOIN problem_patterns pp ON pp.project_id = s.project_id AND pp.fingerprint = s.fingerprint
       WHERE pp.problem_id = ? ORDER BY s.at DESC, s.id DESC LIMIT ?`,
      problemId,
      Timing.maxSamplesPerPattern,
    );
  }

  private async deliverQuestion(questionId: string): Promise<void> {
    const q = this.first<QuestionRow>("SELECT * FROM questions WHERE id = ?", questionId);
    if (!q || q.answer !== null) return;
    const deliver = this.env.DELIVER;
    if (!deliver) throw new Error("DELIVER binding missing; will retry");
    const problem = toProblem(this.problemRow(q.problem_id));
    const level = problem.decision.level === "log" ? "tell" : problem.decision.level;
    const people = (await this.listPeople()).filter((p, _, all) => p.order === Math.min(...all.map((x) => x.order)));
    const channels = await this.listChannels();
    const base = this.env.APP_URL ?? "";
    let sent = 0;
    for (const person of people) {
      for (const channel of channels.filter((c) => c.personId === person.id && c.levels.includes(level))) {
        const res = await deliver.send({
          accountId: this.accountId(),
          problemId: problem.id,
          level,
          person,
          channel,
          title: `Question about: ${problem.title}`.slice(0, 200),
          body: q.question,
          buttons: ["open"],
          deepLink: `${base}/problems/${problem.id}?question=${q.id}`,
        });
        if (res.ok) sent++;
      }
    }
    if (sent === 0) throw new Error("question not delivered to anyone; will retry");
  }

  // ───────────────────────────── alarm ─────────────────────────────

  private async scheduleAlarm(): Promise<void> {
    const now = this.now();
    const candidates: number[] = [];
    const pending = this.first<{ t: number | null }>(
      "SELECT MIN(next_attempt_at) AS t FROM outbox WHERE dispatched_at IS NULL",
    );
    if (pending?.t != null) candidates.push(pending.t);
    const hb = this.first<{ t: number | null }>(
      `SELECT MIN(h.last_at) AS t FROM heartbeats h WHERE h.armed = 1 AND NOT EXISTS (
         SELECT 1 FROM problems x WHERE x.key = h.project_id || ':floor:app_silent:' || h.service || ':' || h.env
         AND x.state != 'resolved')`,
    );
    if (hb?.t != null) candidates.push(hb.t + this.silentAfterMs() + 1000);
    const steady = this.first<{ t: number | null }>("SELECT MIN(running_at) AS t FROM task_recoveries");
    if (steady?.t != null) candidates.push(steady.t + RUNNING_STEADY_MS);
    const checkIn = this.first<{ t: number | null }>("SELECT MIN(alert_at) AS t FROM checkins WHERE paused = 0");
    if (checkIn?.t != null) candidates.push(checkIn.t);
    let maint = Number(this.meta("next_maintenance_at") ?? 0);
    if (!maint) {
      maint = now + DAY_MS;
      this.setMeta("next_maintenance_at", String(maint));
    }
    candidates.push(maint);
    for (const k of ["next_digest_at", "next_channel_check_at"]) {
      const t = Number(this.meta(k) ?? 0);
      if (t) candidates.push(t);
    }
    const next = Math.max(now, Math.min(...candidates));
    const current = await this.ctx.storage.getAlarm();
    if (current === null || current > next || current < now) await this.ctx.storage.setAlarm(next);
  }

  override async alarm(): Promise<void> {
    await this.drainOutbox();
    this.tx(() => this.settleRecoveries(this.now()));
    this.checkSilent();
    this.checkCheckIns();
    this.scheduleRecurring();
    await this.drainOutbox();
    const now = this.now();
    if (now >= Number(this.meta("next_maintenance_at") ?? 0)) {
      this.pruneExpired();
      try {
        await this.exportAudit();
        this.setMeta("next_maintenance_at", String(now + DAY_MS));
      } catch (err) {
        console.error(JSON.stringify({ msg: "audit export failed", error: errText(err) }));
        this.setMeta("next_maintenance_at", String(now + 10 * 60_000));
      }
    }
    await this.scheduleAlarm();
  }

  /**
   * Weekly digest and daily channel check, as outbox rows (so a failed start retries) with the
   * deterministic ids from WorkflowIds. Only for accounts that have people / channels.
   */
  scheduleRecurring(): void {
    const now = this.now();
    const day = Math.floor(now / DAY_MS) * DAY_MS;
    if (!this.meta("account_id") && !this.ctx.id.name) return;
    this.tx(() => {
      const hasPeople = (this.first<{ n: number }>("SELECT COUNT(*) AS n FROM people")?.n ?? 0) > 0;
      const hasChannels = (this.first<{ n: number }>("SELECT COUNT(*) AS n FROM channels")?.n ?? 0) > 0;
      const digestAt = Number(this.meta("next_digest_at") ?? 0);
      if (hasPeople && now >= digestAt) {
        if (digestAt) {
          const id = WorkflowIds.digest(this.accountId(), day);
          this.enqueue("digest", id, id, { weekEndMs: String(day) });
        }
        this.setMeta("next_digest_at", String(day + 7 * DAY_MS));
      }
      const checkAt = Number(this.meta("next_channel_check_at") ?? 0);
      if (hasChannels && now >= checkAt) {
        if (checkAt) {
          const id = WorkflowIds.channelCheck(this.accountId(), day);
          this.enqueue("channel_check", id, id, {});
        }
        this.setMeta("next_channel_check_at", String(day + DAY_MS));
      }
    });
  }

  /** Opens app_silent for services with an armed (steady) heartbeat cadence that went quiet. */
  checkSilent(): void {
    const now = this.now();
    const quiet = this.rows<{ project_id: string; service: string; env: string }>(
      "SELECT project_id, service, env FROM heartbeats WHERE armed = 1 AND last_at < ?",
      now - this.silentAfterMs(),
    );
    if (quiet.length === 0) return;
    this.tx(() => {
      for (const h of quiet) {
        const key = silentKey(h.project_id, h.service, h.env);
        if (this.openProblemByKey(key)) continue;
        this.openOrUpdate(h.project_id, key, `${h.service} has gone quiet`, now, 0, null, new Map(), {
          floor: "app_silent",
          origin: { service: h.service, kind: null },
        });
      }
    });
  }

  // ───────────────────────────── check-ins ─────────────────────────────

  private checkInRow(projectId: string, slug: string): CheckInRow | null {
    return this.first<CheckInRow>("SELECT * FROM checkins WHERE project_id = ? AND slug = ?", projectId, slug);
  }

  /** Sets the next expected run after `fromMs` (none while paused or unscheduled). Call inside a transaction. */
  private rescheduleCheckIn(projectId: string, slug: string, fromMs: number): void {
    const r = this.checkInRow(projectId, slug);
    if (!r) return;
    const due = r.paused === 1 ? null : nextCheckInDue(timingOf(r), fromMs, this.timeZone());
    this.sql.exec(
      "UPDATE checkins SET due_at = ?, alert_at = ? WHERE project_id = ? AND slug = ?",
      due?.dueAt ?? null,
      due?.alertAt ?? null,
      projectId,
      slug,
    );
  }

  /**
   * A scheduled job reported a run. The first report creates the check-in (with the SDK's schedule, if
   * any); later ones keep the schedule in step unless a person edited it in the app. "ok" closes the
   * job's open problem; "failed" opens one at once (or notes it on the open one: one page per outage).
   * Returns false when the event can't be recorded.
   */
  private recordCheckIn(projectId: string, e: IngestEvent, at: number, touched: Map<string, boolean>): boolean {
    const c = e.checkin;
    if (!c) return false;
    const s = c.schedule;
    let row = this.checkInRow(projectId, c.slug);
    if (!row) {
      const n = this.first<{ n: number }>("SELECT COUNT(*) AS n FROM checkins WHERE project_id = ?", projectId)?.n ?? 0;
      if (n >= MAX_CHECKINS_PER_PROJECT) {
        console.error(JSON.stringify({ msg: "check-in limit reached; new job ignored", projectId, limit: n }));
        return false;
      }
      this.sql.exec(
        `INSERT INTO checkins (project_id, slug, name, every_s, cron, tz, grace_s, level, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        projectId,
        c.slug,
        scrub(s?.name ?? checkInName(c.slug), 100),
        s?.expectEverySeconds ?? null,
        s?.cron ?? null,
        s?.tz ?? null,
        s?.graceSeconds ?? null,
        s?.level ?? "tell",
        at,
      );
      this.audit_("system", "checkin.created", { projectId, slug: c.slug, scheduled: s !== undefined });
    } else if (s && row.edited === 0) {
      const next = {
        name: scrub(s.name ?? row.name, 100),
        every: s.expectEverySeconds ?? null,
        cron: s.cron ?? null,
        tz: s.tz ?? null,
        grace: s.graceSeconds ?? null,
        level: s.level ?? "tell",
      };
      const same =
        next.name === row.name &&
        next.every === row.every_s &&
        next.cron === row.cron &&
        next.tz === row.tz &&
        next.grace === row.grace_s &&
        next.level === row.level;
      if (!same) {
        this.sql.exec(
          `UPDATE checkins SET name = ?, every_s = ?, cron = ?, tz = ?, grace_s = ?, level = ?
           WHERE project_id = ? AND slug = ?`,
          next.name,
          next.every,
          next.cron,
          next.tz,
          next.grace,
          next.level,
          projectId,
          c.slug,
        );
        this.audit_("system", "checkin.schedule", { projectId, slug: c.slug, every: next.every, cron: next.cron });
      }
    }
    this.sql.exec(
      `UPDATE checkins SET last_at = ?, last_status = ?, last_duration_ms = ? WHERE project_id = ? AND slug = ?`,
      at,
      c.status,
      c.durationMs ?? null,
      projectId,
      c.slug,
    );
    row = this.checkInRow(projectId, c.slug);
    if (!row) return false;
    const tz = this.timeZone();
    const key = checkInKey(projectId, c.slug);
    const open = this.openProblemByKey(key);
    if (c.status === "ok") {
      if (open) {
        this.resolveRow(open, "system", ranText(at, tz, c.durationMs));
        touched.set(open.id, false);
      }
    } else if (open) {
      this.event_(open.id, "checkin_failed", failedRunText(at, tz, c.message), { hot: true, at });
      if (!touched.has(open.id)) touched.set(open.id, false);
    } else {
      this.openOrUpdate(projectId, key, failedTitle(row.name), at, 1, null, touched, {
        floor: null,
        severity: row.level,
        reason: levelReason(row.name, row.level),
        diagnose: false,
        origin: { service: jobKey(c.slug), kind: "checkin_failed" },
      });
      const opened = this.openProblemByKey(key);
      if (opened) this.event_(opened.id, "checkin_failed", failedRunText(at, tz, c.message), { hot: true, at });
    }
    this.rescheduleCheckIn(projectId, c.slug, at);
    return true;
  }

  /**
   * Calls a miss for every check-in whose next run is overdue past its grace: one problem per job. A job
   * that misses again while its problem is open only gets a timeline line, never a second page.
   */
  checkCheckIns(): void {
    const now = this.now();
    const overdue = this.rows<CheckInRow>(
      "SELECT * FROM checkins WHERE paused = 0 AND alert_at IS NOT NULL AND alert_at <= ?",
      now,
    );
    if (overdue.length === 0) return;
    const tz = this.timeZone();
    this.tx(() => {
      for (const r of overdue) {
        const alertAt = r.alert_at ?? now;
        const dueAt = r.due_at ?? alertAt;
        const key = checkInKey(r.project_id, r.slug);
        const open = this.openProblemByKey(key);
        if (open) {
          this.event_(open.id, "checkin_missed", missedAgainText(dueAt, tz, now), {
            hot: true,
            dedupe: `${key}:${dueAt}`,
          });
        } else {
          this.openOrUpdate(r.project_id, key, missedTitle(r.name, dueAt, tz, now), now, 1, null, new Map(), {
            floor: null,
            severity: r.level,
            reason: levelReason(r.name, r.level),
            diagnose: false,
            origin: { service: jobKey(r.slug), kind: null },
          });
        }
        this.audit_("system", "checkin.missed", { projectId: r.project_id, slug: r.slug, dueAt });
        const next = followingCheckInDue(timingOf(r), { dueAt, alertAt }, now, tz);
        this.sql.exec(
          "UPDATE checkins SET due_at = ?, alert_at = ? WHERE project_id = ? AND slug = ?",
          next?.dueAt ?? null,
          next?.alertAt ?? null,
          r.project_id,
          r.slug,
        );
      }
    });
  }

  async listCheckIns(projectId?: string): Promise<CheckInView[]> {
    const rows =
      projectId === undefined
        ? this.rows<CheckInRow>("SELECT * FROM checkins ORDER BY project_id, name, slug")
        : this.rows<CheckInRow>("SELECT * FROM checkins WHERE project_id = ? ORDER BY name, slug", projectId);
    const tz = this.timeZone();
    const now = this.now();
    return rows.map((r) =>
      toCheckInView(r, this.openProblemByKey(checkInKey(r.project_id, r.slug))?.id ?? null, tz, now),
    );
  }

  async setCheckIn(projectId: string, slug: string, edit: CheckInEdit, personId: string): Promise<CheckInView> {
    const id = String(projectId).trim();
    if (!id || id.length > 64) throw new AccountError("invalid_input", "project id must be 1-64 characters");
    const s = CheckInSlug.safeParse(slug);
    if (!s.success)
      throw new AccountError("invalid_input", "check-in name must be 1-64 letters, digits, '.', '_' or '-'");
    const e = CheckInEdit.safeParse(edit);
    if (!e.success)
      throw new AccountError("invalid_input", e.error.issues[0]?.message ?? "check-in does not match the schema");
    const d = e.data;
    const now = this.now();
    this.tx(() => {
      const row = this.checkInRow(id, s.data);
      if (!row) {
        const n = this.first<{ n: number }>("SELECT COUNT(*) AS n FROM checkins WHERE project_id = ?", id)?.n ?? 0;
        if (n >= MAX_CHECKINS_PER_PROJECT) {
          throw new AccountError("invalid_input", `an app can have at most ${MAX_CHECKINS_PER_PROJECT} check-ins`);
        }
      }
      this.sql.exec(
        `INSERT INTO checkins (project_id, slug, name, every_s, cron, tz, grace_s, level, edited, paused, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)
         ON CONFLICT(project_id, slug) DO UPDATE SET name = excluded.name, every_s = excluded.every_s,
           cron = excluded.cron, tz = excluded.tz, grace_s = excluded.grace_s, level = excluded.level,
           edited = 1, paused = excluded.paused`,
        id,
        s.data,
        scrub(d.name ?? row?.name ?? checkInName(s.data), 100),
        d.expectEverySeconds ?? null,
        d.cron ?? null,
        d.tz ?? null,
        d.graceSeconds ?? null,
        d.level ?? row?.level ?? "tell",
        d.paused ? 1 : 0,
        now,
      );
      // Counted from the last run; a job that never ran is counted from now.
      this.rescheduleCheckIn(id, s.data, row?.last_at ?? now);
      this.audit_(personId, "checkin.edited", {
        projectId: id,
        slug: s.data,
        every: d.expectEverySeconds ?? null,
        cron: d.cron ?? null,
        level: d.level ?? null,
        paused: d.paused ?? false,
      });
    });
    await this.afterCommit();
    const view = (await this.listCheckIns(id)).find((v) => v.slug === s.data);
    if (!view) throw new AccountError("not_found", `check-in ${s.data} not found`);
    return view;
  }

  async removeCheckIn(projectId: string, slug: string, personId: string): Promise<void> {
    const s = CheckInSlug.safeParse(slug);
    const row = s.success ? this.checkInRow(String(projectId), s.data) : null;
    if (!row) throw new AccountError("not_found", `check-in ${String(slug).slice(0, 64)} not found`);
    this.tx(() => {
      this.sql.exec("DELETE FROM checkins WHERE project_id = ? AND slug = ?", row.project_id, row.slug);
      const open = this.openProblemByKey(checkInKey(row.project_id, row.slug));
      if (open) this.resolveRow(open, personId, `Stopped watching ${row.name}.`);
      this.audit_(personId, "checkin.removed", { projectId: row.project_id, slug: row.slug });
    });
    await this.scheduleAlarm();
  }

  private pruneExpired(): void {
    const now = this.now();
    this.tx(() => {
      this.sql.exec("DELETE FROM samples WHERE at < ?", now - Timing.sampleTtlDays * DAY_MS);
      this.sql.exec("DELETE FROM processed_events WHERE at < ?", now - PROCESSED_EVENT_TTL_MS);
      this.sql.exec("DELETE FROM problem_minutes WHERE minute < ?", now - PROBLEM_MINUTES_TTL_MS);
      this.sql.exec("DELETE FROM approvals WHERE expires_at < ?", now - DAY_MS);
      this.sql.exec("DELETE FROM outbox WHERE dispatched_at IS NOT NULL AND dispatched_at < ?", now - 7 * DAY_MS);
      this.pruneActivity(now);
    });
  }

  /** Copies audit entries not yet exported to R2 as JSONL, one object per chunk. Idempotent by key. */
  async exportAudit(): Promise<number> {
    const accountId = this.accountId();
    let exported = 0;
    for (let i = 0; i < 20; i++) {
      const from = Number(this.meta("audit_exported_seq") ?? -1) + 1;
      const entries = readAudit(this.sql, from, AUDIT_EXPORT_CHUNK);
      if (entries.length === 0) break;
      const first = entries[0] as AuditEntry;
      const last = entries[entries.length - 1] as AuditEntry;
      const key = `${accountId}/${String(first.seq).padStart(12, "0")}-${String(last.seq).padStart(12, "0")}.jsonl`;
      try {
        await this.env.AUDIT.put(key, `${entries.map((e) => JSON.stringify(e)).join("\n")}\n`, {
          httpMetadata: { contentType: "application/x-ndjson" },
          customMetadata: { firstHash: first.hash, lastHash: last.hash },
        });
      } catch (err) {
        // The bucket is WORM-locked: a retry after a crash between put and the meta update can't
        // overwrite. If that exact chunk is already there, it is exported.
        const head = await this.env.AUDIT.head(key);
        if (head?.customMetadata?.lastHash !== last.hash) throw err;
      }
      this.setMeta("audit_exported_seq", String(last.seq));
      exported += entries.length;
    }
    return exported;
  }

  // ───────────────────────────── problems ─────────────────────────────

  async getProblem(id: string): Promise<Problem | null> {
    const row = this.first<ProblemRow>("SELECT * FROM problems WHERE id = ?", id);
    return row ? toProblem(row) : null;
  }

  async listProblems(q: { state?: ProblemState; limit?: number }): Promise<Problem[]> {
    const limit = Math.min(200, Math.max(1, q.limit ?? 50));
    const rows = q.state
      ? this.rows<ProblemRow>(
          "SELECT * FROM problems WHERE state = ? ORDER BY last_seen_at DESC LIMIT ?",
          q.state,
          limit,
        )
      : this.rows<ProblemRow>("SELECT * FROM problems ORDER BY last_seen_at DESC LIMIT ?", limit);
    return rows.map(toProblem);
  }

  async setDiagnosis(problemId: string, diagnosis: Diagnosis): Promise<Problem> {
    const parsed = Diagnosis.safeParse(diagnosis);
    if (!parsed.success) throw new AccountError("invalid_input", "diagnosis does not match the schema");
    const problem = this.tx(() => {
      this.landDiagnosis(this.problemRow(problemId), parsed.data, "helper");
      return toProblem(this.problemRow(problemId));
    });
    await this.afterCommit();
    return problem;
  }

  async ack(problemId: string, personId: string): Promise<Problem> {
    return this.tx(() => {
      const row = this.problemRow(problemId);
      if (row.state === "resolved") throw new AccountError("invalid_state", "problem is already resolved");
      this.ackInTx(row, personId, `${this.nameOf(personId)} is on it`, {});
      return toProblem(this.problemRow(problemId));
    });
  }

  /** Marks the problem as the person's. No-op when already acked. Call inside a transaction. */
  private ackInTx(row: ProblemRow, personId: string, text: string, extra: Record<string, unknown>): void {
    if (row.acked_at !== null) return;
    const now = this.now();
    const state = row.state === "open" ? "acked" : row.state;
    this.sql.exec(
      "UPDATE problems SET state = ?, acked_at = ?, acked_by = ?, first_human_at = COALESCE(first_human_at, ?) WHERE id = ?",
      state,
      now,
      personId,
      now,
      row.id,
    );
    this.audit_(personId, "problem.acked", { problemId: row.id, ...extra });
    this.event_(row.id, "acked", text);
  }

  /**
   * "I'll handle it": every fix still waiting for a yes is turned down and the problem becomes the
   * person's, in one transaction. Audit entries carry `via: "handle"` and a closing `problem.handled`.
   */
  async handleProblem(problemId: string, personId: string): Promise<{ problem: Problem; actions: Action[] }> {
    return this.tx(() => {
      const row = this.problemRow(problemId);
      if (row.state === "resolved") throw new AccountError("invalid_state", "problem is already resolved");
      const pending = this.rows<ActionRow>(
        `SELECT * FROM actions WHERE problem_id = ? AND state IN ('proposed', 'awaiting_approval')
         ORDER BY created_at, id`,
        problemId,
      );
      const name = this.nameOf(personId);
      for (const a of pending) this.rejectInTx(a, personId, name, { via: "handle" });
      this.ackInTx(row, personId, `${name} will handle it`, { via: "handle" });
      this.audit_(personId, "problem.handled", { problemId, rejected: pending.map((a) => a.id) });
      return {
        problem: toProblem(this.problemRow(problemId)),
        actions: pending.map((a) => toAction(this.actionRow(a.id))),
      };
    });
  }

  async listActions(problemId: string): Promise<Action[]> {
    return this.rows<ActionRow>("SELECT * FROM actions WHERE problem_id = ? ORDER BY created_at, id", problemId).map(
      toAction,
    );
  }

  async problemTimeline(problemId: string, limit = TIMELINE_DEFAULT_LIMIT): Promise<TimelineItem[]> {
    const n = Math.min(TIMELINE_MAX_LIMIT, Math.max(1, Math.floor(Number(limit) || TIMELINE_DEFAULT_LIMIT)));
    return this.rows<{ at: number; text: string; hot: number }>(
      // By time (an entry can carry an earlier event time than one written before it), then by write order.
      "SELECT at, text, hot FROM problem_events WHERE problem_id = ? ORDER BY at DESC, id DESC LIMIT ?",
      problemId,
      n,
    )
      .reverse()
      .map((r) => ({ at: r.at, text: r.text, hot: r.hot === 1 }));
  }

  async problemDetail(problemId: string, timelineLimit?: number): Promise<ProblemDetail | null> {
    const row = this.first<ProblemRow>("SELECT * FROM problems WHERE id = ?", problemId);
    if (!row) return null;
    return {
      problem: toProblem(row),
      actions: await this.listActions(problemId),
      timeline: await this.problemTimeline(problemId, timelineLimit),
      pagedAt: row.paged_at,
    };
  }

  /**
   * One escalation at a time per problem (B1: a failed fix used to start a second run next to the
   * first, and everyone was paged twice). See AccountEscalationApi for the rules.
   */
  async claimEscalation(
    problemId: string,
    runId: string,
    level: "wake" | "tell",
    leaseMs: number,
  ): Promise<EscalationClaim> {
    const key = escalationKey(problemId);
    return this.tx(() => {
      const now = this.now();
      const held = parseClaim(this.meta(key));
      const lease = Math.max(1_000, Math.min(Math.floor(leaseMs), 7 * 24 * 3600_000));
      const takes = !held || held.runId === runId || held.until <= now || (level === "wake" && held.level === "tell");
      if (!takes) return { go: false, holder: held.runId };
      const same = held?.runId === runId;
      // Upgraded in place (C5): a wake taking over from a recent tell is told who already heard.
      const upgrade = !same && level === "wake" && held?.level === "tell";
      const inherited = upgrade ? (held?.reached ?? []).filter((r) => r.at >= now - REACHED_FRESH_MS) : [];
      const next: ClaimRow = {
        runId,
        level,
        until: now + lease,
        reached: same ? (held?.reached ?? []) : [],
      };
      this.setMeta(key, JSON.stringify(next));
      if (held && !same && held.until > now) {
        this.audit_("flow", "escalation.taken_over", { problemId, from: held.runId, to: runId, level });
      }
      return {
        go: true,
        holder: runId,
        ...(upgrade
          ? { alreadyReached: inherited.map((r) => ({ personId: r.personId, channelKind: r.channelKind })) }
          : {}),
      };
    });
  }

  /** The claim holder's ok sends (key = "<runId>:…"), for a later wake upgrade. Inside a transaction. */
  private noteReached(problemId: string, d: DeliveryRecord, channelKind: ChannelKind): void {
    const key = escalationKey(problemId);
    const held = parseClaim(this.meta(key));
    if (!held || !d.key?.startsWith(`${held.runId}:`)) return;
    const reached = [...held.reached, { personId: d.personId.slice(0, 64), channelKind, at: d.at }].slice(-50);
    this.setMeta(key, JSON.stringify({ ...held, reached }));
  }

  async releaseEscalation(problemId: string, runId: string): Promise<void> {
    const key = escalationKey(problemId);
    this.tx(() => {
      const held = parseClaim(this.meta(key));
      if (held?.runId !== runId) return;
      // Kept (expired) for a moment: a wake that follows a tell must know who already heard.
      if (held.level === "tell" && held.reached.length > 0) this.setMeta(key, JSON.stringify({ ...held, until: 0 }));
      else this.sql.exec("DELETE FROM meta WHERE k = ?", key);
    });
  }

  /**
   * Escalate reports every send. The first ok delivery sets pagedAt (the start of "human time" in the
   * weekly report). Idempotent per `key`, so a retried workflow step records once.
   */
  async recordDelivery(problemId: string, d: DeliveryRecord): Promise<void> {
    const kind = ChannelKind.safeParse(d?.channelKind);
    if (
      !kind.success ||
      typeof d.personId !== "string" ||
      typeof d.ok !== "boolean" ||
      !Number.isInteger(d.at) ||
      (d.key !== undefined && (typeof d.key !== "string" || d.key.length > 300))
    ) {
      throw new AccountError("invalid_input", "delivery must be { personId, channelKind, ok, at, key? }");
    }
    this.tx(() => {
      this.problemRow(problemId);
      const dedupe = d.key === undefined ? null : `dlv:${d.key}`;
      if (dedupe && this.first("SELECT 1 AS x FROM problem_events WHERE dedupe = ?", dedupe)) return;
      if (d.ok) this.noteReached(problemId, d, kind.data);
      if (d.ok) {
        this.sql.exec(
          "UPDATE problems SET paged_at = CASE WHEN paged_at IS NULL OR paged_at > ? THEN ? ELSE paged_at END WHERE id = ?",
          d.at,
          d.at,
          problemId,
        );
      }
      this.audit_("flow", "delivery.recorded", {
        problemId,
        personId: d.personId.slice(0, 64),
        channelKind: kind.data,
        ok: d.ok,
      });
      this.event_(
        problemId,
        d.ok ? (kind.data === "call" ? "called" : "paged") : "unreached",
        deliveryText(this.nameOf(d.personId), kind.data, d.ok),
        {
          hot: true,
          at: d.at,
          ...(dedupe ? { dedupe } : {}),
        },
      );
    });
  }

  async resolve(problemId: string, actor: string, summary: string): Promise<Problem> {
    return this.tx(() => {
      const row = this.problemRow(problemId);
      if (row.state === "resolved") return toProblem(row);
      this.resolveRow(row, actor, summary);
      return toProblem(this.problemRow(problemId));
    });
  }

  /** `line`: the timeline text, when "Resolved: <summary>" doesn't read well. */
  private resolveRow(row: ProblemRow, actor: string, summary: string, line?: string): void {
    this.sql.exec(
      "UPDATE problems SET state = 'resolved', resolved_at = ?, summary = ? WHERE id = ?",
      this.now(),
      scrub(summary, 2000),
      row.id,
    );
    this.audit_(actor, "problem.resolved", { problemId: row.id });
    this.event_(row.id, "resolved", line ?? (summary.trim() ? `Resolved: ${summary}` : "Resolved"));
  }

  async reopen(problemId: string, actor: string, reason: string): Promise<Problem> {
    return this.tx(() => {
      const row = this.problemRow(problemId);
      if (row.state === "open") return toProblem(row);
      const clash = this.first<{ id: string }>(
        "SELECT id FROM problems WHERE key = ? AND state != 'resolved' AND id != ?",
        row.key,
        problemId,
      );
      if (clash) throw new AccountError("invalid_state", `problem ${clash.id} is already open for this signal`);
      this.sql.exec(
        "UPDATE problems SET state = 'open', acked_at = NULL, acked_by = NULL, resolved_at = NULL WHERE id = ?",
        problemId,
      );
      this.audit_(actor, "problem.reopened", { problemId, reason: scrub(reason, 300) });
      this.event_(problemId, "reopened", `Reopened: ${reason}`, { hot: true });
      return toProblem(this.problemRow(problemId));
    });
  }

  async getProblemRate(problemId: string, windowS: number): Promise<ProblemRate> {
    const row = this.problemRow(problemId);
    const now = this.now();
    // Counts live in minute buckets, so a window shorter than the buckets would also count older
    // events. last_seen_at is exact: nothing arrived in the window means 0 (Fix's verify depends on it).
    if (row.last_seen_at < now - Math.max(0, windowS) * 1000) {
      return { problemId, windowS, count: 0, perMinute: 0, at: now };
    }
    const w = Math.max(60, Math.floor(windowS));
    const since = Math.floor((now - w * 1000) / 60_000) * 60_000;
    const r = this.first<{ n: number | null }>(
      "SELECT SUM(count) AS n FROM problem_minutes WHERE problem_id = ? AND minute >= ?",
      problemId,
      since,
    );
    const count = r?.n ?? 0;
    return { problemId, windowS: w, count, perMinute: count / (w / 60), at: now };
  }

  async getProblemTraffic(problemId: string, windowS: number): Promise<ProblemTraffic> {
    const row = this.problemRow(problemId);
    const now = this.now();
    const w = Math.max(1, Math.floor(windowS));
    const { count: errors } = await this.getProblemRate(problemId, w);
    const floor = (JSON.parse(row.decision) as Decision).floor;
    const reqKind = floor === "payments_failing" ? "pay_ok" : "ok";
    // Seconds strictly inside (now - w, now]: exact, unlike the minute and 5-minute buckets.
    const since = Math.floor(now / 1000) - w;
    const sum = (kind: string) =>
      this.first<{ n: number | null }>(
        "SELECT SUM(count) AS n FROM traffic WHERE project_id = ? AND kind = ? AND sec > ?",
        row.project_id,
        kind,
        since,
      )?.n ?? 0;
    const requestMetrics =
      this.first("SELECT 1 AS x FROM counters WHERE project_id = ? AND signal = 'req'", row.project_id) !== null;
    return {
      problemId,
      windowS: w,
      errors,
      requests: sum(reqKind),
      heartbeats: sum("hb"),
      requestMetrics,
      at: now,
    };
  }

  async weekStats(fromMs: number, toMs: number): Promise<WeekStats> {
    const ps = this.rows<ProblemRow>("SELECT * FROM problems WHERE opened_at >= ? AND opened_at < ?", fromMs, toMs);
    let fixedByHelper = 0;
    let told = 0;
    let neededYou = 0;
    let humanSeconds = 0;
    for (const p of ps) {
      const d = JSON.parse(p.decision) as Decision;
      if (d.level === "tell") told++;
      const actions = this.rows<ActionRow>("SELECT * FROM actions WHERE problem_id = ?", p.id).map(toAction);
      // first_human_at survives reopen (which clears the ack): the first ack or approval.
      const firstHuman = p.first_human_at;
      if (firstHuman !== null) {
        neededYou++;
        // Human time starts when someone was first paged. Nobody paged (they found it themselves):
        // no alert-to-answer time to count.
        if (p.paged_at !== null) humanSeconds += Math.max(0, Math.round((firstHuman - p.paged_at) / 1000));
      } else if (p.state === "resolved" && actions.some((a) => a.state === "done")) {
        fixedByHelper++;
      }
    }
    return { fromMs, toMs, problems: ps.length, fixedByHelper, told, neededYou, humanSeconds };
  }

  // ───────────────────────────── actions ─────────────────────────────

  async proposeAction(input: ProposeActionInput): Promise<Action> {
    const action = this.tx(() => this.proposeInTx(input));
    await this.afterCommit();
    return action;
  }

  /** proposeAction's body; call inside a transaction. */
  private proposeInTx(input: ProposeActionInput): Action {
    const kind = ActionKind.safeParse(input.kind);
    if (!kind.success) throw new AccountError("invalid_input", "unknown action kind");
    const now = this.now();
    {
      const problem = toProblem(this.problemRow(input.problemId));
      if (problem.state === "resolved") throw new AccountError("invalid_state", "problem is resolved");
      const deploy = this.first<{ at: number }>(
        "SELECT at FROM deploys WHERE project_id = ? ORDER BY at DESC LIMIT 1",
        problem.projectId,
      );
      const factor = input.params.factor;
      const verdict = evaluatePolicy(this.readRules(), kind.data, {
        floor: problem.decision.floor,
        sinceDeployS: deploy ? Math.max(0, Math.floor((now - deploy.at) / 1000)) : null,
        reversible: input.reversible,
        ...(typeof factor === "number" ? { capacityFactor: factor } : {}),
      });
      const state: ActionState =
        verdict.mode === "alone" ? "approved" : verdict.mode === "never" ? "refused" : "awaiting_approval";
      const id = newId("action", now, this.random);
      this.sql.exec(
        `INSERT INTO actions (id, problem_id, kind, title, params, target, proposed_by, policy, policy_reason, state,
         reversible, approval, result, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, ?, ?)`,
        id,
        input.problemId,
        kind.data,
        input.title.slice(0, 200),
        JSON.stringify(input.params ?? {}),
        input.target ? JSON.stringify(input.target) : null,
        input.proposedBy,
        verdict.mode,
        verdict.reason.slice(0, 300),
        state,
        input.reversible ? 1 : 0,
        now,
        now,
      );
      this.audit_(input.actor ?? input.proposedBy, "action.proposed", {
        actionId: id,
        problemId: input.problemId,
        kind: kind.data,
        policy: verdict.mode,
        reason: verdict.reason,
        state,
      });
      this.event_(input.problemId, "proposed", proposedText(input.title.slice(0, 200), state));
      if (state === "approved") this.enqueueFix(id, input.problemId);
      return toAction(this.actionRow(id));
    }
  }

  async getAction(id: string): Promise<Action | null> {
    const row = this.first<ActionRow>("SELECT * FROM actions WHERE id = ?", id);
    return row ? toAction(row) : null;
  }

  async requestApproval(actionId: string, personId: string): Promise<ApprovalChallenge> {
    return this.tx(() => {
      const action = this.actionRow(actionId);
      if (action.state !== "awaiting_approval") {
        throw new AccountError("invalid_state", `action is ${action.state}, not awaiting approval`);
      }
      this.personOrThrow(personId);
      const now = this.now();
      const challenge = base64url(this.random(32));
      const expiresAt = now + this.approvalTtlMs();
      this.sql.exec(
        "INSERT INTO approvals (challenge, action_id, person_id, issued_at, expires_at) VALUES (?, ?, ?, ?, ?)",
        challenge,
        actionId,
        personId,
        now,
        expiresAt,
      );
      this.audit_(personId, "approval.requested", { actionId, expiresAt });
      return { actionId, challenge, expiresAt };
    });
  }

  async approve(actionId: string, personId: string, proof: ApprovalProof): Promise<Action> {
    try {
      const action = await this.approveInner(actionId, personId, proof);
      await this.afterCommit();
      return action;
    } catch (err) {
      if (err instanceof AccountError && err.code !== "not_found") {
        this.audit_(personId, "approval.failed", { actionId, method: proof.method, code: err.code });
      }
      throw err;
    }
  }

  private async approveInner(actionId: string, personId: string, proof: ApprovalProof): Promise<Action> {
    const action = toAction(this.actionRow(actionId));
    if (action.state !== "awaiting_approval") {
      throw new AccountError("invalid_state", `action is ${action.state}, not awaiting approval`);
    }
    this.personOrThrow(personId);
    let challenge: string;
    let newCounter: number | null = null;
    let credentialId: string | null = null;

    if (proof.method === "tap") {
      if (PASSKEY_REQUIRED.has(action.kind)) {
        throw new AccountError("passkey_required", `${action.kind} needs Face ID or fingerprint`);
      }
      const row = this.first<{ challenge: string }>(
        `SELECT challenge FROM approvals WHERE action_id = ? AND person_id = ? AND used_at IS NULL
         ORDER BY issued_at DESC LIMIT 1`,
        actionId,
        personId,
      );
      if (!row) throw new AccountError("approval_missing", "no open approval request for this person and action");
      challenge = row.challenge;
      this.checkChallenge(challenge, actionId, personId);
    } else {
      challenge = challengeOf(proof.clientDataJSON);
      this.checkChallenge(challenge, actionId, personId);
      const cred = this.first<{
        id: string;
        person_id: string;
        public_key: string;
        counter: number;
        transports: string | null;
        created_at: number;
      }>("SELECT * FROM passkeys WHERE id = ?", proof.credentialId);
      if (!cred || cred.person_id !== personId) {
        throw new AccountError("proof_invalid", "passkey is not registered to this person");
      }
      newCounter = await verifyPasskey(
        proof,
        {
          id: cred.id,
          personId: cred.person_id,
          publicKey: cred.public_key,
          counter: cred.counter,
          ...(cred.transports ? { transports: JSON.parse(cred.transports) as string[] } : {}),
          createdAt: cred.created_at,
        },
        challenge,
        this.relyingParty(),
      );
      credentialId = cred.id;
    }

    return this.tx(() => {
      // Re-check inside the transaction: a concurrent approve may have used the challenge meanwhile.
      this.checkChallenge(challenge, actionId, personId);
      const current = this.actionRow(actionId);
      if (current.state !== "awaiting_approval") {
        throw new AccountError("invalid_state", `action is ${current.state}, not awaiting approval`);
      }
      const now = this.now();
      this.sql.exec("UPDATE approvals SET used_at = ? WHERE challenge = ?", now, challenge);
      if (credentialId !== null && newCounter !== null) {
        this.sql.exec("UPDATE passkeys SET counter = ? WHERE id = ?", newCounter, credentialId);
      }
      const approval = { personId, at: now, method: proof.method };
      this.sql.exec(
        "UPDATE actions SET state = 'approved', approval = ?, updated_at = ? WHERE id = ?",
        JSON.stringify(approval),
        now,
        actionId,
      );
      this.sql.exec(
        "UPDATE problems SET first_human_at = COALESCE(first_human_at, ?) WHERE id = ?",
        now,
        current.problem_id,
      );
      this.audit_(personId, "action.approved", {
        actionId,
        problemId: current.problem_id,
        method: proof.method,
        ...(credentialId ? { credentialId: credentialId.slice(0, 64) } : {}),
      });
      const how = proof.method === "passkey" ? "with Face ID or fingerprint" : "with a tap";
      this.event_(current.problem_id, "approved", `Approved by ${this.nameOf(personId)} ${how}: ${current.title}`);
      this.enqueueFix(actionId, current.problem_id);
      return toAction(this.actionRow(actionId));
    });
  }

  private checkChallenge(challenge: string, actionId: string, personId: string): void {
    const row = this.first<{ action_id: string; person_id: string; expires_at: number; used_at: number | null }>(
      "SELECT action_id, person_id, expires_at, used_at FROM approvals WHERE challenge = ?",
      challenge,
    );
    if (!row) throw new AccountError("approval_missing", "this approval was never requested");
    if (row.used_at !== null) throw new AccountError("approval_replayed", "this approval was already used");
    if (row.action_id !== actionId || row.person_id !== personId) {
      throw new AccountError("approval_mismatch", "this approval was issued for a different action or person");
    }
    if (this.now() > row.expires_at) throw new AccountError("approval_expired", "this approval request has expired");
  }

  private relyingParty(): { rpId: string; origins: string[] } {
    const rpId = this.env.WEBAUTHN_RP_ID;
    const origins = (this.env.WEBAUTHN_ORIGINS ?? "")
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    if (!rpId || origins.length === 0) {
      throw new AccountError("invalid_state", "WEBAUTHN_RP_ID and WEBAUTHN_ORIGINS must be configured");
    }
    return { rpId, origins };
  }

  async reject(actionId: string, personId: string): Promise<Action> {
    return this.tx(() => {
      const row = this.actionRow(actionId);
      if (row.state === "rejected") return toAction(row);
      if (!ACTION_TRANSITIONS[row.state].includes("rejected")) {
        throw new AccountError("invalid_state", `action is ${row.state}; it can no longer be rejected`);
      }
      this.rejectInTx(row, personId, this.nameOf(personId), {});
      return toAction(this.actionRow(actionId));
    });
  }

  private rejectInTx(row: ActionRow, personId: string, name: string, extra: Record<string, unknown>): void {
    const now = this.now();
    this.sql.exec("UPDATE actions SET state = 'rejected', updated_at = ? WHERE id = ?", now, row.id);
    this.sql.exec("UPDATE approvals SET used_at = ? WHERE action_id = ? AND used_at IS NULL", now, row.id);
    this.audit_(personId, "action.rejected", { actionId: row.id, problemId: row.problem_id, ...extra });
    this.event_(row.problem_id, "rejected", `${name} turned down: ${row.title}`);
  }

  async setActionState(actionId: string, state: Action["state"], result?: Action["result"]): Promise<Action> {
    return this.tx(() => {
      const row = this.actionRow(actionId);
      if (row.state === state) return toAction(row); // idempotent for Workflow step retries
      if (!ACTION_TRANSITIONS[row.state].includes(state)) {
        throw new AccountError("invalid_state", `action cannot go from ${row.state} to ${state}`);
      }
      const now = this.now();
      const cleanResult = result ? { ok: result.ok, detail: scrub(result.detail, 2000) } : null;
      this.sql.exec(
        "UPDATE actions SET state = ?, result = COALESCE(?, result), updated_at = ? WHERE id = ?",
        state,
        cleanResult ? JSON.stringify(cleanResult) : null,
        now,
        actionId,
      );
      if (state === "running") {
        this.sql.exec(
          "UPDATE problems SET state = 'fixing' WHERE id = ? AND state IN ('open', 'acked')",
          row.problem_id,
        );
      }
      this.audit_("flow", "action.state", {
        actionId,
        problemId: row.problem_id,
        from: row.state,
        to: state,
        ...(cleanResult ? { ok: cleanResult.ok } : {}),
      });
      const text = actionStateText(state, row.title, cleanResult);
      if (text) this.event_(row.problem_id, `action.${state}`, text, { hot: HOT_ACTION_STATES.has(state) });
      return toAction(this.actionRow(actionId));
    });
  }

  // ───────────────────────────── rules ─────────────────────────────

  private readRules(): PolicyRule[] {
    return this.rows<{ rule: string }>("SELECT rule FROM rules ORDER BY idx").map(
      (r) => JSON.parse(r.rule) as PolicyRule,
    );
  }

  private writeRules(rules: PolicyRule[]): void {
    this.sql.exec("DELETE FROM rules");
    rules.forEach((r, i) => {
      this.sql.exec("INSERT INTO rules (idx, rule) VALUES (?, ?)", i, JSON.stringify(r));
    });
  }

  async getRules(): Promise<PolicyRule[]> {
    return this.readRules();
  }

  async setRule(rule: PolicyRule, personId: string): Promise<PolicyRule[]> {
    const parsed = PolicyRule.safeParse(rule);
    if (!parsed.success) throw new AccountError("invalid_input", "rule does not match the schema");
    return this.tx(() => {
      const rules = this.readRules();
      const sameSlot = (r: PolicyRule) =>
        r.kind === parsed.data.kind && canonicalJson(r.when ?? null) === canonicalJson(parsed.data.when ?? null);
      const i = rules.findIndex(sameSlot);
      if (i >= 0) rules[i] = parsed.data;
      else rules.push(parsed.data);
      this.writeRules(rules);
      this.audit_(personId, "rules.changed", { rule: parsed.data });
      return rules;
    });
  }

  async applyPreset(preset: PolicyPreset, personId: string): Promise<PolicyRule[]> {
    const parsed = PolicyPreset.safeParse(preset);
    if (!parsed.success) throw new AccountError("invalid_input", "unknown preset");
    return this.tx(() => {
      this.writeRules(PRESETS[parsed.data]);
      this.audit_(personId, "rules.preset", { preset: parsed.data });
      return this.readRules();
    });
  }

  // ───────────────────────────── people, channels, passkeys ─────────────────────────────

  async listPeople(): Promise<Person[]> {
    return this.rows<{ json: string }>("SELECT json FROM people ORDER BY ord, id").map(
      (r) => JSON.parse(r.json) as Person,
    );
  }

  async upsertPerson(p: Person): Promise<Person> {
    const parsed = Person.safeParse(p);
    if (!parsed.success) throw new AccountError("invalid_input", "person does not match the schema");
    return this.tx(() => {
      this.sql.exec(
        "INSERT OR REPLACE INTO people (id, ord, json) VALUES (?, ?, ?)",
        parsed.data.id,
        parsed.data.order,
        JSON.stringify(parsed.data),
      );
      // No email or phone in audit data (PII).
      this.audit_("system", "person.upserted", {
        personId: parsed.data.id,
        role: parsed.data.role,
        order: parsed.data.order,
      });
      return parsed.data;
    });
  }

  async listChannels(): Promise<Channel[]> {
    return this.rows<{ json: string }>("SELECT json FROM channels ORDER BY id").map(
      (r) => JSON.parse(r.json) as Channel,
    );
  }

  async upsertChannel(c: Channel): Promise<Channel> {
    const parsed = Channel.safeParse(c);
    if (!parsed.success) throw new AccountError("invalid_input", "channel does not match the schema");
    return this.tx(() => {
      this.sql.exec(
        "INSERT OR REPLACE INTO channels (id, person_id, json) VALUES (?, ?, ?)",
        parsed.data.id,
        parsed.data.personId,
        JSON.stringify(parsed.data),
      );
      // Config is left out: it holds secret references and endpoints.
      this.audit_("system", "channel.upserted", {
        channelId: parsed.data.id,
        kind: parsed.data.kind,
        personId: parsed.data.personId,
        levels: parsed.data.levels,
      });
      return parsed.data;
    });
  }

  async addPasskey(c: PasskeyCredential): Promise<void> {
    const parsed = PasskeyCredential.safeParse(c);
    if (!parsed.success) throw new AccountError("invalid_input", "passkey does not match the schema");
    this.tx(() => {
      this.personOrThrow(parsed.data.personId);
      const existing = this.first<{ person_id: string }>("SELECT person_id FROM passkeys WHERE id = ?", parsed.data.id);
      if (existing && existing.person_id !== parsed.data.personId) {
        throw new AccountError("invalid_input", "this passkey belongs to someone else");
      }
      this.sql.exec(
        "INSERT OR REPLACE INTO passkeys (id, person_id, public_key, counter, transports, created_at) VALUES (?, ?, ?, ?, ?, ?)",
        parsed.data.id,
        parsed.data.personId,
        parsed.data.publicKey,
        parsed.data.counter,
        parsed.data.transports ? JSON.stringify(parsed.data.transports) : null,
        parsed.data.createdAt,
      );
      this.audit_(parsed.data.personId, "passkey.added", { credentialId: parsed.data.id.slice(0, 64) });
    });
  }

  async listPasskeys(personId: string): Promise<Array<Omit<PasskeyCredential, "publicKey">>> {
    return this.rows<{ id: string; person_id: string; counter: number; transports: string | null; created_at: number }>(
      "SELECT id, person_id, counter, transports, created_at FROM passkeys WHERE person_id = ? ORDER BY created_at",
      personId,
    ).map((r) => ({
      id: r.id,
      personId: r.person_id,
      counter: r.counter,
      ...(r.transports ? { transports: JSON.parse(r.transports) as string[] } : {}),
      createdAt: r.created_at,
    }));
  }

  async removePasskey(personId: string, credentialId: string): Promise<void> {
    this.tx(() => {
      const row = this.first<{ person_id: string }>("SELECT person_id FROM passkeys WHERE id = ?", credentialId);
      if (!row || row.person_id !== personId) throw new AccountError("not_found", "passkey not found");
      this.sql.exec("DELETE FROM passkeys WHERE id = ?", credentialId);
      this.audit_(personId, "passkey.removed", { credentialId: credentialId.slice(0, 64) });
    });
  }

  // ───────────────────────────── agent loop ─────────────────────────────

  async problemSignal(problemId: string): Promise<ProblemSignal | null> {
    const row = this.first<ProblemRow>("SELECT * FROM problems WHERE id = ?", problemId);
    if (!row) return null;
    const p = toProblem(row);
    const input = this.decideInput(p);
    const deploys = this.rows<{ release: string; service: string | null; at: number }>(
      "SELECT release, service, at FROM deploys WHERE project_id = ? ORDER BY at DESC LIMIT 10",
      p.projectId,
    );
    return {
      samples: this.samplesFor(problemId).map((s) => ({ type: s.type, message: s.message, route: s.route, at: s.at })),
      deploys,
      baselinePerMinute: input.rate.baseline === null ? null : input.rate.baseline / (Floor.bucketS / 60),
    };
  }

  async askHuman(input: AskHumanInput): Promise<HumanQuestion> {
    const text = scrub(String(input.question ?? ""), 300).trim();
    if (text.length === 0) throw new AccountError("invalid_input", "question is empty");
    const q = this.tx(() => {
      const p = this.problemRow(input.problemId);
      if (p.state === "resolved") throw new AccountError("invalid_state", "problem is resolved");
      const now = this.now();
      const id = newId("question", now, this.random);
      this.sql.exec(
        "INSERT INTO questions (id, problem_id, question, asked_by, asked_at, expires_at) VALUES (?, ?, ?, ?, ?, ?)",
        id,
        input.problemId,
        text,
        input.actor.slice(0, 100),
        now,
        now + QUESTION_TTL_MS,
      );
      this.audit_(input.actor, "question.asked", { questionId: id, problemId: input.problemId, question: text });
      this.event_(input.problemId, "question", `${this.nameOf(input.actor)} asked: ${text}`);
      this.enqueue("question", id, null, { problemId: input.problemId });
      return toQuestion(this.first<QuestionRow>("SELECT * FROM questions WHERE id = ?", id) as QuestionRow);
    });
    await this.afterCommit();
    return q;
  }

  async getQuestion(id: string): Promise<HumanQuestion | null> {
    const row = this.first<QuestionRow>("SELECT * FROM questions WHERE id = ?", id);
    return row ? toQuestion(row) : null;
  }

  async answerQuestion(questionId: string, personId: string, answer: HumanAnswer): Promise<HumanQuestion> {
    if (answer !== "yes" && answer !== "no") throw new AccountError("invalid_input", "answer must be yes or no");
    return this.tx(() => {
      const row = this.first<QuestionRow>("SELECT * FROM questions WHERE id = ?", questionId);
      if (!row) throw new AccountError("not_found", `question ${questionId} not found`);
      if (row.answer !== null) throw new QuestionClosed(questionId, "answered");
      if (this.now() > row.expires_at) throw new QuestionClosed(questionId, "expired");
      this.personOrThrow(personId);
      this.sql.exec(
        "UPDATE questions SET answer = ?, answered_by = ?, answered_at = ? WHERE id = ?",
        answer,
        personId,
        this.now(),
        questionId,
      );
      this.audit_(personId, "question.answered", { questionId, problemId: row.problem_id, answer });
      this.event_(row.problem_id, "answer", `${this.nameOf(personId)} answered ${answer}: ${row.question}`);
      return toQuestion(this.first<QuestionRow>("SELECT * FROM questions WHERE id = ?", questionId) as QuestionRow);
    });
  }

  async reportActionResult(actionId: string, actor: string, result: ActionResult): Promise<Action> {
    const parsed = ActionResult.safeParse(result);
    if (!parsed.success) throw new AccountError("invalid_input", "result must be { ok, detail }");
    const action = this.tx(() => {
      const a = toAction(this.actionRow(actionId));
      const why = whyNotReportable(a);
      if (why) throw new ActionNotReportable(actionId, why);
      const now = this.now();
      const state: ActionState = parsed.data.ok ? "verifying" : "failed";
      const clean = { ok: parsed.data.ok, detail: scrub(parsed.data.detail, 2000) };
      this.sql.exec(
        "UPDATE actions SET state = ?, result = ?, updated_at = ? WHERE id = ?",
        state,
        JSON.stringify(clean),
        now,
        actionId,
      );
      this.audit_(actor, "action.reported", { actionId, problemId: a.problemId, ok: clean.ok, state });
      const text = actionStateText(state, a.title);
      if (text)
        this.event_(a.problemId, `action.${state}`, `${this.nameOf(actor)} reports: ${text}`, { hot: !clean.ok });
      const p = this.problemRow(a.problemId);
      if (parsed.data.ok) {
        // Fix in verify-only mode: it just watches the error rate, then resolves or escalates.
        this.enqueue("fix", actionId, WorkflowIds.verify(actionId), { problemId: a.problemId, mode: "verify" });
      } else if (p.state !== "resolved") {
        // The agent's fix failed: back to open and page a human again.
        if (p.state !== "open") {
          this.sql.exec("UPDATE problems SET state = 'open', acked_at = NULL, acked_by = NULL WHERE id = ?", p.id);
          this.audit_(actor, "problem.reopened", { problemId: p.id, reason: "the agent's fix failed" });
          this.event_(p.id, "reopened", "Reopened: the agent's fix didn't work", { hot: true });
        }
        this.enqueue("escalate", p.id, WorkflowIds.escalateAfterFix(p.id, actionId), { problemId: p.id });
      }
      return toAction(this.actionRow(actionId));
    });
    await this.afterCommit();
    return action;
  }

  // ───────────────────────────── secrets ─────────────────────────────

  /** The account's data key, created and wrapped under SECRETS_MASTER_KEY on first use. */
  private async dataKey(): Promise<Uint8Array> {
    const master = parseMasterKey(this.env.SECRETS_MASTER_KEY);
    const wrapped = this.meta("data_key");
    if (wrapped) return open(master, JSON.parse(wrapped) as Sealed, DATA_KEY_AAD);
    const raw = this.random(32);
    const sealed = await seal(master, raw, DATA_KEY_AAD, this.random(12));
    // Another call may have created it while we awaited; the first one wins.
    const again = this.meta("data_key");
    if (again) return open(master, JSON.parse(again) as Sealed, DATA_KEY_AAD);
    this.setMeta("data_key", JSON.stringify(sealed));
    return raw;
  }

  async putSecret(name: string, scope: string, value: string, actor: string): Promise<string> {
    const ref = `secret:${name}:${scope}`;
    if (!SECRET_REF_RE.test(ref)) throw new AccountError("invalid_input", "secret name or scope is malformed");
    if (typeof value !== "string" || value.length === 0 || value.length > 16_384) {
      throw new AccountError("invalid_input", "secret value must be 1 to 16384 characters");
    }
    const key = await this.dataKey();
    const sealed = await seal(key, encodeText(value), ref, this.random(12));
    this.tx(() => {
      this.sql.exec(
        "INSERT OR REPLACE INTO secrets (name, scope, iv, ct, updated_at) VALUES (?, ?, ?, ?, ?)",
        name,
        scope,
        sealed.iv,
        sealed.ct,
        this.now(),
      );
      this.audit_(actor, "secret.put", { ref });
    });
    return ref;
  }

  async resolveSecret(ref: string): Promise<string> {
    const m = SECRET_REF_RE.exec(String(ref));
    if (!m) throw new AccountError("invalid_input", "secret reference is malformed");
    const row = this.first<{ iv: string; ct: string }>(
      "SELECT iv, ct FROM secrets WHERE name = ? AND scope = ?",
      m[1] ?? "",
      m[2] ?? "",
    );
    if (!row) throw new AccountError("not_found", `secret ${ref} is not set`);
    return decodeText(await open(await this.dataKey(), row, ref));
  }

  async recordAudit(actor: string, kind: string, data: Record<string, unknown>): Promise<void> {
    if (typeof actor !== "string" || typeof kind !== "string" || !data || typeof data !== "object") {
      throw new AccountError("invalid_input", "actor, kind and data are required");
    }
    this.tx(() => {
      this.audit_(actor, kind, data);
    });
  }

  // ───────────────────────────── audit ─────────────────────────────

  async audit(fromSeq = 0, limit = 100): Promise<AuditEntry[]> {
    return readAudit(this.sql, Math.max(0, fromSeq), Math.min(1000, Math.max(1, limit)));
  }

  async verifyAudit(): Promise<{ ok: boolean; brokenAt: number | null }> {
    return verifyChain(this.sql);
  }
}

type Reached = { personId: string; channelKind: ChannelKind; at: number };
type ClaimRow = { runId: string; level: "wake" | "tell"; until: number; reached: Reached[] };

/** A tell older than this is old news: a wake after it pages everyone again. */
const REACHED_FRESH_MS = 15 * 60_000;

const escalationKey = (problemId: string) => `escalation:${problemId}`;

function parseClaim(raw: string | null): ClaimRow | null {
  if (!raw) return null;
  try {
    const c = JSON.parse(raw) as Partial<ClaimRow>;
    return typeof c.runId === "string" && typeof c.until === "number" && (c.level === "wake" || c.level === "tell")
      ? { runId: c.runId, level: c.level, until: c.until, reached: Array.isArray(c.reached) ? c.reached : [] }
      : null;
  } catch {
    // An unreadable claim holds nothing: the next run pages.
    return null;
  }
}

function isKnownZone(tz: string): boolean {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

/** The helper's "couldn't diagnose" answer (model "none", no plan). Replaceable by a real diagnosis. */
function isPlaceholderDiagnosis(stored: string): boolean {
  try {
    const d = JSON.parse(stored) as { model?: unknown };
    return d.model === "none";
  } catch {
    return false;
  }
}

type SignalRow = {
  id: number;
  project_id: string;
  service: string;
  env: string;
  at: number;
  kind: string;
  title: string;
  level: string | null;
  count: number;
  tags: string;
  problem_id: string | null;
};

function toServiceSignal(r: SignalRow): ServiceSignal {
  const kind = SignalKind.safeParse(r.kind);
  const level = Level.safeParse(r.level);
  return {
    id: r.id,
    at: r.at,
    service: r.service,
    env: r.env,
    kind: kind.success ? kind.data : "event",
    title: r.title,
    level: level.success ? level.data : null,
    count: Math.max(1, r.count),
    tags: parseTags(r.tags),
    problemId: r.problem_id,
  };
}

function parseTags(raw: string): Record<string, string> {
  try {
    const v = JSON.parse(raw) as unknown;
    if (typeof v !== "object" || v === null || Array.isArray(v)) return {};
    const out: Record<string, string> = {};
    for (const [k, x] of Object.entries(v)) if (typeof x === "string") out[k] = x;
    return out;
  } catch {
    // A row that no longer parses still shows; it just has no tags.
    return {};
  }
}

function projectIdOf(projectId: unknown): string {
  const id = typeof projectId === "string" ? projectId.trim() : "";
  if (!id || id.length > 64) throw new AccountError("invalid_input", "project id must be 1-64 characters");
  return id;
}

/** A display name safe to put in alert copy: one line, no control characters, at most 100 characters. */
export function plainName(name: unknown): string {
  return Array.from(
    String(name ?? "")
      // biome-ignore lint/suspicious/noControlCharactersInRegex: stripping control characters is the point
      .replace(/[\u0000-\u001f\u007f]+/g, " ")
      .replace(/\s+/g, " ")
      .trim(),
  )
    .slice(0, 100)
    .join("")
    .trim();
}
