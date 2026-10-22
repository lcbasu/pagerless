import { matchBracket } from "./scan.js";

/**
 * Codemods for framework apps. Every one of them only inserts whole lines: the file's own lines stay
 * byte for byte, in order (a test checks this on a fixture app per framework). Each looks for its own
 * import first, so a second run changes nothing. When the right place isn't certain, the result
 * says what to do by hand instead of guessing.
 */

/** `text` after the edit (unchanged when already done), and what is left for a person, if anything. */
export type FrameworkEdit = { text: string; manual?: string };

const ID = "[A-Za-z_$][\\w$]*";

function imports(text: string, spec: string): boolean {
  const s = spec.replace(/[/.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`["']${s}["']`).test(text);
}

/** Index after shebang, directives ("use client"…) and leading comments: where a first import goes. */
export function topOfModule(text: string): number {
  const re = /^(?:#![^\n]*\n|\s+|\/\/[^\n]*\n|\/\*[\s\S]*?\*\/|(["'])use [a-z ]+\1;?[^\S\n]*\n)/;
  let i = 0;
  for (;;) {
    const m = re.exec(text.slice(i));
    if (!m || m[0].length === 0) return i;
    i += m[0].length;
  }
}

/** The start of the line after the last top-level import (or require) statement; -1 when there is none. */
export function afterImports(text: string): number {
  const re =
    /^(?:import\s[^;]*?(?:from\s+)?["'][^"']+["'];?|(?:const|let|var)\s+[^=\n]+=\s*require\(\s*["'][^"']+["']\s*\)(?:\.[\w$]+)?;?)[^\S\n]*(?:\/\/[^\n]*)?\n/gm;
  const last = [...text.matchAll(re)].at(-1);
  return last ? (last.index ?? 0) + last[0].length : -1;
}

/** Inserts `lines` (each ending in "\n") after the imports, or at the top of the module followed by a blank line. */
export function insertAfterImports(text: string, lines: string): string {
  const at = afterImports(text);
  if (at >= 0) return `${text.slice(0, at)}${lines}${text.slice(at)}`;
  const top = topOfModule(text);
  return `${text.slice(0, top)}${lines}\n${text.slice(top)}`;
}

/** CommonJS: requires and no import/export statements. */
export function isCjs(text: string): boolean {
  return /\brequire\(/.test(text) && !/^\s*(?:import|export)\s/m.test(text);
}

/** `import { a as b } from "spec";`, or `const { a: b } = require("spec");` in a CommonJS file. */
export function importLine(text: string, names: string, spec: string): string {
  if (!isCjs(text)) return `import { ${names} } from "${spec}";\n`;
  return `const { ${names.replace(/\s+as\s+/g, ": ")} } = require("${spec}");\n`;
}

/** Appends lines at the end of the file, after a blank line. */
export function appendLines(text: string, lines: string): string {
  const base = text === "" || text.endsWith("\n") ? text : `${text}\n`;
  return `${base}${base.trim() === "" ? "" : "\n"}${lines}`;
}

/** A blank line to separate inserted code from what follows, unless one is already there. */
function blankAfter(text: string, at: number): string {
  return /^[^\S\n]*\n/.test(text.slice(at)) ? "" : "\n";
}

function inserted(text: string, at: number, lines: string): string {
  return `${text.slice(0, at)}${lines}${text.slice(at)}`;
}

/** Does the module export `name` (function, const, or an export list)? */
export function exportsName(text: string, name: string): boolean {
  return new RegExp(
    `^export\\s+(?:async\\s+)?(?:function\\*?|const|let|var)\\s+${name}\\b|^export\\s*\\{[^}]*\\b${name}\\b[^}]*\\}`,
    "m",
  ).test(text);
}

/** Splits a parameter list at top-level commas. */
function splitTop(s: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let cur = "";
  for (const ch of s) {
    if ("([{<".includes(ch)) depth++;
    else if (")]}>".includes(ch)) depth--;
    if (ch === "," && depth === 0) {
      out.push(cur);
      cur = "";
    } else cur += ch;
  }
  if (cur.trim()) out.push(cur);
  return out.map((p) => p.trim()).filter(Boolean);
}

/** A parameter as an expression: `error: unknown` → `error`; `{ error, event }: Input` → `{ error, event }`. */
export function paramExpr(param: string): string | null {
  let p = param.trim();
  if (p.startsWith("...")) return null;
  // Drop a type annotation at the top level.
  let depth = 0;
  for (let i = 0; i < p.length; i++) {
    const ch = p[i] ?? "";
    if ("([{<".includes(ch)) depth++;
    else if (")]}>".includes(ch)) depth--;
    else if ((ch === ":" || ch === "=") && depth === 0) {
      if (ch === "=") return null; // a default value: not safe to restate
      p = p.slice(0, i).trim();
      break;
    }
  }
  p = p.replace(/\?$/, "");
  if (new RegExp(`^${ID}$`).test(p)) return p;
  const obj = /^\{([^{}]*)\}$/.exec(p);
  if (!obj) return null;
  const names = splitTop(obj[1] ?? "");
  if (names.length === 0 || !names.every((n) => new RegExp(`^${ID}$`).test(n))) return null;
  return `{ ${names.join(", ")} }`;
}

type Hook = { args: string[]; async: boolean };

/**
 * Inserts `call(...)` as the first statement of the exported function `name` (a function
 * declaration or an arrow with a block body). Null when the function isn't one of those shapes or
 * its parameters can't be restated (defaults, renames, rest).
 */
export function hookInto(text: string, name: string, call: (h: Hook) => string | null): string | null {
  const fn = new RegExp(`^([ \\t]*)export\\s+(async\\s+)?function\\s+${name}\\s*(?:<[^>\\n]*>)?\\s*\\(`, "m").exec(
    text,
  );
  const arrow = new RegExp(
    `^([ \\t]*)export\\s+const\\s+${name}\\s*(?::[^=\\n]+)?=\\s*(async\\s*)?(?:\\(|(${ID})\\s*=>)`,
    "m",
  ).exec(text);
  const m = fn ?? arrow;
  if (!m) return null;
  const isAsync = Boolean(m[2]);
  let params: string[];
  let after: number;
  if (m === arrow && m[3]) {
    params = [m[3]];
    after = (m.index ?? 0) + m[0].length;
  } else {
    const open = (m.index ?? 0) + m[0].length - 1;
    const close = matchBracket(text, open, "js");
    if (close < 0) return null;
    params = splitTop(text.slice(open + 1, close));
    after = close + 1;
  }
  // The body's `{` ends its line: `) {`, `): Promise<void> {`, `) => {`.
  const rest = text.slice(after);
  const body = (m === arrow ? /^[^\n{]*?=>\s*\{[^\S\n]*\n/ : /^[^\n{]*\{[^\S\n]*\n/).exec(rest);
  if (!body) return null;
  const args = params.map(paramExpr);
  if (args.some((a) => a === null)) return null;
  const c = call({ args: args as string[], async: isAsync });
  if (c === null) return null;
  const at = after + body[0].length;
  const next = /^([ \t]*)\S/m.exec(text.slice(at))?.[1];
  const indent = next && next.length > (m[1] ?? "").length ? next : `${m[1] ?? ""}  `;
  return inserted(text, at, `${indent}${c};\n`);
}

/**
 * `const app = <callee>(…)` (or `new <callee>(…)`, `await …`) as a whole statement on its own lines.
 * Returns the variable, the line's indent and where the next line starts; null when the statement
 * goes on (a chained call) or isn't there.
 */
export function creation(text: string, callee: string): { name: string; indent: string; at: number } | null {
  const re = new RegExp(
    `^([ \\t]*)(?:export\\s+)?(?:const|let|var)\\s+(${ID})\\s*(?::[^=\\n]+)?=\\s*(?:await\\s+)?(?:${callee})\\s*(?:<[^>\\n]*>)?\\(`,
    "m",
  );
  const m = re.exec(text);
  if (!m) return null;
  const open = (m.index ?? 0) + m[0].length - 1;
  const close = matchBracket(text, open, "js");
  if (close < 0) return null;
  const end = /^[^\S\n]*;?[^\S\n]*(?:\/\/[^\n]*)?\n/.exec(text.slice(close + 1));
  if (!end) return null;
  const at = close + 1 + end[0].length;
  // `const app = express()\n  .use(x)` goes on: inserting after the first line would split it.
  if (/^\s*\./.test(text.slice(at))) return null;
  return { name: m[2] ?? "app", indent: m[1] ?? "", at };
}

// ------------------------------------------------------------------ meta-frameworks

const NEXT = "pagerless/next";

/**
 * Next.js `instrumentation.ts`: start Pagerless in register() and report what Next catches in
 * onRequestError. A new file is one line; an existing one gets a call in its own functions.
 */
export function nextInstrumentation(text: string | null, autoImported: (t: string) => boolean): string | null {
  if (text === null) return `export { register, onRequestError } from "${NEXT}";\n`;
  if (imports(text, NEXT)) return text;
  let out = text;
  const named: string[] = [];
  const reexport: string[] = [];
  if (!exportsName(text, "register")) {
    if (/\bregister\b/.test(text)) return null;
    reexport.push("register");
  } else if (!autoImported(text)) {
    const r = hookInto(out, "register", (h) => `${h.async ? "await" : "void"} registerPagerless()`);
    if (r === null) return null;
    out = r;
    named.push("register as registerPagerless");
  }
  if (!exportsName(text, "onRequestError")) reexport.push("onRequestError");
  else {
    const r = hookInto(out, "onRequestError", (h) =>
      h.args.length === 0 ? null : `${h.async ? "await" : "void"} pagerlessOnRequestError(${h.args.join(", ")})`,
    );
    if (r === null) return null;
    out = r;
    named.push("onRequestError as pagerlessOnRequestError");
  }
  if (named.length > 0) out = insertAfterImports(out, importLine(out, named.join(", "), NEXT));
  if (reexport.length > 0) out = appendLines(out, `export { ${reexport.join(", ")} } from "${NEXT}";\n`);
  return out;
}

/** Nuxt: a Nitro plugin file that is the integration. */
export function nuxtPlugin(text: string | null): FrameworkEdit | null {
  const file = `// Reports server errors to Pagerless (added by \`npx pagerless connect\`).\nexport { default } from "pagerless/nuxt";\n`;
  if (text === null) return { text: file };
  if (imports(text, "pagerless/nuxt")) return { text };
  return null;
}

/**
 * A module whose exported hook (`name`) Pagerless provides: a new file re-exports it; an existing
 * file without one gets the re-export appended; one with its own gets a call to ours first.
 */
function hookModule(
  text: string | null,
  spec: string,
  name: string,
  args: (a: string[]) => string[] | null,
): string | null {
  const line = `export { ${name} } from "${spec}";\n`;
  if (text === null) return line;
  if (imports(text, spec)) return text;
  if (!exportsName(text, name)) return appendLines(text, line);
  const alias = `pagerless${name[0]?.toUpperCase()}${name.slice(1)}`;
  const r = hookInto(text, name, (h) => {
    const a = args(h.args);
    return a ? `${alias}(${a.join(", ")})` : null;
  });
  return r === null ? null : insertAfterImports(r, importLine(r, `${name} as ${alias}`, spec));
}

/** SvelteKit `src/hooks.server.ts`: handleError. */
export function svelteHooks(text: string | null): string | null {
  return hookModule(text, "pagerless/sveltekit", "handleError", (a) => (a.length === 1 ? a : null));
}

/** Remix / React Router `app/entry.server.tsx`: handleError(error, { request }). */
export function remixEntry(text: string, spec: "pagerless/remix" | "pagerless/react-router"): string | null {
  return hookModule(text, spec, "handleError", (a) => (a.length >= 1 ? a.slice(0, 2) : null));
}

/** Astro `src/middleware.ts`: first in the chain. */
export function astroMiddleware(text: string | null): string | null {
  const spec = "pagerless/astro";
  if (text === null || !exportsName(text, "onRequest")) return hookModule(text, spec, "onRequest", () => null);
  if (imports(text, spec)) return text;
  // export const onRequest = sequence(\n  auth,\n  …) → our middleware goes first, on its own line.
  const seq = /^([ \t]*)export\s+const\s+onRequest\s*(?::[^=\n]+)?=\s*sequence\([^\S\n]*\n/m.exec(text);
  if (!seq) return null;
  const at = (seq.index ?? 0) + seq[0].length;
  const indent = /^([ \t]*)\S/.exec(text.slice(at))?.[1] ?? "  ";
  const out = inserted(text, at, `${indent}pagerlessOnRequest,\n`);
  return insertAfterImports(out, importLine(out, "onRequest as pagerlessOnRequest", spec));
}

// ------------------------------------------------------------------ servers

/** NestJS main.ts: the global filter right after the app is created. */
export function nestMain(text: string): FrameworkEdit {
  const spec = "pagerless/nestjs";
  if (imports(text, spec)) return { text };
  if (/\buseGlobalFilters\s*\(/.test(text)) {
    return {
      text,
      manual:
        "you have your own global filters: add new PagerlessExceptionFilter(app.getHttpAdapter()) (pagerless/nestjs) first",
    };
  }
  const c = creation(text, "NestFactory\\.create");
  if (!c) return { text, manual: "after NestFactory.create(...), call usePagerless(app) from pagerless/nestjs" };
  const out = inserted(text, c.at, `${c.indent}usePagerless(${c.name});\n`);
  return { text: insertAfterImports(out, importLine(out, "usePagerless", spec)) };
}

/** Express: the error handler after the routes, before the app's own error handler or listen(). */
export function expressMain(text: string): FrameworkEdit {
  const spec = "pagerless/express";
  if (imports(text, spec)) return { text };
  const c = creation(text, "express");
  const manual = "after your routes: app.use(pagerlessErrorHandler()) from pagerless/express";
  if (!c) return { text, manual };
  const app = c.name.replace(/\$/g, "\\$");
  const lines = text.split("\n");
  let offset = 0;
  let target = -1;
  let indent = "";
  // The app's own error handler (four parameters) first, else listen(), else the export.
  const kinds = [
    (l: string) => {
      const m = new RegExp(`^([ \\t]*)${app}\\.use\\(\\s*(?:async\\s*)?(?:function\\b[^(]*)?\\(([^()]*)\\)`).exec(l);
      return m && splitTop(m[2] ?? "").length === 4 ? (m[1] ?? "") : null;
    },
    (l: string) => new RegExp(`^([ \\t]*)${app}\\.listen\\(`).exec(l)?.[1] ?? null,
    (l: string) =>
      new RegExp(`^([ \\t]*)(?:export\\s+default\\s+${app}\\b|module\\.exports\\s*=\\s*${app}\\b)`).exec(l)?.[1] ??
      null,
  ];
  for (const kind of kinds) {
    offset = 0;
    for (const l of lines) {
      const ind = offset >= c.at ? kind(l) : null;
      if (ind !== null) {
        target = offset;
        indent = ind;
        break;
      }
      offset += l.length + 1;
    }
    if (target >= 0) break;
  }
  if (target < 0) return { text, manual };
  const out = inserted(text, target, `${indent}${c.name}.use(pagerlessErrorHandler());\n`);
  return { text: insertAfterImports(out, importLine(out, "pagerlessErrorHandler", spec)) };
}

/** A call right after the app is created: Fastify, Koa, Hono. */
function afterCreation(
  text: string,
  spec: string,
  callee: string,
  imported: string,
  line: (app: string) => string,
): FrameworkEdit {
  if (imports(text, spec)) return { text };
  const c = creation(text, callee);
  if (!c) return { text, manual: `right after creating the app: ${line("app")} (${imported} from ${spec})` };
  const out = inserted(text, c.at, `${c.indent}${line(c.name)}\n`);
  return { text: insertAfterImports(out, importLine(out, imported, spec)) };
}

export function fastifyMain(text: string): FrameworkEdit {
  return afterCreation(
    text,
    "pagerless/fastify",
    "Fastify|fastify",
    "pagerlessFastify",
    (a) => `pagerlessFastify(${a});`,
  );
}

export function koaMain(text: string): FrameworkEdit {
  return afterCreation(text, "pagerless/koa", "new\\s+Koa", "pagerlessKoa", (a) => `${a}.use(pagerlessKoa());`);
}

export function honoMain(text: string): FrameworkEdit {
  return afterCreation(
    text,
    "pagerless/hono",
    "new\\s+(?:OpenAPI)?Hono",
    "pagerlessMiddleware",
    (a) => `${a}.use(pagerlessMiddleware());`,
  );
}

/** tRPC adapters that take `{ router, onError }` directly. */
const TRPC_ADAPTERS =
  "fetchRequestHandler|createNextApiHandler|createExpressMiddleware|createHTTPServer|createHTTPHandler|nodeHTTPRequestHandler|awsLambdaRequestHandler|createWSSHandler";

/** Every tRPC adapter call in a file gets `onError: pagerlessTrpcOnError,` (when it has no onError of its own). */
export function trpcFile(text: string): FrameworkEdit {
  const spec = "pagerless/trpc";
  if (imports(text, spec)) return { text };
  const calls = [...text.matchAll(new RegExp(`\\b(?:${TRPC_ADAPTERS})\\(\\s*\\{[^\\S\\n]*\\n`, "g"))];
  let out = text;
  let manual: string | undefined;
  let added = 0;
  for (const m of calls.reverse()) {
    const open = (m.index ?? 0) + m[0].lastIndexOf("{");
    const close = matchBracket(out, open, "js");
    if (close < 0) continue;
    if (/\bonError\b/.test(out.slice(open, close))) {
      manual = "call pagerlessTrpcOnError(opts) (pagerless/trpc) in your tRPC onError";
      continue;
    }
    const at = (m.index ?? 0) + m[0].length;
    const indent = /^([ \t]*)\S/.exec(out.slice(at))?.[1] ?? "  ";
    out = inserted(out, at, `${indent}onError: pagerlessTrpcOnError,\n`);
    added++;
  }
  if (added > 0) out = insertAfterImports(out, importLine(out, "pagerlessTrpcOnError", spec));
  return manual ? { text: out, manual } : { text: out };
}

/** True when the file calls a tRPC adapter. */
export function hasTrpcAdapter(text: string): boolean {
  return new RegExp(`\\b(?:${TRPC_ADAPTERS})\\(`).test(text);
}

// ------------------------------------------------------------------ apps

/** Electron main: start Pagerless with the app, first thing after the imports. */
export function electronMain(text: string): FrameworkEdit {
  const spec = "pagerless/electron";
  if (imports(text, spec)) return { text };
  const esm = /^\s*(?:import|export)\s/m.test(text);
  const hasApp =
    /import\s*\{[^}]*\bapp\b[^}]*\}\s*from\s*["']electron["']/.test(text) ||
    /(?:const|let|var)\s*\{[^}]*\bapp\b[^}]*\}\s*=\s*require\(\s*["']electron["']\s*\)/.test(text);
  const imp = esm
    ? `import { init as initPagerless } from "${spec}";\n`
    : `const { init: initPagerless } = require("${spec}");\n`;
  const at = afterImports(text);
  const call = `initPagerless(${hasApp ? "{ app }" : ""});\n`;
  if (at < 0) return { text: insertAfterImports(text, `${imp}\n${call}`) };
  return { text: inserted(text, at, `${imp}\n${call}${blankAfter(text, at)}`) };
}

/** React Native / Expo: start Pagerless before the app renders. */
export function reactNativeEntry(text: string, expo: boolean): FrameworkEdit {
  const spec = "pagerless/react-native";
  if (imports(text, spec)) return { text };
  const key = expo ? "process.env.EXPO_PUBLIC_PAGERLESS_KEY" : "process.env.PAGERLESS_KEY";
  // AppState lets queued reports leave when the app goes to the background. Imported unless the file
  // already has it; left out when the name means something else here.
  const imported = /import\s*\{[^}]*\bAppState\b[^}]*\}\s*from\s*["']react-native["']/.test(text);
  const taken = !imported && /\bAppState\b/.test(text);
  const lines = [
    ...(imported || taken ? [] : [`import { AppState } from "react-native";`]),
    `import { init as initPagerless } from "${spec}";`,
    "",
    `initPagerless({ key: ${key}${taken ? "" : ", AppState"} });`,
  ].join("\n");
  const at = afterImports(text);
  if (at < 0) return { text: insertAfterImports(text, `${lines}\n`) };
  return { text: inserted(text, at, `${lines}\n${blankAfter(text, at)}`) };
}
