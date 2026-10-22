import type { Action, ActionKind, FloorKind } from "@pagerless/schema";
import { useState } from "react";
import { Link, useParams } from "react-router";
import { ApiError, type ProblemView } from "../api";
import { Lcd } from "../components/Lcd";
import { ErrorNote, Loading, useShell } from "../components/Shell";
import { useDeps, useResource } from "../context";
import { clock, KIND_VERB, lcdDuration, problemPhase, shortClock } from "../lib/format";
import { PasskeyCancelled, PasskeyUnavailable } from "../lib/passkey";

const FLOOR_PHRASE: Record<FloorKind, string> = {
  payments_failing: "payments break",
  app_silent: "your app goes quiet",
  crash_loop: "your app keeps crashing",
  http_5xx: "pages start failing",
};

const TEACH_PHRASE: Partial<Record<ActionKind, string>> = {
  undo_update: "undo a bad update",
  restart: "restart what's stuck",
  add_capacity: "add capacity",
  pause: "pause the app",
  open_pr: "write a fix for review",
};

const YES_LABEL: Record<ActionKind, string> = {
  undo_update: "Yes, undo it",
  restart: "Yes, restart it",
  add_capacity: "Yes, add capacity",
  pause: "Yes, pause it",
  open_pr: "Yes, open the fix",
  email_customers: "Yes, send it",
  data_change: "Yes, do it",
  custom: "Yes, do it",
};

type ApproveState =
  | { s: "idle" }
  | { s: "asking" }
  | { s: "signing" }
  | { s: "sending" }
  /** The yes went through (or the fix was already under way): the button stays off for good. */
  | { s: "sent"; note: string | null }
  | { s: "error"; message: string }
  /** This browser has no passkey for this person: point to People or the phone. */
  | { s: "no_passkey" };

const ACTIVE: Action["state"][] = ["approved", "running", "verifying"];

export function ProblemPage() {
  const { id = "" } = useParams();
  const view = useResource((api) => api.problem(id), id);
  const { refreshBadge } = useShell();

  if (view.status === "loading") return <Loading what="Loading this problem" />;
  if (view.status === "error") return <ErrorNote error={view.error} retry={view.reload} />;
  const reload = () => {
    view.reload();
    refreshBadge();
  };
  return <ProblemBody view={view.data} reload={reload} />;
}

function ProblemBody({ view, reload }: { view: ProblemView; reload: () => void }) {
  const { problem, actions, timeline, appName } = view;
  const waiting = actions.find((a) => a.state === "awaiting_approval") ?? null;
  const phase = problemPhase(problem, waiting !== null);

  return (
    <>
      <title>{`${problem.title} · Pagerless`}</title>
      {phase === "fixed" ? (
        <FixedView view={view} />
      ) : (
        <>
          <p className="crumb">
            {appName} · started {clock(problem.openedAt)} ·{" "}
            {phase === "needs_you"
              ? "waiting for you"
              : phase === "on_it"
                ? "you're on it"
                : phase === "fixing"
                  ? "being fixed"
                  : "helper is watching"}
          </p>
          <h1 className="h2" style={{ marginTop: 2 }}>
            {problem.title}
          </h1>
          <div className="two wide-left">
            <div>
              <Explain view={view} />
              {phase === "needs_you" && waiting && <AskBox action={waiting} problemId={problem.id} onDone={reload} />}
              {phase === "on_it" && (
                <div className="ask" role="status">
                  <p>
                    <b>You're handling this.</b>
                  </p>
                  <p className="muted">
                    You took it over{problem.ackedAt ? ` at ${clock(problem.ackedAt)}` : ""}. We stopped the calls and
                    your helper won't act on its own.
                  </p>
                </div>
              )}
              {phase === "fixing" && <Fixing actions={actions} />}
              {phase === "watching" && (
                <div className="box plain pad" style={{ marginTop: 14 }} role="status">
                  <p className="muted" style={{ margin: 0 }}>
                    {actions.some((a) => a.state === "rejected")
                      ? "You said not now. We'll keep watching and ask again if it gets worse."
                      : actions.some((a) => ACTIVE.includes(a.state))
                        ? "Your helper is fixing this now."
                        : "Your helper is looking into this. Nothing needs you yet."}
                  </p>
                </div>
              )}
            </div>
            <Timeline items={timeline} />
          </div>
        </>
      )}
    </>
  );
}

function Explain({ view }: { view: ProblemView }) {
  const { problem, actions } = view;
  const d = problem.diagnosis;
  const proposed = actions.find((a) => a.state === "awaiting_approval" || a.state === "proposed");
  const effect = proposed && typeof proposed.params.effect === "string" ? proposed.params.effect : null;
  return (
    <div className="box plain pad">
      <p>
        <b>What's happening.</b> {d?.what ?? `${problem.eventCount.toLocaleString("en-US")} errors so far.`}
      </p>
      <p>
        <b>Why.</b> {d?.why ?? "Your helper is still working out why."}
      </p>
      {proposed && (
        <p>
          <b>What your helper wants to do.</b> {proposed.title}.{effect ? ` ${effect}` : ""}
          {proposed.reversible ? " Can be redone later." : " This can't be undone."}
        </p>
      )}
    </div>
  );
}

