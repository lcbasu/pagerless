import { SDK_VERSION } from "../version.js";
import type { Detection, EcsTask, Unit } from "./detect.js";
import {
  astroMiddleware,
  electronMain,
  expressMain,
  type FrameworkEdit,
  fastifyMain,
  hasTrpcAdapter,
  honoMain,
  koaMain,
  nestMain,
  nextInstrumentation as nextInstrumentationFor,
  nuxtPlugin,
  reactNativeEntry,
  remixEntry,
  svelteHooks,
  topOfModule,
  trpcFile,
} from "./frameworks.js";
import {
  GO_ADAPTERS,
  GO_MODULE,
  type GoWire,
  goAlias,
  goImports,
  goUnitFiles,
  isRouter,
  routerUseLine,
  wireGrpcClients,
  wireGrpcServer,
  wireRouter,
  wireSlog,
  wireTemporalClient,
  wireTemporalWorker,
} from "./golang.js";
import { langOf, usable } from "./langs/index.js";
import { filesUnder, joinPath, type Repo, skipped } from "./repo.js";
import { indentAt, matchBracket } from "./scan.js";
import { tfBlocks } from "./terraform.js";

/**
 * Small, safe edits per runtime. Each one looks for its own effect first (the import, the wrapper,
 * the Init call), so running connect again changes nothing. When an edit can't be made with
 * certainty it returns a Manual note instead of guessing.
 */

export type Edit = { path: string; before: string | null; after: string; why: string };
export type Manual = { unit: string; what: string };
export type Change = {
  edits: Edit[];
  manual: Manual[];
  /** The files changed for each unit (a Go router is often built outside main.go). */
  unitFiles?: Record<string, string[]>;
};

export { GO_MODULE };
export const SSM_DATA = "data.aws_ssm_parameter.pagerless_key";

