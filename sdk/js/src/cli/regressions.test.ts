import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { CliDeploy, CliReport } from "@pagerless/schema/cli";
import { describe, expect, it } from "vitest";
import { addBrowserInit, chainPagesMiddleware, changes, GO_MODULE, goMain } from "./codemod.js";
import { buildReport, reportDeploy } from "./connect.js";
import { detect } from "./detect.js";
import { unifiedDiff } from "./diff.js";
import { buildPlan, renderPlan, style } from "./plan.js";
import { diskRepo, memoryRepo } from "./repo.js";
import { GIN_TEMPORAL, MONO } from "./testing.js";

/** Regressions from the first real run (`npx pagerless connect --dry-run` in proofsource, 22 Oct 2026). */

function bigGoMain(): string {
  const l = [
    "package main",
    "",
    "import (",
    '\t"log"',
    '\t"net/http"',
    ")",
    "",
    "// Handler: documented below, not this line.",
  ];
  for (const blk of ["EnvPublicFormOrigins", "EnvStatusSourceURL", "EnvVercel", "EnvDataForSEO", "EnvOpenAIKey"]) {
    l.push("", `// ${blk}: settings ops reads here.`, "const (");
    for (let i = 0; i < 480; i++) l.push(`\t// ${blk}${i}: what it does.`, `\t${blk}${i} = "X_${i}"`);
    l.push(")");
  }
  l.push(
    "",
    "func main() {",
    "\trouter := http.NewServeMux()",
    "\tsrv := &http.Server{",
    '\t\tAddr:    ":8080",',
    "\t\tHandler: router,",
    "\t}",
    "\tlog.Fatal(srv.ListenAndServe())",
    "}",
  );
  l.push("", "func other() *http.Server {", "\treturn &http.Server{Handler: http.NotFoundHandler()}", "}", "");
  return l.join("\n");
}

describe("1. the Go codemod only inserts (never re-prints a file)", () => {
  it("a ~5,000-line main with long commented const blocks: ~10 added lines, the rest byte-identical", () => {
    const before = bigGoMain();
    expect(before.split("\n").length).toBeGreaterThan(4800);
    const { text: after } = goMain(before, "net/http");
    const diff = unifiedDiff("cloud/api/main.go", before, after).split("\n");
    const added = diff.filter((x) => x.startsWith("+") && !x.startsWith("+++"));
    const removed = diff.filter((x) => x.startsWith("-") && !x.startsWith("---"));
    // 3 imports and a group break, Init plus a bounded flush on exit (6), the handler wrap.
    expect(added.length).toBeLessThanOrEqual(11);
    // The only changed line is the handler, wrapped.
    expect(removed).toEqual(["-\t\tHandler: router,"]);
    expect(added).toContain("+\t\tHandler: pagerless.Middleware(router),");
    // Every original line is still there, in order, unchanged (the handler line only gains its wrap).
    const lines = after.split("\n");
    const orig = before.split("\n");
    let j = 0;
    for (const line of lines) {
      if (
        j < orig.length &&
        (line === orig[j] ||
          (orig[j] === "\t\tHandler: router," && line === "\t\tHandler: pagerless.Middleware(router),"))
      )
        j++;
    }
    expect(j).toBe(orig.length);
    expect(after.split("\n").length - orig.length).toBe(added.length - removed.length);
    // A Handler: in a comment or in another function is never touched.
    expect(after).toContain("// Handler: documented below, not this line.");
    expect(after).toContain("return &http.Server{Handler: http.NotFoundHandler()}");
  });

  it("the diff of a small insert into a huge file is the insert, not a rewrite", () => {
    const before = Array.from({ length: 8000 }, (_, i) => `line ${i}`).join("\n");
    const after = before.replace("line 4000", "line 4000\nnew line");
    expect(
      unifiedDiff("f", before, after)
        .split("\n")
        .filter((x) => /^[+-][^+-]/.test(x)),
    ).toEqual(["+new line"]);
  });
});