export function AskBox({ action, problemId, onDone }: { action: Action; problemId: string; onDone: () => void }) {
  const { api, passkey, now } = useDeps();
  const me = useResource((a) => a.me());
  const [st, setSt] = useState<ApproveState>({ s: "idle" });
  const [other, setOther] = useState<null | "handle" | "notnow">(null);
  const busy = st.s === "asking" || st.s === "signing" || st.s === "sending" || st.s === "sent" || other !== null;

  async function yes() {
    if (busy) return;
    setSt({ s: "asking" });
    try {
      const challenge = await api.requestApproval(action.id);
      setSt({ s: "signing" });
      const proof = await passkey.approve(challenge, now());
      setSt({ s: "sending" });
      await api.approve(action.id, proof);
      // Never back to idle: the page reloads into "fixing", and a second yes must not be sent.
      setSt({ s: "sent", note: null });
      onDone();
    } catch (e) {
      // Someone (or another device) already said yes: nothing went wrong, show where it is.
      if (e instanceof ApiError && (e.code === "already_running" || e.code === "already_done")) {
        setSt({ s: "sent", note: e.message });
        onDone();
        return;
      }
      // "Cancelled" for a person with no passkey at all means the browser had nothing to offer.
      const hasPasskey = me.status === "ok" ? me.data.hasPasskey : true;
      if (e instanceof PasskeyUnavailable || (e instanceof PasskeyCancelled && !hasPasskey)) {
        setSt({ s: "no_passkey" });
        return;
      }
      setSt({
        s: "error",
        message:
          e instanceof PasskeyCancelled
            ? "Face ID was cancelled. Nothing was changed."
            : e instanceof ApiError
              ? e.message
              : "We couldn't send your yes. Nothing was changed. Try again.",
      });
    }
  }

  async function handleIt() {
    setOther("handle");
    try {
      await api.reject(action.id);
      await api.ack(problemId);
      onDone();
    } catch (e) {
      setOther(null);
      setSt({ s: "error", message: e instanceof ApiError ? e.message : "That didn't go through. Try again." });
    }
  }

  async function notNow() {
    setOther("notnow");
    try {
      await api.reject(action.id);
      onDone();
    } catch (e) {
      setOther(null);
      setSt({ s: "error", message: e instanceof ApiError ? e.message : "That didn't go through. Try again." });
    }
  }

  const title = `${action.title}?`;
  return (
    <section className="ask" aria-labelledby="ask-h">
      <p id="ask-h">
        <b>{title}</b>
      </p>
      <div className="btn-row" style={{ margin: "8px 0" }}>
        <button type="button" className="btn hot" onClick={yes} disabled={busy}>
          {st.s === "asking"
            ? "Getting ready…"
            : st.s === "signing"
              ? "Waiting for Face ID…"
              : st.s === "sending"
                ? "Sending…"
                : st.s === "sent"
                  ? "Sent. Fixing now…"
                  : YES_LABEL[action.kind]}
        </button>
        <button type="button" className="btn alt" onClick={handleIt} disabled={busy}>
          {other === "handle" ? "Telling your helper…" : "I'll handle it"}
        </button>
        <button type="button" className="btn alt" onClick={notNow} disabled={busy}>
          Not now
        </button>
      </div>
      {st.s === "error" && (
        <p className="err" role="alert">
          {st.message}
        </p>
      )}
      {st.s === "sent" && st.note && (
        <p className="muted" role="status">
          {st.note}
        </p>
      )}
      {st.s === "no_passkey" && (
        <p className="err" role="alert">
          This browser doesn't have your passkey yet. <Link to="/setup/people">Add one in People</Link>, or approve from
          your phone.
        </p>
      )}
      <p className="note" style={{ margin: 0 }}>
        {action.policy === "ask" ? `Your rule: ask before ${KIND_VERB[action.kind]}.` : "This fix needs your yes."}{" "}
        You'll confirm with Face ID.
      </p>
    </section>
  );
}

function Fixing({ actions }: { actions: Action[] }) {
  const running = actions.find((a) => ACTIVE.includes(a.state));
  return (
    <div className="ask" role="status">
      <p>
        <b>{running ? `${running.title}: in progress.` : "Fixing now."}</b>
      </p>
      <p className="muted">
        {running?.state === "verifying"
          ? "Done. Checking it worked for a few minutes before we close this."
          : "Your helper is on it. We'll tell you when it's checked."}
      </p>
    </div>
  );
}

