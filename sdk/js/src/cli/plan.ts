import { devNull, tmpdir } from "node:os";
import { join } from "node:path";
import type { CliCapabilities } from "@pagerless/schema/cli";
import { type Change, changes, GO_MODULE, gitIgnores, ssmName, watchedRules } from "./codemod.js";
import { alarmCount, type Detection, type Job, type Unit } from "./detect.js";
import { unifiedDiff } from "./diff.js";
import { goImports, goModDir } from "./golang.js";
import { pingLine } from "./jobs.js";
import { isDevice, langOf, usable } from "./langs/index.js";
import { dirOf, joinPath, type Repo } from "./repo.js";
import { type Hookup, hookups } from "./tools.js";

/**
 * The plan: what connect will change, where each key goes, which alarms and jobs it found. Built
 * from detection alone (pure), shown in full before anything is touched.
 */

/** Where one unit's key goes. Never the key itself. */
export type KeyTarget =
  | { kind: "wrangler"; worker: string; dir: string }
  | { kind: "wrangler-pages"; project: string; dir: string }
  | { kind: "ssm"; name: string; region: string | null }
  | { kind: "vercel"; dir: string }
  /** CloudWatch alarms: subscribe the topic to ingest's SNS intake (key as basic auth, on stdin). */
  | { kind: "sns"; topic: string; region: string | null; endpoint: string }
  | { kind: "env-file"; path: string; ignored: boolean }
  /** Apps on people's devices: a client key (publishable) written into the app's own start call. */
  | { kind: "in-code"; path: string }
  /**
   * Browser apps: a client key (publishable, never the secret one) as a build-time variable in the app's
   * .env.production. Regression: proofsource's dashboard was told to bake the server key into its bundle.
   */
  | { kind: "build-env"; path: string; name: string }
  | { kind: "none"; why: string };

const DEFAULT_EVENTS = "https://events.pagerless.dev";

export type Command = { cmd: string; args: string[]; cwd: string; why: string };

export type Plan = {
  /** Set by connect once signed in: every Cloudflare service already has undo access. */
  cloudflareConnected?: boolean;
  detection: Detection;
  change: Change;
  keys: Array<{ unit: Unit; target: KeyTarget }>;
  /** One per SNS topic the alarms notify. */
  alarms: KeyTarget[];
  installs: Command[];
  /**
   * Builds of what connect changed, run after the installs and before the commit: a PR that doesn't
   * build never opens (proofsource has no CI on PRs, so nothing else would catch it).
   */
  checks: Command[];
  /** The repo's own deploy command ("make deploy"), for what to do after merging; null when unknown. */
  deploy: string | null;
  /** null = not known yet (dry run without signing in). */
  caps: CliCapabilities | null;
  projectSlug: string;
  /** Where SNS delivers alarms (pagerless.tf subscriptions use it too). */
  snsEndpoint: string;
  /** A Temporal worker has (or gets) the Pagerless interceptor: its schedules check in on their own. */
  temporalWired: boolean;
  /** How to send each monitoring tool's alerts here. */
  tools: Hookup[];
};

/** Compile what was edited, with the repo's own tools; never writes into the repo (Go output to the null device). */
export function buildChecks(repo: Repo, change: Change, pm: string): Command[] {
  const out: Command[] = [];
  const goDirs = new Set(change.edits.filter((e) => e.path.endsWith(".go")).map((e) => goModDir(repo, dirOf(e.path))));
  // `go build` also records the new modules' sums (go.work.sum in a workspace), which then go in the PR.
  for (const dir of goDirs) out.push({ cmd: "go", args: ["build", "-o", devNull, "./..."], cwd: dir, why: "build" });
  const pkgDirs = new Set<string>();
  for (const e of change.edits) {
    if (!/\.(m?[jt]sx?)$/.test(e.path) && !e.path.endsWith("package.json")) continue;
    let dir = dirOf(e.path);
    while (dir !== "." && repo.read(joinPath(dir, "package.json")) === null) dir = dirOf(dir);
    pkgDirs.add(dir);
  }
  for (const dir of pkgDirs) {
    const scripts = (
      JSON.parse(repo.read(joinPath(dir, "package.json")) ?? "{}") as { scripts?: Record<string, string> }
    ).scripts;
    if (scripts?.typecheck) out.push({ cmd: pm, args: ["run", "typecheck"], cwd: dir, why: "type-check" });
  }
  for (const e of change.edits.filter((x) => /(^|\/)functions\/_middleware\.[jt]s$/.test(x.path))) {
    const dir = dirOf(dirOf(e.path));
    const outdir = join(tmpdir(), `pagerless-check-${dir.replace(/[^\w-]/g, "_")}`);
    out.push({
      cmd: "npx",
      args: ["--yes", "wrangler", "pages", "functions", "build", "--outdir", outdir],
      cwd: dir,
      why: "bundle the Pages Functions",
    });
  }
  const tf = change.edits.filter((e) => e.path.endsWith(".tf"));
  if (tf.length > 0)
    out.push({
      cmd: "terraform",
      args: ["fmt", "-check", ...tf.map((e) => e.path)],
      cwd: ".",
      why: "Terraform format",
    });
  return out;
}

