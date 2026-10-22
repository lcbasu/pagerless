import {
  type AccountAlertsApi,
  AccountError,
  type AccountProblemsApi,
  type AccountStatusApi,
  type Action,
  ActionNotReportable,
  type ActionResult,
  type AlertSettings,
  type ApprovalChallenge,
  type ApprovalProof,
  type AskHumanInput,
  type AuditEntry,
  type Channel,
  type DeliveryRecord,
  type Diagnosis,
  evaluatePolicy,
  type HeartbeatStatus,
  type HumanAnswer,
  type HumanQuestion,
  type IngestResult,
  type Person,
  type PolicyPreset,
  type PolicyRule,
  PRESETS,
  type Problem,
  type ProblemDetail,
  type ProblemRate,
  type ProblemSignal,
  type ProblemState,
  type ProposeActionInput,
  QuestionClosed,
  type TimelineItem,
  type WeekStats,
  whyNotReportable,
} from "@pagerless/schema";
import type { AgentAccount } from "./tools.js";

class NotInFake extends Error {
  constructor(method: string) {
    super(`FakeAccount.${method} is not implemented`);
    this.name = "NotInFake";
  }
}

const HASH = "0".repeat(64);

/**
 * In-memory AccountApi & AgentLoopApi for tests of the MCP server (and api's /mcp mount).
 * Policy is the real `evaluatePolicy`; audit entries are recorded but not hash-chained.
 */
export class FakeAccount implements AgentAccount, AccountProblemsApi, AccountAlertsApi, AccountStatusApi {
  problems = new Map<string, Problem>();
  signals = new Map<string, ProblemSignal>();
  actions = new Map<string, Action>();
  questions = new Map<string, HumanQuestion>();
  auditLog: AuditEntry[] = [];
  rules: PolicyRule[] = PRESETS.balanced;
  /** Per-minute rates returned by getProblemRate, consumed in order; the last one repeats. */
  rates = new Map<string, number[]>();
  private seq = 0;

  constructor(private readonly now: () => number = () => 1_000_000) {}

  private id(prefix: string): string {
    this.seq += 1;
    return `${prefix}_${String(this.seq).padStart(4, "0")}`;
  }

  private write(actor: string, kind: string, data: Record<string, unknown>): void {
    this.auditLog.push({ seq: this.auditLog.length, at: this.now(), actor, kind, data, prevHash: HASH, hash: HASH });
  }

  addProblem(p: Partial<Problem> & { id: string }, signal?: ProblemSignal): Problem {
    const t = this.now();
    const full: Problem = {
      projectId: "prj_1",
      key: "k",
      title: "Payments failing",
      state: "open",
      decision: {
        level: "wake",
        confidence: 1,
        decidedBy: "floor",
        reason: "payments failing",
        floor: "payments_failing",
      },
      diagnosis: null,
      eventCount: 1,
      openedAt: t,
      lastSeenAt: t,
      ackedAt: null,
      ackedBy: null,
      resolvedAt: null,
      summary: null,
      ...p,
    };
    this.problems.set(full.id, full);
    if (signal) this.signals.set(full.id, signal);
    return full;
  }

  /** Simulates a person answering on their phone. */
  answer(questionId: string, answer: HumanAnswer, personId = "per_1"): Promise<HumanQuestion> {
    return this.answerQuestion(questionId, personId, answer);
  }

  private must<T>(v: T | undefined | null, id: string): T {
    if (v === undefined || v === null) throw new Error(`not found: ${id}`);
    return v;
  }

  async getProblem(id: string): Promise<Problem | null> {
    return this.problems.get(id) ?? null;
  }
  async listProblems(q: { state?: ProblemState; limit?: number }): Promise<Problem[]> {
    return [...this.problems.values()]
      .filter((p) => q.state === undefined || p.state === q.state)
      .sort((a, b) => b.openedAt - a.openedAt)
      .slice(0, q.limit ?? 50);
  }
  async resolve(problemId: string, actor: string, summary: string): Promise<Problem> {
    const p = this.must(this.problems.get(problemId), problemId);
    const next: Problem = { ...p, state: "resolved", resolvedAt: this.now(), summary };
    this.problems.set(p.id, next);
    this.write(actor, "problem.resolved", { problemId, summary });
    this.note(problemId, `Resolved: ${summary}`);
    return next;
  }
  async getProblemRate(problemId: string, windowS: number): Promise<ProblemRate> {
    const queue = this.rates.get(problemId) ?? [0];
    const perMinute = queue.length > 1 ? (queue.shift() ?? 0) : (queue[0] ?? 0);
    return { problemId, windowS, count: Math.round((perMinute * windowS) / 60), perMinute, at: this.now() };
  }

