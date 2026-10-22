import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { addBrowserInit, chainPagesMiddleware, changes, goMain } from "./codemod.js";
import { detect } from "./detect.js";
import { unifiedDiff } from "./diff.js";
import { buildPlan } from "./plan.js";
import { diskRepo, memoryRepo } from "./repo.js";
import { MONO } from "./testing.js";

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
    for (const n of ["edge_probe", "try-proofsource", "dashboard"]) expect(keys[n]?.kind).toBe("none");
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