/** The repo's own deploy step, so "what now" names it instead of "deploy as usual". */
export function deployCommand(repo: Repo, pm: string): string | null {
  const mk = repo.read("Makefile") ?? "";
  for (const t of ["deploy", "prod-deploy", "deploy-prod", "release"])
    if (new RegExp(`^${t}\\s*:(?!=)`, "m").test(mk)) return `make ${t}`;
  const scripts = (JSON.parse(repo.read("package.json") ?? "{}") as { scripts?: Record<string, string> }).scripts;
  if (scripts?.deploy) return `${pm} run deploy`;
  return null;
}

export function slug(s: string): string {
  return (
    s
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "")
      .slice(0, 40) || "app"
  );
}

function keyTarget(repo: Repo, d: Detection, u: Unit, projectSlug: string, hasVercel: boolean): KeyTarget {
  if (isDevice(u.runtime) && !usable(langOf(u.runtime))) return { kind: "none", why: "SDK not out yet" };
  if (isDevice(u.runtime))
    return u.entry ? { kind: "in-code", path: u.entry } : { kind: "none", why: "client key by hand" };
  if (u.framework?.startsWith("browser app"))
    return { kind: "build-env", path: join(u.dir, ".env.production"), name: "VITE_PAGERLESS_KEY" };
  if (u.framework === "expo")
    return { kind: "build-env", path: join(u.dir, ".env.production"), name: "EXPO_PUBLIC_PAGERLESS_KEY" };
  if (u.framework === "react-native") return { kind: "none", why: "PAGERLESS_KEY inlined at build" };
  if (u.framework === "pages (static)") return { kind: "none", why: "static files" };
  switch (u.deploy.kind) {
    case "cloudflare-worker":
      return { kind: "wrangler", worker: u.deploy.name, dir: u.dir };
    case "cloudflare-pages":
      return { kind: "wrangler-pages", project: u.deploy.project, dir: u.dir };
    case "ecs":
      return { kind: "ssm", name: ssmName(projectSlug), region: d.awsRegion };
    case "lambda":
      return { kind: "none", why: "via CloudWatch alarms" };
    case "vercel":
      if (hasVercel) return { kind: "vercel", dir: u.dir };
      break;
    default:
      break;
  }
  const path = joinPath(u.dir, ".env.local");
  return { kind: "env-file", path, ignored: gitIgnores(repo, path) };
}

