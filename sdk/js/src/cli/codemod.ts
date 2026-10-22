import { SDK_VERSION } from "../version.js";
import type { Detection, EcsTask } from "./detect.js";
import { joinPath, type Repo } from "./repo.js";
import { indentAt, matchBracket } from "./scan.js";
import { tfBlocks } from "./terraform.js";

/**
 * Small, safe edits per runtime. Each one looks for its own effect first (the import, the wrapper,
 * the Init call), so running connect again changes nothing. When an edit can't be made with
 * certainty it returns a Manual note instead of guessing.
 */

export type Edit = { path: string; before: string | null; after: string; why: string };
export type Manual = { unit: string; what: string };
export type Change = { edits: Edit[]; manual: Manual[] };

export const GO_MODULE = "github.com/lcbasu/pagerless/sdk/go";
export const SSM_DATA = "data.aws_ssm_parameter.pagerless_key";

const AUTO_RE = /(?:from\s+|import\s+|require\(\s*)["']pagerless\/auto["']/;

/** Applies `fn` to a file's text: an Edit when it changed, nothing when it was already done. */
function edit(repo: Repo, path: string, why: string, fn: (text: string) => string | null): Edit | Manual | null {
  const before = repo.read(path);
  if (before === null) return null;
  const after = fn(before);
  if (after === null) return { unit: path, what: why };
  return after === before ? null : { path, before, after, why };
}

function isManual(x: Edit | Manual | null): x is Manual {
  return x !== null && "what" in x;
}

function push(out: Change, x: Edit | Manual | null, manualText?: string, record?: (e: Edit) => void): void {
  if (x === null) return;
  if (isManual(x)) out.manual.push({ unit: x.unit, what: manualText ?? x.what });
  else if (record) record(x);
  else out.edits.push(x);
}

// ------------------------------------------------------------------ JS/TS

/** Index after shebang, directives ("use client"…) and leading comments: where a first import goes. */
function topOfModule(text: string): number {
  const re = /^(?:#![^\n]*\n|\s+|\/\/[^\n]*\n|\/\*[\s\S]*?\*\/|(["'])use [a-z ]+\1;?[^\S\n]*\n)/;
  let i = 0;
  for (;;) {
    const m = re.exec(text.slice(i));
    if (!m || m[0].length === 0) return i;
    i += m[0].length;
  }
}

/** Adds `import "pagerless/auto";` as the first import (it must load before the app's own code). */
export function addAutoImport(text: string, cjs = false): string {
  if (AUTO_RE.test(text)) return text;
  const at = topOfModule(text);
  const line = cjs ? `require("pagerless/auto");\n` : `import "pagerless/auto";\n`;
  return `${text.slice(0, at)}${line}${text.slice(at)}`;
}

/** Next.js loads `instrumentation.ts` once per server start; Node only (the edge runtime has no process hooks). */
export function nextInstrumentation(text: string | null): string | null {
  const body = `if (process.env.NEXT_RUNTIME === "nodejs") await import("pagerless/auto");`;
  if (text === null) return `export async function register() {\n  ${body}\n}\n`;
  if (AUTO_RE.test(text)) return text;
  const m = /export\s+async\s+function\s+register\s*\([^)]*\)\s*(?::\s*[^{]+)?\{/.exec(text);
  if (!m)
    return /\bregister\b/.test(text) ? null : `${text.trimEnd()}\n\nexport async function register() {\n  ${body}\n}\n`;
  const at = (m.index ?? 0) + m[0].length;
  return `${text.slice(0, at)}\n  ${body}${text.slice(at)}`;
}

/** Workers: `export default {…}` / `export default app` → wrapped with withPagerless. */
export function wrapWorkerExport(text: string): string | null {
  if (/\bwithPagerless\s*\(/.test(text)) return text;
  const imp = `import { withPagerless } from "pagerless";\n`;
  let out: string | null = null;
  const lit = /export\s+default\s+\{/.exec(text);
  if (lit) {
    const open = (lit.index ?? 0) + lit[0].length - 1;
    const close = matchBracket(text, open, "js");
    if (close < 0) return null;
    const sat = /^\s*satisfies\s+[\w.]+(?:<[^;\n]*>)?/.exec(text.slice(close + 1));
    const end = close + 1 + (sat?.[0].length ?? 0);
    out = `${text.slice(0, lit.index)}export default withPagerless(${text.slice(open, end).trimEnd()})${text.slice(end)}`;
  } else {
    const id = /export\s+default\s+([A-Za-z_$][\w$]*)[^\S\n]*;?/.exec(text);
    if (!id || id[1] === "class" || id[1] === "function" || id[1] === "async") return null;
    out = text.replace(id[0], `export default withPagerless(${id[1]});`);
  }
  // After the last top-level import, or at the top.
  const imports = [...out.matchAll(/^import\s[^;]*?from\s+["'][^"']+["'];?[^\S\n]*\n/gm)];
  const last = imports.at(-1);
  const at = last ? (last.index ?? 0) + last[0].length : topOfModule(out);
  return `${out.slice(0, at)}${imp}${last ? "" : "\n"}${out.slice(at)}`;
}

/** Pages Functions: one middleware in front of every function. */
export function pagesMiddleware(ts: boolean): string {
  const t = (s: string) => (ts ? s : "");
  return `import { withPagerless } from "pagerless";

// Reports errors and 5xx from every Pages Function (added by \`npx pagerless connect\`).
const pagerless = withPagerless({
  fetch: (_request${t(": Request")}, _env${t(": unknown")}, ctx${t(": { next(): Promise<Response> }")}) => ctx.next(),
});

export const onRequest = (context${t(": EventContext<unknown, string, unknown>")}) =>
  pagerless.fetch(context.request, context.env, {
    next: () => context.next(),
    waitUntil: (p${t(": Promise<unknown>")}) => context.waitUntil(p),
  });
`;
}

/**
 * Adds the package to package.json by inserting text, so the file keeps its own formatting
 * (inline objects stay inline, key order and indent stay as they were).
 */
export function addDependency(text: string, name: string, range: string): string | null {
  let pkg: { dependencies?: Record<string, string>; devDependencies?: Record<string, string> };
  try {
    pkg = JSON.parse(text) as typeof pkg;
  } catch {
    return null;
  }
  if (pkg.dependencies?.[name] || pkg.devDependencies?.[name]) return text;
  const entry = `"${name}": "${range}"`;
  const unit = /^([ \t]+)"/m.exec(text)?.[1] ?? "  ";
  const deps = /^([ \t]*)"dependencies"\s*:\s*\{/m.exec(text);
  if (deps) {
    const open = (deps.index ?? 0) + deps[0].length - 1;
    const close = matchBracket(text, open, "js");
    if (close < 0) return null;
    const inner = text.slice(open + 1, close);
    if (inner.trim() === "") return `${text.slice(0, open + 1)} ${entry} ${text.slice(close)}`;
    if (!inner.includes("\n"))
      return `${text.slice(0, open + 1)} ${entry},${inner.replace(/^ /, " ")}${text.slice(close)}`;
    // One entry per line: insert in alphabetical place, same indent.
    const keys = [...inner.matchAll(/^([ \t]*)"([^"]+)"\s*:/gm)];
    const ind = keys[0]?.[1] ?? `${deps[1]}${unit}`;
    const after = keys.find((k) => (k[2] ?? "").localeCompare(name) > 0);
    if (after) {
      const at = open + 1 + (after.index ?? 0);
      return `${text.slice(0, at)}${ind}${entry},\n${text.slice(at)}`;
    }
    const lastEnd = open + 1 + inner.trimEnd().length;
    return `${text.slice(0, lastEnd)},\n${ind}${entry}${text.slice(lastEnd)}`;
  }
  // No dependencies yet: add the field last, in the file's style.
  const end = text.lastIndexOf("}");
  if (end < 0) return null;
  const body = text.slice(0, end).trimEnd();
  const inline = /^[ \t]*"[^"]+"\s*:\s*\{[^\n]*\}\s*,?\s*$/m.test(text);
  const obj = inline ? `{ ${entry} }` : `{\n${unit}${unit}${entry}\n${unit}}`;
  return `${body},\n${unit}"dependencies": ${obj}\n${text.slice(end)}`;
}

// ------------------------------------------------------------------ Go

/** Adds imports to a Go file, gofmt-style: stdlib in the first group, the rest in the last. */
export function addGoImports(text: string, paths: string[]): string {
  const have = (p: string) => new RegExp(`^\\s*(?:\\w+\\s+)?"${p.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&")}"`, "m");
  const block = /^import \(\n([\s\S]*?)\n\)/m.exec(text);
  const single = /^import\s+((?:\w+\s+)?"[^"]+")[^\S\n]*$/m.exec(text);
  let lines: string[];
  let start: number;
  let end: number;
  if (block) {
    if (paths.every((p) => have(p).test(block[1] ?? ""))) return text;
    lines = (block[1] ?? "").split("\n");
    start = block.index ?? 0;
    end = start + block[0].length;
  } else if (single) {
    lines = [`\t${single[1]}`];
    start = single.index ?? 0;
    end = start + single[0].length;
  } else {
    const pkg = /^package \w+\n/m.exec(text);
    lines = [];
    start = (pkg?.index ?? 0) + (pkg?.[0].length ?? 0);
    end = start;
    text = `${text.slice(0, start)}\n${text.slice(start)}`;
    start += 1;
    end += 1;
  }
  const groups: string[][] = [[]];
  for (const l of lines) {
    if (l.trim() === "") groups.push([]);
    else groups[groups.length - 1]?.push(l);
  }
  const pathOf = (l: string) => /"([^"]+)"/.exec(l)?.[1] ?? "";
  const isStd = (p: string) => !p.split("/")[0]?.includes(".");
  for (const p of paths) {
    if (lines.some((l) => pathOf(l) === p)) continue;
    const line = p === GO_MODULE ? `\tpagerless "${p}"` : `\t"${p}"`;
    if (isStd(p)) {
      const g = groups.find((x) => x.length === 0 || x.every((l) => isStd(pathOf(l))));
      if (g) g.push(line);
      else groups.unshift([line]);
    } else {
      const last = groups[groups.length - 1];
      if (last && last.length > 0 && !last.every((l) => isStd(pathOf(l)))) last.push(line);
      else groups.push([line]);
    }
  }
  const body = groups
    .filter((g) => g.length > 0)
    .map((g) => g.sort((a, b) => pathOf(a).localeCompare(pathOf(b))).join("\n"))
    .join("\n\n");
  return `${text.slice(0, start)}import (\n${body}\n)${text.slice(end)}`;
}

/**
 * Go main: Init on start, flush on exit, and the HTTP handler wrapped. Gin's engine is an
 * http.Handler, so the same wrap reports its 5xx (gin.Recovery turns panics into 500s).
 */
export function goMain(text: string, framework: string | null): { text: string; manual: string | null } {
  if (/\bpagerless\.Init\(/.test(text)) return { text, manual: null };
  const main = /^func main\(\) \{\n/m.exec(text);
  if (!main) return { text, manual: "couldn't find func main" };
  const at = (main.index ?? 0) + main[0].length;
  let out = `${text.slice(0, at)}\t_ = pagerless.Init("") // reads PAGERLESS_KEY; without one, reporting is off
\tdefer func() {
\t\tctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
\t\tdefer cancel()
\t\t_ = pagerless.Close(ctx) // send what's left before exiting
\t}()
${text.slice(at)}`;
  let manual: string | null = null;
  const http = framework === "gin" || framework === "net/http" || framework === "echo";
  if (http) {
    const handler = /(\bHandler:\s*)([^,\n}]+?)(\s*[,}\n])/.exec(out);
    const listen = /(http\.ListenAndServe(?:TLS)?\(\s*[^,]+,\s*)([^()\n]+?)(\s*\))/.exec(out);
    const m = handler ?? listen;
    if (m && m[2]?.trim() !== "nil") {
      out = out.replace(m[0], `${m[1]}pagerless.Middleware(${m[2]?.trim()})${m[3]}`);
    } else manual = "wrap your HTTP handler: pagerless.Middleware(handler)";
  }
  return { text: addGoImports(out, ["context", "time", GO_MODULE]), manual };
}

// ------------------------------------------------------------------ Terraform

/** Puts `PAGERLESS_KEY` from SSM into the first container of an ECS task definition. */
export function ecsSecret(text: string, task: EcsTask): string | null {
  const name = task.resource.split(".")[1] ?? "";
  const block = tfBlocks("", text).find((b) => b.type === "aws_ecs_task_definition" && b.name === name);
  if (!block) return null;
  if (block.body.includes("PAGERLESS_KEY")) return text;
  const cd = /container_definitions\s*=\s*jsonencode\(\s*\[\s*\{/.exec(block.body);
  if (!cd) return null;
  const objOpen = block.open + 1 + (cd.index ?? 0) + cd[0].length - 1;
  const objClose = matchBracket(text, objOpen, "hcl");
  if (objClose < 0) return null;
  const obj = text.slice(objOpen, objClose);
  const entry = `{ name = "PAGERLESS_KEY", valueFrom = ${SSM_DATA}.arn },`;
  const secrets = /\bsecrets\s*=\s*\[/.exec(obj);
  if (secrets) {
    const at = objOpen + (secrets.index ?? 0) + secrets[0].length;
    const ind = `${indentAt(text, at)}  `;
    return `${text.slice(0, at)}\n${ind}${entry}${text.slice(at)}`;
  }
  // Last in the container, before its closing brace.
  const ind = /\n([ \t]+)\S/.exec(obj)?.[1] ?? "      ";
  const lineStart = text.lastIndexOf("\n", objClose) + 1;
  const tail = text.slice(lineStart, objClose).trim() === "" ? lineStart : objClose;
  const lead = tail === lineStart ? "" : "\n";
  return `${text.slice(0, tail)}${lead}${ind}secrets = [\n${ind}  ${entry}\n${ind}]\n${text.slice(tail)}`;
}

/** Everything connect adds to AWS, in one file the person reviews and applies with their usual Terraform. */
export function pagerlessTf(d: Detection, o: { projectSlug: string; snsEndpoint: string | null }): string | null {
  const parts: string[] = [];
  const ecs = d.ecs.filter((t) =>
    d.units.some((u) => u.deploy.kind === "ecs" && u.deploy.taskDefinition === t.resource),
  );
  if (ecs.length > 0) {
    parts.push(`# The Pagerless key, stored by \`npx pagerless connect\` as an SSM SecureString (never in this repo).
data "aws_ssm_parameter" "pagerless_key" {
  name = "${ssmName(o.projectSlug)}"
}`);
    for (const role of [...new Set(ecs.map((t) => t.executionRole).filter((r): r is string => r !== null))]) {
      parts.push(`# Lets ECS read the key into PAGERLESS_KEY when tasks start.
resource "aws_iam_role_policy" "pagerless_key_${role}" {
  name = "pagerless-key"
  role = aws_iam_role.${role}.name
  policy = jsonencode({
    Version   = "2012-10-17"
    Statement = [{ Effect = "Allow", Action = ["ssm:GetParameters"], Resource = [${SSM_DATA}.arn] }]
  })
}`);
    }
  }
  if (o.snsEndpoint) {
    for (const t of d.topics.filter((x) => !x.approx)) {
      const n = t.resource.split(".")[1] ?? "";
      parts.push(`# CloudWatch alarms on ${t.name ?? n} reach Pagerless.
resource "aws_sns_topic_subscription" "pagerless_${n}" {
  topic_arn              = ${t.resource}.arn
  protocol               = "https"
  endpoint               = "${o.snsEndpoint}"
  endpoint_auto_confirms = true
}`);
    }
  }
  if (parts.length === 0) return null;
  return `# Added by \`npx pagerless connect\`. Safe to re-run: it rewrites this file the same way.\n\n${parts.join("\n\n")}\n`;
}

export function ssmName(projectSlug: string): string {
  return `/pagerless/${projectSlug}/key`;
}

// ------------------------------------------------------------------ the whole repo

export type PlanOptions = { projectSlug: string; snsEndpoint: string | null };

/** Every edit for every unit, plus what couldn't be done automatically. */
export function changes(base: Repo, d: Detection, o: PlanOptions): Change {
  const out: Change = { edits: [], manual: [] };
  // Edits see earlier edits to the same file (two task definitions in one ecs.tf).
  const working = new Map<string, string>();
  const repo: Repo = {
    files: base.files,
    read: (p) => working.get(p) ?? base.read(p),
  };
  const record = (e: Edit) => {
    working.set(e.path, e.after);
    out.edits.push(e);
  };
  const range = `^${SDK_VERSION}`;
  const pkgDone = new Set<string>();
  const addPkg = (dir: string) => {
    const p = joinPath(dir, "package.json");
    if (pkgDone.has(p) || repo.read(p) === null) return;
    pkgDone.add(p);
    push(
      out,
      edit(repo, p, "add the pagerless package", (t) => addDependency(t, "pagerless", range)),
      undefined,
      record,
    );
  };
  for (const u of d.units) {
    switch (u.runtime) {
      case "node":
        if (!u.entry) {
          out.manual.push({ unit: u.name, what: `add import "pagerless/auto" as the first line of your server entry` });
          break;
        }
        addPkg(u.dir);
        if (u.framework === "next") {
          const before = repo.read(u.entry);
          const after = nextInstrumentation(before);
          if (after === null)
            out.manual.push({ unit: u.name, what: `call import("pagerless/auto") in ${u.entry}'s register()` });
          else if (after !== before)
            record({ path: u.entry, before, after, why: "load Pagerless when the server starts" });
        } else {
          const cjs =
            u.entry.endsWith(".cjs") ||
            (/\brequire\(/.test(repo.read(u.entry) ?? "") && !/^\s*(import|export)\s/m.test(repo.read(u.entry) ?? ""));
          push(
            out,
            edit(repo, u.entry, "load Pagerless first", (t) => addAutoImport(t, cjs)),
            undefined,
            record,
          );
        }
        break;
      case "cloudflare":
        if (!u.entry) break;
        addPkg(u.dir);
        if (u.framework === "pages") {
          const before = repo.read(u.entry);
          if (before === null) {
            record({
              path: u.entry,
              before: null,
              after: pagesMiddleware(u.entry.endsWith(".ts")),
              why: "report errors from every Pages Function",
            });
          } else if (!/\bpagerless\b/.test(before)) {
            out.manual.push({
              unit: u.name,
              what: `add the Pagerless middleware to ${u.entry} (see pagerless docs: Pages)`,
            });
          }
        } else {
          push(
            out,
            edit(repo, u.entry, "wrap the Worker so its errors are reported", wrapWorkerExport),
            `wrap your Worker's default export: export default withPagerless(worker) in ${u.entry}`,
            record,
          );
        }
        break;
      case "go": {
        if (!u.entry) break;
        const before = repo.read(u.entry);
        if (before === null) break;
        const r = goMain(before, u.framework);
        if (r.text !== before)
          record({
            path: u.entry,
            before,
            after: r.text,
            why:
              "start Pagerless, flush on exit" +
              (u.framework && u.framework !== "temporal" ? ", report 5xx and panics" : ""),
          });
        if (r.manual) out.manual.push({ unit: u.name, what: r.manual });
        break;
      }
      case "python":
        break;
    }
  }
  // AWS: the key into ECS tasks, the SSM read permission, SNS subscriptions.
  for (const u of d.units) {
    if (u.deploy.kind !== "ecs") continue;
    const task = d.ecs.find((t) => u.deploy.kind === "ecs" && t.resource === u.deploy.taskDefinition);
    if (!task) continue;
    push(
      out,
      edit(repo, task.file, `give ${u.name} its key from SSM`, (t) => ecsSecret(t, task)),
      `add PAGERLESS_KEY from SSM to ${task.resource}'s container secrets`,
      record,
    );
  }
  if (d.tfDir) {
    const path = joinPath(d.tfDir, "pagerless.tf");
    const after = pagerlessTf(d, o);
    const before = repo.read(path);
    if (after !== null && after !== before)
      record({ path, before, after, why: "key access for ECS, alarm topics → Pagerless" });
  }
  // One edit per file: later edits to the same file build on earlier ones.
  return { edits: mergeEdits(out.edits), manual: out.manual };
}

function mergeEdits(edits: Edit[]): Edit[] {
  const byPath = new Map<string, Edit>();
  for (const e of edits) {
    const prev = byPath.get(e.path);
    byPath.set(e.path, prev ? { ...prev, after: e.after, why: `${prev.why}; ${e.why}` } : e);
  }
  return [...byPath.values()];
}

/** Is `.env.local` (or any path) covered by a .gitignore line? Simple patterns only; unsure means no. */
export function gitIgnores(repo: Repo, path: string): boolean {
  const dirs = path
    .split("/")
    .slice(0, -1)
    .map((_, i, a) => a.slice(0, i + 1).join("/"));
  for (const dir of [".", ...dirs]) {
    const text = repo.read(joinPath(dir, ".gitignore"));
    if (!text) continue;
    const rel = dir === "." ? path : path.slice(dir.length + 1);
    const name = rel.split("/").at(-1) ?? rel;
    for (const raw of text.split("\n")) {
      const l = raw.trim();
      if (!l || l.startsWith("#") || l.startsWith("!")) continue;
      const pat = l.replace(/^\//, "");
      if (
        pat === rel ||
        pat === name ||
        pat === ".env*" ||
        pat === ".env.*" ||
        pat === "*.local" ||
        pat === ".env*.local"
      )
        return true;
    }
  }
  return false;
}
