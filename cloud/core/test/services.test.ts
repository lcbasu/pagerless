import { Activity, type IngestEvent, ServiceFacts, ServiceSignal } from "@pagerless/schema";
import { describe, expect, it } from "vitest";
import type { AccountDO } from "../src/account.js";
import { event, inDO, msg, stub, T0, uid } from "./fixtures.js";

const MIN = 60_000;
const DAY = 86_400_000;

const alarmOk = (over: Partial<IngestEvent> = {}): IngestEvent =>
  event({
    type: "resolve",
    service: "api",
    route: undefined,
    error: undefined,
    fingerprint: "cw:api-5xx",
    title: "AWS alarm api-5xx is back to OK",
    tags: { source: "aws.cloudwatch", alarm: "api-5xx", namespace: "AWS/ApplicationELB" },
    ...over,
  });

/** A task started, as ingest sends it: a quiet `resolve` under its own fingerprint, tags.kind = task_running. */
const running = (service = "proofsource-api-api"): IngestEvent =>
  event({
    type: "resolve",
    service,
    route: undefined,
    error: undefined,
    fingerprint: `eb:ecs-running:${service}`,
    title: `${service} task is running`,
    tags: { source: "aws.ecs", kind: "task_running", service_platform: "ecs" },
  });

/** A task stopped, as an untagged EventBridge custom event (core derives task_stopped from the detail). */
const ecs = (status: "STOPPED" | "RUNNING", service = "proofsource-api-api"): IngestEvent =>
  event({
    type: "custom",
    service,
    route: undefined,
    fingerprint: `eb:ecs-task-state:${service}`,
    title: "AWS: ECS Task State Change",
    severity: "wake",
    error: {
      type: "EventBridge event",
      message: `{"clusterArn":"arn:aws:ecs:eu-west-1:1:cluster/prod","lastStatus":"${status}","stoppedReason":"Essential container in task exited"}`,
    },
    tags: { source: "aws.ecs", aws_region: "eu-west-1" },
  });

const heartbeat = (service: string): IngestEvent =>
  event({ type: "heartbeat", service, route: undefined, error: undefined });

async function proposeUndo(o: AccountDO, problemId: string) {
  return o.proposeAction({
    problemId,
    kind: "undo_update",
    title: "Undo the latest update",
    params: {},
    target: null,
    proposedBy: "helper",
    reversible: true,
  });
}

