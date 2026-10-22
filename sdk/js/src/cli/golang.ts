import { baseName, dirOf, joinPath, type Repo } from "./repo.js";
import { indentAt, matchBracket } from "./scan.js";

/**
 * Go, read just well enough to wire Pagerless in: a unit's own packages (main plus the module's
 * packages it imports), which frameworks they use, the Temporal schedules they create, and
 * insert-only edits that add the right adapter line. Pure over text; unsure means a Manual note.
 */

export const GO_MODULE = "github.com/lcbasu/pagerless-go";

export type GoAdapter = "gin" | "echo" | "echov5" | "fiber" | "fiberv3" | "chi" | "gorillamux" | "grpc" | "temporal";

type AdapterInfo = {
  /** The framework's module (what go.mod requires and files import). */
  module: string;
  /** Our adapter's import path and the alias the codemod writes. */
  path: string;
  alias: string;
  /** What the person sees ("gorilla/mux"). */
  label: string;
};

export const GO_ADAPTERS: Record<GoAdapter, AdapterInfo> = {
  gin: { module: "github.com/gin-gonic/gin", path: `${GO_MODULE}/gin`, alias: "pagerlessgin", label: "gin" },
  echo: { module: "github.com/labstack/echo/v4", path: `${GO_MODULE}/echo`, alias: "pagerlessecho", label: "echo" },
  echov5: {
    module: "github.com/labstack/echo/v5",
    path: `${GO_MODULE}/echov5`,
    alias: "pagerlessechov5",
    label: "echo",
  },
  fiber: { module: "github.com/gofiber/fiber/v2", path: `${GO_MODULE}/fiber`, alias: "pagerlessfiber", label: "fiber" },
  fiberv3: {
    module: "github.com/gofiber/fiber/v3",
    path: `${GO_MODULE}/fiberv3`,
    alias: "pagerlessfiberv3",
    label: "fiber",
  },
  chi: { module: "github.com/go-chi/chi/v5", path: `${GO_MODULE}/chi`, alias: "pagerlesschi", label: "chi" },
  gorillamux: {
    module: "github.com/gorilla/mux",
    path: `${GO_MODULE}/gorillamux`,
    alias: "pagerlessmux",
    label: "gorilla/mux",
  },
  grpc: { module: "google.golang.org/grpc", path: `${GO_MODULE}/grpc`, alias: "pagerlessgrpc", label: "grpc" },
  temporal: {
    module: "go.temporal.io/sdk",
    path: `${GO_MODULE}/temporal`,
    alias: "pagerlesstemporal",
    label: "temporal",
  },
};

/** Import alias for our own packages, so the code reads `pagerlessgin.Middleware()`. */
export function goAlias(path: string): string | null {
  if (path === GO_MODULE) return "pagerless";
  return Object.values(GO_ADAPTERS).find((a) => a.path === path)?.alias ?? null;
}

// ------------------------------------------------------------------ reading Go

const codeCache = new Map<string, string>();