describe("2. only the repo's own files: git-tracked, never agent worktrees or ignored folders", () => {
  it("skips .claude/, node_modules and git-ignored paths", () => {
    const root = mkdtempSync(join(tmpdir(), "pl-git-"));
    const put = (p: string, t: string) => {
      mkdirSync(dirname(join(root, p)), { recursive: true });
      writeFileSync(join(root, p), t);
    };
    put(".gitignore", "build-out/\n");
    put("cloud/api/main.go", "package main\nfunc main() {}\n");
    put(".claude/worktrees/bold-kapitsa-e37afb/cloud/api/main.go", "package main\nfunc main() {}\n");
    put("node_modules/x/package.json", "{}");
    put("build-out/server/main.go", "package main\nfunc main() {}\n");
    execFileSync("git", ["init", "-q"], { cwd: root });
    // A worktree copy that git does track is still never read.
    put("apps/.claude/worktrees/y/main.go", "package main\nfunc main() {}\n");
    execFileSync("git", ["add", "-A", "-f", "apps/.claude"], { cwd: root });
    expect(diskRepo(root).files).toEqual([".gitignore", "cloud/api/main.go"]);
  });
});

describe("3–4. deployed services only, each key where it runs", () => {
  const repo = diskRepo(MONO);
  const d = detect(repo, "proofsource");
  const plan = buildPlan(repo, d, { caps: null, projectName: "proofsource", hasVercel: false, install: false });

  it("finds the deployed services of a proofsource-shaped repo, and skips one-off tools", () => {
    expect(d.units.map((u) => `${u.name} ${u.runtime}/${u.framework} ${u.deploy.kind}`)).toEqual([
      "dashboard node/browser app (vite) ecs",
      "try-proofsource cloudflare/pages (static) cloudflare-pages",
      "proofsource-site cloudflare/pages cloudflare-pages",
      "shopify node/react-router (Shopify app) ecs",
      "api go/gin ecs",
      "migrate go/null ecs",
      "worker go/temporal ecs",
      "edge_probe python/lambda lambda",
      "fleet_compactor python/lambda lambda",
      "ops_slack python/lambda lambda",
      "security_digest python/lambda lambda",
      "status_page python/lambda lambda",
    ]);
    expect(d.skipped).toEqual(["bedrock-smoke", "citations-backfill", "emailpreview", "gosecscan"]);
    expect(d.units.find((u) => u.name === "proofsource-site")?.entry).toBe("apps/marketing/functions/_middleware.ts");
    expect(d.units.find((u) => u.name === "edge_probe")?.dir).toBe("infra/prod/lambda/edge_probe");
  });

  it("ECS services get SSM, Pages the right project, Lambdas and static files none; no .env.local anywhere", () => {
    const keys = Object.fromEntries(plan.keys.map((k) => [k.unit.name, k.target]));
    for (const n of ["api", "worker", "migrate", "shopify"])
      expect(keys[n]).toMatchObject({ kind: "ssm", name: "/pagerless/proofsource/key", region: "eu-west-1" });
    expect(keys["proofsource-site"]).toMatchObject({
      kind: "wrangler-pages",
      project: "proofsource-site",
      dir: "apps/marketing",
    });
    for (const n of ["edge_probe", "try-proofsource"]) expect(keys[n]?.kind).toBe("none");
    // Regression: the browser dashboard was left to bake VITE_PAGERLESS_KEY by hand (people reach for the
    // secret key). It gets a publishable client key in its build env instead.
    expect(keys.dashboard).toMatchObject({ kind: "build-env", name: "VITE_PAGERLESS_KEY" });
    expect(plan.keys.some((k) => k.target.kind === "env-file")).toBe(false);
    // The browser app's nginx task gets no server key.
    const ecs = plan.change.edits.find((e) => e.path === "infra/prod/ecs-services.tf")?.after ?? "";
    expect(ecs.match(/PAGERLESS_KEY/g)).toHaveLength(3);
  });

  it("names topics through var.name defaults, and flags the one it can't", () => {
    expect(d.topics.map((t) => t.name)).toEqual(["proofsource-api-ops-alerts", "proofsource-api-page", null]);
    expect(plan.alarms.map((t) => (t.kind === "sns" ? t.topic : ""))).toEqual([
      "proofsource-api-ops-alerts",
      "proofsource-api-page",
    ]);
  });

  it("is idempotent on the proofsource shape too", () => {
    const first = changes(repo, d, { projectSlug: "proofsource" });
    const files: Record<string, string> = {};
    for (const f of repo.files) files[f] = repo.read(f) ?? "";
    for (const e of first.edits) files[e.path] = e.after;
    const again = memoryRepo(files);
    expect(changes(again, detect(again, "proofsource"), { projectSlug: "proofsource" }).edits).toEqual([]);
  });
});

