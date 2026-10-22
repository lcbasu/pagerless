import type { Channel, OutcomeCounts, Problem } from "@pagerless/schema";
import { useState } from "react";
import { Link } from "react-router";
import type { FeedItem, Home as HomeData, Project } from "../api";
import { Pager } from "../components/Lcd";
import { ErrorNote, Loading, useShell } from "../components/Shell";
import { useDeps, useResource } from "../context";
import { clock, dayClock, greeting, homeLine, lcdDuration, shortClock } from "../lib/format";
import { AskBox } from "./Problem";
import { ChannelList, PeopleList } from "./Setup";

/** The week's counts, with one meaning everywhere (bug #18). Older servers only send fixed/needed. */
export function weekCounts(h: HomeData): OutcomeCounts {
  const fixedByHelper = h.stats.fixedByHelper ?? h.stats.fixed;
  return {
    fixedByHelper,
    neededYou: h.stats.neededYou ?? h.stats.needed,
    resolved: h.stats.resolved ?? fixedByHelper,
  };
}

export function Home() {
  const { now } = useDeps();
  const me = useResource((a) => a.me());
  const home = useResource((a) => a.home());
  const open = useResource((a) => a.problems("open"));
  const { refreshBadge } = useShell();

  if (home.status === "loading") return <Loading what="Loading your week" />;
  if (home.status === "error") return <ErrorNote error={home.error} retry={home.reload} />;
  const h = home.data;
  const week = weekCounts(h);
  const needsYou = open.status === "ok" ? open.data : [];
  const name = me.status === "ok" ? me.data.person.name : "";
  const first = needsYou[0];

  return (
    <>
      <title>Home · Pagerless</title>
      {first && (
        <NeedsYouCard
          problem={first}
          more={needsYou.length - 1}
          onDone={() => {
            open.reload();
            home.reload();
            refreshBadge();
          }}
        />
      )}
      <div className="hello">
        <Pager
          size="sm"
          tone={first ? "red" : "green"}
          lines={
            first
              ? [`${needsYou.length} NEEDS YOU`, `HELPER FIXED ${h.fixedToday} TODAY`]
              : ["ALL GOOD", `HELPER FIXED ${h.fixedToday} TODAY`]
          }
        />
        <div>
          <h1 className="h2" style={{ margin: 0 }}>
            {greeting(now())}
            {name ? `, ${name}` : ""}
          </h1>
          <p className="muted" style={{ margin: "4px 0 0" }}>
            {homeLine({ needsYouNow: needsYou.length, neededYouThisWeek: week.neededYou, upDays: h.upDays })}
          </p>
        </div>
      </div>
      <section className="stats" aria-label="This week">
        <div className="box">
          <span className="n">{week.fixedByHelper}</span>
          <span>fixed by your helper</span>
        </div>
        <div className="box">
          <span className="n">{h.stats.told}</span>
          <span>told you, nothing to do</span>
        </div>
        <div className={`box${week.neededYou > 0 ? " hot" : ""}`}>
          <span className="n">{week.neededYou}</span>
          <span>needed you</span>
        </div>
      </section>
      <h2 className="h3">This week</h2>
      {h.feed.length === 0 ? (
        <p className="muted">Nothing yet. When your helper fixes something, it shows up here.</p>
      ) : (
        <>
          <p className="story-sum">{weekSentence(week, h.stats.told)}</p>
          {groupFeed(h.feed).map((day) => (
            <section key={day.label} className="story-day" aria-label={day.label}>
              <h3 className="day">{day.label}</h3>
              <ul className="story">
                {day.groups.map((g) => (
                  <li key={g.items[0]?.id ?? g.title} className="story-row">
                    <time className="when" dateTime={new Date(g.last).toISOString()}>
                      {g.items.length > 1 ? `${shortClock(g.first)}–${shortClock(g.last)}` : shortClock(g.last)}
                    </time>
                    <span className={`gly ${g.kind}`} aria-hidden="true" />
                    <div>
                      <b>
                        {g.problemId ? (
                          <Link to={`/problems/${g.problemId}`} className="quiet">
                            {g.items.length > 1 ? `${g.title}, ${g.items.length} times` : g.title}
                          </Link>
                        ) : g.items.length > 1 ? (
                          `${g.title}, ${g.items.length} times`
                        ) : (
                          g.title
                        )}
                      </b>
                      <p className="muted">{g.detail}</p>
                      {g.items.length > 1 && (
                        <div className="ticks">
                          {g.items.map((i) => (
                            <span key={i.id}>{shortClock(i.at)}</span>
                          ))}
                        </div>
                      )}
                    </div>
                    <span className="outcome">{OUTCOME[g.kind]}</span>
                  </li>
                ))}
              </ul>
            </section>
          ))}
        </>
      )}
      <p style={{ marginTop: 16 }}>
        <Link to="/weekly">See this week's report</Link>
      </p>
    </>
  );
}