export function buildPlan(
  repo: Repo,
  d: Detection,
  o: {
    caps: CliCapabilities | null;
    projectName: string;
    hasVercel: boolean;
    install: boolean;
    /** The web page listing each tool's URL; default: the product's Apps screen. */
    toolsPage?: string;
  },
): Plan {
  const projectSlug = slug(o.projectName);
  const endpoint = o.caps?.snsEndpoint ?? `${DEFAULT_EVENTS}/v1/aws/sns`;
  const change = changes(repo, d, { projectSlug, snsEndpoint: endpoint });
  const alarms: KeyTarget[] = d.topics
    .filter((t) => t.name !== null && !t.approx)
    .map((t) => ({ kind: "sns", topic: t.name ?? "", region: d.awsRegion, endpoint }));
  const keys = d.units.map((unit) => ({ unit, target: keyTarget(repo, d, unit, projectSlug, o.hasVercel) }));
  // A key file that git would pick up gets a .gitignore line first, shown in the diff like any edit.
  for (const k of keys) {
    if (k.target.kind !== "env-file" || k.target.ignored) continue;
    const gi = joinPath(k.unit.dir, ".gitignore");
    const existing = change.edits.find((e) => e.path === gi);
    const before = existing ? existing.after : repo.read(gi);
    if (before?.split("\n").some((l) => l.trim() === ".env.local")) continue;
    const after = `${before ?? ""}${before && !before.endsWith("\n") ? "\n" : ""}.env.local\n`;
    if (existing) existing.after = after;
    else change.edits.push({ path: gi, before, after, why: "keep the key file out of git" });
  }
  const installs: Command[] = [];
  if (o.install) {
    const pkgDirs = [
      ...new Set(
        change.edits
          .filter((e) => e.path.endsWith("package.json"))
          .map((e) => e.path.replace(/\/?package\.json$/, "") || "."),
      ),
    ];
    const pm = d.packageManager ?? "npm";
    const root = repo.files.some((f) =>
      ["pnpm-lock.yaml", "yarn.lock", "package-lock.json", "bun.lock", "bun.lockb"].includes(f),
    );
    if (root && pkgDirs.length > 0) installs.push({ cmd: pm, args: ["install"], cwd: ".", why: "install pagerless" });
    else for (const dir of pkgDirs) installs.push({ cmd: pm, args: ["install"], cwd: dir, why: "install pagerless" });
    // Per Go module: the core and every adapter its edited files now import.
    const goPkgs = new Map<string, Set<string>>();
    for (const e of change.edits.filter((x) => x.path.endsWith(".go"))) {
      const dir = goModDir(repo, dirOf(e.path));
      const pkgs = goPkgs.get(dir) ?? new Set<string>();
      for (const p of goImports(e.after)) if (p === GO_MODULE || p.startsWith(`${GO_MODULE}/`)) pkgs.add(p);
      goPkgs.set(dir, pkgs);
    }
    for (const [dir, pkgs] of goPkgs) {
      const mods = [GO_MODULE, ...[...pkgs].filter((p) => p !== GO_MODULE).sort()];
      const adapters =
        mods.length > 1
          ? ` and its ${mods
              .slice(1)
              .map((m) => m.split("/").at(-1))
              .join(", ")} adapter${mods.length > 2 ? "s" : ""}`
          : "";
      installs.push({
        cmd: "go",
        args: ["get", ...mods.map((m) => `${m}@latest`)],
        cwd: dir,
        why: `add the Go package${adapters}`,
      });
    }
    for (const u of d.units) {
      const c = change.edits.some((e) => e.path.startsWith(u.dir === "." ? "" : `${u.dir}/`))
        ? langOf(u.runtime)?.install?.(u)
        : null;
      if (c) installs.push(c);
    }
  }
  const checks = o.install ? buildChecks(repo, change, d.packageManager ?? "npm") : [];
  const wired = (t: string | null) => (t ?? "").includes("pagerlesstemporal.New(");
  const temporalWired =
    change.edits.some((e) => wired(e.after)) || repo.files.some((f) => f.endsWith(".go") && wired(repo.read(f)));
  const ingestBase = (o.caps?.eventsUrl ?? `${DEFAULT_EVENTS}/v1/events`).replace(/\/v1\/events$/, "");
  const tools = hookups(d.tools, { ingestBase, toolsPage: o.toolsPage ?? "https://app.pagerless.dev/apps" });
  return {
    detection: d,
    change,
    keys,
    alarms,
    installs,
    caps: o.caps,
    projectSlug,
    snsEndpoint: endpoint,
    checks,
    deploy: deployCommand(repo, d.packageManager ?? "npm"),
    temporalWired,
    tools,
  };
}

// ------------------------------------------------------------------ rendering

export type Style = {
  bold(s: string): string;
  dim(s: string): string;
  green(s: string): string;
  red(s: string): string;
  amber(s: string): string;
};

