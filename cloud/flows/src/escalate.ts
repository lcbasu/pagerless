import type { WorkflowEvent, WorkflowStep, WorkflowStepConfig } from "cloudflare:workers";
import type { Channel, DeliveryRequest, EscalateParams, Level, Person, Problem, QuietHours } from "@pagerless/schema";
import { appUrl, errorText, escalateStepS, type FlowDeps, type FlowsEnv } from "./env.js";
import {
  channelsFor,
  escalationOrder,
  isHandled,
  type Message,
  messages,
  type PendingFix,
  type ProblemView,
  quietConfig,
  quietUntil,
} from "./plan.js";

export type SendRecord = { personId: string; channelId: string; kind: Channel["kind"]; ok: boolean; error?: string };

export type EscalateOutcome =
  /** A human acked, the helper is fixing, or it was resolved. */
  | "handled"
  /** Every person was reached and nobody answered. */
  | "exhausted"
  /** Every channel for every person failed. */
  | "unreachable"
  /** "tell" delivered to someone. */
  | "told"
  /** Level "log": nothing to send. */
  | "logged"
  /** Nobody to escalate to. */
  | "no_people"
  /** Another run already holds this problem's escalation; this one sent nothing (B1: no double pages). */
  | "duplicate"
  /** A newer "wake" run took the problem over (a tell upgraded to wake); this one stopped. */
  | "superseded";

export type EscalateResult = { outcome: EscalateOutcome; sends: SendRecord[] };

type Loaded = { problem: ProblemView | null; people: Person[]; channels: Channel[] };

/** Lease slack on top of the next planned wait: sends and retries between checks. */
const LEASE_SLACK_MS = 5 * 60_000;

/** Reads are idempotent: retry fast. */
const READ: WorkflowStepConfig = {
  retries: { limit: 4, delay: "2 seconds", backoff: "exponential" },
  timeout: "30 seconds",
};
/** Bookkeeping next to paging (delivery reports, settings): a short retry, then move on without it. */
const SIDE: WorkflowStepConfig = {
  retries: { limit: 2, delay: "1 second", backoff: "constant" },
  timeout: "20 seconds",
};
/**
 * Deliver never retries, so Escalate does: a failed send (refused or unreachable) is tried once more
 * after a short pause, then counted as failed so escalation moves on.
 */
export const SEND: WorkflowStepConfig = {
  retries: { limit: 1, delay: "3 seconds", backoff: "constant" },
  timeout: "45 seconds",
};

/** Thrown inside a send step so the step's retry policy covers refused deliveries too. */
export class DeliveryFailed extends Error {
  constructor(reason: string) {
    super(reason);
    this.name = "DeliveryFailed";
  }
}

/** The plain reason from a failed send step (errors may cross the engine as plain Errors). */
export function failureReason(e: unknown): string {
  // The Workflows engine re-throws step errors with "Name: message" folded into the message.
  const text = e instanceof Error ? e.message || e.name : String(e);
  return text.replace(/^DeliveryFailed:\s*/, "");
}

export function viewOf(p: Problem, app: string | null = null): ProblemView {
  return {
    id: p.id,
    state: p.state,
    level: p.decision.level,
    title: p.title,
    // The helper's "couldn't diagnose" placeholder (model "none") is never alert copy (#19).
    what: p.diagnosis && p.diagnosis.model !== "none" ? p.diagnosis.what : null,
    floor: p.decision.floor,
    app,
  };
}

