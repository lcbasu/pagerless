import type { WorkflowEvent, WorkflowStep, WorkflowStepConfig } from "cloudflare:workers";
import { getGuide } from "@pagerless/connectors";
import {
  type Action,
  type ActionKind,
  type ActionTarget,
  ALWAYS_NEVER,
  type Connector,
  type ConnectorContext,
  type FixParams,
  NotSupported,
  Timing,
  type Version,
  WorkflowIds,
} from "@pagerless/schema";
import { MissingCredentials } from "./credentials.js";
import { errorText, type FlowDeps, type FlowsEnv, release, verifyWindowS } from "./env.js";
import { guidedFix, plainDuration } from "./plan.js";

/** Action fields Fix needs, as a plain step result. Params are narrowed to what each kind reads. */
export type ActionView = {
  id: string;
  problemId: string;
  kind: ActionKind;
  title: string;
  state: Action["state"];
  policy: Action["policy"];
  reversible: boolean;
  target: ActionTarget | null;
  toVersionId: string | null;
  /** The update the diagnosis blames (`params.fromRelease`, a version id or label), if it said. */
  fromRelease?: string | null;
  factor: number | null;
  /** What the actor said it did, when the change was made elsewhere (action_report). */
  reported: string | null;
  /** When the problem opened (epoch ms), for point-in-time undo. */
  problemOpenedAt: number | null;
};

export type ExecResult = { ok: true; detail: string } | { ok: false; detail: string; notSupported: boolean };

/** The fixes Pagerless runs on a host itself. Anything else is guided (a person does it). */
export type RunnableKind = Extract<ActionKind, "undo_update" | "restart" | "add_capacity">;
export const RUNNABLE_KINDS: readonly RunnableKind[] = ["undo_update", "restart", "add_capacity"];
const isRunnable = (k: ActionKind): k is RunnableKind => (RUNNABLE_KINDS as readonly ActionKind[]).includes(k);

/**
 * What may be put back, per kind. One rule for all: a fix that ran but didn't stop the errors is
 * never reverted. Reverting is only safe when it returns to a state known to be healthy, and a
 * failed verify proves nothing about the state before the fix except that it was already failing:
 * - undo_update: reverting re-deploys the release we just took down because it was bad.
 * - restart: there is nothing to put back.
 * - add_capacity: scaling back while errors continue removes headroom mid-incident. It may be scaled
 *   back only after recovery is confirmed, and then by a person (the result says so).
 */
export type RevertRule = {
  /** Always "keep": the change stays live and a person is woken. */
  onFailedVerify: "keep";
  /** After a confirmed recovery: nothing to put back, or a scale-back is allowed (left to a person). */
  onRecovered: "nothing" | "scale_back_allowed";
  /** Plain message for the failed verify: what we did, what we left, that we woke someone. */
  kept: string;
};
export const REVERT_RULES: Readonly<Record<RunnableKind, RevertRule>> = {
  undo_update: {
    onFailedVerify: "keep",
    onRecovered: "nothing",
    kept: "The undo didn't stop the errors; I left it in place and woke you.",
  },
  restart: {
    onFailedVerify: "keep",
    onRecovered: "nothing",
    kept: "The restart didn't stop the errors; I woke you.",
  },
  add_capacity: {
    onFailedVerify: "keep",
    onRecovered: "scale_back_allowed",
    kept: "The extra capacity didn't stop the errors; I left it in place and woke you.",
  },
};

export type FixOutcome =
  | "missing"
  | "not_runnable"
  | "refused"
  | "done"
  | "failed"
  | "not_supported"
  /** The fix ran but the errors continued: the change stays live and a person is woken. */
  | "failed_verify"
  /** No errors, but no traffic either, up to the max window: not resolved; a person is told, not paged. */
  | "unconfirmed";

export type FixResult = { outcome: FixOutcome; detail: string; rates: number[] };

const READ: WorkflowStepConfig = {
  retries: { limit: 4, delay: "2 seconds", backoff: "exponential" },
  timeout: "30 seconds",
};
const WRITE: WorkflowStepConfig = {
  retries: { limit: 5, delay: "2 seconds", backoff: "exponential" },
  timeout: "30 seconds",
};