export function style(color: boolean): Style {
  const w = (a: number, b: number) => (s: string) => (color ? `\u001b[${a}m${s}\u001b[${b}m` : s);
  return { bold: w(1, 22), dim: w(2, 22), green: w(32, 39), red: w(31, 39), amber: w(33, 39) };
}

export function keyWhere(t: KeyTarget): string {
  switch (t.kind) {
    case "wrangler":
      return `wrangler secret (${t.worker})`;
    case "wrangler-pages":
      return `wrangler pages secret (${t.project})`;
    case "ssm":
      return `AWS SSM ${t.name} → ECS secret`;
    case "vercel":
      return "Vercel env (production)";
    case "sns":
      return `SNS subscription on ${t.topic}`;
    case "env-file":
      return `${t.path}${t.ignored ? "" : " (+ .gitignore)"}`;
    case "in-code":
      return `client key in ${t.path} (publishable: it ships in the app)`;
    case "build-env":
      return `client key as ${t.name} in ${t.path} (publishable, never the secret key)`;
    case "none":
      return `no key: ${t.why}`;
  }
}

function unitChange(p: Plan, u: Unit): string {
  if (p.change.manual.some((m) => m.unit === u.name)) return "by hand (below)";
  const paths = new Set([...(u.entry ? [u.entry] : []), ...(p.change.unitFiles?.[u.name] ?? [])]);
  const es = p.change.edits.filter((x) => paths.has(x.path));
  if (es.length === 0) return u.entry ? "already done" : "no code change";
  if (es.length === 1 && es[0]?.before === null) return "new file";
  let added = 0;
  let removed = 0;
  for (const e of es) {
    const diff = unifiedDiff(e.path, e.before, e.after).split("\n");
    added += diff.filter((l) => l.startsWith("+") && !l.startsWith("+++")).length;
    removed += diff.filter((l) => l.startsWith("-") && !l.startsWith("---")).length;
  }
  const n = es.length > 1 ? ` in ${es.length} files` : "";
  return removed ? `+${added} −${removed} lines${n}` : `+${added} line${added === 1 ? "" : "s"}${n}`;
}

/** Where a unit runs, in two words. */
function where(u: Unit): string {
  switch (u.deploy.kind) {
    case "ecs":
      return "ECS";
    case "lambda":
      return "Lambda";
    case "cloudflare-worker":
      return "Worker";
    case "cloudflare-pages":
      return "Pages";
    case "vercel":
      return "Vercel";
    case "railway":
      return "Railway";
    case "local":
      return "";
  }
}

/** The key column: where it goes, short. */
function keyShort(t: KeyTarget | undefined): string {
  if (!t) return "";
  switch (t.kind) {
    case "wrangler":
      return `wrangler secret · ${t.worker}`;
    case "wrangler-pages":
      return `Pages secret · ${t.project}`;
    case "ssm":
      return "SSM SecureString → task secret";
    case "vercel":
      return "Vercel env";
    case "sns":
      return `SNS · ${t.topic}`;
    case "env-file":
      return t.path;
    case "in-code":
      return `client key · ${t.path}`;
    case "build-env":
      return `client key · ${t.name}`;
    case "none":
      return `— ${t.why}`;
  }
}

const SOURCE: Record<string, string> = {
  "aws-scheduler": "EventBridge Scheduler",
  eventbridge: "EventBridge rule",
  wrangler: "Workers cron",
  temporal: "Temporal schedule",
};