export async function runEscalate(
  env: FlowsEnv,
  deps: FlowDeps,
  event: Readonly<WorkflowEvent<EscalateParams>>,
  step: WorkflowStep,
): Promise<EscalateResult> {
  const { accountId, problemId } = event.payload;
  const account = () => deps.account(env, accountId);
  const stepS = escalateStepS(env);
  const sends: SendRecord[] = [];

  const loaded = await step.do<Loaded>("load", READ, async () => {
    const a = account();
    const [p, people, channels] = await Promise.all([a.getProblem(problemId), a.listPeople(), a.listChannels()]);
    // The app's name only makes the alert clearer: if it can't be read, page without it.
    const app = p ? await a.projectName(p.projectId).catch(() => null) : null;
    return { problem: p ? viewOf(p, app) : null, people, channels };
  });
  if (isHandled(loaded.problem)) return { outcome: "handled", sends };
  // Safe: isHandled(null) is true, so problem is non-null here.
  const loadedProblem = loaded.problem as ProblemView;
  // Fix asks for "tell" when it couldn't confirm a fix (#11): a person should know, not be woken.
  const forcedTell = event.payload.level === "tell";
  const problem: ProblemView = forcedTell ? { ...loadedProblem, level: "tell" } : loadedProblem;
  if (problem.level === "log") return { outcome: "logged", sends };
  const note = typeof event.payload.note === "string" ? event.payload.note.trim().slice(0, 1000) : "";

  const people = escalationOrder(loaded.people);
  if (people.length === 0) return { outcome: "no_people", sends };

  const check = (name: string) =>
    step.do<ProblemView | null>(`check:${name}`, READ, async () => {
      const p = await account().getProblem(problemId);
      return p ? viewOf(p, loadedProblem.app ?? null) : null;
    });

  // One escalation at a time per problem: claim it before paging, renew at every check, release at
  // the end. The lease covers the next planned wait, so a run that died frees the problem.
  const claimLevel = problem.level === "tell" ? "tell" : "wake";
  const hold = (name: string, waitMs: number) =>
    step.do<boolean>(`hold:${name}`, READ, async () => {
      const c = await account().claimEscalation(problemId, event.instanceId, claimLevel, waitMs + LEASE_SLACK_MS);
      return c.go;
    });
  const release = async () => {
    try {
      await step.do("release", SIDE, async () => {
        await account().releaseEscalation(problemId, event.instanceId);
        return true;
      });
    } catch (e) {
      // The lease runs out on its own; a stuck claim delays nothing beyond it.
      console.error(JSON.stringify({ msg: "could not release the escalation", problemId, error: errorText(e) }));
    }
  };
  /** null: keep going. Otherwise why this run stops. */
  const stop = async (name: string, waitMs: number): Promise<EscalateOutcome | null> => {
    if (isHandled(await check(name))) return "handled";
    return (await hold(name, waitMs)) ? null : "superseded";
  };

  /**
   * The fix waiting for a yes, else one the helper is already doing alone, if any. Looked up per send
   * (its own step), because the helper usually proposes the fix seconds after the problem opens,
   * between escalation steps.
   */
  const pendingAction = async (name: string): Promise<(PendingFix & { id: string }) | null> => {
    // Older runs cached just the id (a string), or { id, title }, for this step; read every shape.
    const r = await step.do<(PendingFix & { id: string }) | string | null>(`pending:${name}`, READ, async () => {
      const actions = await account().listActions(problemId);
      const a = actions.find((x) => x.state === "awaiting_approval");
      if (a) return { id: a.id, title: a.title, kind: a.kind, mode: "ask" as const };
      // Regression (Chrome walkthrough, 22 Oct): an undo already running alone still paged 'Tap "I'm on it"'.
      const h = actions.find((x) => x.policy === "alone" && HELPER_AT_WORK.has(x.state));
      return h ? { id: h.id, title: h.title, kind: h.kind, mode: "helper" as const } : null;
    });
    return typeof r === "string" ? { id: r, title: "" } : r;
  };

  const sendOne = async (name: string, person: Person, channel: Channel, msg: Compose, level: Level) => {
    // Regression (walkthrough, 22 Oct): pushes never offered Approve, so a fix could only be approved by
    // opening the dashboard. A pending fix now rides on every non-call alert as Approve / Take over,
    // and a call says a yes is waiting (it can't carry the buttons, so no action id).
    const pending = await pendingAction(`${name}:${channel.id}`);
    const helperFixing = pending?.mode === "helper";
    const actionId = channel.kind === "call" || helperFixing ? null : (pending?.id ?? null);
    // The body must match the buttons (#21): with a pending fix, it asks about the fix.
    const copy = msg(pending);
    const req: DeliveryRequest = {
      accountId,
      problemId,
      level,
      person,
      channel,
      title: copy.title,
      body: copy.body,
      buttons:
        channel.kind === "call" ? [] : actionId ? ["approve", "take_over"] : helperFixing ? ["open"] : ["ack", "open"],
      ...(actionId ? { actionId } : {}),
      deepLink: `${appUrl(env)}/problems/${encodeURIComponent(problemId)}`,
    };
    let rec: SendRecord;
    let at: number | null = null;
    try {
      at = await step.do(`send:${name}:${channel.id}`, SEND, async () => {
        const res = await deps.deliver(env).send(req);
        if (!res.ok) throw new DeliveryFailed(res.error ?? "delivery failed");
        return res.at;
      });
      rec = { personId: person.id, channelId: channel.id, kind: channel.kind, ok: true };
    } catch (e) {
      rec = { personId: person.id, channelId: channel.id, kind: channel.kind, ok: false, error: failureReason(e) };
    }
    sends.push(rec);
    await record(`${name}:${channel.id}`, rec, at);
    return rec.ok;
  };

  /**
   * Tells AccountDO about the send (timeline, pagedAt). Its own step, idempotent by key; a failure
   * here is logged and never stops paging.
   */
  const record = async (key: string, rec: SendRecord, sentAt: number | null) => {
    try {
      await step.do(`record:${key}`, SIDE, async () => {
        await account().recordDelivery(problemId, {
          personId: rec.personId,
          channelKind: rec.kind,
          ok: rec.ok,
          at: sentAt ?? deps.now(),
          key: `${event.instanceId}:${key}`,
        });
        return true;
      });
    } catch (e) {
      console.error(JSON.stringify({ msg: "could not record a delivery", problemId, key, error: errorText(e) }));
    }
  };

  /** Sends on every channel; true if at least one delivered. */
  const sendAll = async (name: string, person: Person, chans: Channel[], msg: Compose, level: Level) => {
    let any = false;
    for (const c of chans) {
      if (await sendOne(name, person, c, msg, level)) any = true;
    }
    return any;
  };

  const claim = await step.do<{ go: boolean; reached: Array<{ personId: string; channelKind: Channel["kind"] }> }>(
    "claim",
    READ,
    async () => {
      const c = await account().claimEscalation(
        problemId,
        event.instanceId,
        claimLevel,
        2 * stepS * 1000 + LEASE_SLACK_MS,
      );
      return { go: c.go, reached: c.alreadyReached ?? [] };
    },
  );
  if (!claim.go) return { outcome: "duplicate", sends };
  /** Already reached by the tell this wake upgrades (C5): not sent the same alert again. */
  const heardIt = (person: Person, c: Channel) =>
    claim.reached.some((r) => r.personId === person.id && r.channelKind === c.kind);
  try {
    return await ladder();
  } finally {
    await release();
  }

  async function ladder(): Promise<EscalateResult> {
    if (problem.level === "tell") {
      // Account quiet hours. If they can't be read, send now: louder, never quieter.
      let quiet: QuietHours | null = null;
      try {
        quiet = await step.do("quiet-hours", SIDE, async () => (await account().getAlertSettings()).quietHours);
      } catch (e) {
        console.error(JSON.stringify({ msg: "alert settings unavailable; no quiet hours", error: errorText(e) }));
      }
      const told = note ? messages.tellNote(problem, note) : messages.tell(problem);
      const msg: Compose = (fix) => (fix ? messages.pendingFix(problem, fix, []) : told);
      return runTell(msg, people, loaded.channels, quiet, step, deps, stop, sendAll, sends);
    }

    // Wake: for each person in order, push, wait, call, wait, then the next person.
    const missed: Person[] = [];
    for (const [i, person] of people.entries()) {
      const first = i === 0;
      if (!first) {
        const why = await stop(`${i}:push`, 2 * stepS * 1000);
        if (why) return { outcome: why, sends };
      }
      const before = [...missed];
      const pushMsg: Compose = (fix) =>
        fix
          ? messages.pendingFix(problem, fix, before)
          : first
            ? messages.wakePush(problem, stepS)
            : messages.backupPush(problem, before);
      const allPush = channelsFor(loaded.channels, person, "wake", { includeShared: first, calls: false });
      const pushChans = allPush.filter((c) => !heardIt(person, c));
      // Upgraded in place: the tell already reached them on these channels, so the next step is the call.
      const alreadyHeard = pushChans.length < allPush.length;
      const pushed = (await sendAll(`${i}:push`, person, pushChans, pushMsg, "wake")) || alreadyHeard;

      // Louder, never quieter: if the push reached nobody, call now instead of waiting.
      if (pushed) {
        await step.sleep(`wait:${i}:push`, stepS * 1000);
        const why = await stop(`${i}:call`, 2 * stepS * 1000);
        if (why) return { outcome: why, sends };
      }
      const callMsg: Compose = (fix) =>
        first ? messages.wakeCall(problem, fix) : messages.backupCall(problem, before, fix);
      const callChans = channelsFor(loaded.channels, person, "wake", { includeShared: false, calls: true });
      const called = await sendAll(`${i}:call`, person, callChans, callMsg, "wake");
      missed.push(person);

      // If the call failed too, the next person hears now. Otherwise give this person one step to answer.
      if (called && i < people.length - 1) {
        await step.sleep(`wait:${i}:call`, stepS * 1000);
      }
    }
    if (!sends.some((s) => s.ok)) return { outcome: "unreachable", sends };
    return { outcome: isHandled(await check("final")) ? "handled" : "exhausted", sends };
  }
}

