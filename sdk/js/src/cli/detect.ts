import { type GoAdapter, goUnit, temporalSchedules } from "./golang.js";
import { type DeviceRuntime, LANGS } from "./langs/index.js";
import { baseName, dirOf, filesUnder, joinPath, type Repo } from "./repo.js";
import { exprAttr, multiplicity, refs, strAttr, type TfResource, tfBlocks } from "./terraform.js";
import { detectTools, type ToolFinding } from "./tools.js";

/**
 * What `connect` finds in a repo. Every function here is pure over a Repo, so a fixture repo on disk
 * or in memory gives the same answer every time.
 */

export type Runtime = "node" | "bun" | "deno" | "go" | "cloudflare" | "python" | DeviceRuntime;

/** Where a unit runs, which decides where its key goes. */
export type Deploy =
  | { kind: "cloudflare-worker"; name: string }
  | { kind: "cloudflare-pages"; project: string }
  | {
      kind: "ecs";
      service: string;
      taskDefinition: string;
      /** The names it has in ECS, resolved through var./local. defaults: service, task family, container. */
      names: string[];
    }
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
  /** Libraries inside the app that get their own hook: "trpc". */
  extras?: string[];
  /** The file a codemod edits or creates; null when there is no code change for this unit. */
  entry: string | null;
  deploy: Deploy;
  /** Go: the Pagerless adapters its frameworks need (gin, grpc, temporal…). */
  adapters?: GoAdapter[];
};

export type Topic = { resource: string; name: string | null; file: string; approx: boolean };
export type Alarm = { resource: string; count: number; approx: boolean; topics: string[]; file: string };
export type Job = {
  name: string;
  /** As written: "cron(0 2 * * ? *)", "rate(1 hour)", "0 3 * * *", "every 30m". */
  schedule: string;
  source: "aws-scheduler" | "eventbridge" | "wrangler" | "temporal";
  file: string;
  /** The Terraform resource ("aws_cloudwatch_event_rule.edge_probe"), for alarms on its own metrics. */
  resource?: string;
};
export type EcsTask = {
  resource: string;
  family: string | null;
  service: string | null;
  /** `aws_iam_role.<name>` behind execution_role_arn, when it is a plain reference. */
  executionRole: string | null;
  /** The execution_role_arn expression as written (a module output, a variable), for any other shape. */
  executionRoleArn: string | null;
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
  /** Programs found but not deployed anywhere we can see (one-off tools, backfills, seeds): left alone. */
  skipped: string[];
  /** Temporal schedule ID prefixes the app makes at run time (per customer): not jobs, left unwatched. */
  temporalDynamic: string[];
  /** Other monitoring tools set up here (Alertmanager, Grafana, Datadog, Sentry). */
  tools: ToolFinding[];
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

/**
 * `wrangler pages deploy … --project-name X` in a Makefile or package.json script: Pages projects
 * deployed without a wrangler config. The folder is the line's `cd <dir>`, else the package's own.
 */
function pagesDeploys(repo: Repo): Array<{ dir: string; project: string }> {
  const out: Array<{ dir: string; project: string }> = [];
  for (const f of repo.files.filter((x) => /(^|\/)(Makefile|[^/]*\.mk|package\.json)$/.test(x))) {
    const base = dirOf(f);
    for (const line of (repo.read(f) ?? "").split("\n")) {
      const m = /wrangler\s+pages\s+deploy\b.*?--project-name[= ]["']?([\w-]+)/.exec(line);
      if (!m) continue;
      const cd = /\bcd\s+([\w./-]+)\s*&&[^&]*wrangler\s+pages\s+deploy/.exec(line)?.[1];
      out.push({ dir: cd ? joinPath(base, cd) : base, project: m[1] ?? "" });
    }
  }
  return out;
}

function hasFunctions(repo: Repo, dir: string): boolean {
  return filesUnder(repo, joinPath(dir, "functions")).some((f) => /\.(ts|js)$/.test(f));
}

function pagesUnit(repo: Repo, dir: string, project: string): Unit {
  if (!hasFunctions(repo, dir)) {
    // A static build: its errors come from the browser code it ships (see the SPA unit), no server here.
    return {
      name: project,
      dir,
      runtime: "cloudflare",
      framework: "pages (static)",
      entry: null,
      deploy: { kind: "cloudflare-pages", project },
    };
  }
  const ts =
    filesUnder(repo, joinPath(dir, "functions")).some((f) => f.endsWith(".ts")) ||
    !!repo.read(joinPath(dir, "tsconfig.json"));
  const existing = firstExisting(repo, dir, ["functions/_middleware.ts", "functions/_middleware.js"]);
  return {
    name: project,
    dir,
    runtime: "cloudflare",
    framework: "pages",
    entry: existing ?? joinPath(dir, `functions/_middleware.${ts ? "ts" : "js"}`),
    deploy: { kind: "cloudflare-pages", project },
  };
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
      const pkg = readJson<Pkg>(repo, joinPath(dir, "package.json"));
      out.push({
        name: unitName(dir, name),
        dir,
        runtime: "cloudflare",
        // Hono answers errors itself, so the Worker wrapper alone would only see 500s.
        framework: pkg && deps(pkg).hono ? "hono" : "workers",
        entry: joinPath(dir, w.main),
        deploy: { kind: "cloudflare-worker", name },
      });
    } else if (w.pages_build_output_dir !== undefined || hasFunctions(repo, dir)) {
      out.push(pagesUnit(repo, dir, name));
    }
  }
  for (const p of pagesDeploys(repo)) {
    if (out.some((u) => u.deploy.kind === "cloudflare-pages" && u.deploy.project === p.project)) continue;
    // Only a folder with Pages Functions is a service; a static deploy of some folder is just files.
    if (hasFunctions(repo, p.dir)) out.push(pagesUnit(repo, p.dir, p.project));
  }
  return out;
}