const OUTCOME: Record<FeedItem["kind"], string> = {
  fixed: "handled alone",
  told: "told you",
  needed: "needed you",
};

/** One plain sentence for the week, from the same counts as the cards (bug #18). */
export function weekSentence(w: OutcomeCounts, told: number): string {
  const total = w.resolved + told;
  if (total === 0) return "Nothing happened this week.";
  const parts = [`${total} ${total === 1 ? "problem" : "problems"}.`];
  if (w.neededYou > 0) parts.push(`You stepped in ${w.neededYou === 1 ? "once" : `${w.neededYou} times`}.`);
  if (w.fixedByHelper > 0) parts.push(`Your helper handled ${w.fixedByHelper} alone.`);
  if (w.neededYou === 0) parts.push("You weren't needed once.");
  return parts.join(" ");
}

type FeedGroup = {
  kind: FeedItem["kind"];
  title: string;
  detail: string;
  problemId: string | null;
  first: number;
  last: number;
  items: FeedItem[];
};

/**
 * Tell the story, don't print the log (design rule 5): per day, consecutive items with the same title and
 * outcome collapse into one line with a count and their times. Newest day first; within a day newest first.
 */
export function groupFeed(feed: FeedItem[]): Array<{ label: string; groups: FeedGroup[] }> {
  const sorted = [...feed].sort((a, b) => b.at - a.at);
  const days: Array<{ label: string; groups: FeedGroup[] }> = [];
  for (const f of sorted) {
    const label = new Date(f.at).toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long" });
    let day = days.at(-1);
    if (!day || day.label !== label) {
      day = { label, groups: [] };
      days.push(day);
    }
    const g = day.groups.at(-1);
    if (g && g.title === f.title && g.kind === f.kind) {
      g.items.push(f);
      g.first = Math.min(g.first, f.at);
    } else {
      day.groups.push({
        kind: f.kind,
        title: f.title,
        detail: f.detail,
        problemId: f.problemId,
        first: f.at,
        last: f.at,
        items: [f],
      });
    }
  }
  for (const d of days) for (const g of d.groups) g.items.sort((a, b) => a.at - b.at);
  return days;
}

/** The decision on the card (design rule 4): what's wrong, what the helper wants, and the yes right here. */
function NeedsYouCard({ problem, more, onDone }: { problem: Problem; more: number; onDone: () => void }) {
  const view = useResource((a) => a.problem(problem.id), problem.id);
  const pending =
    view.status === "ok" ? (view.data.actions.find((a) => a.state === "awaiting_approval") ?? null) : null;
  const d = problem.diagnosis;
  return (
    <section className="needs" aria-labelledby="needs-h">
      <p className="eyebrow">
        <i aria-hidden="true" />
        Needs you · since {clock(problem.openedAt)}
        {more > 0 ? ` · and ${more} more` : ""}
      </p>
      <h2 id="needs-h" className="needs-title">
        {problem.title}
      </h2>
      <p className="muted">{d?.what ?? `${problem.eventCount.toLocaleString("en-US")} errors so far.`}</p>
      {pending ? (
        <AskBox action={pending} problemId={problem.id} onDone={onDone} />
      ) : (
        <p>
          <Link to={`/problems/${problem.id}`}>See what's happening</Link>
        </p>
      )}
    </section>
  );
}

const STATE_LABEL: Record<Problem["state"], { text: string; cls: string }> = {
  open: { text: "Open", cls: "st hot" },
  acked: { text: "You're on it", cls: "st" },
  fixing: { text: "Fixing", cls: "st" },
  resolved: { text: "Fixed", cls: "st ok" },
};