/** Action states in which the helper's own fix is under way (or about to be). */
const HELPER_AT_WORK: ReadonlySet<string> = new Set(["approved", "running", "verifying"]);

/** The copy for one send, given the fix waiting for a yes (if any). */
type Compose = (fix: PendingFix | null) => Message;

async function runTell(
  msg: Compose,
  people: Person[],
  channels: Channel[],
  quiet: QuietHours | null,
  step: WorkflowStep,
  deps: FlowDeps,
  stop: (name: string, waitMs: number) => Promise<EscalateOutcome | null>,
  sendAll: (name: string, person: Person, chans: Channel[], msg: Compose, level: Level) => Promise<boolean>,
  sends: SendRecord[],
): Promise<EscalateResult> {
  for (const [i, person] of people.entries()) {
    const chans = channelsFor(channels, person, "tell", { includeShared: i === 0, calls: false });
    if (chans.length === 0) continue;
    const now = await step.do(`clock:${i}`, async () => deps.now());
    const deferred = new Map<number, Channel[]>();
    const nowChans: Channel[] = [];
    for (const c of chans) {
      const until = quietUntil(quietConfig(c.config, quiet), now);
      if (until === null) nowChans.push(c);
      else deferred.set(until, [...(deferred.get(until) ?? []), c]);
    }
    let delivered = nowChans.length > 0 && (await sendAll(`${i}:tell`, person, nowChans, msg, "tell"));
    for (const until of [...deferred.keys()].sort((a, b) => a - b)) {
      // Hold the problem through the quiet hours, then make sure it is still ours to tell.
      const held = await stop(`${i}:before-quiet:${until}`, Math.max(0, until - now));
      if (held) return { outcome: held, sends };
      await step.sleepUntil(`quiet:${i}:${until}`, until);
      const why = await stop(`${i}:quiet:${until}`, 0);
      if (why) return { outcome: why, sends };
      if (await sendAll(`${i}:tell:${until}`, person, deferred.get(until) ?? [], msg, "tell")) delivered = true;
    }
    // Every channel for this person failed: the next person hears instead.
    if (delivered) return { outcome: "told", sends };
  }
  return { outcome: sends.some((s) => s.ok) ? "told" : "unreachable", sends };
}