// ------------------------------------------------------------------ Node

/** First match wins: Nest apps also depend on express or fastify. */
const NODE_SERVERS: ReadonlyArray<[string, string]> = [
  ["@nestjs/core", "nestjs"],
  ["fastify", "fastify"],
  ["koa", "koa"],
  ["hono", "hono"],
  ["express", "express"],
];

/** Apps that run wherever they are installed (desktop, phones) or are full-stack frameworks: always kept. */
export const APP_FRAMEWORKS: ReadonlySet<string> = new Set([
  "next",
  "nuxt",
  "sveltekit",
  "astro",
  "electron",
  "expo",
  "react-native",
]);

function nodeDeploy(repo: Repo, dir: string): Deploy {
  if (firstExisting(repo, dir, ["vercel.json", ".vercel/project.json"])) return { kind: "vercel" };
  if (firstExisting(repo, dir, ["railway.json", "railway.toml"])) return { kind: "railway" };
  return { kind: "local" };
}

/** A start script's file: `node dist/server.js`, `tsx src/index.ts`, `bun run --hot src/index.ts`. */
function scriptEntry(script: string | undefined): string | null {
  const m =
    /\b(?:node|tsx|ts-node|bun(?:\s+run)?|deno\s+(?:run|serve))\s+(?:--?[\w-]+(?:=\S+)?\s+)*([\w./-]+\.[cm]?[jt]sx?)\b/.exec(
      script ?? "",
    );
  return m?.[1] ?? null;
}

/** Scripts run with Bun: `bun run x.ts`, `bun --watch x.ts`. */
function runsOnBun(pkg: Pkg): boolean {
  return [pkg.scripts?.start, pkg.scripts?.dev].some((s) =>
    /(^|[\s;&|])bun\s+(?:run\s+)?(?:--?[\w-]+(?:=\S+)?\s+)*[\w./-]+\.[cm]?[jt]sx?\b/.test(s ?? ""),
  );
}