/** The text with comments blanked to spaces (newlines kept), so offsets still line up. */
export function goCode(text: string): string {
  const hit = codeCache.get(text);
  if (hit !== undefined) return hit;
  const parts: string[] = [];
  const token = /\/\/|\/\*|["'`]/g;
  let from = 0;
  for (;;) {
    token.lastIndex = from;
    const m = token.exec(text);
    if (!m) break;
    const i = m.index;
    if (m[0] === "//") {
      const end = text.indexOf("\n", i);
      const stop = end < 0 ? text.length : end;
      parts.push(text.slice(from, i), " ".repeat(stop - i));
      from = stop;
    } else if (m[0] === "/*") {
      const end = text.indexOf("*/", i + 2);
      const stop = end < 0 ? text.length : end + 2;
      parts.push(text.slice(from, i), text.slice(i, stop).replace(/[^\n]/g, " "));
      from = stop;
    } else {
      // A string or rune: kept as is, skipped so a // inside it isn't a comment.
      const q = m[0];
      let j = i + 1;
      while (j < text.length && text[j] !== q) {
        if (q !== "`" && text[j] === "\\") j++;
        else if (q !== "`" && text[j] === "\n") break;
        j++;
      }
      parts.push(text.slice(from, Math.min(j + 1, text.length)));
      from = Math.min(j + 1, text.length);
    }
  }
  parts.push(text.slice(from));
  const out = parts.join("");
  if (codeCache.size > 20_000) codeCache.clear();
  codeCache.set(text, out);
  return out;
}

/** Import paths of a Go file. */
export function goImports(text: string): string[] {
  const out: string[] = [];
  for (const m of text.matchAll(/^import\s+(?:[\w.]+\s+)?"([^"]+)"/gm)) out.push(m[1] ?? "");
  for (const b of text.matchAll(/^import\s*\(([\s\S]*?)^\)/gm))
    for (const m of (b[1] ?? "").matchAll(/^\s*(?:[\w.]+\s+)?"([^"]+)"/gm)) out.push(m[1] ?? "");
  return out;
}

/**
 * The name a file uses for an imported package: its alias, else the last path element (the one
 * before a /vN suffix). Null when the file doesn't import it (or imports it as _ or .).
 */
export function goPkgName(text: string, path: string): string | null {
  const q = path.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const m = new RegExp(`^\\s*(?:import\\s+)?(?:([\\w.]+)\\s+)?"${q}"`, "m").exec(text);
  if (!m) return null;
  if (m[1] === "_" || m[1] === ".") return null;
  if (m[1]) return m[1];
  const parts = path.split("/");
  const last = parts.at(-1) ?? "";
  return (/^v\d+$/.test(last) ? parts.at(-2) : last) ?? null;
}

/** Module paths a go.mod requires. */
export function goRequires(text: string): Set<string> {
  const out = new Set<string>();
  for (const m of text.matchAll(/^require\s+([^\s(]+)\s/gm)) out.add(m[1] ?? "");
  for (const b of text.matchAll(/^require\s*\(([\s\S]*?)^\)/gm))
    for (const l of (b[1] ?? "").split("\n")) {
      const p = l.trim().split(/\s+/)[0] ?? "";
      if (p && !p.startsWith("//")) out.add(p);
    }
  return out;
}

/** The folder of the go.mod that owns `dir` ("." when it's the root or none is found). */
export function goModDir(repo: Repo, dir: string): string {
  let cur = dir;
  for (;;) {
    if (repo.files.includes(joinPath(cur, "go.mod"))) return cur;
    if (cur === ".") return ".";
    cur = cur.includes("/") ? cur.slice(0, cur.lastIndexOf("/")) : ".";
  }
}

const goSource = (f: string) => f.endsWith(".go") && !f.endsWith("_test.go");

/** A repo's Go source files by folder, built once per repo (a repo can hold 100 mains). */
const goDirs = new WeakMap<Repo, Map<string, string[]>>();

function goFilesIn(repo: Repo, dir: string): string[] {
  let byDir = goDirs.get(repo);
  if (!byDir) {
    byDir = new Map();
    for (const f of repo.files.filter(goSource)) byDir.set(dirOf(f), [...(byDir.get(dirOf(f)) ?? []), f]);
    goDirs.set(repo, byDir);
  }
  return byDir.get(dir) ?? [];
}

/**
 * A unit's own Go files: its main package plus every package of the same module it imports,
 * transitively (the router built in internal/server, the worker set up in internal/temporal).
 */
export function goUnitFiles(repo: Repo, unitDir: string): string[] {
  const modDir = goModDir(repo, unitDir);
  const modName = /^module\s+(\S+)/m.exec(repo.read(joinPath(modDir, "go.mod")) ?? "")?.[1] ?? null;
  const seen = new Set<string>([unitDir]);
  const queue = [unitDir];
  const out: string[] = [];
  while (queue.length > 0 && seen.size < 400) {
    const dir = queue.shift() ?? "";
    for (const f of goFilesIn(repo, dir)) {
      out.push(f);
      if (!modName) continue;
      for (const imp of goImports(repo.read(f) ?? "")) {
        if (!imp.startsWith(`${modName}/`)) continue;
        const d = joinPath(modDir, imp.slice(modName.length + 1));
        if (!seen.has(d)) {
          seen.add(d);
          queue.push(d);
        }
      }
    }
  }
  return out;
}

export type GoUnit = {
  files: string[];
  adapters: GoAdapter[];
  /** The one-word framework shown for the unit. */
  framework: string | null;
};

const imports = (imps: Set<string>, mod: string) => [...imps].some((i) => i === mod || i.startsWith(`${mod}/`));

/** What a Go unit runs on: frameworks its files import (and its go.mod requires) and use. */
export function goUnit(repo: Repo, unitDir: string): GoUnit {
  const files = goUnitFiles(repo, unitDir);
  const texts = files.map((f) => repo.read(f) ?? "");
  const imps = new Set(texts.flatMap(goImports));
  const req = goRequires(repo.read(joinPath(goModDir(repo, unitDir), "go.mod")) ?? "");
  const uses = (mod: string) => imports(imps, mod) && (req.size === 0 || [...req].some((r) => r === mod));
  /** Some file calls <pkg>.<fn>( under whatever name it imports pkg as. */
  const calls = (pkg: string, fns: string) =>
    texts.some((t) => {
      const name = goPkgName(t, pkg);
      return name !== null && new RegExp(`\\b${name}\\.(?:${fns})\\(`).test(goCode(t));
    });
  const adapters = (Object.keys(GO_ADAPTERS) as GoAdapter[]).filter((a) => {
    if (!uses(GO_ADAPTERS[a].module)) return false;
    if (a === "grpc") return calls("google.golang.org/grpc", "NewServer|NewClient|Dial|DialContext");
    // A Temporal client alone (an API that starts workflows) has nothing to intercept.
    if (a === "temporal") return calls("go.temporal.io/sdk/worker", "New");
    return true;
  });
  const order: GoAdapter[] = ["gin", "echo", "echov5", "fiber", "fiberv3", "chi", "gorillamux", "grpc", "temporal"];
  const main = order.find((a) => adapters.includes(a));
  const framework = main ? GO_ADAPTERS[main].label : imps.has("net/http") ? "net/http" : null;
  return { files, adapters, framework };
}

// ------------------------------------------------------------------ edits

export type GoWire = { text: string } | { manual: string };

function lineEndAt(text: string, i: number): number {
  const n = text.indexOf("\n", i);
  return n < 0 ? text.length : n;
}

/** Splits a call's arguments at top-level commas: [start, end) offsets into text. */
function splitArgs(text: string, open: number, close: number): Array<[number, number]> {
  const out: Array<[number, number]> = [];
  let start = open + 1;
  let i = open + 1;
  const seg = goCode(text.slice(open, close + 1));
  while (i < close) {
    const ch = seg[i - open] ?? "";
    if (ch === "(" || ch === "[" || ch === "{") {
      const end = matchBracket(text, i, "go");
      if (end < 0 || end > close) return out;
      i = end + 1;
      continue;
    }
    if (ch === '"' || ch === "`" || ch === "'") {
      const end = text.indexOf(ch, i + 1);
      i = end < 0 ? close : end + 1;
      continue;
    }
    if (ch === ",") {
      out.push([start, i]);
      start = i + 1;
    }
    i++;
  }
  if (text.slice(start, close).trim() !== "") out.push([start, close]);
  return out;
}

type Router = Exclude<GoAdapter, "grpc" | "temporal">;

/** How each router is built (package and constructors), and the call that adds our middleware. */
const ROUTERS: Record<Router, { pkg: string; ctors: string; call: string }> = {
  gin: { pkg: "github.com/gin-gonic/gin", ctors: "New|Default", call: "Middleware()" },
  echo: { pkg: "github.com/labstack/echo/v4", ctors: "New", call: "Middleware()" },
  echov5: { pkg: "github.com/labstack/echo/v5", ctors: "New", call: "Middleware()" },
  fiber: { pkg: "github.com/gofiber/fiber/v2", ctors: "New", call: "Middleware()" },
  fiberv3: { pkg: "github.com/gofiber/fiber/v3", ctors: "New", call: "Middleware()" },
  chi: { pkg: "github.com/go-chi/chi/v5", ctors: "NewRouter|NewMux", call: "Middleware" },
  gorillamux: { pkg: "github.com/gorilla/mux", ctors: "NewRouter", call: "Middleware" },
};

/** The name `text` uses for `pkg`; the usual one when it doesn't import it (a fragment, in tests). */
function pkgIn(text: string, pkg: string): string {
  return goPkgName(text, pkg) ?? goPkgName(`import "${pkg}"`, pkg) ?? "";
}

export function isRouter(a: GoAdapter): a is Router {
  return a in ROUTERS;
}

/** The line that wires a router, as the codemod writes it. */
export function routerUseLine(a: Router, v: string): string {
  return `${v}.Use(${GO_ADAPTERS[a].alias}.${ROUTERS[a].call})`;
}

/** Calls that register routes: middleware added after the first of these misses them (Gin, Fiber, chi). */
const ROUTE_CALL =
  /^(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS|Any|Handle|HandleFunc|Group|NoRoute|NoMethod|Static|StaticFS|StaticFile|Get|Post|Put|Patch|Delete|Head|Options|Connect|Trace|All|Add|Route|Mount|Method|MethodFunc|Path|PathPrefix|Host|Methods|NotFound|MethodNotAllowed)\(/;

/** Index just past the statement starting at `pos` (it may span lines through brackets). */
function statementEnd(text: string, code: string, pos: number): number {
  let i = pos;
  let end = lineEndAt(text, pos);
  while (i < end) {
    const ch = code[i] ?? "";
    if (ch === "(" || ch === "[" || ch === "{") {
      const c = matchBracket(text, i, "go");
      if (c < 0) return end;
      i = c + 1;
      if (c > end) end = lineEndAt(text, c);
      continue;
    }
    i++;
  }
  return end;
}

/**
 * Adds `r.Use(pagerlessgin.Middleware())` (and the like) where the router is built: after the
 * last `r.Use(…)` that installs a recovery (ours must sit inside it to see a panic first), else
 * right after the router is created; always before the first route, which Gin, Fiber and chi
 * would otherwise build without it. null when this file doesn't build that router.
 */
export function wireRouter(text: string, a: Router): GoWire | null {
  const alias = GO_ADAPTERS[a].alias;
  if (text.includes(`${alias}.Middleware`)) return { text };
  const code = goCode(text);
  const r = ROUTERS[a];
  const ctor = new RegExp(`([A-Za-z_][\\w.]*)\\s*:?=\\s*${pkgIn(text, r.pkg)}\\.(?:${r.ctors})\\(`, "g");
  const found = [...code.matchAll(ctor)];
  if (found.length === 0) return null;
  const v = found[0]?.[1] ?? "r";
  if (found.length > 1) return { manual: `add ${routerUseLine(a, "r")} to each ${GO_ADAPTERS[a].label} router` };
  const m = found[0];
  if (!m) return null;
  const open = (m.index ?? 0) + m[0].length - 1;
  const close = matchBracket(text, open, "go");
  if (close < 0) return { manual: `add ${routerUseLine(a, v)} after your recovery middleware` };
  const indent = indentAt(text, m.index ?? 0);
  let at = lineEndAt(text, close) + 1;
  let pos = at;
  while (pos < text.length) {
    const nl = lineEndAt(text, pos);
    const line = code.slice(pos, nl);
    if (line.trim() === "") {
      pos = nl + 1;
      continue;
    }
    const ind = /^[ \t]*/.exec(line)?.[0] ?? "";
    if (ind.length < indent.length) break; // end of the block the router was built in
    const stmt = line.trimStart();
    if (ind === indent && stmt.startsWith(`${v}.`)) {
      const call = stmt.slice(v.length + 1);
      if (ROUTE_CALL.test(call)) break;
      const end = statementEnd(text, code, pos);
      if (/^Use\(/.test(call) && /recover/i.test(code.slice(pos, end))) at = end + 1;
      pos = end + 1;
      continue;
    }
    pos = statementEnd(text, code, pos) + 1;
  }
  const add = `${indent}${routerUseLine(a, v)} // panics and per-route health to Pagerless\n`;
  return { text: `${text.slice(0, at)}${add}${text.slice(at)}` };
}

/** gRPC servers: our interceptors first in the chain, before the server's own options. */
export function wireGrpcServer(text: string): GoWire | null {
  const code = goCode(text);
  const g = pkgIn(text, "google.golang.org/grpc");
  const calls = [...code.matchAll(new RegExp(`\\b${g}\\.NewServer\\(`, "g"))];
  if (calls.length === 0) return null;
  let out = text;
  for (const m of calls.reverse()) {
    const open = (m.index ?? 0) + m[0].length - 1;
    const close = matchBracket(out, open, "go");
    if (close < 0) return { manual: "add pagerlessgrpc.ServerOptions()... to grpc.NewServer" };
    const args = out.slice(open + 1, close);
    if (args.includes("pagerlessgrpc.")) continue;
    if (args.trim() === "") {
      out = `${out.slice(0, open + 1)}pagerlessgrpc.ServerOptions()...${out.slice(close)}`;
      continue;
    }
    if (/\.\.\.\s*,?\s*$/.test(args)) {
      return { manual: "add pagerlessgrpc.ServerOptions()... to the options you pass grpc.NewServer" };
    }
    const unary = `${g}.ChainUnaryInterceptor(pagerlessgrpc.UnaryServerInterceptor())`;
    const stream = `${g}.ChainStreamInterceptor(pagerlessgrpc.StreamServerInterceptor())`;
    const multi = /^[ \t]*\n/.exec(args);
    const ins = multi
      ? `\n${indentAt(out, open + 1 + multi[0].length)}${unary},\n${indentAt(out, open + 1 + multi[0].length)}${stream},`
      : `${unary}, ${stream}, `;
    out = `${out.slice(0, open + 1)}${ins}${out.slice(open + 1)}`;
  }
  return { text: out };
}

/** gRPC clients: our interceptors last among the dial options. */
export function wireGrpcClients(text: string): GoWire | null {
  const code = goCode(text);
  const g = pkgIn(text, "google.golang.org/grpc");
  const calls = [...code.matchAll(new RegExp(`\\b${g}\\.(?:NewClient|Dial|DialContext)\\(`, "g"))];
  if (calls.length === 0) return null;
  let out = text;
  const unary = `${g}.WithChainUnaryInterceptor(pagerlessgrpc.UnaryClientInterceptor())`;
  const stream = `${g}.WithChainStreamInterceptor(pagerlessgrpc.StreamClientInterceptor())`;
  for (const m of calls.reverse()) {
    const open = (m.index ?? 0) + m[0].length - 1;
    const close = matchBracket(out, open, "go");
    if (close < 0) return { manual: "add pagerlessgrpc.DialOptions()... to your grpc.NewClient calls" };
    const args = out.slice(open + 1, close);
    if (args.includes("pagerlessgrpc.")) continue;
    if (/\.\.\.\s*,?\s*$/.test(args)) {
      return { manual: "add pagerlessgrpc.DialOptions()... to the dial options of your gRPC clients" };
    }
    const trailing = /,[ \t]*\n([ \t]*)$/.exec(args);
    if (trailing) {
      const ind = indentAt(out, open + 1 + args.lastIndexOf(",")); // the last argument's line
      const at = close - (trailing[1] ?? "").length;
      out = `${out.slice(0, at)}${ind}${unary},\n${ind}${stream},\n${out.slice(at)}`;
    } else out = `${out.slice(0, close)}, ${unary}, ${stream}${out.slice(close)}`;
  }
  return { text: out };
}

/** `pagerlesstemporal.New(client, SkipSchedules(…))` as the codemod writes it. */
function temporalNew(client: string, skip: readonly string[]): string {
  const opt =
    skip.length > 0 ? `, pagerlesstemporal.SkipSchedules(${skip.map((p) => JSON.stringify(p)).join(", ")})` : "";
  return `pagerlesstemporal.New(${client}${opt})`;
}

/**
 * Puts `Interceptors: []interceptor.<kind>{elem}` into the options literal whose `{` is at `lit`:
 * as the first element of an existing Interceptors slice, else as the first field. Multi-line:
 * its own line plus a blank one, since gofmt aligns consecutive fields and a blank line ends the
 * run, so the person's lines stay exactly as they were.
 */
function addInterceptor(text: string, lit: number, kind: string, elem: string): GoWire {
  const close = matchBracket(text, lit, "go");
  if (close < 0) return { manual: `add ${elem} to your Temporal Interceptors` };
  const body = text.slice(lit + 1, close);
  const existing = new RegExp(`\\bInterceptors\\s*:\\s*\\[\\]interceptor\\.${kind}\\{`).exec(goCode(body));
  if (existing) {
    const at = lit + 1 + (existing.index ?? 0) + existing[0].length;
    const empty = text.slice(at).trimStart().startsWith("}");
    return { text: `${text.slice(0, at)}${elem}${empty ? "" : ", "}${text.slice(at)}` };
  }
  if (/\bInterceptors\s*:/.test(goCode(body))) return { manual: `add ${elem} to your Temporal Interceptors` };
  const field = `Interceptors: []interceptor.${kind}{${elem}}`;
  let ins: string;
  if (body.trim() === "") ins = field;
  else if (!body.includes("\n")) ins = `${field}, `;
  else ins = `\n${/^[ \t]*\n([ \t]*)/.exec(body)?.[1] ?? "\t\t"}${field},\n`;
  return { text: `${text.slice(0, lit + 1)}${ins}${text.slice(lit + 1)}` };
}

/**
 * Temporal workers: `Interceptors: []interceptor.WorkerInterceptor{pagerlesstemporal.New(c)}` in
 * the options of `worker.New(c, queue, options)`, when they are a literal there or a variable built
 * in the same file: the client is in scope, so each schedule's timing can be read. `helpers` also
 * accepts options returned by a function in the file (`workerOptions(…)`), with no client there.
 * `skip` names schedule ID prefixes the app makes at run time, which shouldn't be watched.
 */
export function wireTemporalWorker(text: string, skip: readonly string[], helpers = false): GoWire | null {
  if (text.includes("pagerlesstemporal.New(")) return { text };
  const w = goPkgName(text, "go.temporal.io/sdk/worker") ?? (text.includes("import") ? null : "worker");
  if (!w) return null;
  const code = goCode(text);
  const calls = [...code.matchAll(new RegExp(`\\b${w}\\.New\\(`, "g"))];
  if (calls.length === 0) return null;
  const manual = { manual: `add ${temporalNew("c", skip)} to your worker's Interceptors` };
  if (calls.length > 1) return manual;
  const open = (calls[0]?.index ?? 0) + (calls[0]?.[0].length ?? 0) - 1;
  const close = matchBracket(text, open, "go");
  const args = close < 0 ? [] : splitArgs(text, open, close);
  if (args.length < 3) return manual;
  const arg = (i: number) => text.slice(args[i]?.[0] ?? 0, args[i]?.[1] ?? 0).trim();
  const client = /^[A-Za-z_][\w.]*$/.test(arg(0)) ? arg(0) : "nil";
  const opts = arg(2);
  const optsLit = new RegExp(`^&?${w}\\.Options\\{`);
  let lit = -1;
  let inScope = true;
  if (optsLit.test(opts)) lit = text.indexOf("{", args[2]?.[0] ?? 0);
  else if (/^[A-Za-z_]\w*$/.test(opts)) {
    const decl = new RegExp(`\\b${opts}\\s*(?::=|=)\\s*&?${w}\\.Options\\{`).exec(code);
    if (decl) lit = (decl.index ?? 0) + decl[0].length - 1;
  } else if (helpers) {
    // `workerOptions(timeout)` → `func workerOptions(…) worker.Options { return worker.Options{…} }`
    const fn = /^([A-Za-z_]\w*)\(/.exec(opts)?.[1];
    const def = fn ? new RegExp(`\\bfunc\\s+${fn}\\s*\\([^)]*\\)\\s*\\*?${w}\\.Options\\s*\\{`).exec(code) : null;
    if (def) {
      const bodyOpen = (def.index ?? 0) + def[0].length - 1;
      const ret = new RegExp(`\\breturn\\s+&?${w}\\.Options\\{`).exec(
        code.slice(bodyOpen, matchBracket(text, bodyOpen, "go")),
      );
      if (ret) lit = bodyOpen + (ret.index ?? 0) + ret[0].length - 1;
      inScope = false;
    }
  }
  if (lit < 0) return manual;
  return addInterceptor(text, lit, "WorkerInterceptor", temporalNew(inScope ? client : "nil", skip));
}

/**
 * Temporal clients: `Interceptors: []interceptor.ClientInterceptor{pagerlesstemporal.New(nil)}` in
 * the options of `client.Dial(client.Options{…})`. It reaches every worker made from that client
 * and learns each schedule's timing from the CreateSchedule calls the process makes.
 */
export function wireTemporalClient(text: string, skip: readonly string[]): GoWire | null {
  if (text.includes("pagerlesstemporal.New(")) return { text };
  const c = goPkgName(text, "go.temporal.io/sdk/client");
  if (!c) return null;
  const code = goCode(text);
  const calls = [...code.matchAll(new RegExp(`\\b${c}\\.(?:Dial|DialContext|NewLazyClient|NewClient)\\(`, "g"))];
  if (calls.length !== 1)
    return calls.length === 0
      ? null
      : { manual: `add ${temporalNew("nil", skip)} to your Temporal client's Interceptors` };
  const open = (calls[0]?.index ?? 0) + (calls[0]?.[0].length ?? 0) - 1;
  const close = matchBracket(text, open, "go");
  const lit = new RegExp(`\\b${c}\\.Options\\{`).exec(code.slice(open, close));
  if (!lit) return { manual: `add ${temporalNew("nil", skip)} to your Temporal client's Interceptors` };
  return addInterceptor(
    text,
    open + (lit.index ?? 0) + lit[0].length - 1,
    "ClientInterceptor",
    temporalNew("nil", skip),
  );
}

/**
 * slog: where the app sets its default logger, wrap it so Error records are captured too.
 * Only after the app's own SetDefault: wrapping Go's built-in default handler would loop.
 */
export function wireSlog(text: string): GoWire | null {
  if (text.includes("pagerless.SlogHandler(")) return { text };
  const code = goCode(text);
  const m = /\bslog\.SetDefault\(/.exec(code);
  if (!m) return null;
  const open = (m.index ?? 0) + m[0].length - 1;
  const close = matchBracket(text, open, "go");
  if (close < 0) return null;
  const at = lineEndAt(text, close) + 1;
  const ind = indentAt(text, m.index ?? 0);
  return {
    text: `${text.slice(0, at)}${ind}slog.SetDefault(slog.New(pagerless.SlogHandler(slog.Default().Handler()))) // Error logs to Pagerless too\n${text.slice(at)}`,
  };
}

// ------------------------------------------------------------------ Temporal schedules

export type TemporalSchedule = {
  id: string;
  /** "0 6 * * *", "every 30 minutes", or "on a schedule" when it isn't written in the code. */
  schedule: string;
  file: string;
};

/** `30 * time.Minute` → "every 30 minutes"; `time.Hour` → "every 1 hour"; `7 * 24 * time.Hour` → "every 168 hours". */
export function goEvery(expr: string): string | null {
  const parts = expr.split("*").map((x) => x.trim());
  const units = parts.filter((x) => /^time\.(Second|Minute|Hour)$/.test(x));
  const nums = parts.filter((x) => /^\d+$/.test(x));
  if (units.length !== 1 || nums.length + 1 !== parts.length) return null;
  const n = nums.reduce((a, x) => a * Number(x), 1);
  const unit = (units[0] ?? "").slice("time.".length).toLowerCase();
  return `every ${n} ${unit}${n === 1 ? "" : "s"}`;
}

type Consts = Map<string, string>;

/** Every `const X = <expr>` of a module, by name (strings with their quotes, durations as written). */
function moduleConsts(texts: string[]): Consts {
  const out: Consts = new Map();
  const add = (name: string, expr: string) => {
    if (!out.has(name)) out.set(name, expr.trim());
  };
  for (const text of texts) {
    for (const m of text.matchAll(/^const\s+(\w+)(?:\s+[\w.]+)?\s*=\s*([^\n]+)$/gm)) add(m[1] ?? "", m[2] ?? "");
    for (const b of text.matchAll(/^const\s*\(([\s\S]*?)^\)/gm))
      for (const m of (b[1] ?? "").matchAll(/^\s*(\w+)(?:\s+[\w.]+)?\s*=\s*([^\n]+?)\s*(?:\/\/.*)?$/gm))
        add(m[1] ?? "", m[2] ?? "");
  }
  return out;
}

type Value = { str: string } | { prefix: string } | { field: string } | null;

/** A Go expression as a schedule ID: a literal, a const, a dynamic prefix, or a struct field (spec.ID). */
function resolveString(expr: string, consts: Consts, depth = 0): Value {
  const e = expr.trim();
  const lit = /^"((?:[^"\\]|\\.)*)"$/.exec(e) ?? /^`([^`]*)`$/.exec(e);
  if (lit) return { str: lit[1] ?? "" };
  const sprintf = /^fmt\.Sprintf\(\s*"([^"%]*)%/.exec(e);
  if (sprintf) return sprintf[1] ? { prefix: sprintf[1] } : null;
  const plus = /^"([^"]+)"\s*\+/.exec(e);
  if (plus) return { prefix: plus[1] ?? "" };
  const name = /^(?:[A-Za-z_]\w*\.)?([A-Za-z_]\w*)$/.exec(e);
  if (name && depth < 4) {
    const c = consts.get(name[1] ?? "");
    if (c !== undefined) return resolveString(c, consts, depth + 1);
  }
  const field = /^[a-z_]\w*\.([A-Z]\w*)$/.exec(e);
  if (field) return { field: field[1] ?? "" };
  return null;
}

