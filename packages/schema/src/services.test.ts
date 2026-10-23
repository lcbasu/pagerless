import { describe, expect, it } from "vitest";
import { CliReport } from "./cli.js";
import { mergeServices, runsOnOfUnit, runtimeText, type ServiceFacts, serviceLabel } from "./services.js";
import { Problem } from "./wire.js";

const facts = (f: Partial<ServiceFacts> & { service: string }): ServiceFacts => ({
  projectId: "prj_1",
  firstAt: 1,
  lastAt: 10,
  lastKind: null,
  openProblems: 0,
  signals24h: 1,
  platform: null,
  watchedBy: [],
  heartbeat: null,
  ...f,
});

describe("services catalog", () => {
  it("names what a unit runs on in plain words", () => {
    const api = { runtime: "go" as const, framework: "gin", deploy: { kind: "ecs", names: ["proofsource-api-api"] } };
    expect(runtimeText(api)).toBe("Go · Gin · ECS");
    expect(runsOnOfUnit(api)).toBe("ecs");
    expect(runsOnOfUnit({ runtime: "node", framework: "browser extension", deploy: undefined })).toBe("browser");
    expect(runsOnOfUnit({ runtime: "node", framework: "swift (swiftui)" })).toBe("device");
    expect(
      runsOnOfUnit({ runtime: "cloudflare", framework: "workers", deploy: { kind: "cloudflare-worker", names: [] } }),
    ).toBe("cloudflare");
  });

  it("puts signals under a unit's deploy name on that unit", () => {
    const views = mergeServices({
      units: [
        { name: "api", runtime: "go", framework: "gin", deploy: { kind: "ecs", names: ["proofsource-api-api"] } },
        { name: "web", runtime: "node", framework: "next", deploy: { kind: "vercel", names: [] } },
      ],
      facts: [
        facts({
          service: "proofsource-api-api",
          lastAt: 50,
          openProblems: 1,
          watchedBy: [{ kind: "alarm", name: "api-5xx" }],
        }),
        facts({ service: "api", lastAt: 40, heartbeat: { lastAt: 40, online: true } }),
        facts({ service: "ecs", platform: "aws", lastAt: 5 }),
      ],
      jobs: [{ slug: "nightly", name: "Nightly backup", state: "late", lastAt: 3 }],
    });
    expect(views.map((v) => [v.name, v.status])).toEqual([
      ["api", "failing"],
      ["Nightly backup", "failing"],
      ["ecs", "ok"],
      ["web", "none"],
    ]);
    const api = views[0];
    expect(api?.keys).toEqual(["api", "proofsource-api-api"]);
    expect(api?.lastSignalAt).toBe(50);
    expect(api?.runtime).toBe("Go · Gin · ECS");
    expect(api?.watchedBy).toEqual([{ kind: "alarm", name: "api-5xx" }]);
    expect(views.find((v) => v.name === "Nightly backup")?.keys).toEqual(["job:nightly"]);
    expect(views.find((v) => v.name === "ecs")?.runsOn).toBe("aws");
  });

  it("says silent when heartbeats stopped and nothing is open", () => {
    const [v] = mergeServices({
      units: [],
      facts: [facts({ service: "worker", heartbeat: { lastAt: 1, online: false } })],
      jobs: [],
    });
    expect(v?.status).toBe("silent");
  });

  it("labels job keys", () => {
    expect(serviceLabel("job:nightly")).toBe("nightly (job)");
    expect(serviceLabel("api")).toBe("api");
  });

  it("stays backward compatible: reports without deploy and problems without service still parse", () => {
    expect(
      CliReport.parse({
        projectId: "p",
        units: [{ name: "api", runtime: "go", framework: null }],
        services: 1,
        alarms: 0,
        jobs: 0,
      }).units[0]?.deploy,
    ).toBeUndefined();
    const r = CliReport.parse({
      projectId: "p",
      units: [{ name: "api", runtime: "go", framework: "gin", deploy: { kind: "ecs" } }],
      services: 1,
      alarms: 0,
      jobs: 0,
    });
    expect(r.units[0]?.deploy).toEqual({ kind: "ecs", names: [] });
    const p = {
      id: "prb_1",
      projectId: "p",
      key: "k",
      title: "t",
      state: "open",
      decision: { level: "tell", confidence: 1, decidedBy: "rules", reason: "r", floor: null },
      diagnosis: null,
      eventCount: 1,
      openedAt: 1,
      lastSeenAt: 1,
      ackedAt: null,
      ackedBy: null,
      resolvedAt: null,
      summary: null,
    };
    expect(Problem.parse(p).service).toBeUndefined();
    expect(Problem.parse({ ...p, service: "api" }).service).toBe("api");
  });
});