describe("codemods added for the proofsource shape", () => {
  it("an existing Pages middleware keeps its code; Pagerless goes first in the chain", () => {
    const src = "export const onRequest: PagesFunction<Env> = async (context) => {\n  return context.next();\n};\n";
    const out = chainPagesMiddleware(src, true) ?? "";
    expect(out).toContain(
      "const appOnRequest: PagesFunction<Env> = async (context) => {\n  return context.next();\n};",
    );
    expect(out).toContain("export const onRequest = [pagerlessOnRequest, appOnRequest];");
    expect(chainPagesMiddleware(out, true)).toBe(out);
    expect(chainPagesMiddleware("export const onRequest = [a, b];\n", true)).toContain(
      "export const onRequest = [pagerlessOnRequest, a, b];",
    );
  });

  it("a Vite app starts the browser SDK after its imports", () => {
    const out = addBrowserInit('import { createRoot } from "react-dom/client";\n\ncreateRoot(el);\n');
    expect(out).toBe(
      'import { createRoot } from "react-dom/client";\nimport { init as initPagerless } from "pagerless/browser";\n\ninitPagerless({ key: import.meta.env.VITE_PAGERLESS_KEY });\n\ncreateRoot(el);\n',
    );
    expect(addBrowserInit(out)).toBe(out);
  });
});

/**
 * A Gin API whose own Recovery swallowed panics before the old net/http wrap saw them, and a
 * Temporal worker whose schedules (a spec table keyed by consts, 24 of them) weren't found.
 */