/** A schedule expression as written: a cron string or an interval. */
function resolveSchedule(expr: string, consts: Consts, depth = 0): string | null {
  const e = expr.trim();
  const s = /^"([^"]+)"$/.exec(e)?.[1];
  if (s) return s;
  const every = goEvery(e);
  if (every) return every;
  const name = /^(?:[A-Za-z_]\w*\.)?([A-Za-z_]\w*)$/.exec(e);
  if (name && depth < 4) {
    const c = consts.get(name[1] ?? "");
    if (c !== undefined) return resolveSchedule(c, consts, depth + 1);
  }
  return null;
}

/** `Key: value` pairs at the top level of a composite literal `{…}` (open/close are its braces). */
function literalFields(text: string, open: number, close: number): Map<string, string> {
  const out = new Map<string, string>();
  for (const [a, b] of splitArgs(text, open, close)) {
    // Comments blanked: an element often starts with one ("// nightly: see the runbook").
    const m = /^\s*([A-Za-z_]\w*)\s*:\s*([\s\S]*)$/.exec(goCode(text.slice(a, b)));
    if (m) out.set(m[1] ?? "", (m[2] ?? "").trim());
  }
  return out;
}

/** The schedule of a `client.ScheduleSpec{…}` literal; `field` is the table field it reads instead (spec.Interval). */
function specSchedule(spec: string, consts: Consts): { schedule: string | null; field: string | null } {
  const cron = /CronExpressions\s*:\s*\[\]string\{\s*([^,}]+)/.exec(spec)?.[1];
  const every = /\bEvery\s*:\s*([^,}\n]+)/.exec(spec)?.[1];
  const expr = cron ?? every;
  if (!expr) return { schedule: null, field: null };
  const s = resolveSchedule(expr, consts);
  if (s) return { schedule: s, field: null };
  return { schedule: null, field: /^[a-z_]\w*\.([A-Z]\w*)$/.exec(expr.trim())?.[1] ?? null };
}

