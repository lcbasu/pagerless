import { baseName, dirOf, filesIn, filesUnder, joinPath, type Repo } from "./repo.js";
import { exprAttr, multiplicity, refs, strAttr, type TfResource, tfBlocks } from "./terraform.js";

/**
 * What `connect` finds in a repo. Every function here is pure over a Repo, so a fixture repo on disk
 * or in memory gives the same answer every time.
 */

export type Runtime = "node" | "go" | "cloudflare" | "python";

/** Where a unit runs, which decides where its key goes. */
export type Deploy =
  | { kind: "cloudflare-worker"; name: string }
  | { kind: "cloudflare-pages"; project: string }
  | { kind: "ecs"; service: string; taskDefinition: string }
  | { kind: "lambda"; functions: string[] }
  | { kind: "vercel" }
  | { kind: "railway" }
  | { kind: "local" };

export type Unit = {
  /** Short, unique within the repo: "api", "worker", "shopify-app". */
  name: string;
  dir: string;
  runtime: Runtime;
  /** "gin", "temporal", "net/http", "react-router", "next", "express", "workers", "pages", "lambda"… */
  framework: string | null;
  /** The file a codemod edits or creates; null when there is no code change for this unit. */
  entry: string | null;
  deploy: Deploy;
};

export type Topic = { resource: string; name: string | null; file: string; approx: boolean };
export type Alarm = { resource: string; count: number; approx: boolean; topics: string[]; file: string };
export type Job = {
  name: string;
  /** As written: "cron(0 2 * * ? *)", "rate(1 hour)", "0 3 * * *", "every 30m". */
  schedule: string;
  source: "aws-scheduler" | "eventbridge" | "wrangler" | "temporal";
  file: string;
};
export type EcsTask = {
  resource: string;
  family: string | null;
  service: string | null;
  /** `aws_iam_role.<name>` behind execution_role_arn, when it is a plain reference. */
  executionRole: string | null;
  container: string | null;
  file: string;
};

export type Detection = {
  repoName: string;
  units: Unit[];
  topics: Topic[];
  alarms: Alarm[];
  jobs: Job[];
  ecs: EcsTask[];
  /** The folder holding the AWS Terraform (where pagerless.tf goes), or null. */
  tfDir: string | null;
  awsRegion: string | null;
  packageManager: "pnpm" | "yarn" | "npm" | "bun" | null;
};

// ------------------------------------------------------------------ helpers

type Pkg = {
  name?: string;
  main?: string;
  scripts?: Record<string, string>;
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
  workspaces?: unknown;
};

function readJson<T>(repo: Repo, path: string): T | null {
  const text = repo.read(path);
  if (text === null) return null;
  try {
    return JSON.parse(stripJsonc(text)) as T;
  } catch {
    return null;
  }
}

/** JSONC → JSON: drops comments and trailing commas, leaves strings alone. */
export function stripJsonc(text: string): string {
  let out = "";
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === '"') {
      let j = i + 1;
      while (j < text.length && text[j] !== '"') j += text[j] === "\\" ? 2 : 1;
      out += text.slice(i, j + 1);
      i = j;
    } else if (ch === "/" && text[i + 1] === "/") {
      while (i < text.length && text[i] !== "\n") i++;
      out += "\n";
    } else if (ch === "/" && text[i + 1] === "*") {
      const end = text.indexOf("*/", i + 2);
      i = end < 0 ? text.length : end + 1;
    } else out += ch;
  }
  return out.replace(/,(\s*[}\]])/g, "$1");
}

function deps(p: Pkg): Record<string, string> {
  return { ...p.dependencies, ...p.devDependencies };
}

function firstExisting(repo: Repo, dir: string, candidates: string[]): string | null {
  const set = new Set(repo.files);
  for (const c of candidates) {
    const p = joinPath(dir, c);
    if (set.has(p)) return p;
  }
  return null;
}

function unitName(dir: string, fallback: string): string {
  return dir === "." ? fallback : baseName(dir);
}

/** Unique names: a second "api" becomes "api-2". */
function dedupe(units: Unit[]): Unit[] {
  const seen = new Map<string, number>();
  return units.map((u) => {
    const n = (seen.get(u.name) ?? 0) + 1;
    seen.set(u.name, n);
    return n === 1 ? u : { ...u, name: `${u.name}-${n}` };
  });
}

