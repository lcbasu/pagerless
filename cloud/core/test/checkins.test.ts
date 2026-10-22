import { runDurableObjectAlarm } from "cloudflare:test";
import { accountErrorCode, type CheckInPayload } from "@pagerless/schema";
import { describe, expect, it } from "vitest";
import { durationText, missedTitle, whenText } from "../src/checkins.js";
import { event, inDO, msg, type Started, stub, T0, uid } from "./fixtures.js";

const MIN = 60_000;
const H = 60 * MIN;
const D = 24 * H;

function checkin(acc: string, payload: Omit<CheckInPayload, "status"> & { status?: "ok" | "failed" }, at: number) {
  return msg(
    acc,
    event({
      type: "checkin",
      service: "cron",
      error: undefined,
      route: undefined,
      checkin: { status: "ok", ...payload },
    }),
    at,
  );
}

/** Escalate runs queued for this account (each is one page). */
const escalations = (acc: string) =>
  inDO(acc, (_o, { state }) => state.storage.sql.exec("SELECT ref FROM outbox WHERE kind = 'escalate'").toArray());

describe("check-ins: copy", () => {
  it("plain words, times in the account zone", () => {
    const due = Date.UTC(2030, 9, 22, 22, 0); // 03:30 in Kolkata, the 23rd
    expect(missedTitle("Nightly backup", due, "Asia/Kolkata", due + 30 * MIN)).toBe(
      "Nightly backup didn't run · due 3:30 AM",
    );
    expect(missedTitle("Nightly backup", due, null, due + 30 * MIN)).toBe(
      "Nightly backup didn't run · due 10:00 PM UTC",
    );
    expect(whenText(due, null, due + 2 * D)).toMatch(/^\w{3} 10:00 PM UTC$/);
    expect(whenText(due, "UTC", due + 2 * D)).toMatch(/^\w{3} 10:00 PM$/);
    expect(durationText(1500)).toBe("2 s");
    expect(durationText(40 * MIN)).toBe("40 min");
  });
});