describe("activity log", () => {
  it("logs an alarm going OK with nothing open, with its watcher and no problem", async () => {
    const acc = uid("acc");
    const out = await inDO(acc, async (o) => {
      const r = await o.ingest([msg(acc, alarmOk())]);
      return {
        r,
        problems: await o.listProblems({}),
        signals: await o.serviceActivity("prj_shop", ["api"]),
        facts: await o.serviceFacts("prj_shop"),
      };
    });
    expect(out.r.opened).toEqual([]);
    expect(out.problems).toEqual([]);
    expect(out.signals).toHaveLength(1);
    expect(ServiceSignal.parse(out.signals[0])).toMatchObject({
      at: T0,
      service: "api",
      env: "production",
      kind: "alarm_ok",
      title: "AWS alarm api-5xx is back to OK",
      count: 1,
      problemId: null,
      tags: { source: "aws.cloudwatch", alarm: "api-5xx" },
    });
    expect(out.facts).toHaveLength(1);
    expect(ServiceFacts.parse(out.facts[0])).toMatchObject({
      projectId: "prj_shop",
      service: "api",
      firstAt: T0,
      lastAt: T0,
      lastKind: "alarm_ok",
      openProblems: 0,
      signals24h: 1,
      platform: "aws",
      watchedBy: [{ kind: "alarm", name: "api-5xx" }],
      heartbeat: null,
    });
  });

  it("links each signal to the problem it opened, joined or closed, and stores the problem's service", async () => {
    const acc = uid("acc");
    const out = await inDO(acc, async (o, { clock }) => {
      const first = await o.ingest([msg(acc, event())]);
      clock.t = T0 + MIN;
      await o.ingest([msg(acc, event(), T0 + MIN)]);
      clock.t = T0 + 2 * MIN;
      await o.ingest([
        msg(acc, event({ type: "deploy", release: "v2", route: undefined, error: undefined }), T0 + 2 * MIN),
      ]);
      return {
        id: first.opened[0] ?? "",
        problem: await o.getProblem(first.opened[0] ?? ""),
        signals: await o.serviceActivity("prj_shop", ["shop"], 10),
      };
    });
    expect(out.problem?.service).toBe("shop");
    expect(out.signals.map((s) => [s.kind, s.problemId])).toEqual([
      ["deploy", null],
      ["error", out.id],
      ["error", out.id],
    ]);
    expect(out.signals[0]?.title).toBe("New update v2");
    expect(out.signals[1]?.title).toBe("TypeError: Cannot read properties of undefined (reading 'price')");
  });

  it("keeps heartbeats and successful request metrics out of the log; logs failed-request rollups", async () => {
    const acc = uid("acc");
    const signals = await inDO(acc, async (o) => {
      await o.ingest([
        msg(acc, heartbeat("shop")),
        msg(acc, event({ type: "metric", status: 200, count: 40, error: undefined })),
        msg(acc, event({ type: "metric", status: 503, count: 4, error: undefined })),
      ]);
      return o.serviceActivity("prj_shop", ["shop"]);
    });
    expect(signals).toHaveLength(1);
    expect(signals[0]).toMatchObject({ kind: "http_errors", count: 4 });
  });

  it("files a job's runs under job:<slug> and gives its problem that service", async () => {
    const acc = uid("acc");
    const out = await inDO(acc, async (o) => {
      const checkin = (status: "ok" | "failed") =>
        event({ type: "checkin", route: undefined, error: undefined, checkin: { slug: "nightly-backup", status } });
      const failed = await o.ingest([msg(acc, checkin("failed"))]);
      await o.ingest([msg(acc, checkin("ok"), T0 + 1)]);
      return {
        problem: await o.getProblem(failed.opened[0] ?? ""),
        signals: await o.serviceActivity("prj_shop", ["job:nightly-backup"]),
        shop: await o.serviceActivity("prj_shop", ["shop"]),
      };
    });
    expect(out.problem?.service).toBe("job:nightly-backup");
    expect(out.signals.map((s) => [s.kind, s.problemId])).toEqual([
      ["checkin", out.problem?.id],
      ["checkin_failed", out.problem?.id],
    ]);
    expect(out.shop).toEqual([]);
  });

  it("takes the kind ingest tagged, and reads several names at once, newest first", async () => {
    const acc = uid("acc");
    const signals = await inDO(acc, async (o) => {
      await o.ingest([
        msg(acc, event({ service: "api", type: "custom", severity: "log", tags: { kind: "aws_event" } }), T0),
        msg(acc, event({ service: "api-svc", type: "custom", severity: "log", tags: { kind: "bogus" } }), T0 + 1),
      ]);
      return o.serviceActivity("prj_shop", ["api", "api-svc", "api"], 50);
    });
    expect(signals.map((s) => [s.service, s.kind, s.level])).toEqual([
      ["api-svc", "event", "log"],
      ["api", "aws_event", "log"],
    ]);
  });

  it("rejects a bad project id and returns nothing for no names", async () => {
    const acc = uid("acc");
    await inDO(acc, async (o) => {
      await expect(o.serviceFacts("")).rejects.toMatchObject({ code: "invalid_input" });
      expect(await o.serviceActivity("prj_shop", [])).toEqual([]);
    });
  });
});