/** Retries per kind: undo to a fixed version and restart are idempotent; scaling by a factor is not. */
function actConfig(kind: ActionKind): WorkflowStepConfig {
  const limit = kind === "add_capacity" ? 0 : 2;
  return { retries: { limit, delay: "5 seconds", backoff: "exponential" }, timeout: "2 minutes" };
}

const DEFAULT_FACTOR = 2;
const MAX_FACTOR = 10;

export function actionView(a: Action, problemOpenedAt: number | null = null): ActionView {
  const to = a.params.toVersionId;
  const from = a.params.fromRelease;
  const f = a.params.factor;
  return {
    id: a.id,
    problemId: a.problemId,
    kind: a.kind,
    title: a.title,
    state: a.state,
    policy: a.policy,
    reversible: a.reversible,
    target: a.target,
    toVersionId: typeof to === "string" && to !== "" ? to : null,
    fromRelease: typeof from === "string" && from.trim() !== "" ? from.trim().slice(0, 200) : null,
    factor: typeof f === "number" && Number.isFinite(f) ? f : null,
    reported: a.result?.detail ?? null,
    problemOpenedAt,
  };
}

/** Approved by a human, or allowed alone by policy and not yet started. Never-list is checked first. */
export function gate(a: ActionView): "run" | "refuse" | "skip" {
  if (ALWAYS_NEVER.includes(a.kind) || a.policy === "never") return "refuse";
  if (a.state === "approved") return "run";
  if (a.state === "proposed" && a.policy === "alone") return "run";
  return "skip";
}

/** True when `release` (a version id or label the diagnosis named) is this version. */
export function isRelease(v: Version, release: string): boolean {
  const r = release.trim().toLowerCase();
  const label = v.label.trim().toLowerCase();
  return v.id.toLowerCase() === r || label === r || (label.startsWith(r) && !/[a-z0-9]/.test(label.charAt(r.length)));
}

/**
 * The version to go back to: the explicit one, else the newest version older than the live one.
 * `gone`: the update the diagnosis blames (`fromRelease`) is no longer live and the live one is
 * older, so it was already undone: nothing to do but check the errors (B2).
 */
export function pickUndoTarget(
  versions: Version[],
  toVersionId: string | null,
  fromRelease: string | null = null,
): { from: Version; to: Version } | { gone: Version } | { error: string } {
  const live = versions.find((v) => v.live);
  if (!live) return { error: "We couldn't tell which update is live right now." };
  const blamed = fromRelease ? versions.find((v) => isRelease(v, fromRelease)) : undefined;
  if (blamed && !blamed.live && live.createdAt < blamed.createdAt) return { gone: blamed };
  if (toVersionId) {
    const to = versions.find((v) => v.id === toVersionId);
    if (!to) return { error: "The update to go back to no longer exists on your host." };
    if (to.id === live.id) return { error: "That update is already live." };
    return { from: live, to };
  }
  const older = versions
    .filter((v) => v.id !== live.id && v.createdAt < live.createdAt)
    .sort((a, b) => b.createdAt - a.createdAt);
  const to = older[0];
  return to ? { from: live, to } : { error: "There is no earlier update to go back to." };
}

/** Traffic since the errors last stopped, summed over verify slices. */
export type VerifyEvidence = { requests: number; heartbeats: number; requestMetrics: boolean };

/**
 * Enough traffic to believe "no errors" means "fixed" (#11): successful requests when the app sends
 * request metrics, else heartbeats (the only traffic signal it has).
 */
export function enoughTraffic(e: VerifyEvidence): boolean {
  if (e.requests >= Timing.verifyMinRequests) return true;
  return !e.requestMetrics && e.heartbeats >= Timing.verifyMinHeartbeats;
}

export const NO_TRAFFIC = "Couldn't confirm: no traffic since the fix.";

export function capacityFactor(a: ActionView): number {
  const f = a.factor ?? DEFAULT_FACTOR;
  return Math.min(Math.max(f, 1), MAX_FACTOR);
}

