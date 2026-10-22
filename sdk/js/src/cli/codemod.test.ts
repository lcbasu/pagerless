import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  addAutoImport,
  addDependency,
  addGoImports,
  changes,
  ecsSecret,
  gitIgnores,
  goMain,
  nextInstrumentation,
  wrapWorkerExport,
} from "./codemod.js";
import { detect } from "./detect.js";
import { unifiedDiff } from "./diff.js";
import { diskRepo, memoryRepo, type Repo } from "./repo.js";
import { FIXTURE } from "./testing.js";

/** The fixture with a plan's edits applied, in memory. */
function applied(repo: Repo, edits: Array<{ path: string; after: string }>): Repo {
  const files: Record<string, string> = {};
  for (const f of repo.files) files[f] = repo.read(f) ?? "";
  for (const e of edits) files[e.path] = e.after;
  return memoryRepo(files);
}

const OPTS = { projectSlug: "proofsource" };

describe("connect's edits on the fixture", () => {
  const repo = diskRepo(FIXTURE);
  const first = changes(repo, detect(repo, "proofsource"), OPTS);

  it("touches only what it must, nothing by hand", () => {
    expect(first.manual).toEqual([]);
    expect(first.edits.map((e) => e.path).sort()).toEqual([
      "cmd/api/main.go",
      "cmd/worker/main.go",
      "edge/package.json",
      "edge/src/index.ts",
      "infra/ecs.tf",
      "infra/pagerless.tf",
      "shopify-app/app/entry.server.tsx",
      "shopify-app/package.json",
      "web/functions/_middleware.ts",
      "web/package.json",
    ]);
  });

  it("is idempotent: running again on the result changes nothing", () => {
    const after = applied(repo, first.edits);
    const second = changes(after, detect(after, "proofsource"), OPTS);
    expect(second.edits.map((e) => unifiedDiff(e.path, e.before, e.after))).toEqual([]);
    expect(second.manual).toEqual([]);
  });

  it("gives both ECS tasks the key from SSM, in one file edit", () => {
    const ecs = first.edits.find((e) => e.path === "infra/ecs.tf")?.after ?? "";
    expect(ecs.match(/PAGERLESS_KEY/g)).toHaveLength(2);
    expect(ecs).toContain('{ name = "TEMPORAL_API_KEY"');
  });

  it("never writes the key into Terraform: subscriptions read it from SSM at apply time", () => {
    const tf = first.edits.find((e) => e.path === "infra/pagerless.tf")?.after ?? "";
    expect(tf).toContain('data "aws_ssm_parameter" "pagerless_key"');
    expect(tf).not.toMatch(/pl_(live|pub)_/);
    for (const m of tf.matchAll(/endpoint\s*=\s*"([^"]*)"/g))
      expect(m[1]).toContain("data.aws_ssm_parameter.pagerless_key.value");
  });

  it("watches each scheduled EventBridge rule with alarms: failed runs, and missed runs for frequent ones", () => {
    const tf = first.edits.find((e) => e.path === "infra/pagerless.tf")?.after ?? "";
    expect(tf).toContain('resource "aws_sns_topic" "pagerless"');
    expect(tf).toMatch(/metric_name\s+= "FailedInvocations"/);
    expect(tf).toMatch(/dimensions\s+= \{ RuleName = aws_cloudwatch_event_rule\.[\w-]+\.name \}/);
  });

  it("writes Go that gofmt leaves alone (when Go is installed)", (ctx) => {
    let gofmt = "";
    try {
      gofmt = execFileSync("which", ["gofmt"]).toString().trim();
    } catch {
      ctx.skip();
    }
    const dir = mkdtempSync(join(tmpdir(), "pl-gofmt-"));
    for (const e of first.edits.filter((x) => x.path.endsWith(".go"))) {
      const f = join(dir, e.path.replaceAll("/", "_"));
      writeFileSync(f, e.after);
      expect(execFileSync(gofmt, ["-l", f]).toString(), e.path).toBe("");
    }
  });
});