export function Problems() {
  const problems = useResource((a) => a.problems());
  if (problems.status === "loading") return <Loading what="Loading problems" />;
  if (problems.status === "error") return <ErrorNote error={problems.error} retry={problems.reload} />;
  const list = [...problems.data].sort((a, b) => b.lastSeenAt - a.lastSeenAt);
  return (
    <>
      <title>Problems · Pagerless</title>
      <h1 className="h2">Problems</h1>
      {list.length === 0 ? (
        <p className="muted">No problems. Your helper will list them here as they come and go.</p>
      ) : (
        <ul className="box" style={{ listStyle: "none", padding: 0, margin: 0 }}>
          {list.map((p) => (
            <li key={p.id} className="row feed">
              <span className={STATE_LABEL[p.state].cls}>{STATE_LABEL[p.state].text}</span>
              <div>
                <b>
                  <Link to={`/problems/${p.id}`}>{p.title}</Link>
                </b>
                {p.summary && <p className="muted">{p.summary}</p>}
              </div>
              <time className="when" dateTime={new Date(p.openedAt).toISOString()}>
                {dayClock(p.openedAt)}
              </time>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

const HOST_NAME: Record<string, string> = {
  vercel: "Vercel",
  railway: "Railway",
  render: "Render",
  cloudflare: "Cloudflare",
  netlify: "Netlify",
  supabase: "Supabase",
  fly: "Fly.io",
};

function appLine(p: Project, nowMs: number): string {
  const host = p.host ? ` · ${HOST_NAME[p.host] ?? p.host}` : "";
  switch (p.state) {
    case "up": {
      const days = p.since === null ? null : Math.max(0, Math.floor((nowMs - p.since) / 86_400_000));
      return `${days === null ? "Up" : days === 0 ? "Up today" : `Up ${days} day${days === 1 ? "" : "s"}`}${host}`;
    }
    case "down":
      return `Down${host}`;
    case "paused":
      return "Paused by you";
    case "waiting":
      return `Waiting for its first signal${host}`;
  }
}

export function Apps() {
  const { now } = useDeps();
  const projects = useResource((a) => a.projects());
  if (projects.status === "loading") return <Loading what="Loading your apps" />;
  if (projects.status === "error") return <ErrorNote error={projects.error} retry={projects.reload} />;
  return (
    <>
      <title>Apps · Pagerless</title>
      <h1 className="h2">Apps</h1>
      <ul className="box" style={{ listStyle: "none", padding: 0, margin: 0, maxWidth: 560 }}>
        {projects.data.map((p) => (
          <li key={p.id} className="row">
            <span className={`dot${p.state === "up" ? " up" : p.state === "down" ? " down" : ""}`} aria-hidden="true" />
            <div>
              <b>{p.name}</b>
              <p className="muted">{appLine(p, now())}</p>
            </div>
            <span />
          </li>
        ))}
        <li className="row">
          <span className="plus" aria-hidden="true">
            +
          </span>
          <Link to="/setup">Add an app</Link>
          <span />
        </li>
      </ul>
    </>
  );
}

const CHANNEL_NAME: Record<Channel["kind"], string> = {
  push_ios: "Phone",
  push_android: "Phone",
  web: "Browser",
  slack: "Slack",
  telegram: "Telegram",
  email: "Email",
  webhook: "Webhook",
  call: "Call",
};

function lastTestLine(channels: Channel[], nowMs: number): string {
  const tested = channels.filter((c) => c.levels.length > 0 && c.lastTestAt !== null);
  if (tested.length === 0) return "Not tested yet. Send a test so you know it works.";
  const failed = tested.filter((c) => c.lastTestOk === false);
  if (failed.length > 0)
    return `${failed.map((c) => CHANNEL_NAME[c.kind]).join(", ")} failed the last test. Fix it now.`;
  const names = [...new Set(tested.map((c) => CHANNEL_NAME[c.kind]))];
  const latest = Math.max(...tested.map((c) => c.lastTestAt ?? 0));
  const today = new Date(latest).toDateString() === new Date(nowMs).toDateString();
  const list = names.length > 1 ? `${names.slice(0, -1).join(", ")} and ${names.at(-1)}` : (names[0] ?? "");
  return `${list} ${names.length > 1 ? "all " : ""}worked ${today ? "today" : `on ${new Date(latest).toDateString()}`}`;
}

export function Alerts() {
  const { api, now } = useDeps();
  const alerts = useResource((a) => a.alerts());
  const channels = useResource((a) => a.channels());
  const [test, setTest] = useState<{ s: "idle" | "sending" | "done" } | { s: "error"; error: Error }>({ s: "idle" });

  async function sendTest() {
    if (channels.status !== "ok") return;
    setTest({ s: "sending" });
    try {
      const active = channels.data.filter((c) => c.levels.length > 0);
      const results = await Promise.all(active.map((c) => api.testChannel(c.id)));
      channels.reload();
      const bad = results.filter((r) => !r.ok);
      if (bad.length > 0) throw new Error(`${bad.length} channel${bad.length === 1 ? "" : "s"} failed the test.`);
      setTest({ s: "done" });
    } catch (e) {
      // A failed alert path must be loud.
      setTest({ s: "error", error: e instanceof Error ? e : new Error(String(e)) });
      channels.reload();
    }
  }

  if (alerts.status === "loading") return <Loading what="Loading alerts" />;
  if (alerts.status === "error") return <ErrorNote error={alerts.error} retry={alerts.reload} />;
  const a = alerts.data;
  return (
    <>
      <title>Alerts · Pagerless</title>
      <h1 className="h2">Alerts</h1>
      <ul className="box" style={{ listStyle: "none", padding: 0, margin: 0, maxWidth: 560 }}>
        <li className="row two">
          <div>
            <b>Wake me for</b>
            <p className="muted">{a.wakeFor.length > 0 ? a.wakeFor.join(", ") : "Only things your helper can't fix"}</p>
          </div>
        </li>
        <li className="row two">
          <div>
            <b>Quiet hours</b>
            <p className="muted">
              {a.quietHours ? `${a.quietHours.from} to ${a.quietHours.to}: only "wake me" problems` : "Off"}
            </p>
          </div>
        </li>
        <li className="row two">
          <div>
            <b>Morning summary</b>
            <p className="muted">{a.summary ? `${a.summary.at} in ${a.summary.where}` : "Off"}</p>
          </div>
        </li>
        <li className="row two">
          <div>
            <b>Last test</b>
            <p className="muted">{channels.status === "ok" ? lastTestLine(channels.data, now()) : "…"}</p>
          </div>
          <button type="button" className="btn alt sm" onClick={sendTest} disabled={test.s === "sending"}>
            {test.s === "sending" ? "Sending…" : "Send a test"}
          </button>
        </li>
      </ul>
      <div aria-live="polite">
        {test.s === "done" && <p className="ok-msg">Test sent. Check your phone.</p>}
        {test.s === "error" && <ErrorNote error={test.error} />}
      </div>
      <h2 className="h3">Where alerts go</h2>
      <div style={{ maxWidth: 560 }}>
        <ChannelList />
      </div>
    </>
  );
}

export function People() {
  return (
    <>
      <title>People · Pagerless</title>
      <h1 className="h2">Who should we wake?</h1>
      <div className="two">
        <PeopleList />
        <div>
          <h2 className="h3" style={{ marginTop: 0 }}>
            How should we reach you?
          </h2>
          <ChannelList />
        </div>
      </div>
    </>
  );
}

export function Plan() {
  const { api, redirect } = useDeps();
  const plan = useResource((a) => a.plan());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<Error | null>(null);

  async function upgrade() {
    setBusy(true);
    setError(null);
    try {
      redirect((await api.checkout()).url);
    } catch (e) {
      setError(e instanceof Error ? e : new Error(String(e)));
      setBusy(false);
    }
  }

  if (plan.status === "loading") return <Loading what="Loading your plan" />;
  if (plan.status === "error") return <ErrorNote error={plan.error} retry={plan.reload} />;
  const p = plan.data;
  return (
    <>
      <title>Plan · Pagerless</title>
      <h1 className="h2">Plan</h1>
      <div style={{ maxWidth: 560 }}>
        <div className={`box planc${p.plan === "free" ? " on" : ""}`}>
          <b>Free</b>
          <p className="muted">You + 1 backup · 3 apps · unlimited fixes</p>
          {p.plan === "free" && <span className="st ok">Your plan</span>}
        </div>
        <div className={`box planc${p.plan === "team" ? " on" : ""}`}>
          <b>Team</b>
          <p className="muted">More people · pay per alert we send · no per-seat price</p>
          {p.plan === "team" ? (
            <span className="st ok">Your plan</span>
          ) : (
            <button type="button" className="btn alt sm" onClick={upgrade} disabled={busy}>
              {busy ? "Opening checkout…" : "Upgrade"}
            </button>
          )}
        </div>
        {error && <ErrorNote error={error} />}
        <p className="note">
          You use {p.people.used}
          {p.people.limit === null ? "" : ` of ${p.people.limit}`} {p.people.used === 1 ? "person" : "people"} and{" "}
          {p.apps} app{p.apps === 1 ? "" : "s"}. Phone calls use your own Twilio account, so we never mark them up.
        </p>
      </div>
    </>
  );
}

/** Screen 12: the weekly report, one pager. */
export function Weekly() {
  const weekly = useResource((a) => a.weekly());
  if (weekly.status === "loading") return <Loading what="Loading this week" />;
  if (weekly.status === "error") return <ErrorNote error={weekly.error} retry={weekly.reload} />;
  const w = weekly.data;
  const fixedByHelper = w.fixedByHelper ?? w.fixed;
  const neededYou = w.neededYou ?? w.needed;
  return (
    <>
      <title>This week · Pagerless</title>
      <h1 className="h2">This week</h1>
      <div className="dark-stage">
        <Pager
          lines={[
            "THIS WEEK",
            `HELPER FIXED ${fixedByHelper}`,
            `YOU WERE NEEDED ${neededYou}`,
            neededYou > 0 ? `> ${lcdDuration(w.secondsSpent * 1000)}` : "> 0 WAKE-UPS",
          ]}
        />
      </div>
    </>
  );
}
