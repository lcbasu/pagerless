import { describe, expect, it } from "vitest";
import { alarmCount, detect, goEvery, readWrangler, stripJsonc } from "./detect.js";
import { diskRepo, memoryRepo } from "./repo.js";
import { multiplicity, strAttr, tfBlocks, topLevel } from "./terraform.js";
import { FIXTURE } from "./testing.js";

describe("detect: the proofsource-like fixture", () => {
  const d = detect(diskRepo(FIXTURE), "proofsource");

  it("finds every service, its framework, entry and where it runs", () => {
    expect(d.units.map((u) => [u.name, u.runtime, u.framework, u.entry, u.deploy])).toEqual([
      [
        "api",
        "go",
        "gin",
        "cmd/api/main.go",
        {
          kind: "ecs",
          service: "proofsource-api",
          taskDefinition: "aws_ecs_task_definition.api",
          names: ["proofsource-api", "api"],
        },
      ],
      [
        "worker",
        "go",
        "temporal",
        "cmd/worker/main.go",
        {
          kind: "ecs",
          service: "proofsource-worker",
          taskDefinition: "aws_ecs_task_definition.worker",
          names: ["proofsource-worker", "worker"],
        },
      ],
      ["edge", "cloudflare", "workers", "edge/src/index.ts", { kind: "cloudflare-worker", name: "proofsource-edge" }],
      ["ingest_orders", "python", "lambda", null, { kind: "lambda", functions: ["proofsource-ingest-orders"] }],
      ["nightly_report", "python", "lambda", null, { kind: "lambda", functions: ["proofsource-nightly-report"] }],
      ["shopify-app", "node", "react-router (Shopify app)", "shopify-app/app/entry.server.tsx", { kind: "local" }],
      [
        "proofsource-web",
        "cloudflare",
        "pages",
        "web/functions/_middleware.ts",
        { kind: "cloudflare-pages", project: "proofsource-web" },
      ],
    ]);
  });

  it("counts alarms through for_each, and the topics they notify", () => {
    expect(alarmCount(d)).toEqual({ n: 4, approx: false });
    expect(d.topics.map((t) => t.name)).toEqual(["proofsource-alerts", "proofsource-critical"]);
    expect(d.alarms.find((a) => a.resource.endsWith("api_5xx"))?.topics).toEqual(["critical"]);
  });

  it("finds scheduled jobs in Terraform, wrangler crons and Temporal schedules; not event rules", () => {
    expect(d.jobs.map((j) => [j.name, j.schedule, j.source])).toEqual([
      ["proofsource-nightly-report", "cron(0 2 * * ? *)", "aws-scheduler"],
      ["proofsource-sync-catalog", "rate(1 hour)", "aws-scheduler"],
      ["proofsource-weekly-cleanup", "cron(0 4 ? * SUN *)", "eventbridge"],
      ["proofsource-edge-cron-1", "*/15 * * * *", "wrangler"],
      ["proofsource-edge-cron-2", "0 3 * * *", "wrangler"],
      ["reconcile-payouts", "0 */6 * * *", "temporal"],
      ["expire-drafts", "every 30 minutes", "temporal"],
    ]);
  });

  it("knows the Terraform folder, region and each task's execution role", () => {
    expect(d.tfDir).toBe("infra");
    expect(d.awsRegion).toBe("us-east-1");
    expect(d.ecs.map((t) => [t.resource, t.container, t.executionRole])).toEqual([
      ["aws_ecs_task_definition.api", "api", "ecs_execution"],
      ["aws_ecs_task_definition.worker", "worker", "ecs_execution"],
    ]);
  });
});

describe("detect: other shapes", () => {
  it("Next.js gets instrumentation.ts (in src/ when the app lives there); Vercel is noticed", () => {
    const d = detect(
      memoryRepo({
        "package.json": JSON.stringify({ dependencies: { next: "15", react: "19" } }),
        "tsconfig.json": "{}",
        "src/app/page.tsx": "export default function P() {}",
        "vercel.json": "{}",
      }),
      "shop",
    );
    expect(d.units).toEqual([
      {
        name: "shop",
        dir: ".",
        runtime: "node",
        framework: "next",
        entry: "src/instrumentation.ts",
        deploy: { kind: "vercel" },
      },
    ]);
  });

  it("Express: the start script's source file, not the built one", () => {
    const d = detect(
      memoryRepo({
        "api/package.json": JSON.stringify({
          scripts: { start: "node dist/server.js" },
          dependencies: { express: "5" },
        }),
        "api/src/server.ts": "import express from 'express';",
      }),
      "r",
    );
    expect(d.units[0]).toMatchObject({ name: "api", framework: "express", entry: "api/src/server.ts" });
  });

  it("ignores libraries, node_modules-like folders and a repo with nothing to run", () => {
    const d = detect(memoryRepo({ "package.json": JSON.stringify({ dependencies: { lodash: "4" } }) }), "lib");
    expect(d.units).toEqual([]);
  });

  it("names duplicate deployed services apart", () => {
    const d = detect(
      memoryRepo({
        "a/api/go.mod": "module x/api\n",
        "a/api/main.go": 'package main\nimport "net/http"\nfunc main() {\n}\n',
        "b/api/go.mod": "module y/api\n",
        "b/api/main.go": "package main\nfunc main() {\n}\n",
        "a/api/Dockerfile": 'FROM scratch\nENTRYPOINT ["/app/api"]\n',
        "b/api/Dockerfile": 'FROM scratch\nENTRYPOINT ["/app/api"]\n',
      }),
      "r",
    );
    expect(d.units.map((u) => u.name)).toEqual(["api", "api-2"]);
  });
});

describe("parsers", () => {
  it("reads wrangler.toml, including [triggers] crons", () => {
    const repo = memoryRepo({
      "wrangler.toml":
        'name = "w"\nmain = "src/index.ts"\n\n[triggers]\ncrons = ["0 * * * *", "*/5 * * * *"]\n\n[vars]\nname = "not-this"\n',
    });
    expect(readWrangler(repo, "wrangler.toml")).toEqual({
      name: "w",
      main: "src/index.ts",
      pages_build_output_dir: undefined,
      crons: ["0 * * * *", "*/5 * * * *"],
    });
  });

  it("strips JSONC comments and trailing commas, never inside strings", () => {
    expect(JSON.parse(stripJsonc('{ "a": "http://x // y", /* c */ "b": [1,], }'))).toEqual({
      a: "http://x // y",
      b: [1],
    });
  });

  it("reads Terraform blocks, top-level attributes only, and literal for_each sizes", () => {
    const tf = `resource "aws_scheduler_schedule" "s" {
  name = "outer"
  schedule_expression = "rate(5 minutes)" # every 5
  target {
    name = "inner"
  }
  tags = { name = "tag" }
}
`;
    const [b] = tfBlocks("x.tf", tf);
    expect(b?.type).toBe("aws_scheduler_schedule");
    expect(strAttr(b?.body ?? "", "name")).toBe("outer");
    expect(topLevel(b?.body ?? "")).not.toContain("inner");
    expect(multiplicity('for_each = toset(["a", "b", "c"])')).toEqual({ n: 3, approx: false });
    expect(multiplicity("for_each = var.alarms")).toEqual({ n: 1, approx: true });
    expect(multiplicity("count = 5")).toEqual({ n: 5, approx: false });
  });

  it("says Temporal intervals in words", () => {
    expect(goEvery("30 * time.Minute")).toBe("every 30 minutes");
    expect(goEvery("time.Hour")).toBe("every 1 hour");
    expect(goEvery("cfg.Every")).toBeNull();
  });
});