async function withConnector<T>(
  deps: FlowDeps,
  env: FlowsEnv,
  target: ActionTarget,
  fn: (c: Connector, ctx: ConnectorContext) => Promise<T>,
): Promise<T> {
  const connector = deps.getConnector(target.hostId);
  if (!connector) throw new NotSupported(target.hostId, "any fix");
  const accessToken = await deps.credentials(env).accessToken(target.connectionId);
  return fn(connector, { accessToken, fetch: deps.fetch, now: deps.now });
}

/** The host's own guided steps (connectors' guides) when it has them, else a generic one. Max 2000 chars. */
export function guidedFixFor(kind: ActionKind, hostId: string | null): string {
  const fix = kind === "undo_update" ? "undo" : kind === "restart" ? "restart" : null;
  const guide = hostId && fix ? getGuide(hostId) : undefined;
  if (!guide || !fix) return guidedFix(kind, hostId);
  const steps = guide.steps[fix].map((s, i) => `${i + 1}. ${s}`);
  return [guide.why, ...steps].join("\n").slice(0, 2000);
}

/** Turns a connector error into a step result; transient errors rethrow so the step retries. */
function classify(e: unknown, kind: ActionKind, hostId: string): ExecResult {
  if (e instanceof NotSupported || (e instanceof Error && e.name === "NotSupported")) {
    return { ok: false, notSupported: true, detail: guidedFixFor(kind, hostId) };
  }
  // A bad app reference won't get better on retry: fail now so a person hears sooner.
  if (e instanceof Error && e.name === "BadResource") {
    return {
      ok: false,
      notSupported: false,
      detail: `Your host didn't accept the app reference: ${e.message}`.slice(0, 2000),
    };
  }
  if (e instanceof MissingCredentials || (e instanceof Error && e.name === "MissingCredentials")) {
    return {
      ok: false,
      notSupported: false,
      detail: "We lost access to your host. Reconnect it in Pagerless, then try the fix again.",
    };
  }
  throw e;
}