describe("codemods", () => {
  it("auto import goes first, after a shebang and 'use' directives", () => {
    expect(addAutoImport('#!/usr/bin/env node\n"use strict";\nconst x = 1;\n')).toBe(
      '#!/usr/bin/env node\n"use strict";\nimport "pagerless/auto";\nconst x = 1;\n',
    );
    expect(addAutoImport("const a = require('a');\n", true)).toBe(
      "require(\"pagerless/auto\");\nconst a = require('a');\n",
    );
    const once = addAutoImport("import x from 'x';\n");
    expect(addAutoImport(once)).toBe(once);
  });

  it("Next instrumentation: new file, existing register(), or by hand when unclear", () => {
    expect(nextInstrumentation(null)).toBe('export { register, onRequestError } from "pagerless/next";\n');
    const existing = "export async function register() {\n  await setupOtel();\n}\n";
    expect(nextInstrumentation(existing)).toBe(
      'import { register as registerPagerless } from "pagerless/next";\n\nexport async function register() {\n  await registerPagerless();\n  await setupOtel();\n}\n\nexport { onRequestError } from "pagerless/next";\n',
    );
    expect(nextInstrumentation("export const register = () => {};\n")).toBeNull();
  });

  it("wraps a Worker's export (object, satisfies, identifier); classes are left to a person", () => {
    expect(wrapWorkerExport("export default app;\n")).toBe(
      'import { withPagerless } from "pagerless";\n\nexport default withPagerless(app);\n',
    );
    expect(wrapWorkerExport('import { Hono } from "hono";\nconst app = new Hono();\nexport default app\n')).toBe(
      'import { Hono } from "hono";\nimport { withPagerless } from "pagerless";\nconst app = new Hono();\nexport default withPagerless(app);\n',
    );
    const obj = "export default {\n  fetch() { return new Response(`}`); },\n};\n";
    expect(wrapWorkerExport(obj)).toBe(
      'import { withPagerless } from "pagerless";\n\nexport default withPagerless({\n  fetch() { return new Response(`}`); },\n});\n',
    );
    expect(wrapWorkerExport("export default class extends WorkerEntrypoint {}\n")).toBeNull();
  });

  it("adds the dependency in the file's own style", () => {
    expect(addDependency('{\n  "dependencies": {\n    "a": "1",\n    "z": "1"\n  }\n}\n', "pagerless", "^0.1.0")).toBe(
      '{\n  "dependencies": {\n    "a": "1",\n    "pagerless": "^0.1.0",\n    "z": "1"\n  }\n}\n',
    );
    expect(addDependency('{\n  "dependencies": {\n    "a": "1"\n  }\n}\n', "pagerless", "^1")).toBe(
      '{\n  "dependencies": {\n    "a": "1",\n    "pagerless": "^1"\n  }\n}\n',
    );
    expect(addDependency('{\n\t"name": "x"\n}\n', "pagerless", "^1")).toBe(
      '{\n\t"name": "x",\n\t"dependencies": {\n\t\t"pagerless": "^1"\n\t}\n}\n',
    );
    expect(addDependency('{ "devDependencies": { "pagerless": "^1" } }', "pagerless", "^1")).toBe(
      '{ "devDependencies": { "pagerless": "^1" } }',
    );
    expect(addDependency("{ not json", "pagerless", "^1")).toBeNull();
  });

  it("Go imports: inserted only (a single import stays, a new block follows it), nothing added twice", () => {
    expect(
      addGoImports('package main\n\nimport "fmt"\n\nfunc main() {}\n', ["context", "github.com/lcbasu/pagerless-go"]),
    ).toBe(
      'package main\n\nimport "fmt"\nimport (\n\t"context"\n\n\tpagerless "github.com/lcbasu/pagerless-go"\n)\n\nfunc main() {}\n',
    );
    // An unsorted block keeps its order; new lines go in without moving any.
    expect(addGoImports('package main\n\nimport (\n\t"os"\n\t"fmt"\n)\n', ["context"])).toBe(
      'package main\n\nimport (\n\t"context"\n\t"os"\n\t"fmt"\n)\n',
    );
    const once = addGoImports('package main\n\nimport (\n\t"os"\n)\n', ["os"]);
    expect(once).toBe('package main\n\nimport (\n\t"os"\n)\n');
  });

  it("Go: wraps http.ListenAndServe's handler; asks a person when there's no handler to wrap", () => {
    const src = 'package main\n\nimport "net/http"\n\nfunc main() {\n\thttp.ListenAndServe(":8080", mux)\n}\n';
    expect(goMain(src, "net/http").text).toContain('http.ListenAndServe(":8080", pagerless.Middleware(mux))');
    const nil = 'package main\n\nimport "net/http"\n\nfunc main() {\n\thttp.ListenAndServe(":8080", nil)\n}\n';
    expect(goMain(nil, "net/http").manual).toMatch(/pagerless\.Middleware/);
  });

  it("ECS: adds a secrets list when the container has none", () => {
    const tf = `resource "aws_ecs_task_definition" "t" {
  container_definitions = jsonencode([
    {
      name = "app"
    }
  ])
}
`;
    const out = ecsSecret(tf, {
      resource: "aws_ecs_task_definition.t",
      family: null,
      service: null,
      executionRole: null,
      executionRoleArn: null,
      container: "app",
      file: "x.tf",
    });
    expect(out).toContain(
      '      secrets = [\n        { name = "PAGERLESS_KEY", valueFrom = data.aws_ssm_parameter.pagerless_key.arn },\n      ]\n    }',
    );
    expect(
      ecsSecret(out ?? "", {
        resource: "aws_ecs_task_definition.t",
        family: null,
        service: null,
        executionRole: null,
        executionRoleArn: null,
        container: "app",
        file: "x.tf",
      }),
    ).toBe(out);
  });

  it("knows when a key file is git-ignored", () => {
    const repo = memoryRepo({ ".gitignore": "node_modules\n.env*.local\n", "app/.gitignore": "" });
    expect(gitIgnores(repo, "app/.env.local")).toBe(true);
    expect(gitIgnores(memoryRepo({ ".gitignore": "dist\n" }), ".env.local")).toBe(false);
  });
});

