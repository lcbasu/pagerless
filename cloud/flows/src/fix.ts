import type { WorkflowEvent, WorkflowStep, WorkflowStepConfig } from "cloudflare:workers";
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
  factor: number | null;
  /** What the actor said it did, when the change was made elsewhere (action_report). */
  reported: string | null;
};

/** How to put things back if the fix doesn't help. */
export type RevertPlan = { op: "undo"; toVersionId: string; label: string } | { op: "scale"; factor: number };

export type ExecResult =
  | { ok: true; detail: string; revert: RevertPlan | null }
  | { ok: false; detail: string; notSupported: boolean };

export type FixOutcome =
  | "missing"
  | "not_runnable"
  | "refused"
  | "done"
  | "failed"
  | "not_supported"
  | "reverted"
  | "revert_failed";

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

export function actionView(a: Action): ActionView {
  const to = a.params.toVersionId;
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
    factor: typeof f === "number" && Number.isFinite(f) ? f : null,
    reported: a.result?.detail ?? null,
  };
}

/** Approved by a human, or allowed alone by policy and not yet started. Never-list is checked first. */
export function gate(a: ActionView): "run" | "refuse" | "skip" {
  if (ALWAYS_NEVER.includes(a.kind) || a.policy === "never") return "refuse";
  if (a.state === "approved") return "run";
  if (a.state === "proposed" && a.policy === "alone") return "run";
  return "skip";
}

/** The version to go back to: the explicit one, else the newest version older than the live one. */
export function pickUndoTarget(
  versions: Version[],
  toVersionId: string | null,
): { from: Version; to: Version } | { error: string } {
  const live = versions.find((v) => v.live);
  if (!live) return { error: "We couldn't tell which update is live right now." };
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

/** Turns a connector error into a step result; transient errors rethrow so the step retries. */
function classify(e: unknown, kind: ActionKind, hostId: string): ExecResult {
  if (e instanceof NotSupported || (e instanceof Error && e.name === "NotSupported")) {
    return { ok: false, notSupported: true, detail: guidedFix(kind, hostId) };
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
    const a = await account().getAction(actionId);
    return a ? actionView(a) : null;
  });
  if (!action || action.problemId !== problemId) {
    return { outcome: "missing", detail: "The fix was not found for this problem.", rates };
  }

  const setState = (state: Action["state"], result?: { ok: boolean; detail: string }) =>
    step.do(`state:${state}`, WRITE, async () => {
      await account().setActionState(actionId, state, result ?? null);
      return state;
    });

  /** Back to "open" and a fresh Escalate run: a fix that didn't work must reach a human. */
  const escalate = async (reason: string) => {
    await step.do("escalate:reopen", WRITE, async () => {
      await account().reopen(problemId, "helper", reason);
      return true;
    });
    await step.do("escalate:start", WRITE, async () => {
      if (!env.ESCALATE) throw new Error("ESCALATE binding missing: cannot restart escalation");
      const id = WorkflowIds.escalateAfterFix(problemId, actionId);
      try {
        release(await env.ESCALATE.create({ id, params: { accountId, problemId } }));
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
    exec = { ok: true, detail: action.reported ?? `${action.title}: done by your agent.`, revert: null };
  } else if (!target || !["undo_update", "restart", "add_capacity"].includes(action.kind)) {
    exec = { ok: false, notSupported: true, detail: guidedFix(action.kind, target?.hostId ?? null) };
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

  // Verify: watch the error rate across the window; recovered when the last slice is clean.
  const windowS = verifyWindowS(env);
  const polls = Math.max(1, Timing.verifyPolls);
  const sliceS = Math.max(1, Math.round(windowS / polls));
  for (let k = 1; k <= polls; k++) {
    await step.sleep(`verify:wait:${k}`, sliceS * 1000);
    const count = await step.do(`verify:rate:${k}`, READ, async () => {
      const r = await account().getProblemRate(problemId, sliceS);
      return r.count;
    });
    rates.push(count);
  }
  const lastCount = rates[rates.length - 1] ?? 0;

  if (lastCount === 0) {
    const detail = `${exec.detail} No new errors for ${plainDuration(sliceS)} after the fix.`;
    await setState("done", { ok: true, detail });
    await step.do("resolve", WRITE, async () => {
      await account().resolve(problemId, verifyOnly ? "agent" : "helper", `${action.title}: worked. ${detail}`);
      return true;
    });
    return { outcome: "done", detail, rates };
  }

  const stillFailing = `${action.title} didn't stop the errors (${lastCount} in the last ${plainDuration(sliceS)}).`;
  const revert = exec.revert;
  if (action.reversible && revert && target) {
    let reverted: ExecResult;
    try {
      const cfg = actConfig(revert.op === "scale" ? "add_capacity" : "undo_update");
      reverted = await step.do<ExecResult>("revert", cfg, async () => {
        try {
          return await withConnector(deps, env, target, (c, ctx) => applyRevert(c, ctx, target.resource, revert));
        } catch (e) {
          return classify(e, action.kind, target.hostId);
        }
      });
    } catch (e) {
      reverted = { ok: false, notSupported: false, detail: errorText(e).slice(0, 300) };
    }
    if (reverted.ok) {
      const detail = `${stillFailing} We put things back as they were. Someone needs to look.`;
      await setState("reverted", { ok: false, detail });
      await escalate(detail);
      return { outcome: "reverted", detail, rates };
    }
    const detail = `${stillFailing} We tried to put things back and couldn't. Someone needs to look now.`;
    await setState("failed", { ok: false, detail });
    await escalate(detail);
    return { outcome: "revert_failed", detail, rates };
  }

  const detail = `${stillFailing} Someone needs to look.`;
  await setState("failed", { ok: false, detail });
  await escalate(detail);
  return { outcome: "failed", detail, rates };
}

async function execute(c: Connector, ctx: ConnectorContext, resource: string, a: ActionView): Promise<ExecResult> {
  switch (a.kind) {
    case "undo_update": {
      const picked = pickUndoTarget(await c.listVersions(ctx, resource), a.toVersionId);
      if ("error" in picked) return { ok: false, notSupported: false, detail: picked.error };
      const r = await c.undo(ctx, resource, picked.to.id);
      if (!r.ok) return { ok: false, notSupported: false, detail: `Your host refused the undo: ${r.detail}` };
      return {
        ok: true,
        detail: `Went back to "${picked.to.label}".`,
        revert: { op: "undo", toVersionId: picked.from.id, label: picked.from.label },
      };
    }
    case "restart": {
      const r = await c.restart(ctx, resource);
      if (!r.ok) return { ok: false, notSupported: false, detail: `Your host refused the restart: ${r.detail}` };
      return { ok: true, detail: "Restarted the app.", revert: null };
    }
    case "add_capacity": {
      const factor = capacityFactor(a);
      const r = await c.scale(ctx, resource, factor);
      if (!r.ok) return { ok: false, notSupported: false, detail: `Your host refused to add capacity: ${r.detail}` };
      return { ok: true, detail: `Added capacity (${factor}×).`, revert: { op: "scale", factor: 1 / factor } };
    }
    default:
      return { ok: false, notSupported: true, detail: guidedFix(a.kind, c.hostId) };
  }
}

async function applyRevert(
  c: Connector,
  ctx: ConnectorContext,
  resource: string,
  plan: RevertPlan,
): Promise<ExecResult> {
  const r =
    plan.op === "undo" ? await c.undo(ctx, resource, plan.toVersionId) : await c.scale(ctx, resource, plan.factor);
  return r.ok ? { ok: true, detail: "Put back.", revert: null } : { ok: false, notSupported: false, detail: r.detail };
}