/** `pagerless/auto`, also as Deno's `npm:pagerless@0.2.0/auto`. */
const AUTO_RE = /(?:from\s+|import\s+|require\(\s*)["'](?:npm:)?pagerless(?:@[^/"']+)?\/auto["']/;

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

/** Adds `import "pagerless/auto";` as the first import (it must load before the app's own code). */
export function addAutoImport(text: string, cjs = false, spec = "pagerless/auto"): string {
  if (AUTO_RE.test(text)) return text;
  const at = topOfModule(text);
  const line = cjs ? `require("${spec}");\n` : `import "${spec}";\n`;
  return `${text.slice(0, at)}${line}${text.slice(at)}`;
}

/**
 * Next.js `instrumentation.ts`: `register` starts Pagerless, `onRequestError` reports what Next
 * catches (render, route handlers, actions, middleware) on both runtimes.
 */
export function nextInstrumentation(text: string | null): string | null {
  return nextInstrumentationFor(text, (t) => AUTO_RE.test(t));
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

/** Vite apps: start the browser SDK first thing. The key is a build-time variable (write-only, safe in a page). */
export function addBrowserInit(text: string): string {
  if (/["']pagerless\/browser["']/.test(text)) return text;
  const add = `import { init as initPagerless } from "pagerless/browser";\n\ninitPagerless({ key: import.meta.env.VITE_PAGERLESS_KEY });\n`;
  const last = [...text.matchAll(/^import\s[^;]*?(?:from\s+)?["'][^"']+["'];?[^\S\n]*\n/gm)].at(-1);
  const at = last ? (last.index ?? 0) + last[0].length : topOfModule(text);
  return `${text.slice(0, at)}${add}${last ? "" : "\n"}${text.slice(at)}`;
}

/**
 * An existing Pages `_middleware`: Pagerless goes first in the chain. The person's own `onRequest`
 * is renamed in place (one line changes) and exported after ours; nothing else in the file moves.
 */
export function chainPagesMiddleware(text: string, ts: boolean): string | null {
  if (/\bwithPagerless\s*\(/.test(text)) return text;
  const t = (s: string) => (ts ? s : "");
  const defs = `import { withPagerless } from "pagerless";

// Reports errors and 5xx from every Pages Function (added by \`npx pagerless connect\`).
const pagerless = withPagerless({
  fetch: (_request${t(": Request")}, _env${t(": unknown")}, ctx${t(": { next(): Promise<Response> }")}) => ctx.next(),
});
const pagerlessOnRequest = (context${t(": EventContext<unknown, string, unknown>")}) =>
  pagerless.fetch(context.request, context.env, {
    next: () => context.next(),
    waitUntil: (p${t(": Promise<unknown>")}) => context.waitUntil(p),
  });
`;
  let out: string;
  const arr = /^export\s+const\s+onRequest(\s*:[^=]+)?\s*=\s*\[/m.exec(text);
  const cst = /^export\s+const\s+onRequest\b/m.exec(text);
  const fn = /^export\s+(async\s+)?function\s+onRequest\b/m.exec(text);
  if (arr) {
    const at = (arr.index ?? 0) + arr[0].length;
    out = `${text.slice(0, at)}pagerlessOnRequest, ${text.slice(at)}`;
  } else if (cst || fn) {
    out = cst
      ? text.replace(/^export\s+const\s+onRequest\b/m, "const appOnRequest")
      : text.replace(
          /^export\s+(async\s+)?function\s+onRequest\b/m,
          (_m, a: string | undefined) => `${a ?? ""}function appOnRequest`,
        );
    out = `${out.trimEnd()}\n\n// Pagerless first, then this file's own middleware.\nexport const onRequest = [pagerlessOnRequest, appOnRequest];\n`;
  } else return null;
  const imports = [...out.matchAll(/^import\s[^;]*?from\s+["'][^"']+["'];?[^\S\n]*\n/gm)];
  const last = imports.at(-1);
  const at = last ? (last.index ?? 0) + last[0].length : topOfModule(out);
  return `${out.slice(0, at)}${last ? "\n" : ""}${defs}${last ? "" : "\n"}${out.slice(at)}`;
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

/**
 * Adds imports to a Go file by inserting lines only (existing lines never move or change):
 * into the import block at their sorted place, stdlib in the first group, others in the last;
 * or, with no block, as a new import block after the existing import line(s).
 */
export function addGoImports(text: string, paths: string[]): string {
  const pathOf = (l: string) => /"([^"]+)"/.exec(l)?.[1] ?? "";
  const isStd = (p: string) => !p.split("/")[0]?.includes(".");
  const line = (p: string) => {
    const alias = goAlias(p);
    return alias ? `\t${alias} "${p}"` : `\t"${p}"`;
  };
  const block = /^import \(\n([\s\S]*?)\n\)/m.exec(text);
  if (!block) {
    const imports = [...text.matchAll(/^import\s+(?:\w+\s+)?"([^"]+)"[^\S\n]*\n/gm)];
    const have = new Set(imports.map((m) => m[1]));
    const want = paths.filter((p) => !have.has(p));
    if (want.length === 0) return text;
    const std = want.filter(isStd).sort().map(line);
    const ext = want
      .filter((p) => !isStd(p))
      .sort()
      .map(line);
    const body = [std.join("\n"), ext.join("\n")].filter(Boolean).join("\n\n");
    const last = imports.at(-1);
    const pkg = /^package \w+\n/m.exec(text);
    const at = last ? (last.index ?? 0) + last[0].length : (pkg?.index ?? 0) + (pkg?.[0].length ?? 0);
    return `${text.slice(0, at)}${last ? "" : "\n"}import (\n${body}\n)\n${text.slice(at)}`;
  }
  const start = (block.index ?? 0) + "import (\n".length;
  const lines = (block[1] ?? "").split("\n");
  const have = new Set(lines.map(pathOf));
  // Groups as [first line index, last line index] in `lines`.
  const groups: Array<[number, number]> = [];
  lines.forEach((l, i) => {
    if (l.trim() === "") return;
    const g = groups.at(-1);
    if (g && g[1] === i - 1) g[1] = i;
    else groups.push([i, i]);
  });
  const inserts = new Map<number, string[]>(); // insert before line index (lines.length = at the end)
  const add = (i: number, l: string) => inserts.set(i, [...(inserts.get(i) ?? []), l]);
  let newGroup: string[] = [];
  for (const p of [...paths].sort()) {
    if (have.has(p)) continue;
    const std = isStd(p);
    const g = std
      ? groups.find(([a, b]) => lines.slice(a, b + 1).every((l) => isStd(pathOf(l))))
      : [...groups].reverse().find(([a, b]) => lines.slice(a, b + 1).some((l) => !isStd(pathOf(l))));
    if (!g) {
      newGroup.push(line(p));
      continue;
    }
    let at = g[1] + 1;
    for (let i = g[0]; i <= g[1]; i++) {
      if (pathOf(lines[i] ?? "").localeCompare(p) > 0) {
        at = i;
        break;
      }
    }
    add(at, line(p));
  }
  const out: string[] = [];
  for (let i = 0; i <= lines.length; i++) {
    out.push(...(inserts.get(i) ?? []));
    if (i < lines.length) out.push(lines[i] ?? "");
  }
  if (newGroup.length > 0) {
    newGroup = newGroup.sort((a, b) => pathOf(a).localeCompare(pathOf(b)));
    const stdOnly = newGroup.every((l) => isStd(pathOf(l)));
    if (stdOnly) out.unshift(...newGroup, "");
    else out.push("", ...newGroup);
  }
  return `${text.slice(0, start)}${out.join("\n")}${text.slice(start + (block[1] ?? "").length)}`;
}

/**
 * Go main: Init on start, flush on exit, and, for a plain net/http server, the handler wrapped.
 * Routers (Gin, Echo, chi…) get their own adapter where they are built instead (goChanges): it
 * sees panics before the router's recovery and names routes by template.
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
  if (framework === "net/http") {
    // Only inside main's own body, line by line in code: never a comment, a const block or another func.
    const open = at - 2;
    const close = matchBracket(out, open, "go");
    const body = close < 0 ? "" : out.slice(open, close);
    const inCode = (x: RegExpExecArray) => !body.slice(body.lastIndexOf("\n", x.index) + 1, x.index).includes("//");
    const first = (re: RegExp) => [...body.matchAll(re)].find(inCode) ?? null;
    const m =
      first(/(\bHandler:[ \t]*)([A-Za-z_][\w.]*)([ \t]*[,}\n])/g) ??
      first(/(\bhttp\.ListenAndServe(?:TLS)?\([^,\n]+,[ \t]*)([A-Za-z_][\w.]*)(\))/g);
    if (m && m[2] !== "nil") {
      const from = open + (m.index ?? 0);
      out = `${out.slice(0, from)}${m[1]}pagerless.Middleware(${m[2]})${m[3]}${out.slice(from + m[0].length)}`;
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
  // The container's own `secrets` key (depth 0 in its object), whatever its value. Regression: proofsource's
  // worker and api wrote `secrets = concat([...], local.x)`; connect only knew `secrets = [`, added a second
  // `secrets` key, and Terraform kept the later one: both lost every secret but PAGERLESS_KEY in production.
  const key = topLevelKey(obj, "secrets");
  if (key !== null) {
    const rest = obj.slice(key);
    const list = /^\s*(concat\s*\(\s*)?\[/.exec(rest);
    if (list) {
      const at = objOpen + key + list[0].length;
      const ind = `${indentAt(text, at)}  `;
      return `${text.slice(0, at)}\n${ind}${entry}${text.slice(at)}`;
    }
    // A plain reference (local.x, var.x, module.m.x): keep it and add ours after it.
    const ref = /^(\s*)([A-Za-z_][\w-]*(?:\.[A-Za-z_][\w-]*)+)(?=\s*(\n|,|#|\/\/|$))/.exec(rest);
    if (ref?.[2]) {
      const at = objOpen + key + (ref[1]?.length ?? 0);
      const end = at + ref[2].length;
      return `${text.slice(0, at)}concat(${ref[2]}, [${entry.slice(0, -1)}])${text.slice(end)}`;
    }
    // Anything else: a by-hand step, never a second `secrets` key.
    return null;
  }
  // Last in the container, before its closing brace.
  const ind = /\n([ \t]+)\S/.exec(obj)?.[1] ?? "      ";
  const lineStart = text.lastIndexOf("\n", objClose) + 1;
  const tail = text.slice(lineStart, objClose).trim() === "" ? lineStart : objClose;
  const lead = tail === lineStart ? "" : "\n";
  return `${text.slice(0, tail)}${lead}${ind}secrets = [\n${ind}  ${entry}\n${ind}]\n${text.slice(tail)}`;
}

/**
 * Offset just after `<name> =` for a key at depth 0 of an HCL object body (not inside a nested object,
 * list or call), or null. Brackets inside strings are balanced in practice ("${local.x}") and counted as is.
 */
export function topLevelKey(obj: string, name: string): number | null {
  const re = new RegExp(`\\b${name}\\s*=(?!=)`, "g");
  for (const m of obj.matchAll(re)) {
    let depth = 0;
    for (const ch of obj.slice(0, m.index ?? 0)) {
      if (ch === "{" || ch === "[" || ch === "(") depth++;
      else if (ch === "}" || ch === "]" || ch === ")") depth--;
    }
    // The body may start with its own opening brace.
    if (depth === (obj.trimStart().startsWith("{") ? 1 : 0)) return (m.index ?? 0) + m[0].length;
  }
  return null;
}

/** Everything connect adds to AWS, in one file the person reviews and applies with their usual Terraform. */
export function pagerlessTf(d: Detection, o: PlanOptions): string | null {
  const parts: string[] = [];
  const ecs = keyedTasks(d);
  const topics = tfSubscribed(d).filter((t) => /^aws_sns_topic\.[\w-]+$/.test(t.resource));
  const rules = watchedRules(d);
  if (ecs.length > 0 || topics.length > 0 || rules.length > 0) {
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
    // A role from a module or variable (proofsource: module.landing_zone.task_execution_role_arn): its
    // name is the ARN's last segment, so the same policy attaches without anyone opening the console.
    const arns = [
      ...new Set(
        ecs
          .filter((t) => t.executionRole === null)
          .map((t) => t.executionRoleArn)
          .filter((a): a is string => a !== null && !a.includes("\n")),
      ),
    ];
    arns.forEach((arn, i) => {
      parts.push(`# Lets ECS read the key into PAGERLESS_KEY when tasks start.
resource "aws_iam_role_policy" "pagerless_key_exec${arns.length === 1 ? "" : `_${i + 1}`}" {
  name = "pagerless-key"
  role = reverse(split("/", ${arn}))[0]
  policy = jsonencode({
    Version   = "2012-10-17"
    Statement = [{ Effect = "Allow", Action = ["ssm:GetParameters"], Resource = [${SSM_DATA}.arn] }]
  })
}`);
    });
    const endpoint = new URL(o.snsEndpoint ?? "https://events.pagerless.dev/v1/aws/sns");
    const url = `"https://pagerless:\${${SSM_DATA}.value}@${endpoint.host}${endpoint.pathname}"`;
    if (rules.length > 0) {
      parts.push(`# Where the scheduled-job alarms below go: one topic, sent to Pagerless.
resource "aws_sns_topic" "pagerless" {
  name = "pagerless-${o.projectSlug}"
}

resource "aws_sns_topic_subscription" "pagerless" {
  topic_arn              = aws_sns_topic.pagerless.arn
  protocol               = "https"
  endpoint               = ${url}
  endpoint_auto_confirms = true
}`);
      for (const { job, missedPeriod } of rules) {
        const id = (job.resource ?? "").split(".")[1] ?? "job";
        const rule = `${job.resource}.name`;
        parts.push(`# ${job.name} (${job.schedule}): a failed run pages you.
resource "aws_cloudwatch_metric_alarm" "pagerless_${id}_failed" {
  alarm_name          = "pagerless-\${${rule}}-failed"
  alarm_description   = "\${${rule}} failed to run its target"
  namespace           = "AWS/Events"
  metric_name         = "FailedInvocations"
  dimensions          = { RuleName = ${rule} }
  statistic           = "Sum"
  period              = 300
  evaluation_periods  = 1
  threshold           = 0
  comparison_operator = "GreaterThanThreshold"
  treat_missing_data  = "notBreaching"
  alarm_actions       = [aws_sns_topic.pagerless.arn]
  ok_actions          = [aws_sns_topic.pagerless.arn]
}`);
        if (missedPeriod !== null)
          parts.push(`# ${job.name}: no run in ${missedPeriod / 60} minutes (twice its schedule) pages you.
resource "aws_cloudwatch_metric_alarm" "pagerless_${id}_missed" {
  alarm_name          = "pagerless-\${${rule}}-missed"
  alarm_description   = "\${${rule}} didn't run on schedule"
  namespace           = "AWS/Events"
  metric_name         = "Invocations"
  dimensions          = { RuleName = ${rule} }
  statistic           = "Sum"
  period              = ${missedPeriod}
  evaluation_periods  = 1
  threshold           = 1
  comparison_operator = "LessThanThreshold"
  treat_missing_data  = "breaching"
  alarm_actions       = [aws_sns_topic.pagerless.arn]
  ok_actions          = [aws_sns_topic.pagerless.arn]
}`);
      }
    }
    for (const t of topics) {
      const name = t.resource.split(".")[1] ?? "topic";
      parts.push(`# Sends ${t.resource}'s alarms to Pagerless. The key comes from SSM at apply time; it's never in this file.
resource "aws_sns_topic_subscription" "pagerless_${name}" {
  topic_arn              = ${t.resource}.arn
  protocol               = "https"
  endpoint               = ${url}
  endpoint_auto_confirms = true
}`);
    }
  }
  if (parts.length === 0) return null;
  return `# Added by \`npx pagerless connect\`. Safe to re-run: it rewrites this file the same way.\n\n${parts.join("\n\n")}\n`;
}

/** ECS tasks whose service reads the key (not a browser app's nginx). */
export function keyedTasks(d: Detection): EcsTask[] {
  return d.ecs.filter((t) =>
    d.units.some(
      (u) =>
        u.deploy.kind === "ecs" && u.deploy.taskDefinition === t.resource && !u.framework?.startsWith("browser app"),
    ),
  );
}

export function ssmName(projectSlug: string): string {
  return `/pagerless/${projectSlug}/key`;
}

// ------------------------------------------------------------------ the whole repo

export type PlanOptions = {
  projectSlug: string;
  /** Where SNS delivers alarms; Terraform subscribes the topics the CLI can't name. */
  snsEndpoint?: string;
};

/** Seconds between runs for rate(…) schedules; null for cron and anything else. */
export function rateSeconds(schedule: string): number | null {
  const m = /^rate\(\s*(\d+)\s+(minute|minutes|hour|hours|day|days)\s*\)$/.exec(schedule.trim());
  if (!m) return null;
  const unit = m[2]?.startsWith("minute") ? 60 : m[2]?.startsWith("hour") ? 3600 : 86400;
  return Number(m[1]) * unit;
}

/** EventBridge rules that run on a schedule: watched by CloudWatch alarms in pagerless.tf, no code change. */
export function watchedRules(d: Detection): Array<{ job: Detection["jobs"][number]; missedPeriod: number | null }> {
  return d.jobs
    .filter((j) => j.source === "eventbridge" && j.resource && /^aws_cloudwatch_event_rule\.[\w-]+$/.test(j.resource))
    .map((job) => {
      const every = rateSeconds(job.schedule);
      // A missed run is only judged on schedules up to every 6 hours: two intervals (at least 5 minutes) with
      // no run. Longer ones would need a window CloudWatch can't hold without false alarms; failures still page.
      const missedPeriod = every !== null && every <= 6 * 3600 ? Math.max(300, Math.ceil((2 * every) / 60) * 60) : null;
      return { job, missedPeriod };
    });
}

/** A topic named only at apply time ("${local.prefix}alerts") or not for sure: Terraform subscribes it. */
export function tfSubscribed(d: Detection): Detection["topics"] {
  return d.topics.filter((t) => t.name === null || t.approx);
}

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
  const touched: Record<string, string[]> = {};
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
  /** A framework codemod on one file: its edit, and its by-hand note when it couldn't finish. */
  const framework = (u: Unit, path: string, why: string, fn: (text: string) => FrameworkEdit): void => {
    const before = repo.read(path);
    if (before === null) return;
    const r = fn(before);
    if (r.text !== before) record({ path, before, after: r.text, why });
    if (r.manual) out.manual.push({ unit: u.name, what: r.manual });
  };
  /** A file Pagerless owns or creates: null from `fn` means it couldn't be done safely. */
  const file = (
    u: Unit,
    path: string,
    why: string,
    fn: (text: string | null) => string | null,
    manual: string,
  ): void => {
    const before = repo.read(path);
    const after = fn(before);
    if (after === null) out.manual.push({ unit: u.name, what: manual });
    else if (after !== before) record({ path, before, after, why });
  };
  const jsUnit = (u: Unit): void => {
    const fw = u.framework ?? "";
    if (!u.entry) {
      out.manual.push({
        unit: u.name,
        what: fw.startsWith("react-router")
          ? "run npx react-router reveal entry.server, then npx pagerless connect again"
          : `add import "pagerless/auto" as the first line of your server entry`,
      });
      return;
    }
    const entry = u.entry;
    const denoSpec = u.runtime === "deno" && repo.read(joinPath(u.dir, "package.json")) === null;
    if (!denoSpec) addPkg(u.dir);
    if (fw.startsWith("browser app")) {
      push(out, edit(repo, entry, "start Pagerless in the browser", addBrowserInit), undefined, record);
    } else if (fw === "next") {
      file(
        u,
        entry,
        "start Pagerless and report what Next.js catches",
        nextInstrumentation,
        `export register and onRequestError from "pagerless/next" in ${entry}`,
      );
    } else if (fw === "nuxt") {
      file(
        u,
        entry,
        "report Nuxt server errors (Nitro plugin)",
        (t) => nuxtPlugin(t)?.text ?? null,
        `export { default } from "pagerless/nuxt" in a Nitro plugin`,
      );
    } else if (fw === "sveltekit") {
      file(
        u,
        entry,
        "report what SvelteKit's handleError sees",
        svelteHooks,
        `export const handleError = handleErrorWithPagerless(yours) (pagerless/sveltekit) in ${entry}`,
      );
    } else if (fw === "astro") {
      file(
        u,
        entry,
        "report what Astro pages and endpoints throw",
        astroMiddleware,
        `put onRequest from "pagerless/astro" first in ${entry}'s sequence(), or add pagerless() to astro.config integrations`,
      );
    } else if (fw === "electron") {
      framework(u, entry, "start Pagerless in the main process", electronMain);
    } else if (fw === "expo" || fw === "react-native") {
      framework(u, entry, "start Pagerless before the app renders", (t) => reactNativeEntry(t, fw === "expo"));
    } else {
      const text = repo.read(entry) ?? "";
      const cjs = entry.endsWith(".cjs") || (/\brequire\(/.test(text) && !/^\s*(import|export)\s/m.test(text));
      const spec = denoSpec ? `npm:pagerless@^${SDK_VERSION}/auto` : "pagerless/auto";
      push(
        out,
        edit(repo, entry, "load Pagerless first", (t) => addAutoImport(t, cjs, spec)),
        undefined,
        record,
      );
      if (fw.startsWith("react-router") || fw.startsWith("remix")) {
        const spec2 = fw.startsWith("remix") ? "pagerless/remix" : "pagerless/react-router";
        file(
          u,
          entry,
          "report loader, action and render errors",
          (t) => (t === null ? null : remixEntry(t, spec2)),
          `call handleError from "${spec2}" in ${entry}'s handleError`,
        );
      } else if (fw === "nestjs") framework(u, entry, "report errors Nest answers itself", nestMain);
      else if (fw === "express") framework(u, entry, "report errors Express answers itself", expressMain);
      else if (fw === "fastify") framework(u, entry, "report errors Fastify answers itself", fastifyMain);
      else if (fw === "koa") framework(u, entry, "report errors Koa answers itself", koaMain);
      else if (fw === "hono") framework(u, entry, "report errors Hono answers itself", honoMain);
    }
    if (u.extras?.includes("trpc")) {
      for (const f of filesUnder(repo, u.dir)) {
        if (!/\.[cm]?[jt]sx?$/.test(f) || /\.(test|spec)\.[cm]?[jt]sx?$/.test(f) || skipped(f)) continue;
        if (hasTrpcAdapter(repo.read(f) ?? "")) framework(u, f, "report tRPC procedure errors", trpcFile);
      }
    }
  };
  for (const u of d.units) {
    switch (u.runtime) {
      case "node":
      case "bun":
      case "deno":
        jsUnit(u);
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
          } else {
            const ts = u.entry.endsWith(".ts");
            push(
              out,
              edit(repo, u.entry, "put Pagerless first in your Pages middleware", (t) => chainPagesMiddleware(t, ts)),
              `add the Pagerless middleware first in ${u.entry}'s onRequest`,
              record,
            );
          }
        } else {
          push(
            out,
            edit(repo, u.entry, "wrap the Worker so its errors are reported", wrapWorkerExport),
            `wrap your Worker's default export: export default withPagerless(worker) in ${u.entry}`,
            record,
          );
          if (u.framework === "hono") framework(u, u.entry, "report errors Hono answers itself", honoMain);
        }
        break;
      case "go":
        goChanges(repo, u, d, record, out, touched);
        break;
      case "python":
        break;
      case "swift":
      case "android":
      case "flutter":
      case "extension": {
        const lang = langOf(u.runtime);
        const c = lang && usable(lang) ? lang.change(repo, u) : null;
        for (const e of c?.edits ?? []) record(e);
        for (const what of c?.manual ?? []) out.manual.push({ unit: u.name, what });
        break;
      }
    }
  }
  // AWS: the key into ECS tasks, the SSM read permission, SNS subscriptions.
  for (const u of d.units) {
    // A browser app's image (nginx) has no use for a server key.
    if (u.deploy.kind !== "ecs" || u.framework?.startsWith("browser app")) continue;
    const task = d.ecs.find((t) => u.deploy.kind === "ecs" && t.resource === u.deploy.taskDefinition);
    if (!task) continue;
    push(
      out,
      edit(repo, task.file, `give ${u.name} its key from SSM`, (t) => ecsSecret(t, task)),
      `add PAGERLESS_KEY from SSM to ${task.resource}'s container secrets`,
      record,
    );
  }
  const roleless = keyedTasks(d).filter((t) => t.executionRole === null && t.executionRoleArn === null);
  if (roleless.length > 0) {
    out.manual.push({
      unit: "ECS",
      what: `let the task execution role read the key: ssm:GetParameters on ${ssmName(o.projectSlug)} (its role isn't a plain aws_iam_role here)`,
    });
  }
  if (d.tfDir) {
    const path = joinPath(d.tfDir, "pagerless.tf");
    const after = pagerlessTf(d, o);
    const before = repo.read(path);
    if (after !== null && after !== before)
      record({ path, before, after, why: "let ECS read the key; send alarm topics and scheduled jobs to Pagerless" });
  }
  // One edit per file: later edits to the same file build on earlier ones.
  return { edits: mergeEdits(out.edits), manual: out.manual, unitFiles: touched };
}

/**
 * A Go unit: Init and flush in main, then each framework's adapter where that framework is set
 * up, in whichever of the unit's own files that is. Each step only inserts and checks for its
 * own line first, so a second run changes nothing.
 */
function goChanges(
  repo: Repo,
  u: Unit,
  d: Detection,
  record: (e: Edit) => void,
  out: Change,
  touched: Record<string, string[]>,
): void {
  if (!u.entry) return;
  const files = goUnitFiles(repo, u.dir);
  const adapters = u.adapters ?? [];
  const routers = adapters.filter(isRouter);
  // A plain net/http server (no router, gRPC or Temporal adapter) gets the handler wrapped.
  const plainHttp =
    adapters.length === 0 &&
    u.framework === "net/http" &&
    files.some((f) => goImports(repo.read(f) ?? "").includes("net/http"));
  const mark = (path: string) => {
    touched[u.name] = [...new Set([...(touched[u.name] ?? []), path])];
  };
  const save = (path: string, before: string, after: string, why: string) => {
    if (after === before) return;
    record({ path, before, after, why });
    mark(path);
  };
  const entry = repo.read(u.entry);
  if (entry !== null) {
    const r = goMain(entry, plainHttp ? "net/http" : u.framework);
    save(u.entry, entry, r.text, `start Pagerless, flush on exit${plainHttp ? ", report 5xx and panics" : ""}`);
    if (r.manual) out.manual.push({ unit: u.name, what: r.manual });
  }
  /** Runs one wiring over the unit's files; false when no file had the thing to wire. */
  const wire = (fn: (text: string) => GoWire | null, imports: string[], why: string, once = false): boolean => {
    let found = false;
    for (const f of files) {
      if (once && found) break;
      const before = repo.read(f);
      if (before === null) continue;
      const r = fn(before);
      if (r === null) continue;
      found = true;
      if ("manual" in r) {
        out.manual.push({ unit: u.name, what: r.manual });
        continue;
      }
      if (r.text !== before) save(f, before, addGoImports(r.text, imports), why);
    }
    return found;
  };
  for (const a of routers) {
    const info = GO_ADAPTERS[a];
    const ok = wire((t) => wireRouter(t, a), [info.path], `report ${info.label} panics and per-route health`);
    if (!ok)
      out.manual.push({ unit: u.name, what: `add ${routerUseLine(a, "r")} where your ${info.label} router is built` });
  }
  if (routers.length > 0 && files.some((f) => /\bpagerless\.Middleware\(/.test(repo.read(f) ?? ""))) {
    out.manual.push({
      unit: u.name,
      what: `remove pagerless.Middleware(…) around the ${GO_ADAPTERS[routers[0] ?? "gin"].label} router: its adapter records requests now (else they count twice)`,
    });
  }
  if (adapters.includes("grpc")) {
    const g = GO_ADAPTERS.grpc.path;
    wire(wireGrpcServer, ["google.golang.org/grpc", g], "report gRPC server failures and per-method health");
    wire(wireGrpcClients, ["google.golang.org/grpc", g], "report failed outbound gRPC calls");
  }
  if (adapters.includes("temporal")) temporalChanges(repo, u, d, files, save, out);
  // One logger is the default: wrap it once.
  wire(wireSlog, [GO_MODULE], "capture Error logs", true);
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

/**
 * Temporal: the interceptor goes where the client is in reach, best first: the worker's options
 * next to worker.New(c, …) (it can then read each schedule's timing), else the client's options
 * at client.Dial (it learns timing from the schedules the process creates), else options a
 * helper function returns. Exactly one place: Temporal would run it twice otherwise.
 */
function temporalChanges(
  repo: Repo,
  u: Unit,
  d: Detection,
  files: string[],
  save: (path: string, before: string, after: string, why: string) => void,
  out: Change,
): void {
  if (files.some((f) => (repo.read(f) ?? "").includes("pagerlesstemporal.New("))) return;
  const imports = ["go.temporal.io/sdk/interceptor", GO_ADAPTERS.temporal.path];
  const why = "report Temporal failures; each scheduled run checks in";
  const tries: Array<(t: string) => GoWire | null> = [
    (t) => wireTemporalWorker(t, d.temporalDynamic),
    (t) => wireTemporalClient(t, d.temporalDynamic),
    (t) => wireTemporalWorker(t, d.temporalDynamic, true),
  ];
  let manual: string | null = null;
  for (const attempt of tries) {
    for (const f of files) {
      const before = repo.read(f);
      if (before === null) continue;
      const r = attempt(before);
      if (r === null) continue;
      if ("manual" in r) {
        manual ??= r.manual;
        continue;
      }
      save(f, before, addGoImports(r.text, imports), why);
      return;
    }
  }
  out.manual.push({
    unit: u.name,
    what: manual ?? "add pagerlesstemporal.New(c) to your Temporal worker's (or client's) Interceptors",
  });
}