/** The source file a start script or `main` points at: dist/server.js → src/server.ts. */
function sourceEntry(repo: Repo, dir: string, pkg: Pkg): string | null {
  const fromScript = scriptEntry(pkg.scripts?.start) ?? scriptEntry(pkg.scripts?.dev);
  const fromMain = pkg.main ? joinPath(dir, pkg.main) : null;
  const b = fromScript ? joinPath(dir, fromScript) : fromMain;
  return b
    ? firstExisting(repo, ".", [
        b.replace(/(^|\/)(dist|build|lib|out)\//, "$1src/").replace(/\.[cm]?js$/, ".ts"),
        b.replace(/(^|\/)(dist|build|lib|out)\//, "$1src/"),
        b,
      ])
    : null;
}

/** Astro renders on a server only with an adapter or `output: "server"`; a static site has nothing to hook. */
function astroServer(repo: Repo, dir: string, d: Record<string, string>): boolean {
  if (Object.keys(d).some((k) => /^@astrojs\/(node|vercel|netlify|cloudflare)$/.test(k))) return true;
  const cfg = ["astro.config.mjs", "astro.config.ts", "astro.config.js"]
    .map((f) => repo.read(joinPath(dir, f)) ?? "")
    .join("\n");
  return /\boutput\s*:\s*["'](server|hybrid)["']/.test(cfg);
}

const SPA_LIBS = ["react", "vue", "svelte", "solid-js", "preact"];

/** The module a Vite page loads: index.html's `<script type="module" src>`, else src/main.*. */
function spaEntry(repo: Repo, dir: string): string | null {
  const html = repo.read(joinPath(dir, "index.html")) ?? "";
  const src = /<script[^>]*type=["']module["'][^>]*src=["']\/?([^"']+)["']/.exec(html)?.[1];
  if (src && repo.files.includes(joinPath(dir, src))) return joinPath(dir, src);
  return firstExisting(repo, dir, [
    "src/main.tsx",
    "src/main.ts",
    "src/main.jsx",
    "src/main.js",
    "src/index.tsx",
    "src/index.ts",
  ]);
}

function nodeUnits(repo: Repo, cfDirs: Set<string>, repoName: string, built: (dir: string) => boolean): Unit[] {
  const out: Unit[] = [];
  for (const path of repo.files.filter((f) => baseName(f) === "package.json")) {
    const dir = dirOf(path);
    if (cfDirs.has(dir)) continue;
    const pkg = readJson<Pkg>(repo, path);
    if (!pkg) continue;
    const d = deps(pkg);
    const name = unitName(dir, pkg.name ?? repoName);
    const deploy = nodeDeploy(repo, dir);
    const hosted = deploy.kind !== "local" || built(dir);
    const ts = !!repo.read(joinPath(dir, "tsconfig.json"));
    const ext = ts ? "ts" : "js";
    const extras = d["@trpc/server"] ? { extras: ["trpc"] } : {};
    const unit = (framework: string, entry: string | null, runtime: Runtime = "node"): Unit => ({
      name,
      dir,
      runtime,
      framework,
      entry,
      deploy,
      ...extras,
    });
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
      out.push(unit("next", existing ?? joinPath(dir, `${src ? "src/" : ""}instrumentation.${ext}`)));
      continue;
    }
    if (d.nuxt) {
      const tsNuxt = ts || !!repo.read(joinPath(dir, "nuxt.config.ts"));
      const existing = firstExisting(repo, dir, ["server/plugins/pagerless.ts", "server/plugins/pagerless.js"]);
      out.push(unit("nuxt", existing ?? joinPath(dir, `server/plugins/pagerless.${tsNuxt ? "ts" : "js"}`)));
      continue;
    }
    if (d["@sveltejs/kit"]) {
      const existing = firstExisting(repo, dir, ["src/hooks.server.ts", "src/hooks.server.js"]);
      out.push(unit("sveltekit", existing ?? joinPath(dir, `src/hooks.server.${ext}`)));
      continue;
    }
    if (d.astro) {
      if (!astroServer(repo, dir, d)) continue;
      const existing = firstExisting(repo, dir, [
        "src/middleware.ts",
        "src/middleware.js",
        "src/middleware/index.ts",
        "src/middleware/index.js",
      ]);
      out.push(unit("astro", existing ?? joinPath(dir, `src/middleware.${ext}`)));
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
      out.push(unit(`${rr ? "react-router" : "remix"}${shopify ? " (Shopify app)" : ""}`, entry));
      continue;
    }
    if (d.electron) {
      const entry =
        sourceEntry(repo, dir, pkg) ??
        firstExisting(repo, dir, [
          "src/main.ts",
          "src/main/index.ts",
          "electron/main.ts",
          "main.js",
          "src/main.js",
          "electron/main.js",
        ]);
      out.push(unit("electron", entry));
      continue;
    }
    if (d.expo || d["react-native"]) {
      const expoRouter = pkg.main === "expo-router/entry" || !!d["expo-router"];
      // Expo starts from the router layout or App; bare React Native from index.js (AppRegistry).
      const main = pkg.main && !pkg.main.includes("/entry") && !pkg.main.includes("node_modules") ? [pkg.main] : [];
      const apps = ["App.tsx", "App.jsx", "App.js"];
      const index = ["index.js", "index.ts", "index.tsx"];
      const entry = firstExisting(repo, dir, [
        ...(expoRouter ? ["app/_layout.tsx", "app/_layout.jsx", "app/_layout.js", "src/app/_layout.tsx"] : []),
        ...main,
        ...(d.expo ? [...apps, ...index] : [...index, ...apps]),
      ]);
      out.push(unit(d.expo ? "expo" : "react-native", entry));
      continue;
    }
    const server = NODE_SERVERS.find(([dep]) => d[dep])?.[1];
    const bun = runsOnBun(pkg);
    if (server || bun) {
      const entry =
        sourceEntry(repo, dir, pkg) ??
        firstExisting(repo, dir, [
          "src/main.ts",
          "src/index.ts",
          "src/server.ts",
          "src/app.ts",
          "index.ts",
          "index.js",
          "server.js",
          "app.js",
        ]);
      out.push(unit(server ?? (bun ? "bun" : "node"), entry, bun ? "bun" : "node"));
      continue;
    }
    // A single-page app shipped as files (nginx image, Pages): errors come from the browser.
    if (d.vite && SPA_LIBS.some((l) => d[l]) && hosted) {
      out.push({ name, dir, runtime: "node", framework: "browser app (vite)", entry: spaEntry(repo, dir), deploy });
    }
  }
  return out;
}

// ------------------------------------------------------------------ Deno

type DenoJson = { tasks?: Record<string, string>; imports?: Record<string, string>; main?: string };

/** Deno projects (deno.json / deno.jsonc): their entry from the start task, or main.ts. */
function denoUnits(repo: Repo, repoName: string): Unit[] {
  const out: Unit[] = [];
  for (const path of repo.files.filter((f) => /(^|\/)deno\.jsonc?$/.test(f))) {
    const dir = dirOf(path);
    const cfg = readJson<DenoJson>(repo, path) ?? {};
    const task = scriptEntry(cfg.tasks?.start) ?? scriptEntry(cfg.tasks?.dev) ?? scriptEntry(cfg.tasks?.serve);
    const entry =
      (task ? firstExisting(repo, dir, [task.replace(/^\.\//, "")]) : null) ??
      firstExisting(repo, dir, ["main.ts", "src/main.ts", "server.ts", "main.tsx", "mod.ts"]);
    if (!entry) continue;
    const imports = Object.keys(cfg.imports ?? {}).join(" ") + (repo.read(entry) ?? "");
    const framework = /\$fresh|@fresh\/core/.test(imports)
      ? "fresh"
      : /\bhono\b/.test(imports)
        ? "hono"
        : /\boak\b/.test(imports)
          ? "oak"
          : null;
    out.push({ name: unitName(dir, repoName), dir, runtime: "deno", framework, entry, deploy: { kind: "local" } });
  }
  return out;
}

// ------------------------------------------------------------------ Go

function goUnits(repo: Repo): Unit[] {
  // Every Go main is a candidate; detect() keeps only the deployed ones.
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
      // Its own package and the module packages it imports: the router is often built elsewhere.
      const g = goUnit(repo, dir);
      out.push({
        name: unitName(dir, baseName(modName)),
        dir,
        runtime: "go",
        framework: g.framework,
        entry: file,
        deploy: { kind: "local" },
        adapters: g.adapters,
      });
    }
  }
  return out;
}

/** Temporal schedules created in Go code, as jobs; plus the prefixes of runtime-made ones. */
function temporalJobs(repo: Repo): { jobs: Job[]; dynamic: string[] } {
  const t = temporalSchedules(repo);
  return {
    jobs: t.schedules.map((s) => ({ name: s.id, schedule: s.schedule, source: "temporal" as const, file: s.file })),
    dynamic: t.dynamic,
  };
}

export { goEvery } from "./golang.js";

// ------------------------------------------------------------------ Python

/** A Lambda's code folder: its `filename`, or the `archive_file` that builds it, relative to the .tf file. */
function lambdaDir(l: TfResource, archives: TfResource[], vars: Vars): string | null {
  const tfDir = dirOf(l.file);
  const resolve = (p: string) => joinPath(tfDir, sub(p, vars).replace(/^\$\{path\.(module|root)\}\/?/, ""));
  const fileExpr = exprAttr(l.body, "filename") ?? "";
  const archive = /data\.archive_file\.([\w-]+)/.exec(fileExpr)?.[1];
  if (archive) {
    const a = archives.find((x) => x.name === archive);
    if (!a) return null;
    const src = strAttr(a.body, "source_file");
    if (src) return dirOf(resolve(src));
    const sd = strAttr(a.body, "source_dir");
    return sd ? resolve(sd) : null;
  }
  const lit = strAttr(l.body, "filename") ?? strAttr(l.body, "source_dir");
  return lit ? dirOf(resolve(lit)) : null;
}

function pythonUnits(lambdas: TfResource[], archives: TfResource[], vars: Vars, locals: Vars): Unit[] {
  const out: Unit[] = [];
  for (const l of lambdas) {
    if (!(strAttr(l.body, "runtime") ?? "").startsWith("python")) continue;
    const dir = lambdaDir(l, archives, vars);
    out.push({
      name: l.name,
      dir: dir ?? dirOf(l.file),
      runtime: "python",
      framework: "lambda",
      // No Python package yet: Lambda errors reach Pagerless through their CloudWatch alarms.
      entry: null,
      deploy: { kind: "lambda", functions: [subAll(strAttr(l.body, "function_name") ?? l.name, vars, locals)] },
    });
  }
  return out;
}

// ------------------------------------------------------------------ AWS (Terraform)

type Vars = Map<string, string>;

/** `${var.name}-alerts` → "proofsource-api-alerts" when the variable has a plain default; else left as is. */
function sub(s: string, vars: Vars): string {
  return s.replace(/\$\{var\.([\w-]+)\}/g, (m, k: string) => vars.get(k) ?? m);
}

/** `${local.prefix}x` and `${var.name}-x` → literal when both resolve through plain defaults; else left as is. */
function subAll(s: string, vars: Vars, locals: Vars): string {
  return sub(
    s.replace(/\$\{local\.([\w-]+)\}/g, (m, k: string) => locals.get(k) ?? m),
    vars,
  );
}

/** Literal names only: one with an unresolved `${…}` can't be looked up in AWS. */
function literal(s: string | null, vars: Vars): string | null {
  if (s === null) return null;
  const r = sub(s, vars);
  return r.includes("${") ? null : r;
}

type Aws = {
  archives: TfResource[];
  vars: Vars;
  /** `locals { k = "…" }` string values, with their `${var.…}` already resolved. */
  locals: Vars;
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
  const archives: TfResource[] = [];
  const vars: Vars = new Map();
  const rawLocals: Vars = new Map();
  let region: string | null = null;
  let regionVar: string | null = null;
  for (const f of repo.files.filter((x) => x.endsWith(".tf"))) {
    const text = repo.read(f) ?? "";
    res.push(...tfBlocks(f, text));
    archives.push(...tfBlocks(f, text, "data").filter((b) => b.type === "archive_file"));
    for (const m of text.matchAll(/variable\s+"([\w-]+)"\s*\{[^}]*?\bdefault\s*=\s*"([^"$]*)"/g)) {
      if (!vars.has(m[1] ?? "")) vars.set(m[1] ?? "", m[2] ?? "");
    }
    for (const b of text.matchAll(/^locals\s*\{([\s\S]*?)^\}/gm)) {
      for (const m of (b[1] ?? "").matchAll(/^[ \t]*([\w-]+)[ \t]*=[ \t]*"([^"\n]*)"[ \t]*$/gm)) {
        if (!rawLocals.has(m[1] ?? "")) rawLocals.set(m[1] ?? "", m[2] ?? "");
      }
    }
    // The default provider only: an aliased one (proofsource's backup copy region) isn't where things run.
    for (const p of text.matchAll(/provider\s+"aws"\s*\{([^}]*)\}/g)) {
      const body = p[1] ?? "";
      if (/^\s*alias\s*=/m.test(body)) continue;
      region ??= /^\s*region\s*=\s*"([^"]+)"/m.exec(body)?.[1] ?? null;
      regionVar ??= /^\s*region\s*=\s*var\.([\w-]+)\s*$/m.exec(body)?.[1] ?? null;
    }
  }
  const locals: Vars = new Map([...rawLocals].map(([k, v]) => [k, sub(v, vars)]));
  // `region = var.region` (proofsource's shape): use the variable's default.
  if (!region && regionVar) region = vars.get(regionVar) || null;
  const of = (t: string) => res.filter((r) => r.type === t);
  // connect's own pagerless.tf (its topic and job alarms) is Pagerless wiring, not the person's alarms.
  const theirs = (t: string) => of(t).filter((r) => !/(^|\/)pagerless\.tf$/.test(r.file));
  const topics = theirs("aws_sns_topic").map((r) => ({
    resource: `aws_sns_topic.${r.name}`,
    name: literal(strAttr(r.body, "name"), vars),
    file: r.file,
    approx: multiplicity(r.body).n !== 1 || multiplicity(r.body).approx,
  }));
  const alarms = theirs("aws_cloudwatch_metric_alarm").map((r) => {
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
    if (s)
      jobs.push({
        name: literal(strAttr(r.body, "name"), vars) ?? r.name,
        schedule: s,
        source: "aws-scheduler",
        file: r.file,
      });
  }
  for (const r of of("aws_cloudwatch_event_rule")) {
    const s = strAttr(r.body, "schedule_expression");
    if (s)
      jobs.push({
        name: literal(strAttr(r.body, "name"), vars) ?? r.name,
        schedule: s,
        source: "eventbridge",
        file: r.file,
        resource: `aws_cloudwatch_event_rule.${r.name}`,
      });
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
      executionRoleArn: exprAttr(t.body, "execution_role_arn")?.trim() || null,
      container: /container_definitions[\s\S]*?\bname\s*=\s*"([^"]+)"/.exec(t.body)?.[1] ?? null,
      file: t.file,
    };
  });
  // pagerless.tf goes next to the most AWS resources.
  const byDir = new Map<string, number>();
  for (const r of res) if (r.type.startsWith("aws_")) byDir.set(dirOf(r.file), (byDir.get(dirOf(r.file)) ?? 0) + 1);
  const tfDir = [...byDir].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
  return { tfDir, region, topics, alarms, jobs, ecs, lambdas: of("aws_lambda_function"), archives, vars, locals };
}