/**
 * Temporal schedules created in a repo's Go code. `client.ScheduleOptions{ID: …}` with a literal
 * or const ID is one schedule; with `ID: spec.ID` the IDs come from a table of specs (a slice of
 * a struct type with that field), each read with its interval or cron when written as a
 * constant. IDs built at run time ("agent-run-" + id) are not jobs: their prefixes come back in
 * `dynamic`, so the worker can leave them unwatched.
 */
export function temporalSchedules(repo: Repo): { schedules: TemporalSchedule[]; dynamic: string[] } {
  const schedules: TemporalSchedule[] = [];
  const dynamic = new Set<string>();
  const mods = repo.files.filter((f) => baseName(f) === "go.mod").map(dirOf);
  const modOf = (f: string) =>
    mods.filter((d) => d === "." || f.startsWith(`${d}/`)).sort((a, b) => b.length - a.length)[0] ?? ".";
  const byMod = new Map<string, string[]>();
  for (const f of repo.files.filter(goSource)) byMod.set(modOf(f), [...(byMod.get(modOf(f)) ?? []), f]);
  const add = (id: string, schedule: string | null, file: string) => {
    if (!schedules.some((s) => s.id === id)) schedules.push({ id, schedule: schedule ?? "on a schedule", file });
  };
  for (const files of byMod.values()) {
    const texts = new Map(files.map((f) => [f, repo.read(f) ?? ""]));
    const consts = moduleConsts([...texts.values()]);
    // A table read in a loop (`ID: spec.ID`): its field names, and the file that reads it.
    const tables: Array<{ idField: string; schedField: string | null; file: string }> = [];
    for (const [f, text] of texts) {
      if (!text.includes("Schedule")) continue;
      const code = goCode(text);
      for (const m of code.matchAll(/\bScheduleOptions\{/g)) {
        const open = (m.index ?? 0) + m[0].length - 1;
        const close = matchBracket(text, open, "go");
        if (close < 0) continue;
        const fields = literalFields(text, open, close);
        const idv = resolveString(fields.get("ID") ?? "", consts);
        if (!idv) continue;
        let specText = fields.get("Spec") ?? "";
        const specVar = /^[A-Za-z_]\w*$/.exec(specText.trim())?.[0];
        if (specVar) {
          // `Spec: scheduleSpec` built just before: `scheduleSpec := client.ScheduleSpec{…}`.
          const decl = new RegExp(`\\b${specVar}\\s*(?::=|=)\\s*client\\.ScheduleSpec\\{`).exec(code);
          if (decl) {
            const so = (decl.index ?? 0) + decl[0].length - 1;
            specText = text.slice(so, matchBracket(text, so, "go") + 1);
          }
        }
        const sch = specSchedule(specText, consts);
        if ("str" in idv) add(idv.str, sch.schedule, f);
        else if ("prefix" in idv) dynamic.add(idv.prefix);
        else tables.push({ idField: idv.field, schedField: sch.field, file: f });
      }
      // IDs built at run time elsewhere in schedule code: `ID: "agent-run-" + id`, or a helper
      // `func scheduleID(id string) string { return "agent-run-" + id }`.
      if (!/ScheduleClient\(\)|ScheduleOptions\{/.test(code)) continue;
      const runtime = [
        ...code.matchAll(/\bID\s*:\s*("[^"\n]+"\s*\+[^,\n}]+|fmt\.Sprintf\([^)\n]*\))/g),
        ...code.matchAll(
          /func\s+\w*[sS]chedule\w*I[dD]\w*\([^)]*\)\s*string\s*\{\s*return\s+("[^"\n]+"\s*\+[^\n}]+|fmt\.Sprintf\([^)\n]*\))/g,
        ),
      ];
      for (const r of runtime) {
        const v = resolveString(r[1] ?? "", consts);
        if (v && "prefix" in v) dynamic.add(v.prefix);
      }
    }
    // Tables: struct types with the ID field, and every literal of them in the module.
    for (const t of tables) {
      const types = new Set<string>();
      for (const text of texts.values()) {
        if (!text.includes(`${t.idField} `)) continue;
        const code = goCode(text);
        for (const m of code.matchAll(/\btype\s+(\w+)\s+struct\s*\{/g)) {
          const o = (m.index ?? 0) + m[0].length - 1;
          const body = text.slice(o, matchBracket(text, o, "go"));
          // Only a type the schedule-creating code names (its `specs []ScheduleSpec` parameter):
          // other structs with an ID field (test cases, fixtures) are not schedules.
          const used = new RegExp(`\\b${m[1] ?? ""}\\b`).test(goCode(texts.get(t.file) ?? ""));
          if (used && new RegExp(`^\\s*${t.idField}\\s+string\\b`, "m").test(body)) types.add(m[1] ?? "");
        }
      }
      for (const [f, text] of texts) {
        if (![...types].some((typ) => text.includes(`${typ}{`))) continue;
        const code = goCode(text);
        for (const typ of types) {
          for (const lm of code.matchAll(new RegExp(`(\\[\\]\\*?)?&?\\b${typ}\\{`, "g"))) {
            const o = (lm.index ?? 0) + lm[0].length - 1;
            const c = matchBracket(text, o, "go");
            if (c < 0) continue;
            // A slice literal holds one `{…}` per element; a single literal is its own element.
            const elems: Array<[number, number]> = lm[1]
              ? splitArgs(text, o, c)
                  .map(([a, b]): [number, number] => {
                    const st = text.indexOf("{", a);
                    return st >= 0 && st < b ? [st, matchBracket(text, st, "go")] : [-1, -1];
                  })
                  .filter(([st, e]) => st >= 0 && e > st)
              : [[o, c]];
            for (const [st, e] of elems) {
              const fields = literalFields(text, st, e);
              const id = resolveString(fields.get(t.idField) ?? "", consts);
              if (!id || !("str" in id)) continue;
              add(id.str, t.schedField ? resolveSchedule(fields.get(t.schedField) ?? "", consts) : null, f);
            }
          }
        }
      }
    }
  }
  // A runtime prefix that a fixed schedule also starts with would hide that schedule: drop it.
  for (const p of [...dynamic]) if (schedules.some((sc) => sc.id.startsWith(p))) dynamic.delete(p);
  return { schedules, dynamic: [...dynamic].sort() };
}