  async proposeAction(input: ProposeActionInput): Promise<Action> {
    const p = this.must(this.problems.get(input.problemId), input.problemId);
    const capacityFactor = typeof input.params.factor === "number" ? input.params.factor : undefined;
    const verdict = evaluatePolicy(this.rules, input.kind, {
      floor: p.decision.floor,
      sinceDeployS: null,
      reversible: input.reversible,
      ...(capacityFactor === undefined ? {} : { capacityFactor }),
    });
    const t = this.now();
    const action: Action = {
      id: this.id("act"),
      problemId: input.problemId,
      kind: input.kind,
      title: input.title,
      params: input.params,
      target: input.target,
      proposedBy: input.proposedBy,
      policy: verdict.mode,
      policyReason: verdict.reason,
      state: verdict.mode === "never" ? "refused" : verdict.mode === "alone" ? "approved" : "awaiting_approval",
      reversible: input.reversible,
      approval: null,
      result: null,
      createdAt: t,
      updatedAt: t,
    };
    this.actions.set(action.id, action);
    this.write(input.actor ?? input.proposedBy, "action.proposed", {
      actionId: action.id,
      kind: action.kind,
      policy: action.policy,
    });
    this.note(action.problemId, `Fix proposed: ${action.title}`);
    return action;
  }
  async getAction(id: string): Promise<Action | null> {
    return this.actions.get(id) ?? null;
  }
  async approve(actionId: string, personId: string, proof: ApprovalProof): Promise<Action> {
    const a = this.must(this.actions.get(actionId), actionId);
    if (a.state !== "awaiting_approval") throw new Error(`cannot approve in state ${a.state}`);
    const next: Action = {
      ...a,
      state: "approved",
      approval: { personId, at: this.now(), method: proof.method },
      updatedAt: this.now(),
    };
    this.actions.set(a.id, next);
    this.write(personId, "action.approved", { actionId });
    this.note(a.problemId, `Approved by ${personId}: ${a.title}`);
    return next;
  }
  async reject(actionId: string, personId: string): Promise<Action> {
    const a = this.must(this.actions.get(actionId), actionId);
    const next: Action = { ...a, state: "rejected", updatedAt: this.now() };
    this.actions.set(a.id, next);
    this.write(personId, "action.rejected", { actionId });
    this.note(a.problemId, `${personId} turned down: ${a.title}`);
    return next;
  }

  // ── AccountProblemsApi / AccountAlertsApi / AccountStatusApi (in-memory) ──

  /** Per-problem timeline, written at the source like AccountDO's problem_events. */
  timelines = new Map<string, TimelineItem[]>();
  /** First ok delivery per problem. */
  pagedAt = new Map<string, number>();
  deliveries: Array<DeliveryRecord & { problemId: string }> = [];
  alertSettings: AlertSettings = {
    quietHours: null,
    wakeFor: ["Payments down", "App down", "App keeps crashing", "Server errors"],
    morningSummary: null,
  };
  beats: HeartbeatStatus[] = [];

  note(problemId: string, text: string, hot = false): void {
    const list = this.timelines.get(problemId) ?? [];
    list.push({ at: this.now(), text: text.slice(0, 300), hot });
    this.timelines.set(problemId, list);
  }

  async handleProblem(problemId: string, personId: string): Promise<{ problem: Problem; actions: Action[] }> {
    const p = this.must(this.problems.get(problemId), problemId);
    if (p.state === "resolved") throw new AccountError("invalid_state", "problem is already resolved");
    const rejected: Action[] = [];
    for (const a of await this.listActions(problemId)) {
      if (a.state === "proposed" || a.state === "awaiting_approval") rejected.push(await this.reject(a.id, personId));
    }
    const problem: Problem =
      p.ackedAt === null
        ? { ...p, state: p.state === "open" ? "acked" : p.state, ackedAt: this.now(), ackedBy: personId }
        : p;
    this.problems.set(p.id, problem);
    this.write(personId, "problem.handled", { problemId, rejected: rejected.map((a) => a.id) });
    this.note(problemId, `${personId} will handle it`);
    return { problem, actions: rejected };
  }
  async listActions(problemId: string): Promise<Action[]> {
    return [...this.actions.values()]
      .filter((a) => a.problemId === problemId)
      .sort((a, b) => a.createdAt - b.createdAt);
  }
  async problemTimeline(problemId: string, limit = 100): Promise<TimelineItem[]> {
    return (this.timelines.get(problemId) ?? []).slice(-limit);
  }
  async problemDetail(problemId: string, timelineLimit?: number): Promise<ProblemDetail | null> {
    const problem = this.problems.get(problemId);
    if (!problem) return null;
    return {
      problem,
      actions: await this.listActions(problemId),
      timeline: await this.problemTimeline(problemId, timelineLimit),
      pagedAt: this.pagedAt.get(problemId) ?? null,
    };
  }
  async recordDelivery(problemId: string, d: DeliveryRecord): Promise<void> {
    this.must(this.problems.get(problemId), problemId);
    this.deliveries.push({ ...d, problemId });
    const first = this.pagedAt.get(problemId);
    if (d.ok && (first === undefined || d.at < first)) this.pagedAt.set(problemId, d.at);
    this.note(problemId, `${d.ok ? "Paged" : "Couldn't reach"} ${d.personId} by ${d.channelKind}`, true);
  }
  async getAlertSettings(): Promise<AlertSettings> {
    return this.alertSettings;
  }
  async setAlertSettings(s: AlertSettings, personId: string): Promise<AlertSettings> {
    this.alertSettings = s;
    this.write(personId, "settings.alerts", {});
    return s;
  }
  async heartbeatStatus(): Promise<HeartbeatStatus[]> {
    return this.beats;
  }
  async setActionState(actionId: string, state: Action["state"], result?: Action["result"]): Promise<Action> {
    const a = this.must(this.actions.get(actionId), actionId);
    const next: Action = { ...a, state, result: result ?? a.result, updatedAt: this.now() };
    this.actions.set(a.id, next);
    return next;
  }
  async getRules(): Promise<PolicyRule[]> {
    return this.rules;
  }
  async audit(fromSeq = 0, limit = 100): Promise<AuditEntry[]> {
    return this.auditLog.slice(fromSeq, fromSeq + limit);
  }