// ------------------------------------------------------------------ Cloudflare (Workers, Pages)

type Wrangler = { name?: string; main?: string; pages_build_output_dir?: string; crons: string[] };

/** The few wrangler keys we need, from wrangler.toml / .json / .jsonc. */
export function readWrangler(repo: Repo, path: string): Wrangler | null {
  const text = repo.read(path);
  if (text === null) return null;
  if (path.endsWith(".toml")) {
    const top = text.split(/^\[/m)[0] ?? "";
    const get = (k: string) => new RegExp(`^${k}\\s*=\\s*"([^"]*)"`, "m").exec(top)?.[1];
    const triggers = /^\[triggers\]([\s\S]*?)(?=^\[|$(?![\s\S]))/m.exec(text)?.[1] ?? "";
    const crons = /crons\s*=\s*\[([^\]]*)\]/.exec(triggers)?.[1] ?? "";
    return {
      name: get("name"),
      main: get("main"),
      pages_build_output_dir: get("pages_build_output_dir"),
      crons: [...crons.matchAll(/"([^"]+)"/g)].map((m) => m[1] ?? ""),
    };
  }
  const j = readJson<Omit<Wrangler, "crons"> & { triggers?: { crons?: string[] } }>(repo, path);
  if (!j) return null;
  return { ...j, crons: j.triggers?.crons ?? [] };
}

function cloudflareUnits(repo: Repo, jobs: Job[]): Unit[] {
  const out: Unit[] = [];
  for (const path of repo.files.filter((f) => /(^|\/)wrangler\.(toml|json|jsonc)$/.test(f))) {
    const w = readWrangler(repo, path);
    if (!w) continue;
    const dir = dirOf(path);
    const name = w.name ?? unitName(dir, "worker");
    w.crons.forEach((cron, i) => {
      const n = w.crons.length > 1 ? `${name}-cron-${i + 1}` : `${name}-cron`;
      jobs.push({ name: n, schedule: cron, source: "wrangler", file: path });
    });
    if (w.main) {
      out.push({
        name: unitName(dir, name),
        dir,
        runtime: "cloudflare",
        framework: "workers",
        entry: joinPath(dir, w.main),
        deploy: { kind: "cloudflare-worker", name },
      });
    } else if (w.pages_build_output_dir !== undefined || filesUnder(repo, joinPath(dir, "functions")).length > 0) {
      const ts =
        filesUnder(repo, joinPath(dir, "functions")).some((f) => f.endsWith(".ts")) ||
        !!repo.read(joinPath(dir, "tsconfig.json"));
      const existing = firstExisting(repo, dir, ["functions/_middleware.ts", "functions/_middleware.js"]);
      out.push({
        name: unitName(dir, name),
        dir,
        runtime: "cloudflare",
        framework: "pages",
        entry: existing ?? joinPath(dir, `functions/_middleware.${ts ? "ts" : "js"}`),
        deploy: { kind: "cloudflare-pages", project: name },
      });
    }
  }
  return out;
}

// ------------------------------------------------------------------ Node

const NODE_SERVERS = ["express", "fastify", "koa", "@hono/node-server", "@nestjs/core"];

function nodeDeploy(repo: Repo, dir: string): Deploy {
  if (firstExisting(repo, dir, ["vercel.json", ".vercel/project.json"])) return { kind: "vercel" };
  if (firstExisting(repo, dir, ["railway.json", "railway.toml"])) return { kind: "railway" };
  return { kind: "local" };
}

/** A start script's file: `node dist/server.js`, `tsx src/index.ts`. */
function scriptEntry(script: string | undefined): string | null {
  const m = /\b(?:node|tsx|ts-node|bun)\s+(?:--[\w-]+(?:=\S+)?\s+)*([\w./-]+\.[cm]?[jt]sx?)\b/.exec(script ?? "");
  return m?.[1] ?? null;
}

function nodeUnits(repo: Repo, cfDirs: Set<string>, repoName: string): Unit[] {
  const out: Unit[] = [];
  for (const path of repo.files.filter((f) => baseName(f) === "package.json")) {
    const dir = dirOf(path);
    if (cfDirs.has(dir)) continue;
    const pkg = readJson<Pkg>(repo, path);
    if (!pkg) continue;
    const d = deps(pkg);
    const name = unitName(dir, pkg.name ?? repoName);
    const deploy = nodeDeploy(repo, dir);
    if (d.next) {
      const existing = firstExisting(repo, dir, [
        "instrumentation.ts",
        "instrumentation.js",
        "src/instrumentation.ts",
        "src/instrumentation.js",
      ]);
      const src = filesUnder(repo, dir).some((f) =>
        /^src\/(app|pages)\//.test(dir === "." ? f : f.slice(dir.length + 1)),
      );
      const ts = !!repo.read(joinPath(dir, "tsconfig.json"));
      out.push({
        name,
        dir,
        runtime: "node",
        framework: "next",
        entry: existing ?? joinPath(dir, `${src ? "src/" : ""}instrumentation.${ts ? "ts" : "js"}`),
        deploy,
      });
      continue;
    }
    const rr = d["react-router"] && (d["@react-router/dev"] || d["@react-router/node"]);
    const remix = Object.keys(d).some((k) => k.startsWith("@remix-run/"));
    if (rr || remix) {
      const shopify = Object.keys(d).some((k) => k.startsWith("@shopify/shopify-app-"));
      const entry = firstExisting(repo, dir, [
        "app/entry.server.tsx",
        "app/entry.server.ts",
        "app/entry.server.jsx",
        "app/entry.server.js",
      ]);
      out.push({
        name,
        dir,
        runtime: "node",
        framework: `${rr ? "react-router" : "remix"}${shopify ? " (Shopify app)" : ""}`,
        entry,
        deploy,
      });
      continue;
    }
    const server = NODE_SERVERS.find((s) => d[s]);
    if (server) {
      const fromScript = scriptEntry(pkg.scripts?.start) ?? scriptEntry(pkg.scripts?.dev);
      const fromMain = pkg.main ? joinPath(dir, pkg.main) : null;
      // Prefer the source file over a built one: dist/server.js → src/server.ts.
      const built = fromScript ? joinPath(dir, fromScript) : fromMain;
      const src = built
        ? firstExisting(repo, ".", [
            built.replace(/(^|\/)(dist|build|lib)\//, "$1src/").replace(/\.[cm]?js$/, ".ts"),
            built.replace(/(^|\/)(dist|build|lib)\//, "$1src/"),
            built,
          ])
        : null;
      const entry =
        src ??
        firstExisting(repo, dir, ["src/index.ts", "src/server.ts", "src/app.ts", "index.js", "server.js", "app.js"]);
      out.push({
        name,
        dir,
        runtime: "node",
        framework: server.replace(/^@\w+\//, "").replace("-server", ""),
        entry,
        deploy,
      });
    }
  }
  return out;
}

// ------------------------------------------------------------------ Go

function goUnits(repo: Repo): Unit[] {
  const out: Unit[] = [];
  for (const mod of repo.files.filter((f) => baseName(f) === "go.mod")) {
    const modDir = dirOf(mod);
    const modName = /^module\s+(\S+)/m.exec(repo.read(mod) ?? "")?.[1] ?? "app";
    const mains = new Map<string, string>();
    for (const f of filesUnder(repo, modDir)) {
      if (!f.endsWith(".go") || f.endsWith("_test.go")) continue;
      const text = repo.read(f) ?? "";
      if (/^package main\b/m.test(text) && /^func main\(\)/m.test(text)) mains.set(dirOf(f), f);
    }
    for (const [dir, file] of mains) {
      const src = filesIn(repo, dir)
        .filter((f) => f.endsWith(".go"))
        .map((f) => repo.read(f) ?? "")
        .join("\n");
      const framework = src.includes('"github.com/gin-gonic/gin"')
        ? "gin"
        : src.includes('"go.temporal.io/sdk/worker"')
          ? "temporal"
          : src.includes('"github.com/labstack/echo')
            ? "echo"
            : src.includes('"net/http"')
              ? "net/http"
              : null;
      out.push({
        name: unitName(dir, baseName(modName)),
        dir,
        runtime: "go",
        framework,
        entry: file,
        deploy: { kind: "local" },
      });
    }
  }
  return out;
}

/** Temporal schedules created in Go code: `ScheduleOptions{ ID: "…", Spec: … }`. */
function temporalJobs(repo: Repo): Job[] {
  const out: Job[] = [];
  for (const f of repo.files.filter((x) => x.endsWith(".go") && !x.endsWith("_test.go"))) {
    const text = repo.read(f) ?? "";
    for (const m of text.matchAll(/ScheduleOptions\{/g)) {
      const block = text.slice(m.index ?? 0, (m.index ?? 0) + 800);
      const id = /\bID:\s*"([^"]+)"/.exec(block)?.[1];
      if (!id) continue;
      const cron = /CronExpressions:\s*\[\]string\{\s*"([^"]+)"/.exec(block)?.[1];
      const schedule = cron ?? goEvery(/Every:\s*([^,}\n]+)/.exec(block)?.[1] ?? "") ?? "on a schedule";
      out.push({ name: id, schedule, source: "temporal", file: f });
    }
  }
  return out;
}

/** `30 * time.Minute` → "every 30 minutes"; `time.Hour` → "every 1 hour". */
export function goEvery(expr: string): string | null {
  const m = /^\s*(?:(\d+)\s*\*\s*)?time\.(Second|Minute|Hour)\s*$/.exec(expr);
  if (!m) return null;
  const n = Number(m[1] ?? 1);
  return `every ${n} ${(m[2] ?? "").toLowerCase()}${n === 1 ? "" : "s"}`;
}

// ------------------------------------------------------------------ Python

function pythonUnits(repo: Repo, lambdas: TfResource[]): Unit[] {
  const out: Unit[] = [];
  const manifests = repo.files.filter((f) => /(^|\/)(requirements\.txt|pyproject\.toml|Pipfile)$/.test(f));
  for (const dir of [...new Set(manifests.map(dirOf))]) {
    const handler = filesIn(repo, dir)
      .filter((f) => f.endsWith(".py"))
      .find((f) => /^def (lambda_handler|handler)\(\s*event\s*,\s*context/m.test(repo.read(f) ?? ""));
    const fns = lambdas
      .filter((l) => {
        const src =
          strAttr(l.body, "filename") ?? strAttr(l.body, "source_dir") ?? strAttr(l.body, "source_path") ?? "";
        return src.includes(dir === "." ? "" : dir) && (strAttr(l.body, "runtime") ?? "").startsWith("python");
      })
      .map((l) => strAttr(l.body, "function_name") ?? l.name);
    if (!handler && fns.length === 0) continue;
    out.push({
      name: unitName(dir, "python"),
      dir,
      runtime: "python",
      framework: handler || fns.length ? "lambda" : null,
      // No Python package yet: Lambda errors reach Pagerless through their CloudWatch alarms.
      entry: null,
      deploy: fns.length ? { kind: "lambda", functions: fns } : { kind: "local" },
    });
  }
  return out;
}

// ------------------------------------------------------------------ AWS (Terraform)

type Aws = {
  tfDir: string | null;
  region: string | null;
  topics: Topic[];
  alarms: Alarm[];
  jobs: Job[];
  ecs: EcsTask[];
  lambdas: TfResource[];
};

function aws(repo: Repo): Aws {
  const res: TfResource[] = [];
  let region: string | null = null;
  for (const f of repo.files.filter((x) => x.endsWith(".tf"))) {
    const text = repo.read(f) ?? "";
    res.push(...tfBlocks(f, text));
    region ??= /provider\s+"aws"\s*\{[^}]*?\bregion\s*=\s*"([^"]+)"/.exec(text)?.[1] ?? null;
  }
  const of = (t: string) => res.filter((r) => r.type === t);
  const topics = of("aws_sns_topic").map((r) => ({
    resource: `aws_sns_topic.${r.name}`,
    name: strAttr(r.body, "name"),
    file: r.file,
    approx: multiplicity(r.body).n !== 1 || multiplicity(r.body).approx,
  }));
  const alarms = of("aws_cloudwatch_metric_alarm").map((r) => {
    const m = multiplicity(r.body);
    const actions = [exprAttr(r.body, "alarm_actions"), exprAttr(r.body, "ok_actions")].join(" ");
    return {
      resource: `aws_cloudwatch_metric_alarm.${r.name}`,
      count: m.n,
      approx: m.approx,
      topics: refs(actions, "aws_sns_topic"),
      file: r.file,
    };
  });
  const jobs: Job[] = [];
  for (const r of of("aws_scheduler_schedule")) {
    const s = strAttr(r.body, "schedule_expression");
    if (s) jobs.push({ name: strAttr(r.body, "name") ?? r.name, schedule: s, source: "aws-scheduler", file: r.file });
  }
  for (const r of of("aws_cloudwatch_event_rule")) {
    const s = strAttr(r.body, "schedule_expression");
    if (s) jobs.push({ name: strAttr(r.body, "name") ?? r.name, schedule: s, source: "eventbridge", file: r.file });
  }
  const services = of("aws_ecs_service");
  const ecs = of("aws_ecs_task_definition").map((t) => {
    const svc = services.find((s) =>
      refs(exprAttr(s.body, "task_definition") ?? "", "aws_ecs_task_definition").includes(t.name),
    );
    const role = refs(exprAttr(t.body, "execution_role_arn") ?? "", "aws_iam_role")[0] ?? null;
    return {
      resource: `aws_ecs_task_definition.${t.name}`,
      family: strAttr(t.body, "family"),
      service: svc ? (strAttr(svc.body, "name") ?? svc.name) : null,
      executionRole: role,
      container: /container_definitions[\s\S]*?\bname\s*=\s*"([^"]+)"/.exec(t.body)?.[1] ?? null,
      file: t.file,
    };
  });
  // pagerless.tf goes next to the most AWS resources.
  const byDir = new Map<string, number>();
  for (const r of res) if (r.type.startsWith("aws_")) byDir.set(dirOf(r.file), (byDir.get(dirOf(r.file)) ?? 0) + 1);
  const tfDir = [...byDir].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
  return { tfDir, region, topics, alarms, jobs, ecs, lambdas: of("aws_lambda_function") };
}