/**
 * A Go/Node unit runs on ECS when a task is named after it exactly: the resource ("api", "shopify_app"),
 * its container ("dashboard"), or a family/service ending in "-api". Never a loose word match (every
 * family starting "${var.name}-api-…" is not the api).
 */
function matchEcs(unit: Unit, ecs: EcsTask[]): EcsTask | null {
  const n = unit.name.toLowerCase();
  const norm = (s: string | null) => (s ?? "").toLowerCase().replace(/_/g, "-");
  const res = (t: EcsTask) => norm(t.resource.split(".")[1] ?? null);
  return (
    ecs.find((t) => res(t) === n) ??
    ecs.find((t) => norm(t.container) === n) ??
    ecs.find((t) => res(t).split("-")[0] === n) ??
    ecs.find((t) => [t.family, t.service].some((x) => norm(x).endsWith(`-${n}`))) ??
    null
  );
}

/**
 * What a task is called in ECS, so signals under any of those names find their unit: the service
 * ("proofsource-api-api"), the task family and the container. Unresolvable names are left out.
 */
function ecsNames(t: EcsTask, vars: Vars, locals: Vars): string[] {
  const out: string[] = [];
  for (const raw of [t.service, t.family, t.container]) {
    const n = raw === null ? null : subAll(raw, vars, locals);
    if (n && !n.includes("${") && !out.includes(n)) out.push(n);
  }
  return out;
}