/** The plan as the terminal shows it. Columns line up; nothing wraps at 100 characters. */
export function renderPlan(p: Plan, s: Style): string {
  const d = p.detection;
  const out: string[] = [];
  const pad = (x: string, n: number) => x + " ".repeat(Math.max(1, n - x.length));
  const rows = d.units.map((u) => [
    u.name,
    // "Cloudflare · Workers", not "Cloudflare · Workers · Worker".
    [fw(u), fw(u).includes(where(u)) ? "" : where(u)].filter(Boolean).join(" · "),
    unitChange(p, u),
    keyShort(p.keys.find((x) => x.unit === u)?.target),
  ]);
  const w = [0, 1, 2].map((i) => Math.max(...rows.map((r) => (r[i] ?? "").length), 4) + 2);
  out.push(s.bold(`${d.units.length} service${d.units.length === 1 ? "" : "s"} in ${d.repoName}`));
  out.push(s.dim(`  ${pad("service", w[0] ?? 8)}${pad("runs on", w[1] ?? 8)}${pad("change", w[2] ?? 8)}key`));
  for (const r of rows)
    out.push(
      `  ${pad(r[0] ?? "", w[0] ?? 8)}${pad(r[1] ?? "", w[1] ?? 8)}${pad(r[2] ?? "", w[2] ?? 8)}${s.dim(r[3] ?? "")}`,
    );
  if (d.skipped.length > 0) {
    const shown = d.skipped.slice(0, 6).join(", ");
    out.push(
      s.dim(
        `  Skipped ${d.skipped.length} not deployed (tools, backfills): ${shown}${d.skipped.length > 6 ? ", …" : ""}`,
      ),
    );
  }
  const ac = alarmCount(d);
  out.push("");
  out.push(s.bold("Alarms"));
  if (d.alarms.length === 0) out.push(`  ${s.dim("No CloudWatch alarms in Terraform.")}`);
  else {
    const topics = d.topics.map((t) => t.name ?? t.resource).join(", ");
    out.push(
      `  ${ac.n}${ac.approx ? "+" : ""} CloudWatch alarm${ac.n === 1 ? "" : "s"} on ${d.topics.length} SNS topic${d.topics.length === 1 ? "" : "s"} (${topics})`,
    );
    out.push("  → subscribes each topic to Pagerless (aws sns subscribe; the key goes in on stdin, never into a file)");
    const unnamed = d.topics.filter((t) => t.name === null).map((t) => t.resource);
    if (unnamed.length > 0)
      out.push(`  → ${unnamed.join(", ")}: name built at apply time, so pagerless.tf subscribes it (terraform apply)`);
  }
  out.push("");
  out.push(s.bold("Scheduled jobs"));
  if (d.jobs.length === 0) out.push(`  ${s.dim("None found.")}`);
  const jw = Math.max(...d.jobs.map((j) => j.name.length), 4) + 2;
  for (const j of d.jobs.slice(0, 12))
    out.push(`  ${pad(j.name, jw)}${pad(j.schedule, 22)}${s.dim(SOURCE[j.source] ?? j.source)}`);
  if (d.jobs.length > 12) out.push(s.dim(`  … and ${d.jobs.length - 12} more`));
  const watched = new Set(watchedRules(d).map((r) => r.job));
  if (watched.size > 0)
    out.push(
      `  → ${watched.size} EventBridge rule${watched.size === 1 ? "" : "s"}: pagerless.tf adds alarms that page on a failed or missed run (no code change)`,
    );
  const rest = d.jobs.filter((j) => !watched.has(j));
  if (rest.length > 0) {
    out.push("  → the others are watched from their first ping (then a missed or failed run pages you):");
    const base = (p.caps?.eventsUrl ?? `${DEFAULT_EVENTS}/v1/events`).replace(/\/v1\/events$/, "");
    const kinds = new Map<string, Job>();
    for (const j of rest) {
      const k = j.source === "wrangler" ? "Workers cron" : j.source === "temporal" ? "Temporal" : "AWS schedule";
      if (!kinds.has(k)) kinds.set(k, j);
    }
    for (const [k, j] of kinds)
      out.push(`    ${pad(`${k}:`, 15)}${s.dim(pingLine({ ...j, name: "<job>" }, base, p.temporalWired))}`);
  }
  if (p.tools.length > 0) {
    out.push("");
    out.push(s.bold("Other monitoring tools"));
    out.push("  → their alerts open and close problems here. Connect changes nothing in them; do this once:");
    for (const t of p.tools) {
      out.push(`  ${t.title}`);
      for (const step of t.steps) out.push(`    ${step}`);
      if (t.snippet) for (const line of t.snippet.split("\n")) out.push(s.dim(`      ${line}`));
    }
  }
  out.push("");
  out.push(s.bold("Undo access"));
  const hosts = undoHosts(p);
  if (hosts.length === 0) out.push(`  ${s.dim("Nothing to connect.")}`);
  for (const h of hosts) out.push(`  ${h}`);
  if (p.change.manual.length > 0) {
    out.push("");
    out.push(s.bold(s.amber("By hand (couldn't do these safely)")));
    for (const m of p.change.manual) out.push(`  ${m.unit}: ${m.what}`);
  }
  if (p.installs.length > 0) {
    out.push("");
    out.push(s.bold("Then runs"));
    for (const c of p.installs) out.push(`  ${s.dim(c.cwd === "." ? "" : `(${c.cwd}) `)}${c.cmd} ${c.args.join(" ")}`);
  }
  return `${out.join("\n")}\n`;
}