function Timeline({ items }: { items: ProblemView["timeline"] }) {
  return (
    <section className="box tline" aria-labelledby="tl-h">
      <h2 id="tl-h" className="h3" style={{ marginTop: 0 }}>
        What happened
      </h2>
      <ol>
        {items.map((i) => (
          <li key={`${i.at}-${i.text}`} className={i.hot ? "hot" : undefined}>
            <time className="when" dateTime={new Date(i.at).toISOString()}>
              {shortClock(i.at)}
            </time>
            <span>{i.text}</span>
          </li>
        ))}
      </ol>
    </section>
  );
}

/** Screen 9: fixed. LCD summary, what's still waiting, and the teach-the-rule prompt. */
function FixedView({ view }: { view: ProblemView }) {
  const { problem, actions, timeline } = view;
  const humanApproved = actions.find((a) => a.approval !== null && a.state === "done");
  // "You spent" runs from the moment we reached a person (the hot timeline entry) to their yes.
  const pagedAt = timeline.find((t) => t.hot)?.at ?? problem.openedAt;
  const fixedIn = (problem.resolvedAt ?? problem.lastSeenAt) - problem.openedAt;
  const lines = [`FIXED IN ${lcdDuration(fixedIn)}`];
  if (humanApproved?.approval) lines.push(`YOU SPENT ${lcdDuration(humanApproved.approval.at - pagedAt)}`);
  const followUps = actions.filter((a) => a.state === "proposed" || a.state === "awaiting_approval");

  return (
    <>
      <p className="crumb">
        {view.appName} · started {clock(problem.openedAt)} · fixed
        {problem.resolvedAt ? ` ${clock(problem.resolvedAt)}` : ""}
      </p>
      <h1 className="h2" style={{ marginTop: 2 }}>
        {problem.title}
      </h1>
      <div className="two">
        <div>
          <Lcd lines={lines} />
          {problem.summary && (
            <p className="muted" style={{ margin: "12px 0 0" }}>
              {problem.summary}
            </p>
          )}
          {followUps.length > 0 && (
            <div className="box plain pad" style={{ marginTop: 14 }}>
              <p>
                <b>Waiting for you</b>
              </p>
              <ul style={{ margin: 0, paddingLeft: 18 }}>
                {followUps.map((a) => (
                  <li key={a.id}>
                    {a.title}
                    {a.kind === "email_customers" ? " (not sent)" : ""}
                  </li>
                ))}
              </ul>
            </div>
          )}
          <div style={{ marginTop: 14 }}>
            <Timeline items={timeline} />
          </div>
        </div>
        <div>
          {humanApproved && humanApproved.policy === "ask" && problem.decision.floor && (
            <TeachRule action={humanApproved} floor={problem.decision.floor} />
          )}
          <p style={{ marginTop: 14 }}>
            <Link to="/home">Back to home</Link>
          </p>
        </div>
      </div>
    </>
  );
}

function TeachRule({ action, floor }: { action: Action; floor: FloorKind }) {
  const { api } = useDeps();
  const [st, setSt] = useState<"idle" | "saving" | "saved" | "kept" | { error: string }>("idle");
  const what = TEACH_PHRASE[action.kind] ?? KIND_VERB[action.kind];

  async function learn() {
    setSt("saving");
    try {
      await api.setRule({ kind: action.kind, mode: "alone", when: { floor: [floor] } });
      setSt("saved");
    } catch (e) {
      setSt({ error: e instanceof ApiError ? e.message : "We couldn't save that rule. Try again." });
    }
  }

  if (st === "saved")
    return (
      <div className="ask" role="status">
        <p>
          <b>
            Done. Next time your helper will {what} alone when {FLOOR_PHRASE[floor]}.
          </b>
        </p>
        <p className="muted">
          You'll get a message instead of a call. Change it any time in <Link to="/rules">Helper rules</Link>.
        </p>
      </div>
    );
  if (st === "kept")
    return (
      <div className="ask" role="status">
        <p className="muted" style={{ margin: 0 }}>
          OK. Your helper will keep asking you first.
        </p>
      </div>
    );
  return (
    <section className="ask" aria-labelledby="teach-h">
      <p id="teach-h">
        <b>Next time, can your helper {what} without waking you?</b>
      </p>
      <p className="muted">
        Only when {FLOOR_PHRASE[floor]}
        {action.kind === "undo_update" ? " right after an update" : ""}. You'll get a message instead of a call.
      </p>
      <div className="btn-row">
        <button type="button" className="btn" onClick={learn} disabled={st === "saving"}>
          {st === "saving" ? "Saving…" : "Yes, do it alone next time"}
        </button>
        <button type="button" className="btn alt" onClick={() => setSt("kept")} disabled={st === "saving"}>
          Keep asking me
        </button>
      </div>
      {typeof st === "object" && (
        <p className="err" role="alert">
          {st.error}
        </p>
      )}
    </section>
  );
}