/** A Go/Node unit runs on ECS when a task definition or service is named after it. */
function matchEcs(unit: Unit, ecs: EcsTask[]): EcsTask | null {
  const words = (s: string | null) =>
    (s ?? "")
      .toLowerCase()
      .split(/[^a-z0-9]+/)
      .filter(Boolean);
  return (
    ecs.find((t) =>
      [t.container, t.family, t.service, t.resource.split(".")[1] ?? null].some((n) =>
        words(n).includes(unit.name.toLowerCase()),
      ),
    ) ?? null
  );
}

// ------------------------------------------------------------------ all of it

export function detect(repo: Repo, repoName: string): Detection {
  const jobs: Job[] = [];
  const cf = cloudflareUnits(repo, jobs);
  const a = aws(repo);
  const node = nodeUnits(repo, new Set(cf.map((u) => u.dir)), repoName);
  const go = goUnits(repo);
  const py = pythonUnits(repo, a.lambdas);
  const withEcs = [...go, ...node].map((u): Unit => {
    const t = u.deploy.kind === "local" ? matchEcs(u, a.ecs) : null;
    return t
      ? { ...u, deploy: { kind: "ecs", service: t.service ?? t.family ?? t.resource, taskDefinition: t.resource } }
      : u;
  });
  const units = dedupe([...withEcs, ...cf, ...py]).sort(
    (x, y) => x.dir.localeCompare(y.dir) || x.name.localeCompare(y.name),
  );
  const lock = (f: string) => repo.files.includes(f);
  return {
    repoName,
    units,
    topics: a.topics,
    alarms: a.alarms,
    jobs: [...a.jobs, ...jobs, ...temporalJobs(repo)],
    ecs: a.ecs,
    tfDir: a.tfDir,
    awsRegion: a.region,
    packageManager: lock("pnpm-lock.yaml")
      ? "pnpm"
      : lock("yarn.lock")
        ? "yarn"
        : lock("bun.lockb") || lock("bun.lock")
          ? "bun"
          : lock("package-lock.json") || units.some((u) => u.runtime === "node" || u.runtime === "cloudflare")
            ? "npm"
            : null,
  };
}

/** Alarms that actually exist, counting for_each/count; `approx` when some sizes are unknown. */
export function alarmCount(d: Detection): { n: number; approx: boolean } {
  return { n: d.alarms.reduce((s, a) => s + a.count, 0), approx: d.alarms.some((a) => a.approx) };
}
