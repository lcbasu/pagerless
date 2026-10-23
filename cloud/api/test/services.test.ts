import {
  Activity,
  type CheckInView,
  type CliReport,
  ServiceActivityView,
  type ServiceFacts,
  type ServiceSignal,
  ServicesView,
} from "@pagerless/schema";
import { describe, expect, it } from "vitest";
import { depsFromEnv } from "../src/env.js";
import { activityLimit, connectReportFor, findService } from "../src/routes/services.js";
import { email, harness } from "./harness.js";

type H = ReturnType<typeof harness>;

async function project(h: H, name = "proofsource"): Promise<string> {
  const r = await h.req("POST", "/v1/projects", { json: { name } });
  expect(r.status).toBe(201);
  return ((await r.json()) as { project: { id: string } }).project.id;
}

/** What `npx pagerless connect` reports for proofsource: an ECS api and a worker. */
function proofsourceReport(projectId: string): CliReport {
  return {
    projectId,
    units: [
      { name: "api", runtime: "go", framework: "gin", deploy: { kind: "ecs", names: ["proofsource-api-api"] } },
      { name: "worker", runtime: "go", framework: null, deploy: { kind: "ecs", names: ["proofsource-worker"] } },
    ],
    services: 2,
    alarms: 3,
    jobs: 1,
  };
}

async function putReport(h: H, accountId: string, report: CliReport, at: number, projectId = report.projectId) {
  await depsFromEnv(h.env).directory.putCliReport({
    accountId,
    projectId,
    repo: "proofsource",
    report: JSON.stringify(report),
    at,
  });
}

function fact(projectId: string, service: string, o: Partial<ServiceFacts> = {}): ServiceFacts {
  return {
    projectId,
    service,
    firstAt: 1_000,
    lastAt: 2_000,
    lastKind: "task_stopped",
    openProblems: 0,
    signals24h: 1,
    platform: "ecs",
    watchedBy: [],
    heartbeat: null,
    ...o,
  };
}

function job(projectId: string, slug: string, o: Partial<CheckInView> = {}): CheckInView {
  return {
    projectId,
    slug,
    name: slug,
    expectEverySeconds: 3600,
    cron: null,
    tz: null,
    graceSeconds: 300,
    level: "tell",
    editedInApp: false,
    paused: false,
    createdAt: 0,
    lastAt: 5_000,
    lastStatus: "ok",
    lastDurationMs: 10,
    nextDueAt: null,
    state: "ok",
    problemId: null,
    ...o,
  };
}

function signal(projectId: string, id: number, service: string, at: number): ServiceSignal & { projectId: string } {
  return {
    projectId,
    id,
    at,
    service,
    env: "production",
    kind: "task_stopped",
    title: "Task stopped",
    level: null,
    count: 1,
    tags: {},
    problemId: null,
  };
}

describe("GET /v1/projects/:id/services", () => {
  it("needs a signed-in account", async () => {
    const h = harness();
    expect((await h.req("GET", "/v1/projects/prj_x/services")).status).toBe(401);
    expect((await h.req("GET", "/v1/projects/prj_x/services/api/activity")).status).toBe(401);
  });

  it("is 404 for an unknown app and for another account's app", async () => {
    const h = harness();
    await h.signIn(email());
    const theirs = await project(h);
    await h.signIn(email("sam"));
    for (const path of ["/v1/projects/prj_nope/services", `/v1/projects/${theirs}/services`]) {
      const r = await h.req("GET", path);
      expect(r.status).toBe(404);
      expect(await r.text()).toContain("We couldn't find this app.");
    }
    expect((await h.req("GET", `/v1/projects/${theirs}/services/api/activity`)).status).toBe(404);
  });

  it("is empty before any signal, connect or job", async () => {
    const h = harness();
    await h.signIn(email());
    const prj = await project(h);
    expect(ServicesView.parse(await (await h.req("GET", `/v1/projects/${prj}/services`)).json())).toEqual({
      services: [],
      connectedAt: null,
    });
  });

  it("merges the connect report's units, core's facts under ECS names, and scheduled jobs", async () => {
    const h = harness();
    const me = await h.signIn(email());
    const prj = await project(h);
    await putReport(h, me.accountId, proofsourceReport(prj), 1_700_000_000_000);
    me.acc.facts = [
      fact(prj, "proofsource-api-api", {
        lastAt: 9_000,
        openProblems: 1,
        signals24h: 4,
        watchedBy: [{ kind: "alarm", name: "api-5xx" }],
      }),
      fact(prj, "mailer", { platform: "lambda", lastAt: 3_000 }),
      fact("prj_other", "elsewhere"),
    ];
    me.acc.checkIns = [job(prj, "nightly-backup", { name: "Nightly backup", state: "late" }), job("prj_other", "x")];

    const r = await h.req("GET", `/v1/projects/${prj}/services`);
    expect(r.status).toBe(200);
    const view = ServicesView.parse(await r.json());
    expect(view.connectedAt).toBe(1_700_000_000_000);
    expect(view.services.map((s) => s.name)).toEqual(["api", "Nightly backup", "mailer", "worker"]);
    const [api, backup, mailer, worker] = view.services;
    expect(api).toMatchObject({
      keys: ["api", "proofsource-api-api"],
      runsOn: "ecs",
      runtime: "Go · Gin · ECS",
      status: "failing",
      lastSignalAt: 9_000,
      openProblems: 1,
      signals24h: 4,
      watchedBy: [{ kind: "alarm", name: "api-5xx" }],
      fromConnect: true,
    });
    expect(backup).toMatchObject({ keys: ["job:nightly-backup"], runsOn: "jobs", status: "failing", openProblems: 1 });
    expect(mailer).toMatchObject({ runsOn: "lambda", status: "ok", fromConnect: false });
    expect(worker).toMatchObject({ status: "none", lastSignalAt: null, fromConnect: true });
  });

  it("ignores a stored report that names another app or no longer reads as a report", async () => {
    const h = harness();
    const me = await h.signIn(email());
    const prj = await project(h);
    await putReport(h, me.accountId, proofsourceReport("prj_someone_else"), 1_000, prj);
    const view = ServicesView.parse(await (await h.req("GET", `/v1/projects/${prj}/services`)).json());
    expect(view).toEqual({ services: [], connectedAt: null });

    const directory = depsFromEnv(h.env).directory;
    await directory.putCliReport({ accountId: me.accountId, projectId: prj, repo: null, report: "{nope", at: 2 });
    expect(await connectReportFor(directory, me.accountId, prj)).toBeNull();
  });

  it("is a plain upstream error when core can't answer", async () => {
    const h = harness();
    const me = await h.signIn(email());
    const prj = await project(h);
    me.acc.serviceFacts = async () => {
      throw new Error("core down");
    };
    const r = await h.req("GET", `/v1/projects/${prj}/services`);
    expect(r.status).toBeGreaterThanOrEqual(500);
    expect(await r.text()).toContain("We couldn't load this app's services right now.");
  });
});