describe("activity bounds", () => {
  it("keeps the newest 200 per service (trimmed on write, amortized) and never returns more than 200", async () => {
    const acc = uid("acc");
    const n = Activity.keepPerService + 21;
    const out = await inDO(acc, async (o, { state }) => {
      await o.ingest(Array.from({ length: n }, (_, i) => msg(acc, event({ title: `#${i}` }), T0 + i)));
      const stored = state.storage.sql
        .exec<{ n: number; oldest: number }>(
          "SELECT COUNT(*) AS n, MIN(at) AS oldest FROM service_signals WHERE service = 'shop'",
        )
        .one();
      return { stored, read: await o.serviceActivity("prj_shop", ["shop"], 10_000) };
    });
    expect(out.stored.n).toBe(Activity.keepPerService);
    expect(out.stored.oldest).toBe(T0 + n - Activity.keepPerService);
    expect(out.read).toHaveLength(Activity.readMax);
    expect(out.read[0]?.at).toBe(T0 + n - 1);
  });

  it("drops signals older than 14 days at daily maintenance, and services with nothing left", async () => {
    const acc = uid("acc");
    const out = await inDO(acc, async (o, { clock }) => {
      await o.ingest([msg(acc, event({ service: "old" }), T0), msg(acc, alarmOk())]);
      clock.t = T0 + (Activity.ttlDays - 1) * DAY;
      await o.ingest([msg(acc, event({ service: "api", type: "custom", severity: "log" }), clock.t)]);
      clock.t = T0 + Activity.ttlDays * DAY + MIN;
      await o.alarm();
      return {
        old: await o.serviceActivity("prj_shop", ["old"]),
        api: await o.serviceActivity("prj_shop", ["api"]),
        facts: (await o.serviceFacts("prj_shop")).map((f) => [f.service, f.signals24h]),
      };
    });
    expect(out.old).toEqual([]);
    expect(out.api).toHaveLength(1);
    // "old" still has an open problem, so its facts stay (no times from signals).
    expect(out.facts).toEqual([
      ["api", 0],
      ["old", 0],
    ]);
  });

  it('files new names past 300 services per app under "other", keeping the real name as a tag', async () => {
    const acc = uid("acc");
    const out = await inDO(acc, async (o, { state }) => {
      await o.ingest([msg(acc, alarmOk({ service: "svc-0" }))]);
      const sql = state.storage.sql;
      for (let i = 1; i < Activity.maxServicesPerProject - 1; i++) {
        sql.exec(
          "INSERT INTO services (project_id, service, first_at, last_at, watched_by, kept) VALUES ('prj_shop', ?, ?, ?, '[]', 0)",
          `svc-${i}`,
          T0,
          T0,
        );
      }
      await o.ingest([
        msg(acc, alarmOk({ service: "svc-new" }), T0 + 1),
        msg(acc, alarmOk({ service: "svc-0" }), T0 + 2),
      ]);
      const names = sql.exec<{ n: number }>("SELECT COUNT(*) AS n FROM services WHERE project_id = 'prj_shop'").one().n;
      return {
        names,
        other: await o.serviceActivity("prj_shop", ["other"]),
        known: await o.serviceActivity("prj_shop", ["svc-0"]),
      };
    });
    expect(out.names).toBe(Activity.maxServicesPerProject);
    expect(out.other).toHaveLength(1);
    expect(out.other[0]?.tags.service).toBe("svc-new");
    expect(out.known).toHaveLength(2);
  });
});

describe("service facts", () => {
  it("aggregates activity, open problems, platform, watchers and heartbeats per service", async () => {
    const acc = uid("acc");
    const facts = await inDO(acc, async (o, { clock }) => {
      await o.ingest([
        msg(acc, event({ service: "api" }), T0 - 2 * DAY),
        msg(acc, heartbeat("api"), T0 - MIN),
        msg(acc, heartbeat("worker"), T0 - 2 * DAY),
        msg(
          acc,
          event({
            service: "api",
            type: "custom",
            severity: "tell",
            title: "AWS: rule fired",
            fingerprint: "eb:rule:nightly",
            tags: { source: "aws.events", rule: "nightly", service_platform: "ECS" },
          }),
          T0 - 1,
        ),
        msg(acc, alarmOk({ service: "api" }), T0),
      ]);
      clock.t = T0;
      return o.serviceFacts("prj_shop");
    });
    for (const f of facts) ServiceFacts.parse(f);
    expect(facts.map((f) => f.service)).toEqual(["api", "worker"]);
    expect(facts[0]).toMatchObject({
      firstAt: T0 - 2 * DAY,
      lastAt: T0,
      lastKind: "alarm_ok",
      openProblems: 2,
      signals24h: 2,
      platform: "ecs",
      watchedBy: [
        { kind: "aws_rule", name: "nightly" },
        { kind: "alarm", name: "api-5xx" },
      ],
      heartbeat: { lastAt: T0 - MIN, online: true },
    });
    expect(facts[1]).toMatchObject({
      firstAt: T0 - 2 * DAY,
      lastAt: T0 - 2 * DAY,
      lastKind: null,
      signals24h: 0,
      heartbeat: { lastAt: T0 - 2 * DAY, online: false },
    });
  });

  it("is reachable over the Durable Object binding (the way api calls it)", async () => {
    const acc = uid("acc");
    await inDO(acc, (o) => o.ingest([msg(acc, alarmOk())]));
    const s = stub(acc);
    expect((await s.serviceFacts("prj_shop")).map((f) => f.service)).toEqual(["api"]);
    expect((await s.serviceActivity("prj_shop", ["api"], 5)).map((x) => x.kind)).toEqual(["alarm_ok"]);
  });
});