/** Framework ids → the names people know them by. */
const FRAMEWORK_NAMES: Record<string, string> = {
  next: "Next.js",
  nuxt: "Nuxt",
  sveltekit: "SvelteKit",
  astro: "Astro",
  "react-router": "React Router",
  remix: "Remix",
  nestjs: "NestJS",
  express: "Express",
  fastify: "Fastify",
  koa: "Koa",
  hono: "Hono",
  fresh: "Fresh",
  oak: "Oak",
  electron: "Electron",
  expo: "Expo",
  "react-native": "React Native",
  workers: "Workers",
  pages: "Pages Functions",
  "pages (static)": "Pages (static)",
  gin: "Gin",
  echo: "Echo",
  temporal: "Temporal",
  lambda: "Lambda",
  trpc: "tRPC",
};

/** "next" → "Next.js"; "react-router (Shopify app)" → "React Router (Shopify app)". */
export function frameworkName(id: string): string {
  const exact = FRAMEWORK_NAMES[id];
  if (exact) return exact;
  const m = /^([^(]+?)(\s*\(.*\))?$/.exec(id);
  const base = m?.[1] ?? id;
  return `${FRAMEWORK_NAMES[base] ?? base}${m?.[2] ?? ""}`;
}

/** Desktop and phone apps: the runtime word would only mislead ("Node · Expo"). */
const CLIENT_APPS = new Set(["electron", "expo", "react-native"]);

const RUNTIME_WORD: Partial<Record<Unit["runtime"], string>> = {
  cloudflare: "Cloudflare",
  node: "Node",
  bun: "Bun",
  deno: "Deno",
  go: "Go",
  python: "Python",
};

function fw(u: Unit): string {
  const r = langOf(u.runtime)?.label ?? RUNTIME_WORD[u.runtime] ?? u.runtime;
  const own = u.framework && u.framework !== u.runtime ? frameworkName(u.framework) : null;
  const name = own ? [own, ...(u.extras ?? []).map(frameworkName)].join(" + ") : null;
  if (name && CLIENT_APPS.has(u.framework ?? "")) return name;
  return name ? `${r} · ${name}` : r;
}

export function undoHosts(p: Plan): string[] {
  const d = p.detection;
  const out: string[] = [];
  if (d.units.some((u) => u.runtime === "cloudflare")) {
    out.push(
      p.cloudflareConnected
        ? "Cloudflare: connected (Pagerless can undo a bad deploy)"
        : "Cloudflare: opens a token page with only Workers/Pages edit filled in; you paste the token",
    );
  }
  if (d.ecs.length > 0 || d.units.some((u) => u.deploy.kind === "lambda")) {
    out.push(
      p.caps === null
        ? "AWS: a one-click CloudFormation link that creates a role Pagerless can assume (if set up on your server)"
        : p.caps.awsRole
          ? "AWS: a one-click CloudFormation link that creates a role Pagerless can assume (your click)"
          : "AWS: not yet: undo through AWS isn't on for your Pagerless server",
    );
  }
  return out;
}

export function renderDiff(p: Plan, s: Style): string {
  return p.change.edits
    .map((e) =>
      unifiedDiff(e.path, e.before, e.after)
        .split("\n")
        .map((l) =>
          l.startsWith("+++") || l.startsWith("---")
            ? s.bold(l)
            : l.startsWith("+")
              ? s.green(l)
              : l.startsWith("-")
                ? s.red(l)
                : l.startsWith("@@")
                  ? s.dim(l)
                  : l,
        )
        .join("\n"),
    )
    .join("");
}