export async function runFix(
  env: FlowsEnv,
  deps: FlowDeps,
  event: Readonly<WorkflowEvent<FixParams>>,
  step: WorkflowStep,
): Promise<FixResult> {
  const { accountId, problemId, actionId } = event.payload;
  const verifyOnly = event.payload.mode === "verify";
  const account = () => deps.account(env, accountId);
  const rates: number[] = [];

  const action = await step.do<ActionView | null>("load", READ, async () => {
    const [a, p] = await Promise.all([account().getAction(actionId), account().getProblem(problemId)]);
    return a ? actionView(a, p?.openedAt ?? null) : null;
  });
  if (!action || action.problemId !== problemId) {
    return { outcome: "missing", detail: "The fix was not found for this problem.", rates };
  }

  const setState = (state: Action["state"], result?: { ok: boolean; detail: string }) =>
    step.do(`state:${state}`, WRITE, async () => {
      await account().setActionState(actionId, state, result ?? null);
      return state;
    });

  /**
   * Back to "open" and a fresh Escalate run: a fix that didn't work must reach a human. `tell`: the
   * fix couldn't be confirmed, so the person is told (tell level), not paged.
   */
  const escalate = async (reason: string, tell?: { level: "tell"; note: string }) => {
    await step.do("escalate:reopen", WRITE, async () => {
      await account().reopen(problemId, "helper", reason);
      return true;
    });
    await step.do("escalate:start", WRITE, async () => {
      if (!env.ESCALATE) throw new Error("ESCALATE binding missing: cannot restart escalation");
      const id = WorkflowIds.escalateAfterFix(problemId, actionId);
      try {
        release(await env.ESCALATE.create({ id, params: { accountId, problemId, ...(tell ?? {}) } }));
      } catch (e) {
        // Already started by an earlier attempt of this step: that's the idempotent case.
        release(
          await env.ESCALATE.get(id).catch(() => {
            throw e;
          }),
        );
      }
      return id;
    });
  };

  // Verify-only runs skip the gate: the change already happened; only its effect is left to check.
  const verdict = verifyOnly ? (action.state === "verifying" ? "verify" : "skip") : gate(action);
  if (verdict === "refuse") {
    const detail = "This kind of change is never done automatically. A person has to do it.";
    await setState("refused", { ok: false, detail });
    return { outcome: "refused", detail, rates };
  }
  if (verdict === "skip") {
    return { outcome: "not_runnable", detail: `The fix is ${action.state.replace("_", " ")}, so nothing ran.`, rates };
  }

  if (verdict === "run") await setState("running");

  const target = action.target;
  let exec: ExecResult;
  if (verdict === "verify") {
    // Done elsewhere (the customer's agent reported it): nothing to run, and nothing we can revert.
    exec = { ok: true, detail: action.reported ?? `${action.title}: done by your agent.` };
  } else if (!target || !isRunnable(action.kind)) {
    exec = { ok: false, notSupported: true, detail: guidedFixFor(action.kind, target?.hostId ?? null) };
  } else {
    try {
      exec = await step.do<ExecResult>("act", actConfig(action.kind), async () => {
        try {
          return await withConnector(deps, env, target, (c, ctx) => execute(c, ctx, target.resource, action));
        } catch (e) {
          return classify(e, action.kind, target.hostId);
        }
      });
    } catch (e) {
      exec = {
        ok: false,
        notSupported: false,
        detail: `${action.title} didn't go through: your host kept failing (${errorText(e).slice(0, 300)}).`,
      };
    }
  }

  if (!exec.ok) {
    await setState("failed", { ok: false, detail: exec.detail });
    await escalate(exec.detail);
    return { outcome: exec.notSupported ? "not_supported" : "failed", detail: exec.detail, rates };
  }

  if (verdict === "run") await setState("verifying");

  // Verify: watch errors and traffic across the window. Recovered when the last slice is clean AND
  // there was traffic to prove it (#11). With no errors but no traffic, keep watching up to
  // verifyMaxWindows windows, then say so plainly instead of calling it fixed.
  const windowS = verifyWindowS(env);
  const polls = Math.max(1, Timing.verifyPolls);
  const maxPolls = polls * Math.max(1, Timing.verifyMaxWindows);
  const sliceS = Math.max(1, Math.round(windowS / polls));
  let evidence: VerifyEvidence = { requests: 0, heartbeats: 0, requestMetrics: false };
  let lastCount = 0;
  for (let k = 1; k <= maxPolls; k++) {
    await step.sleep(`verify:wait:${k}`, sliceS * 1000);
    const t = await step.do(`verify:traffic:${k}`, READ, async () => {
      const r = await account().getProblemTraffic(problemId, sliceS);
      return { errors: r.errors, requests: r.requests, heartbeats: r.heartbeats, requestMetrics: r.requestMetrics };
    });
    rates.push(t.errors);
    lastCount = t.errors;
    // Traffic only counts once the errors have stopped.
    evidence =
      t.errors > 0
        ? { requests: 0, heartbeats: 0, requestMetrics: t.requestMetrics }
        : {
            requests: evidence.requests + t.requests,
            heartbeats: evidence.heartbeats + t.heartbeats,
            requestMetrics: evidence.requestMetrics || t.requestMetrics,
          };
    if (k < polls) continue;
    if (lastCount > 0 || enoughTraffic(evidence)) break;
  }

  const rule = verdict === "run" && isRunnable(action.kind) ? REVERT_RULES[action.kind] : null;
  if (lastCount === 0 && !enoughTraffic(evidence)) {
    // Not resolved, and not a failure we can prove: tell a person (tell level, quiet hours apply).
    const watched = plainDuration(sliceS * rates.length);
    const detail = `${exec.detail} ${NO_TRAFFIC} No errors, but nothing reached your app in ${watched}, so we can't tell yet whether it worked.`;
    await setState("done", { ok: false, detail });
    await escalate(detail, {
      level: "tell",
      note: `${action.title}: done. No traffic yet to confirm. Check your app.`,
    });
    return { outcome: "unconfirmed", detail, rates };
  }
  if (lastCount === 0) {
    const scaleBack =
      rule?.onRecovered === "scale_back_allowed"
        ? " The extra capacity is still on; scale it back when you're ready."
        : "";
    // The whole time watched (every slice), not one slice (#14).
    const watched = plainDuration(sliceS * rates.length);
    const detail = `${exec.detail} No new errors for ${watched} after the fix.${scaleBack}`;
    await setState("done", { ok: true, detail });
    await step.do("resolve", WRITE, async () => {
      await account().resolve(problemId, verifyOnly ? "agent" : "helper", `${action.title}: worked. ${detail}`);
      return true;
    });
    return { outcome: "done", detail, rates };
  }

  // Never revert on a failed verify (REVERT_RULES): keep the change, mark it, wake a person.
  const seen = `(${lastCount} in the last ${plainDuration(sliceS)})`;
  const detail = rule
    ? `${rule.kept} ${seen}`
    : `${action.title} didn't stop the errors ${seen}. Someone needs to look.`;
  await setState("failed", { ok: false, detail });
  await escalate(detail);
  return { outcome: rule ? "failed_verify" : "failed", detail, rates };
}

