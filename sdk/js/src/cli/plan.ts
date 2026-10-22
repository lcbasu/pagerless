import type { CliCapabilities } from "@pagerless/schema";
import { type Change, changes, GO_MODULE, gitIgnores, ssmName } from "./codemod.js";
import { alarmCount, type Detection, type Unit } from "./detect.js";
import { unifiedDiff } from "./diff.js";
import { pingLine } from "./jobs.js";
import { joinPath, type Repo } from "./repo.js";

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
  | { kind: "none"; why: string };

const DEFAULT_EVENTS = "https://events.pagerless.dev";

export type Command = { cmd: string; args: string[]; cwd: string; why: string };

export type Plan = {
  detection: Detection;
  change: Change;
  keys: Array<{ unit: Unit; target: KeyTarget }>;
  /** One per SNS topic the alarms notify. */
  alarms: KeyTarget[];
  installs: Command[];
  /** null = not known yet (dry run without signing in). */
  caps: CliCapabilities | null;
  projectSlug: string;
};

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
  switch (u.deploy.kind) {
    case "cloudflare-worker":
      return { kind: "wrangler", worker: u.deploy.name, dir: u.dir };
    case "cloudflare-pages":
      return { kind: "wrangler-pages", project: u.deploy.project, dir: u.dir };
    case "ecs":
      return { kind: "ssm", name: ssmName(projectSlug), region: d.awsRegion };
    case "lambda":
      return { kind: "none", why: "Lambda errors come in through their CloudWatch alarms" };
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
  o: { caps: CliCapabilities | null; projectName: string; hasVercel: boolean; install: boolean },
): Plan {
  const projectSlug = slug(o.projectName);
  const change = changes(repo, d, { projectSlug });
  const endpoint = o.caps?.snsEndpoint ?? `${DEFAULT_EVENTS}/v1/aws/sns`;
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
    const goDirs = new Set(
      d.units
        .filter((u) => u.runtime === "go" && change.edits.some((e) => e.path === u.entry))
        .map((u) => goModDir(repo, u.dir)),
    );
    for (const dir of goDirs)
      installs.push({ cmd: "go", args: ["get", `${GO_MODULE}@latest`], cwd: dir, why: "add the Go package" });
  }
  return { detection: d, change, keys, alarms, installs, caps: o.caps, projectSlug };
}

function goModDir(repo: Repo, dir: string): string {
  let cur = dir;
  for (;;) {
    if (repo.files.includes(joinPath(cur, "go.mod"))) return cur;
    if (cur === ".") return ".";
    cur = cur.includes("/") ? cur.slice(0, cur.lastIndexOf("/")) : ".";
  }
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
    case "none":
      return `no key: ${t.why}`;
  }
}

function unitChange(p: Plan, u: Unit): string {
  const e = p.change.edits.find((x) => x.path === u.entry);
  if (u.runtime === "python") return "no code change";
  if (p.change.manual.some((m) => m.unit === u.name)) return "one line by hand (below)";
  if (!e) return "already connected";
  if (e.before === null) return `new ${u.entry}`;
  const added = unifiedDiff(e.path, e.before, e.after)
    .split("\n")
    .filter((l) => l.startsWith("+") && !l.startsWith("+++")).length;
  const removed = unifiedDiff(e.path, e.before, e.after)
    .split("\n")
    .filter((l) => l.startsWith("-") && !l.startsWith("---")).length;
  return `${added + removed} line${added + removed === 1 ? "" : "s"} in ${u.entry}`;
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
  const w1 = Math.max(8, ...d.units.map((u) => u.name.length)) + 2;
  const w2 = Math.max(10, ...d.units.map((u) => fw(u).length)) + 2;
  out.push(s.bold(`Found ${d.units.length} service${d.units.length === 1 ? "" : "s"} in ${d.repoName}`));
  for (const u of d.units) {
    const k = p.keys.find((x) => x.unit === u)?.target;
    out.push(`  ${pad(u.name, w1)}${pad(fw(u), w2)}${unitChange(p, u)}`);
    out.push(`  ${" ".repeat(w1 + w2)}${s.dim(`key → ${k ? keyWhere(k) : "?"}`)}`);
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
  }
  out.push("");
  out.push(s.bold("Scheduled jobs"));
  if (d.jobs.length === 0) out.push(`  ${s.dim("None found.")}`);
  for (const j of d.jobs) out.push(`  ${pad(j.name, 32)}${pad(j.schedule, 22)}${s.dim(SOURCE[j.source] ?? j.source)}`);
  if (d.jobs.length > 0) {
    out.push("  → each is watched from its first ping; then a missed or failed run pages you. One line per job:");
    const base = (p.caps?.eventsUrl ?? `${DEFAULT_EVENTS}/v1/events`).replace(/\/v1\/events$/, "");
    for (const j of d.jobs) out.push(`    ${pad(j.name, 30)}${s.dim(pingLine(j, base))}`);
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

function fw(u: Unit): string {
  const r =
    u.runtime === "cloudflare" ? "Cloudflare" : u.runtime === "node" ? "Node" : u.runtime === "go" ? "Go" : "Python";
  return u.framework ? `${r} · ${u.framework}` : r;
}

export function undoHosts(p: Plan): string[] {
  const d = p.detection;
  const out: string[] = [];
  if (d.units.some((u) => u.runtime === "cloudflare")) {
    out.push("Cloudflare: opens a token page with only Workers/Pages edit filled in; you paste the token");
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