  async problemSignal(problemId: string): Promise<ProblemSignal | null> {
    if (!this.problems.has(problemId)) return null;
    return this.signals.get(problemId) ?? { samples: [], deploys: [], baselinePerMinute: null };
  }
  async askHuman(input: AskHumanInput): Promise<HumanQuestion> {
    const t = this.now();
    const q: HumanQuestion = {
      id: this.id("qst"),
      problemId: input.problemId,
      question: input.question,
      askedBy: input.actor,
      askedAt: t,
      expiresAt: t + 600_000,
      answer: null,
      answeredBy: null,
      answeredAt: null,
    };
    this.questions.set(q.id, q);
    this.write(input.actor, "question.asked", { questionId: q.id, problemId: q.problemId });
    return q;
  }
  async getQuestion(id: string): Promise<HumanQuestion | null> {
    return this.questions.get(id) ?? null;
  }
  async answerQuestion(questionId: string, personId: string, answer: HumanAnswer): Promise<HumanQuestion> {
    const q = this.must(this.questions.get(questionId), questionId);
    if (q.answer !== null) throw new QuestionClosed(questionId, "answered");
    if (this.now() >= q.expiresAt) throw new QuestionClosed(questionId, "expired");
    const next: HumanQuestion = { ...q, answer, answeredBy: personId, answeredAt: this.now() };
    this.questions.set(q.id, next);
    this.write(personId, "question.answered", { questionId, answer });
    return next;
  }
  async reportActionResult(actionId: string, actor: string, result: ActionResult): Promise<Action> {
    const a = this.must(this.actions.get(actionId), actionId);
    const why = whyNotReportable(a);
    if (why !== null) throw new ActionNotReportable(actionId, why);
    const next: Action = { ...a, state: result.ok ? "verifying" : "failed", result, updatedAt: this.now() };
    this.actions.set(a.id, next);
    this.write(actor, "action.reported", { actionId, ok: result.ok });
    return next;
  }
  async recordAudit(actor: string, kind: string, data: Record<string, unknown>): Promise<void> {
    this.write(actor, kind, data);
  }

  // Not used by the MCP server. Agents must never reach rule, people or channel writes.
  async ingest(): Promise<IngestResult> {
    throw new NotInFake("ingest");
  }
  async setDiagnosis(_problemId: string, _d: Diagnosis): Promise<Problem> {
    throw new NotInFake("setDiagnosis");
  }
  async ack(): Promise<Problem> {
    throw new NotInFake("ack");
  }
  async reopen(): Promise<Problem> {
    throw new NotInFake("reopen");
  }
  async weekStats(): Promise<WeekStats> {
    throw new NotInFake("weekStats");
  }
  async requestApproval(): Promise<ApprovalChallenge> {
    throw new NotInFake("requestApproval");
  }
  async setRule(_rule: PolicyRule, _personId: string): Promise<PolicyRule[]> {
    throw new NotInFake("setRule");
  }
  async applyPreset(_preset: PolicyPreset, _personId: string): Promise<PolicyRule[]> {
    throw new NotInFake("applyPreset");
  }
  async listPeople(): Promise<Person[]> {
    throw new NotInFake("listPeople");
  }
  async upsertPerson(): Promise<Person> {
    throw new NotInFake("upsertPerson");
  }
  async listChannels(): Promise<Channel[]> {
    throw new NotInFake("listChannels");
  }
  async upsertChannel(): Promise<Channel> {
    throw new NotInFake("upsertChannel");
  }
  async verifyAudit(): Promise<{ ok: boolean; brokenAt: number | null }> {
    return { ok: true, brokenAt: null };
  }
}