/**
 * Databases (Neon) have no "previous deploy": undo goes back to a point in time. With no snapshot
 * chosen, we go to just before the problem started. Nothing to revert to afterwards (the host keeps
 * the old data as a backup branch, which a person can restore).
 */
export const POINT_IN_TIME_HOSTS: ReadonlySet<string> = new Set(["neon"]);
export const POINT_IN_TIME_MARGIN_MS = 60_000;

export function pointInTimeTarget(a: ActionView): { versionId: string; plain: string } | { error: string } {
  if (a.toVersionId) return { versionId: a.toVersionId, plain: "the point you chose" };
  if (a.problemOpenedAt === null)
    return { error: "We couldn't tell when the problem started, so we didn't touch the data." };
  const at = new Date(a.problemOpenedAt - POINT_IN_TIME_MARGIN_MS);
  const hhmm = at.toISOString().slice(11, 16);
  return { versionId: `at:${at.toISOString()}`, plain: `${hhmm} UTC, 1 min before the problem started` };
}

async function undoPointInTime(
  c: Connector,
  ctx: ConnectorContext,
  resource: string,
  a: ActionView,
): Promise<ExecResult> {
  const t = pointInTimeTarget(a);
  if ("error" in t) return { ok: false, notSupported: false, detail: t.error };
  const r = await c.undo(ctx, resource, t.versionId);
  if (!r.ok) return { ok: false, notSupported: false, detail: `Your host refused the undo: ${r.detail}` };
  return { ok: true, detail: `Put the database back to ${t.plain}. ${r.detail}`.trim() };
}

/** "Undo the 10:29 update" → "The 10:29 update"; "That update" when the title doesn't say. */
export function updateName(title: string): string {
  const m = /\bthe ([^.]{1,40}?) update\b/i.exec(title);
  return m ? `The ${m[1]} update` : "That update";
}

async function execute(c: Connector, ctx: ConnectorContext, resource: string, a: ActionView): Promise<ExecResult> {
  switch (a.kind) {
    case "undo_update": {
      if (POINT_IN_TIME_HOSTS.has(c.hostId)) return undoPointInTime(c, ctx, resource, a);
      const picked = pickUndoTarget(await c.listVersions(ctx, resource), a.toVersionId, a.fromRelease ?? null);
      if ("error" in picked) return { ok: false, notSupported: false, detail: picked.error };
      // Already undone (by a person, or an earlier fix): say so and go on to check the errors.
      if ("gone" in picked) return { ok: true, detail: `${updateName(a.title)} isn't live any more.` };
      const r = await c.undo(ctx, resource, picked.to.id);
      if (!r.ok) return { ok: false, notSupported: false, detail: `Your host refused the undo: ${r.detail}` };
      return { ok: true, detail: `Went back to "${picked.to.label}".` };
    }
    case "restart": {
      const r = await c.restart(ctx, resource);
      if (!r.ok) return { ok: false, notSupported: false, detail: `Your host refused the restart: ${r.detail}` };
      return { ok: true, detail: "Restarted the app." };
    }
    case "add_capacity": {
      const factor = capacityFactor(a);
      const r = await c.scale(ctx, resource, factor);
      if (!r.ok) return { ok: false, notSupported: false, detail: `Your host refused to add capacity: ${r.detail}` };
      return { ok: true, detail: `Added capacity (${factor}×).` };
    }
    default:
      return { ok: false, notSupported: true, detail: guidedFixFor(a.kind, c.hostId) };
  }
}