describe("GET /v1/projects/:id/services/:name/activity", () => {
  it("reads every name the unit's signals arrive under, newest first, with the default limit", async () => {
    const h = harness();
    const me = await h.signIn(email());
    const prj = await project(h);
    await putReport(h, me.accountId, proofsourceReport(prj), 1_000);
    me.acc.facts = [fact(prj, "proofsource-api-api")];
    me.acc.activity = [
      signal(prj, 1, "proofsource-api-api", 100),
      signal(prj, 2, "api", 200),
      signal(prj, 3, "proofsource-worker", 300),
      signal("prj_other", 4, "api", 400),
    ];
    const r = await h.req("GET", `/v1/projects/${prj}/services/API/activity`);
    expect(r.status).toBe(200);
    const view = ServiceActivityView.parse(await r.json());
    expect(view.service.name).toBe("api");
    expect(view.signals.map((s) => s.id)).toEqual([2, 1]);
    expect(me.acc.activityCalls.at(-1)).toEqual({
      projectId: prj,
      services: ["api", "proofsource-api-api"],
      limit: Activity.readDefault,
    });
  });

  it("clamps the limit", async () => {
    const h = harness();
    const me = await h.signIn(email());
    const prj = await project(h);
    me.acc.facts = [fact(prj, "mailer")];
    for (const [q, want] of [
      ["?limit=5", 5],
      ["?limit=100000", Activity.readMax],
      ["?limit=0", 1],
      ["?limit=-3", 1],
      ["?limit=abc", Activity.readDefault],
    ] as const) {
      expect((await h.req("GET", `/v1/projects/${prj}/services/mailer/activity${q}`)).status).toBe(200);
      expect(me.acc.activityCalls.at(-1)?.limit, q).toBe(want);
    }
  });

  it("finds a job by its plain name and is 404 in plain words for an unknown service", async () => {
    const h = harness();
    const me = await h.signIn(email());
    const prj = await project(h);
    me.acc.checkIns = [job(prj, "nightly-backup", { name: "Nightly backup" })];
    expect((await h.req("GET", `/v1/projects/${prj}/services/nightly%20backup/activity`)).status).toBe(200);
    expect(me.acc.activityCalls.at(-1)?.services).toEqual(["job:nightly-backup", "Nightly backup"]);
    const r = await h.req("GET", `/v1/projects/${prj}/services/ghost/activity`);
    expect(r.status).toBe(404);
    expect(await r.text()).toContain("We couldn't find this service in this app.");
  });
});

describe("services helpers", () => {
  it("activityLimit defaults and clamps", () => {
    expect(activityLimit(undefined)).toBe(Activity.readDefault);
    expect(activityLimit("")).toBe(Activity.readDefault);
    expect(activityLimit("7.9")).toBe(7);
    expect(activityLimit("9999")).toBe(Activity.readMax);
  });
  it("findService matches the name first, then any key, ignoring case", () => {
    const base = {
      runsOn: "ecs" as const,
      runtime: null,
      status: "none" as const,
      lastSignalAt: null,
      openProblems: 0,
      signals24h: 0,
      watchedBy: [],
      fromConnect: true,
    };
    const list = [
      { ...base, name: "api", keys: ["api", "proofsource-api-api"] },
      { ...base, name: "worker", keys: ["worker"] },
    ];
    expect(findService(list, "Proofsource-API-api")?.name).toBe("api");
    expect(findService(list, "WORKER")?.name).toBe("worker");
    expect(findService(list, "nope")).toBeNull();
  });
});