describe("ecsSecret never replaces the container's own secrets (proofsource api/worker outage, 0.2.8)", () => {
  const task = {
    resource: "aws_ecs_task_definition.worker",
    family: null,
    service: null,
    executionRole: null,
    executionRoleArn: null,
    container: "worker",
    file: "ecs.tf",
  };
  const tf = (secrets: string) => `resource "aws_ecs_task_definition" "worker" {
  container_definitions = jsonencode([{
    name = "worker"
    environment = concat([
      { name = "A", value = "1" },
    ], local.env)
    ${secrets}
    logConfiguration = {
      logDriver = "awslogs"
    }
  }])
}
`;
  const count = (t: string) => (t.match(/\bsecrets\s*=/g) ?? []).length;

  it("adds the key inside secrets = concat([...], ...), keeping every other secret", () => {
    const before = tf(`secrets = concat([
      { name = "SECRETBOX", valueFrom = "\${local.shared}:SECRETBOX::" },
    ], local.more)`);
    const after = ecsSecret(before, task) ?? "";
    expect(count(after)).toBe(1);
    expect(after).toContain('{ name = "SECRETBOX"');
    expect(after).toMatch(/secrets = concat\(\[\n\s+\{ name = "PAGERLESS_KEY"/);
    expect(after).toContain("], local.more)");
  });

  it("wraps a reference: secrets = local.x becomes concat(local.x, [key])", () => {
    const after = ecsSecret(tf("secrets = local.worker_secrets"), task) ?? "";
    expect(count(after)).toBe(1);
    expect(after).toContain(
      'secrets = concat(local.worker_secrets, [{ name = "PAGERLESS_KEY", valueFrom = data.aws_ssm_parameter.pagerless_key.arn }])',
    );
  });

  it("leaves anything else to a person rather than adding a second secrets key", () => {
    expect(ecsSecret(tf("secrets = var.on ? local.a : local.b"), task)).toBeNull();
  });

  it("still adds a secrets key when the container has none (and ignores one nested deeper)", () => {
    const after = ecsSecret(tf(""), task) ?? "";
    expect(count(after)).toBe(1);
    expect(after).toContain('{ name = "PAGERLESS_KEY"');
  });
});