describe("a stopped task resolves itself once the service is healthy for a while", () => {
  it("regression: running for 10 minutes with no new stop closes it, says so, and withdraws the waiting undo", async () => {
    const acc = uid("acc");
    const out = await inDO(acc, async (o, { clock }) => {
      const r = await o.ingest([msg(acc, ecs("STOPPED"))]);
      const id = r.opened[0] ?? "";
      const undo = await proposeUndo(o, id);
      clock.t = T0 + MIN;
      const back = await o.ingest([msg(acc, running(), clock.t)]);
      const afterStart = (await o.getProblem(id))?.state;
      clock.t = T0 + 11 * MIN;
      await o.alarm();
      return {
        id,
        undoBefore: undo.state,
        back,
        afterStart,
        problem: await o.getProblem(id),
        all: await o.listProblems({}),
        undo: await o.getAction(undo.id),
        timeline: (await o.problemTimeline(id)).map((t) => t.text),
        signals: await o.serviceActivity("prj_shop", ["proofsource-api-api"]),
      };
    });
    expect(out.undoBefore).toBe("awaiting_approval");
    expect(out.back.opened).toEqual([]);
    expect(out.afterStart).toBe("open");
    expect(out.problem).toMatchObject({ state: "resolved", service: "proofsource-api-api" });
    expect(out.all).toHaveLength(1);
    expect(out.undo?.state).toBe("rejected");
    expect(out.timeline).toContain("No longer needed: Undo the latest update");
    expect(out.timeline.at(-1)).toBe("proofsource-api-api is running again");
    expect(out.signals.map((s) => [s.kind, s.problemId])).toEqual([
      ["task_running", null],
      ["task_stopped", out.id],
    ]);
  });

  it("a crash loop never closes its own alert: a new stop resets the wait", async () => {
    const acc = uid("acc");
    const out = await inDO(acc, async (o, { clock }) => {
      const r = await o.ingest([msg(acc, ecs("STOPPED"))]);
      const id = r.opened[0] ?? "";
      const at = (m: number) => {
        clock.t = T0 + m * MIN;
        return clock.t;
      };
      await o.ingest([msg(acc, running(), at(1))]);
      await o.ingest([msg(acc, ecs("STOPPED"), at(5))]);
      await o.ingest([msg(acc, running(), at(6))]);
      await o.ingest([msg(acc, ecs("STOPPED"), at(10))]);
      await o.ingest([msg(acc, event({ service: "other-svc" }), at(12))]);
      const inLoop = (await o.getProblem(id))?.state;
      await o.ingest([msg(acc, running(), at(13))]);
      at(22);
      await o.alarm();
      const early = (await o.getProblem(id))?.state;
      // Settled on the next signal too, not only by the alarm.
      await o.ingest([msg(acc, event({ service: "other-svc" }), at(24))]);
      return { inLoop, early, after: (await o.getProblem(id))?.state };
    });
    expect(out).toEqual({ inLoop: "open", early: "open", after: "resolved" });
  });

  it("schedules the alarm for when the wait is over", async () => {
    const acc = uid("acc");
    const alarmAt = await inDO(acc, async (o, { clock, state }) => {
      await o.ingest([msg(acc, ecs("STOPPED"))]);
      clock.t = T0 + MIN;
      await o.ingest([msg(acc, running(), clock.t)]);
      return state.storage.getAlarm();
    });
    expect(alarmAt).toBeLessThanOrEqual(T0 + 11 * MIN);
  });

  it("a deliberate stop (aws_event) is logged and opens nothing", async () => {
    const acc = uid("acc");
    const out = await inDO(acc, async (o) => {
      const r = await o.ingest([
        msg(acc, { ...running(), fingerprint: "eb:ecs-stop:api", tags: { source: "aws.ecs", kind: "aws_event" } }),
      ]);
      return {
        r,
        all: await o.listProblems({}),
        signals: await o.serviceActivity("prj_shop", ["proofsource-api-api"]),
      };
    });
    expect(out.r.opened).toEqual([]);
    expect(out.all).toEqual([]);
    expect(out.signals.map((s) => s.kind)).toEqual(["aws_event"]);
  });

  it("resolves when its heartbeat comes back online, not on beats from tasks that kept running", async () => {
    const acc = uid("acc");
    const out = await inDO(acc, async (o, { clock }) => {
      await o.ingest([msg(acc, heartbeat("proofsource-api-api"), T0 - MIN)]);
      const r = await o.ingest([msg(acc, ecs("STOPPED"))]);
      const id = r.opened[0] ?? "";
      clock.t = T0 + 30_000;
      await o.ingest([msg(acc, heartbeat("proofsource-api-api"), clock.t)]);
      const stillOpen = (await o.getProblem(id))?.state;
      clock.t = T0 + 20 * MIN;
      await o.ingest([msg(acc, heartbeat("proofsource-api-api"), clock.t)]);
      return { stillOpen, after: await o.getProblem(id), timeline: (await o.problemTimeline(id)).map((t) => t.text) };
    });
    expect(out.stillOpen).toBe("open");
    expect(out.after?.state).toBe("resolved");
    expect(out.timeline.at(-1)).toBe("proofsource-api-api is running again");
  });

  it("resolves at once when an alarm on the service goes OK, and only that service's stopped task", async () => {
    const acc = uid("acc");
    const out = await inDO(acc, async (o, { clock }) => {
      const a = await o.ingest([msg(acc, ecs("STOPPED"))]);
      const b = await o.ingest([msg(acc, ecs("STOPPED", "billing-worker"))]);
      const err = await o.ingest([msg(acc, event({ service: "proofsource-api-api" }))]);
      clock.t = T0 + MIN;
      await o.ingest([msg(acc, alarmOk({ service: "proofsource-api-api" }), clock.t)]);
      return {
        a: (await o.getProblem(a.opened[0] ?? ""))?.state,
        b: (await o.getProblem(b.opened[0] ?? ""))?.state,
        err: (await o.getProblem(err.opened[0] ?? ""))?.state,
      };
    });
    expect(out).toEqual({ a: "resolved", b: "open", err: "open" });
  });

  it("follows ingest's tags.kind for a stopped task", async () => {
    const acc = uid("acc");
    const out = await inDO(acc, async (o, { clock }) => {
      const r = await o.ingest([
        msg(
          acc,
          event({
            type: "custom",
            service: "proofsource-api-api",
            route: undefined,
            severity: "wake",
            title: "proofsource-api-api task stopped",
            error: undefined,
            tags: { kind: "task_stopped", service_platform: "ecs" },
          }),
        ),
      ]);
      clock.t = T0 + MIN;
      await o.ingest([msg(acc, running(), clock.t)]);
      clock.t = T0 + 12 * MIN;
      await o.alarm();
      return o.getProblem(r.opened[0] ?? "");
    });
    expect(out?.state).toBe("resolved");
  });

  it("never treats an error tagged as a running task as a recovery", async () => {
    const acc = uid("acc");
    const out = await inDO(acc, async (o) => ({
      r: await o.ingest([msg(acc, event({ tags: { kind: "task_running" } }))]),
      signals: await o.serviceActivity("prj_shop", ["shop"]),
    }));
    expect(out.r.opened).toHaveLength(1);
    expect(out.signals[0]?.kind).toBe("error");
  });
});