describe("5. Gin with its own Recovery + a Temporal worker with 24 schedules", () => {
  const repo = diskRepo(GIN_TEMPORAL);
  const d = detect(repo, "shopapi");
  const first = changes(repo, d, { projectSlug: "shopapi" });
  const edit = (p: string) => first.edits.find((e) => e.path === p);

  it("finds the frameworks through the packages main imports", () => {
    expect(d.units.map((u) => [u.name, u.framework, u.adapters])).toEqual([
      ["api", "gin", ["gin"]],
      ["worker", "temporal", ["temporal"]],
    ]);
  });

  it("lists every schedule: the table (consts in two files), the one created inline; never the per-agent ones", () => {
    expect(d.jobs).toHaveLength(24);
    expect(d.jobs.every((j) => j.source === "temporal" && j.name.startsWith("shop-"))).toBe(true);
    const byName = Object.fromEntries(d.jobs.map((j) => [j.name, j.schedule]));
    expect(byName).toMatchObject({
      "shop-nightly-report": "0 3 * * *",
      "shop-ad-campaign-sync": "every 6 hours",
      "shop-stability-check": "every 24 hours",
      "shop-margin-alarm": "every 30 minutes",
      "shop-population-curve": "every 168 hours",
      // From an env-driven parameter: the cadence comes with the first check-in (the worker reads it).
      "shop-sampling-sweep": "on a schedule",
    });
    expect(d.jobs.some((j) => j.name.startsWith("agent-"))).toBe(false);
    expect(d.temporalDynamic).toEqual(["agent-scheduled-run-"]);
  });

  it("puts the Gin adapter right after the app's own Recovery, in the file that builds the router", () => {
    const r = edit("cmd/api/router.go");
    const diff = unifiedDiff(r?.path ?? "", r?.before ?? "", r?.after ?? "").split("\n");
    expect(diff.filter((l) => /^[+-][^+-]/.test(l))).toEqual([
      '+\tpagerlessgin "github.com/lcbasu/pagerless-go/gin"',
      "+\tr.Use(pagerlessgin.Middleware()) // panics and per-route health to Pagerless",
    ]);
    const after = r?.after ?? "";
    expect(after.indexOf("pagerlessgin.Middleware")).toBeGreaterThan(after.indexOf("r.Use(handler.Recovery())"));
    expect(after.indexOf("pagerlessgin.Middleware")).toBeLessThan(after.indexOf("r.NoRoute("));
    // The server keeps its plain handler: the adapter records requests (a wrap would count them twice).
    expect(edit("cmd/api/main.go")?.after).toContain("Handler:           newRouter(),");
  });

  it("puts the Temporal interceptor on the client the worker is made from (its options come from a helper)", () => {
    // worker.New(c, q, workerOptions(t)): no client in that helper, so the interceptor goes on the
    // client at client.Dial, which covers the worker and learns each schedule from CreateSchedule.
    const c = edit("internal/orchestration/client.go");
    const diff = unifiedDiff(c?.path ?? "", c?.before ?? "", c?.after ?? "").split("\n");
    expect(diff.filter((l) => /^[+-][^+-]/.test(l))).toEqual([
      '+\tpagerlesstemporal "github.com/lcbasu/pagerless-go/temporal"',
      '+\t"go.temporal.io/sdk/interceptor"',
      '+\t\tInterceptors: []interceptor.ClientInterceptor{pagerlesstemporal.New(nil, pagerlesstemporal.SkipSchedules("agent-scheduled-run-"))},',
    ]);
    expect(edit("internal/orchestration/worker.go")).toBeUndefined();
    const w = edit("cmd/worker/main.go")?.after ?? "";
    expect(w).toContain("slog.SetDefault(slog.New(pagerless.SlogHandler(slog.Default().Handler())))");
  });

  it("puts it on the worker when its options are right there, so each schedule's timing can be read", () => {
    const files: Record<string, string> = {};
    for (const f of repo.files) files[f] = repo.read(f) ?? "";
    files["internal/orchestration/worker.go"] = (files["internal/orchestration/worker.go"] ?? "").replace(
      "workerOptions(stopTimeout))",
      "temporalworker.Options{\n\t\tWorkerStopTimeout:                  stopTimeout,\n\t\tMaxConcurrentActivityExecutionSize: maxConcurrentActivities,\n\t})",
    );
    const r = memoryRepo(files);
    const after = changes(r, detect(r, "shopapi"), { projectSlug: "shopapi" }).edits;
    const w = after.find((e) => e.path === "internal/orchestration/worker.go")?.after ?? "";
    expect(w).toContain(
      'temporalworker.Options{\n\t\tInterceptors: []interceptor.WorkerInterceptor{pagerlesstemporal.New(c, pagerlesstemporal.SkipSchedules("agent-scheduled-run-"))},\n\n\t\tWorkerStopTimeout:                  stopTimeout,',
    );
    expect(after.some((e) => e.path === "internal/orchestration/client.go")).toBe(false);
  });

  it("only inserts, nothing by hand, and a second run changes nothing", () => {
    expect(first.manual).toEqual([]);
    for (const e of first.edits.filter((x) => x.path.endsWith(".go"))) {
      const removed = unifiedDiff(e.path, e.before, e.after)
        .split("\n")
        .filter((l) => l.startsWith("-") && !l.startsWith("---"));
      expect(removed, e.path).toEqual([]);
    }
    const files: Record<string, string> = {};
    for (const f of repo.files) files[f] = repo.read(f) ?? "";
    for (const e of first.edits) files[e.path] = e.after;
    const again = memoryRepo(files);
    expect(changes(again, detect(again, "shopapi"), { projectSlug: "shopapi" })).toMatchObject({
      edits: [],
      manual: [],
    });
  });

  it("the plan installs the adapters and says Temporal schedules need nothing more", () => {
    const plan = buildPlan(repo, d, { caps: null, projectName: "shopapi", hasVercel: false, install: true });
    expect(plan.installs.filter((c) => c.cmd === "go").map((c) => c.args.join(" "))).toEqual([
      "get github.com/lcbasu/pagerless-go@latest github.com/lcbasu/pagerless-go/gin@latest github.com/lcbasu/pagerless-go/temporal@latest",
    ]);
    const text = renderPlan(plan, style(false));
    expect(text).toContain("… and 12 more");
    expect(text).toContain("Temporal:      nothing: the worker's Pagerless interceptor checks in every scheduled run");
    expect(text).toMatch(/api\s+Go · Gin\s+\+11 lines in 2 files/);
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

  // Compiles the edited fixture against this checkout's Go SDK and adapters (downloads gin and
  // Temporal on first run, so it is opt-in): PAGERLESS_GO_BUILD=1 pnpm vitest run regressions
  it.runIf(process.env.PAGERLESS_GO_BUILD === "1")(
    "the edited repo builds and vets with the real adapters",
    () => {
      const dir = mkdtempSync(join(tmpdir(), "pl-gobuild-"));
      cpSync(GIN_TEMPORAL, dir, { recursive: true });
      for (const e of first.edits) {
        mkdirSync(dirname(join(dir, e.path)), { recursive: true });
        writeFileSync(join(dir, e.path), e.after);
      }
      const sdk = join(dirname(GIN_TEMPORAL), "../../go");
      const mods = ["", "/gin", "/temporal"];
      const go = (...args: string[]) => execFileSync("go", args, { cwd: dir, stdio: "pipe" }).toString();
      go(
        "mod",
        "edit",
        ...mods.flatMap((m) => [`-require=${GO_MODULE}${m}@v0.2.0`, `-replace=${GO_MODULE}${m}=${sdk}${m}`]),
      );
      go("mod", "tidy");
      go("vet", "./...");
      go("build", "./...");
    },
    600_000,
  );
});

describe("proofsource connect run (0.2.0)", () => {
  it("reads the AWS region through `region = var.region` (was NoRegion on SSM and SNS)", () => {
    const repo = memoryRepo({
      "infra/prod/main.tf": 'provider "aws" {\n  region = var.region\n}\n',
      "infra/prod/variables.tf": 'variable "region" {\n  type    = string\n  default = "us-east-1"\n}\n',
    });
    expect(detect(repo, "proofsource").awsRegion).toBe("us-east-1");
  });
});

describe("proofsource connect run (0.2.1)", () => {
  it("takes the region from the default provider, not an aliased one in an earlier file (was NoRegion again)", () => {
    const repo = memoryRepo({
      "infra/prod/backup.tf":
        'provider "aws" {\n  alias  = "backup_copy"\n  region = var.backup_copy_region != "" ? var.backup_copy_region : var.region\n}\n',
      "infra/prod/variables.tf":
        'variable "region" {\n  default = "us-east-1"\n}\nvariable "backup_copy_region" {\n  default = ""\n}\n',
      "infra/prod/versions.tf":
        'provider "aws" {\n  region = var.region\n\n  allowed_account_ids = [var.account_id]\n}\n',
    });
    expect(detect(repo, "proofsource").awsRegion).toBe("us-east-1");
  });
});

describe("proofsource PR 1528 (0.2.5)", () => {
  it("builds every edited Go module, type-checks edited packages, bundles Pages Functions, checks Terraform format", async () => {
    const { buildChecks } = await import("./plan.js");
    const repo = memoryRepo({
      "cloud/api/go.mod": "module x/api\n",
      "cloud/api/main.go": "package main\n",
      "apps/shopify/package.json": JSON.stringify({ scripts: { typecheck: "tsc --noEmit" } }),
      "apps/shopify/app/entry.server.tsx": "",
      "apps/marketing/package.json": "{}",
      "apps/marketing/functions/_middleware.ts": "",
      "infra/prod/pagerless.tf": "",
    });
    const e = (path: string) => ({ path, before: "", after: "", why: "" });
    const checks = buildChecks(
      repo,
      {
        edits: [
          e("cloud/api/main.go"),
          e("apps/shopify/app/entry.server.tsx"),
          e("apps/marketing/functions/_middleware.ts"),
          e("infra/prod/pagerless.tf"),
        ],
        manual: [],
      },
      "npm",
    );
    expect(checks.map((c) => `${c.cwd}: ${c.cmd} ${c.args.slice(0, 2).join(" ")}`)).toEqual([
      "cloud/api: go build -o",
      "apps/shopify: npm run typecheck",
      "apps/marketing: npx --yes wrangler",
      ".: terraform fmt -check",
    ]);
    // Go writes nothing into the repo (go build of a main package would drop a binary there).
    expect(checks[0]?.args.slice(0, 3)).toEqual(["build", "-o", expect.stringMatching(/null|nul/i)]);
  });

  it("names the repo's own deploy step after merging (make deploy, not 'deploy as usual')", async () => {
    const { deployCommand } = await import("./plan.js");
    expect(
      deployCommand(memoryRepo({ Makefile: "PROD_ENV ?= grovio\nprod-deploy: guard\n\t@x\ndeploy:\n\t@y\n" }), "npm"),
    ).toBe("make deploy");
    expect(
      deployCommand(memoryRepo({ "package.json": JSON.stringify({ scripts: { deploy: "wrangler deploy" } }) }), "pnpm"),
    ).toBe("pnpm run deploy");
    expect(deployCommand(memoryRepo({ Makefile: "deploy := yes\n" }), "npm")).toBeNull();
  });
});

describe("the report names where each unit runs (services map, 0.2.10)", () => {
  /** Terraform's `${…}` in test strings, without a template placeholder. */
  const $ = "$";
  const repo = diskRepo(MONO);
  const plan = buildPlan(repo, detect(repo, "proofsource"), {
    caps: null,
    projectName: "proofsource",
    hasVercel: false,
    install: false,
  });
  const r = buildReport(plan, "prj_1");
  const unit = (n: string) => r.units.find((u) => u.name === n);

  it("the api's ECS service as deployed (var.name resolved), its family and container; the report validates", () => {
    expect(unit("api")?.deploy).toEqual({ kind: "ecs", names: ["proofsource-api-api", "api"] });
    expect(unit("worker")?.deploy).toEqual({ kind: "ecs", names: ["proofsource-api-worker", "worker"] });
    expect(unit("dashboard")?.deploy).toEqual({ kind: "ecs", names: ["proofsource-api-ui-edge", "dashboard"] });
    // A task with no service (a one-off migration) still has its family.
    expect(unit("migrate")?.deploy).toEqual({ kind: "ecs", names: ["proofsource-api-migrate", "migrate"] });
    expect(unit("edge_probe")?.deploy).toEqual({ kind: "lambda", names: ["proofsource-api-edge-probe"] });
    expect(unit("proofsource-site")?.deploy).toEqual({ kind: "cloudflare-pages", names: ["proofsource-site"] });
    expect(CliReport.parse(r)).toEqual(r);
    expect(r.units.every((u) => u.deploy !== undefined)).toBe(true);
  });

  it("resolves local. defaults, and leaves out names that can't be resolved", () => {
    const tf = memoryRepo({
      "cmd/api/main.go": 'package main\n\nimport "github.com/gin-gonic/gin"\n\nfunc main() { gin.New() }\n',
      "cmd/api/Dockerfile": "FROM scratch\n",
      "go.mod": "module x\n",
      "infra/vars.tf": 'variable "name" {\n  default = "shop"\n}\nvariable "env" {\n  type = string\n}\n',
      "infra/main.tf": `locals {\n  prefix = "${$}{var.name}-prod"\n}\n\nresource "aws_ecs_task_definition" "api" {\n  family = "${$}{var.env}-api"\n  container_definitions = jsonencode([{\n    name = "api"\n  }])\n}\n\nresource "aws_ecs_service" "api" {\n  name            = "${$}{local.prefix}-api"\n  task_definition = aws_ecs_task_definition.api.arn\n}\n`,
    });
    const api = detect(tf, "shop").units.find((u) => u.name === "api");
    expect(api && reportDeploy(api)).toEqual({ kind: "ecs", names: ["shop-prod-api", "api"] });
  });

  it("caps names at 20 and drops ones the server would refuse", () => {
    const functions = [...Array.from({ length: 25 }, (_, i) => `fn-${i}`), "a<b", "", `${$}{var.x}-y`];
    const u = { name: "x", dir: ".", runtime: "python", framework: "lambda", entry: null } as const;
    const out = reportDeploy({ ...u, deploy: { kind: "lambda", functions } });
    expect(out.names).toEqual(functions.slice(0, 20));
    expect(CliDeploy.parse(out)).toEqual(out);
    expect(reportDeploy({ ...u, deploy: { kind: "vercel" } })).toEqual({ kind: "vercel", names: [] });
  });
});

describe("next steps after a run", () => {
  it("says nothing about deploying when nothing was edited and no key was placed", async () => {
    const { nextSteps } = await import("./connect.js");
    const repo = diskRepo(MONO);
    const d = detect(repo, "proofsource");
    const plan = buildPlan(repo, d, { caps: null, projectName: "proofsource", hasVercel: false, install: true });
    const done = { ...plan, change: { ...plan.change, edits: [] } };
    expect(nextSteps(done, 0)).toEqual([]);
    expect(nextSteps(done, 1)[0]).toMatch(/pick up their new key/);
    expect(nextSteps(plan, null).join(" ")).toMatch(/After merging/);
  });
});

describe("undo access on a rerun", () => {
  it("says Cloudflare is connected instead of describing the token page again", async () => {
    const { undoHosts } = await import("./plan.js");
    const repo = diskRepo(MONO);
    const plan = buildPlan(repo, detect(repo, "proofsource"), {
      caps: null,
      projectName: "proofsource",
      hasVercel: false,
      install: true,
    });
    expect(undoHosts(plan).join("\n")).toMatch(/Cloudflare: opens a token page/);
    expect(undoHosts({ ...plan, cloudflareConnected: true }).join("\n")).toMatch(/Cloudflare: connected/);
  });
});