describe("check-ins: AccountDO", () => {
  it("first check-in creates the job from the SDK's schedule", async () => {
    const acc = uid("acc");
    const list = await inDO(acc, async (o) => {
      await o.ingest([
        checkin(acc, { slug: "nightly-backup", schedule: { cron: "30 3 * * *", graceSeconds: 900 } }, T0),
      ]);
      return o.listCheckIns("prj_shop");
    });
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({
      slug: "nightly-backup",
      name: "Nightly backup",
      cron: "30 3 * * *",
      graceSeconds: 900,
      level: "tell",
      state: "ok",
      lastAt: T0,
      lastStatus: "ok",
      nextDueAt: Date.UTC(2030, 9, 22, 3, 30), // T0 is 03:08 UTC, no account zone: UTC
      editedInApp: false,
      problemId: null,
    });
  });

  it("miss → one problem, paged once; a second miss doesn't page again; the next ok resolves it", async () => {
    const acc = uid("acc");
    const clock = { t: T0 };
    const started: Started = [];
    const every6h = { expectEverySeconds: 6 * 3600, graceSeconds: 600, level: "wake" as const };
    await inDO(acc, (o) => o.ingest([checkin(acc, { slug: "sync", schedule: every6h }, T0)]), { clock, started });

    // Due at T0+6h; not missed until grace passes.
    clock.t = T0 + 6 * H + 5 * MIN;
    await inDO(acc, (o) => o.checkCheckIns(), { clock, started });
    expect(await inDO(acc, (o) => o.listProblems({}), { clock })).toHaveLength(0);

    clock.t = T0 + 6 * H + 10 * MIN;
    expect(await runDurableObjectAlarm(stub(acc))).toBe(true);
    const missed = await inDO(acc, (o) => o.listProblems({}), { clock, started });
    expect(missed).toHaveLength(1);
    expect(missed[0]).toMatchObject({ title: "Sync didn't run · due 9:08 AM UTC", state: "open" });
    expect(missed[0]?.decision).toMatchObject({ level: "wake", decidedBy: "rules", floor: null });
    expect(missed[0]?.decision.reason).toBe("You asked to be woken if Sync misses a run or fails");

    // The next tick is missed too: a timeline line, no second problem, no second page.
    await inDO(
      acc,
      async (o) => {
        await o.drainOutbox();
        clock.t = T0 + 12 * H + 10 * MIN;
        o.checkCheckIns();
        await o.drainOutbox();
      },
      { clock, started },
    );
    const after = await inDO(
      acc,
      async (o) => ({
        problems: await o.listProblems({}),
        timeline: await o.problemTimeline(missed[0]?.id ?? ""),
        view: (await o.listCheckIns())[0],
      }),
      { clock },
    );
    expect(after.problems).toHaveLength(1);
    expect(await escalations(acc)).toHaveLength(1);
    expect(after.timeline.map((t) => t.text)).toContain("Missed again: due 3:08 PM UTC");
    expect(after.view).toMatchObject({ state: "late", problemId: missed[0]?.id, nextDueAt: T0 + 18 * H });
    // No diagnosis for a job that didn't run: nothing to diagnose.
    const outbox = await inDO(acc, (_o, { state }) =>
      state.storage.sql.exec("SELECT kind FROM outbox WHERE kind = 'diagnose'").toArray(),
    );
    expect(outbox).toHaveLength(0);

    // The job runs again: resolved, back to ok.
    clock.t = T0 + 13 * H;
    const back = await inDO(
      acc,
      async (o) => {
        await o.ingest([checkin(acc, { slug: "sync", durationMs: 95_000, schedule: every6h }, clock.t)]);
        return { p: await o.getProblem(missed[0]?.id ?? ""), view: (await o.listCheckIns())[0] };
      },
      { clock, started },
    );
    expect(back.p?.state).toBe("resolved");
    expect(back.p?.summary).toBe("Ran at 4:08 PM (took 2 min).".replace("PM", "PM UTC"));
    expect(back.view).toMatchObject({ state: "ok", lastDurationMs: 95_000, nextDueAt: T0 + 19 * H });
    expect(await escalations(acc)).toHaveLength(1);
  });

  it("failed → a problem at once; another failure while open doesn't page again; ok resolves", async () => {
    const acc = uid("acc");
    const clock = { t: T0 };
    const started: Started = [];
    const sched = { cron: "0 3 * * *" };
    const out = await inDO(
      acc,
      async (o) => {
        await o.ingest([checkin(acc, { slug: "billing-run", schedule: sched }, T0)]);
        clock.t = T0 + D;
        await o.ingest([
          checkin(acc, { slug: "billing-run", status: "failed", message: "disk full", schedule: sched }, clock.t),
        ]);
        clock.t += MIN;
        await o.ingest([checkin(acc, { slug: "billing-run", status: "failed", schedule: sched }, clock.t)]);
        const problems = await o.listProblems({});
        return {
          problems,
          timeline: await o.problemTimeline(problems[0]?.id ?? ""),
          view: (await o.listCheckIns())[0],
        };
      },
      { clock, started },
    );
    expect(out.problems).toHaveLength(1);
    expect(out.problems[0]).toMatchObject({ title: "Billing run failed", state: "open" });
    expect(out.problems[0]?.decision.level).toBe("tell");
    expect(await escalations(acc)).toHaveLength(1);
    expect(out.timeline.map((t) => t.text)).toEqual(
      expect.arrayContaining(["Ran at 3:08 AM UTC and failed: disk full", "Ran at 3:09 AM UTC and failed"]),
    );
    expect(out.view).toMatchObject({ state: "failed", lastStatus: "failed" });

    const fixed = await inDO(
      acc,
      async (o) => {
        clock.t += H;
        await o.ingest([checkin(acc, { slug: "billing-run", schedule: sched }, clock.t)]);
        return { p: await o.getProblem(out.problems[0]?.id ?? ""), view: (await o.listCheckIns())[0] };
      },
      { clock, started },
    );
    expect(fixed.p?.state).toBe("resolved");
    expect(fixed.view?.state).toBe("ok");
  });

  it("a cron job in the account's zone is due on its wall clock across DST", async () => {
    const acc = uid("acc");
    // Sat 7 March 2026 03:05 EST: the job ran. Clocks spring forward that night.
    const sat = Date.UTC(2026, 2, 7, 8, 5);
    const clock = { t: sat };
    const view = await inDO(
      acc,
      async (o) => {
        await o.setTimeZone("America/New_York", "per_maya");
        await o.ingest([checkin(acc, { slug: "report", schedule: { cron: "0 3 * * *", graceSeconds: 600 } }, sat)]);
        return (await o.listCheckIns())[0];
      },
      { clock },
    );
    expect(view?.nextDueAt).toBe(Date.UTC(2026, 2, 8, 7, 0)); // Sun 03:00 EDT, 23 hours later
    clock.t = Date.UTC(2026, 2, 8, 7, 10);
    const problems = await inDO(
      acc,
      (o) => {
        o.checkCheckIns();
        return o.listProblems({});
      },
      { clock },
    );
    expect(problems[0]?.title).toBe("Report didn't run · due 3:00 AM");
  });

  it("the SDK keeps the schedule in step until a person edits it in the app", async () => {
    const acc = uid("acc");
    const clock = { t: T0 };
    const out = await inDO(
      acc,
      async (o) => {
        await o.ingest([checkin(acc, { slug: "etl", schedule: { expectEverySeconds: 3600 } }, T0)]);
        await o.ingest([checkin(acc, { slug: "etl", schedule: { expectEverySeconds: 7200 } }, T0 + MIN)]);
        const sdk = (await o.listCheckIns())[0];
        const edited = await o.setCheckIn(
          "prj_shop",
          "etl",
          { name: "Orders ETL", cron: "15 * * * *", level: "wake" },
          "per_maya",
        );
        await o.ingest([checkin(acc, { slug: "etl", schedule: { expectEverySeconds: 60 } }, T0 + 2 * MIN)]);
        return { sdk, edited, after: (await o.listCheckIns())[0] };
      },
      { clock },
    );
    expect(out.sdk?.expectEverySeconds).toBe(7200);
    expect(out.edited).toMatchObject({
      name: "Orders ETL",
      cron: "15 * * * *",
      expectEverySeconds: null,
      editedInApp: true,
    });
    expect(out.after).toMatchObject({ name: "Orders ETL", cron: "15 * * * *", level: "wake", lastAt: T0 + 2 * MIN });
  });

  it("a check-in with no schedule is recorded but never called missed; paused stops misses", async () => {
    const acc = uid("acc");
    const clock = { t: T0 };
    const out = await inDO(
      acc,
      async (o) => {
        await o.ingest([checkin(acc, { slug: "adhoc" }, T0)]);
        const unscheduled = (await o.listCheckIns())[0];
        await o.setCheckIn("prj_shop", "adhoc", { expectEverySeconds: 3600, paused: true }, "per_maya");
        clock.t = T0 + 10 * D;
        o.checkCheckIns();
        return { unscheduled, paused: (await o.listCheckIns())[0], problems: await o.listProblems({}) };
      },
      { clock },
    );
    expect(out.unscheduled).toMatchObject({ state: "unscheduled", nextDueAt: null });
    expect(out.paused).toMatchObject({ state: "paused", nextDueAt: null });
    expect(out.problems).toHaveLength(0);
  });

  it("created in the app before any run: watched from now", async () => {
    const acc = uid("acc");
    const clock = { t: T0 };
    const out = await inDO(
      acc,
      async (o) => {
        const v = await o.setCheckIn("prj_shop", "Weekly-Report", { expectEverySeconds: 7 * 86400 }, "per_maya");
        clock.t = T0 + 7 * D + 2 * H;
        o.checkCheckIns();
        return { v, problems: await o.listProblems({}) };
      },
      { clock },
    );
    expect(out.v).toMatchObject({ slug: "weekly-report", state: "new", nextDueAt: T0 + 7 * D, graceSeconds: 3600 });
    expect(out.problems).toHaveLength(1);
  });

  it("bad edits are invalid_input; removing closes the open problem", async () => {
    const acc = uid("acc");
    const clock = { t: T0 };
    const out = await inDO(
      acc,
      async (o) => {
        const bad = await o
          .setCheckIn("prj_shop", "x", { cron: "nope" }, "per_maya")
          .then(() => null)
          .catch((e: unknown) => accountErrorCode(e));
        await o.ingest([checkin(acc, { slug: "x", status: "failed", schedule: { expectEverySeconds: 3600 } }, T0)]);
        const p = (await o.listProblems({}))[0];
        await o.removeCheckIn("prj_shop", "x", "per_maya");
        const missing = await o
          .removeCheckIn("prj_shop", "x", "per_maya")
          .then(() => null)
          .catch((e: unknown) => accountErrorCode(e));
        return { bad, p: await o.getProblem(p?.id ?? ""), list: await o.listCheckIns(), missing };
      },
      { clock },
    );
    expect(out.bad).toBe("invalid_input");
    expect(out.p).toMatchObject({ state: "resolved", summary: "Stopped watching X." });
    expect(out.list).toHaveLength(0);
    expect(out.missing).toBe("not_found");
  });

  it("the alarm is set for the next miss", async () => {
    const acc = uid("acc");
    const alarm = await inDO(acc, async (o, { state }) => {
      await o.ingest([checkin(acc, { slug: "j", schedule: { expectEverySeconds: 3600, graceSeconds: 60 } }, T0)]);
      return state.storage.getAlarm();
    });
    expect(alarm).toBe(T0 + H + MIN);
  });
});
