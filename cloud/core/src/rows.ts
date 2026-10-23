import type { Action, Decision, Diagnosis, HostConnection, HumanQuestion, Problem } from "@pagerless/schema";

/** Row shapes as stored in SQLite, and their mapping to wire types. */

export type ProblemRow = {
  id: string;
  project_id: string;
  key: string;
  title: string;
  state: Problem["state"];
  decision: string;
  diagnosis: string | null;
  event_count: number;
  opened_at: number;
  last_seen_at: number;
  acked_at: number | null;
  acked_by: string | null;
  resolved_at: number | null;
  summary: string | null;
  first_human_at: number | null;
  /** First successful delivery to a person (recordDelivery). */
  paged_at: number | null;
  /** The service of the first event (migration 8); null on older problems. */
  service: string | null;
  /** The signal kind that opened it (migration 8), e.g. "task_stopped". */
  opened_kind: string | null;
};

export function toProblem(r: ProblemRow): Problem {
  return {
    id: r.id,
    projectId: r.project_id,
    key: r.key,
    title: r.title,
    state: r.state,
    decision: JSON.parse(r.decision) as Decision,
    diagnosis: r.diagnosis ? (JSON.parse(r.diagnosis) as Diagnosis) : null,
    eventCount: r.event_count,
    openedAt: r.opened_at,
    lastSeenAt: r.last_seen_at,
    ackedAt: r.acked_at,
    ackedBy: r.acked_by,
    resolvedAt: r.resolved_at,
    summary: r.summary,
    firstHumanAt: r.first_human_at,
    service: r.service ?? null,
  };
}

export type ActionRow = {
  id: string;
  problem_id: string;
  kind: Action["kind"];
  title: string;
  params: string;
  target: string | null;
  proposed_by: Action["proposedBy"];
  policy: Action["policy"];
  policy_reason: string | null;
  state: Action["state"];
  reversible: number;
  approval: string | null;
  result: string | null;
  created_at: number;
  updated_at: number;
};

export function toAction(r: ActionRow): Action {
  return {
    id: r.id,
    problemId: r.problem_id,
    kind: r.kind,
    title: r.title,
    params: JSON.parse(r.params) as Record<string, unknown>,
    target: r.target ? (JSON.parse(r.target) as Action["target"]) : null,
    proposedBy: r.proposed_by,
    policy: r.policy,
    ...(r.policy_reason ? { policyReason: r.policy_reason } : {}),
    state: r.state,
    reversible: r.reversible === 1,
    approval: r.approval ? (JSON.parse(r.approval) as Action["approval"]) : null,
    result: r.result ? (JSON.parse(r.result) as Action["result"]) : null,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

export type QuestionRow = {
  id: string;
  problem_id: string;
  question: string;
  asked_by: string;
  asked_at: number;
  expires_at: number;
  answer: "yes" | "no" | null;
  answered_by: string | null;
  answered_at: number | null;
};

export function toQuestion(r: QuestionRow): HumanQuestion {
  return {
    id: r.id,
    problemId: r.problem_id,
    question: r.question,
    askedBy: r.asked_by,
    askedAt: r.asked_at,
    expiresAt: r.expires_at,
    answer: r.answer,
    answeredBy: r.answered_by,
    answeredAt: r.answered_at,
  };
}

export type OutboxKind = "escalate" | "fix" | "decide" | "diagnose" | "question" | "digest" | "channel_check";

export type OutboxRow = {
  id: number;
  kind: OutboxKind;
  ref: string;
  workflow_id: string | null;
  payload: string;
  created_at: number;
  attempts: number;
  next_attempt_at: number;
  dispatched_at: number | null;
  last_error: string | null;
};

export type CounterRow = {
  project_id: string;
  signal: string;
  bucket_start: number;
  count: number;
  prev_count: number;
  ewma: number | null;
};

export type PatternRow = {
  project_id: string;
  fingerprint: string;
  title: string;
  total_count: number;
  first_seen: number;
  last_seen: number;
  bucket_start: number;
  bucket_count: number;
  prev_count: number;
  ewma: number | null;
};

export type ConnectionRow = {
  id: string;
  project_id: string;
  host_id: string;
  resource: string;
  secret_ref: string;
  created_at: number;
};

export function toConnection(r: ConnectionRow): HostConnection {
  return {
    id: r.id,
    projectId: r.project_id,
    hostId: r.host_id,
    resource: r.resource,
    secretRef: r.secret_ref,
    createdAt: r.created_at,
  };
}