// ------------------------------------------------------------------ Dockerfiles

type Docker = { dir: string; runs: string[]; builds: string[] };

/** What each Dockerfile runs (ENTRYPOINT/CMD binaries) and which Go packages it builds. */
function dockerfiles(repo: Repo): Docker[] {
  return repo.files
    .filter((f) => /(^|\/)Dockerfile(\.[\w-]+)?$/.test(f))
    .map((f) => {
      const text = (repo.read(f) ?? "").replace(/\\\n/g, " ");
      const runs: string[] = [];
      for (const m of text.matchAll(/^(?:ENTRYPOINT|CMD)\s+(.+)$/gm)) {
        const arg = m[1] ?? "";
        const parts = arg.trim().startsWith("[")
          ? [...arg.matchAll(/"([^"]+)"/g)].map((x) => x[1] ?? "")
          : arg.trim().split(/\s+/);
        for (const p of parts) if (p.startsWith("/") || p.startsWith("./")) runs.push(baseName(p));
      }
      const builds = [...text.matchAll(/go build[^\n]*?\s(\.\/[\w./-]*|\.)(?=\s|$)/gm)].map((m) => m[1] ?? "");
      return { dir: dirOf(f), runs, builds };
    });
}

// ------------------------------------------------------------------ all of it

export function detect(repo: Repo, repoName: string): Detection {
  const jobs: Job[] = [];
  const cf = cloudflareUnits(repo, jobs);
  const a = aws(repo);
  const docker = dockerfiles(repo);
  const hasDocker = (dir: string) => docker.some((x) => x.dir === dir);
  const deno = denoUnits(repo, repoName);
  // Folders with a server on Cloudflare (Workers, Pages Functions) or Deno aren't also Node services.
  const cfServer = new Set([...cf.filter((u) => u.entry !== null).map((u) => u.dir), ...deno.map((u) => u.dir)]);
  const node = nodeUnits(repo, cfServer, repoName, (dir) => hasDocker(dir) || hasStart(repo, dir));
  const skipped: string[] = [];
  const deployed = (u: Unit): Unit | null => {
    const t = matchEcs(u, a.ecs);
    if (t)
      return {
        ...u,
        deploy: {
          kind: "ecs",
          service: t.service ?? t.family ?? t.resource,
          taskDefinition: t.resource,
          names: ecsNames(t, a.vars, a.locals),
        },
      };
    if (u.runtime === "node" || u.runtime === "bun") {
      if (
        APP_FRAMEWORKS.has(u.framework ?? "") ||
        u.deploy.kind !== "local" ||
        hasDocker(u.dir) ||
        hasStart(repo, u.dir)
      )
        return u;
      skipped.push(u.name);
      return null;
    }
    // Go: an image that runs it (its own Dockerfile, or one whose ENTRYPOINT/CMD is this binary).
    const own = hasDocker(u.dir);
    const runBy = docker.some(
      (x) =>
        x.runs.includes(baseName(u.dir)) && x.builds.some((b) => joinPath(x.dir, b) === u.dir || b === `./${u.dir}`),
    );
    if (own || runBy) return u;
    skipped.push(u.name);
    return null;
  };
  const kept = [...goUnits(repo), ...node].map(deployed).filter((u): u is Unit => u !== null);
  const py = pythonUnits(a.lambdas, a.archives, a.vars, a.locals);
  const devices = LANGS.flatMap((l) => l.detect(repo));
  // An extension's package.json is its bundler's, not a Node service.
  const deviceDirs = new Set(devices.filter((u) => u.runtime === "extension").map((u) => u.dir));
  const servers = kept.filter((u) => !(deviceDirs.has(u.dir) && (u.runtime === "node" || u.runtime === "bun")));
  const units = dedupe([...servers, ...cf, ...deno, ...py, ...devices]).sort(
    (x, y) => x.dir.localeCompare(y.dir) || x.name.localeCompare(y.name),
  );
  const lock = (f: string) => repo.files.includes(f);
  const temporal = temporalJobs(repo);
  return {
    repoName,
    units,
    topics: a.topics,
    alarms: a.alarms,
    jobs: [...a.jobs, ...jobs, ...temporal.jobs],
    temporalDynamic: temporal.dynamic,
    ecs: a.ecs,
    tfDir: a.tfDir,
    awsRegion: a.region,
    skipped: skipped.sort(),
    tools: detectTools(repo),
    packageManager: lock("pnpm-lock.yaml")
      ? "pnpm"
      : lock("yarn.lock")
        ? "yarn"
        : lock("bun.lockb") || lock("bun.lock")
          ? "bun"
          : lock("package-lock.json") ||
              units.some((u) => u.runtime === "node" || u.runtime === "bun" || u.runtime === "cloudflare")
            ? "npm"
            : null,
  };
}

function hasStart(repo: Repo, dir: string): boolean {
  const pkg = readJson<Pkg>(repo, joinPath(dir, "package.json"));
  return Boolean(pkg?.scripts?.start);
}

/** Alarms that actually exist, counting for_each/count; `approx` when some sizes are unknown. */
export function alarmCount(d: Detection): { n: number; approx: boolean } {
  return { n: d.alarms.reduce((s, a) => s + a.count, 0), approx: d.alarms.some((a) => a.approx) };
}
