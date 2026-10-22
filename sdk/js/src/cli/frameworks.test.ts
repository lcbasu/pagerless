import { describe, expect, it } from "vitest";
import { changes } from "./codemod.js";
import { detect } from "./detect.js";
import { unifiedDiff } from "./diff.js";
import {
  astroMiddleware,
  creation,
  electronMain,
  expressMain,
  hookInto,
  importLine,
  nestMain,
  nextInstrumentation,
  paramExpr,
  reactNativeEntry,
  remixEntry,
  svelteHooks,
  trpcFile,
} from "./frameworks.js";
import { buildPlan, renderPlan, style } from "./plan.js";
import { diskRepo, memoryRepo, type Repo } from "./repo.js";
import { FRAMEWORKS } from "./testing.js";

const OPTS = { projectSlug: "shop" };

/** Every line of `before` is still in `after`, unchanged and in order: the edit only added lines. */
function insertOnly(before: string, after: string): boolean {
  const b = before.split("\n");
  let i = 0;
  for (const line of after.split("\n")) if (i < b.length && line === b[i]) i++;
  return i === b.length;
}

function applied(repo: Repo, edits: Array<{ path: string; after: string }>): Repo {
  const files: Record<string, string> = {};
  for (const f of repo.files) files[f] = repo.read(f) ?? "";
  for (const e of edits) files[e.path] = e.after;
  return memoryRepo(files);
}

type Case = {
  runtime: string;
  framework: string | null;
  entry: string | null;
  extras?: string[];
  /** Files edited or created besides package.json. */
  edits: string[];
  manual?: string[];
  /** What the plan's "runs on" column says. */
  shown: string;
};

const CASES: Record<string, Case> = {
  next: {
    runtime: "node",
    framework: "next",
    entry: "src/instrumentation.ts",
    extras: ["trpc"],
    edits: ["src/app/api/trpc/[trpc]/route.ts", "src/instrumentation.ts"],
    shown: "Node · Next.js + tRPC",
  },
  "next-pages": {
    runtime: "node",
    framework: "next",
    entry: "instrumentation.js",
    edits: ["instrumentation.js"],
    shown: "Node · Next.js",
  },
  nuxt: {
    runtime: "node",
    framework: "nuxt",
    entry: "server/plugins/pagerless.ts",
    edits: ["server/plugins/pagerless.ts"],
    shown: "Node · Nuxt",
  },
  sveltekit: {
    runtime: "node",
    framework: "sveltekit",
    entry: "src/hooks.server.ts",
    edits: ["src/hooks.server.ts"],
    shown: "Node · SvelteKit",
  },
  astro: {
    runtime: "node",
    framework: "astro",
    entry: "src/middleware.ts",
    edits: ["src/middleware.ts"],
    shown: "Node · Astro",
  },
  remix: {
    runtime: "node",
    framework: "remix",
    entry: "app/entry.server.tsx",
    edits: ["app/entry.server.tsx"],
    shown: "Node · Remix",
  },
  "react-router": {
    runtime: "node",
    framework: "react-router",
    entry: null,
    edits: [],
    manual: ["run npx react-router reveal entry.server, then npx pagerless connect again"],
    shown: "Node · React Router",
  },
  nestjs: {
    runtime: "node",
    framework: "nestjs",
    entry: "src/main.ts",
    edits: ["src/main.ts"],
    shown: "Node · NestJS",
  },
  express: {
    runtime: "node",
    framework: "express",
    entry: "src/server.ts",
    edits: ["src/server.ts"],
    shown: "Node · Express",
  },
  fastify: {
    runtime: "node",
    framework: "fastify",
    entry: "src/index.ts",
    edits: ["src/index.ts"],
    shown: "Node · Fastify",
  },
  koa: { runtime: "node", framework: "koa", entry: "index.js", edits: ["index.js"], shown: "Node · Koa" },
  "hono-node": {
    runtime: "node",
    framework: "hono",
    entry: "src/index.ts",
    edits: ["src/index.ts"],
    shown: "Node · Hono",
  },
  "hono-workers": {
    runtime: "cloudflare",
    framework: "hono",
    entry: "src/index.ts",
    edits: ["src/index.ts"],
    shown: "Cloudflare · Hono",
  },
  bun: { runtime: "bun", framework: "bun", entry: "src/index.ts", edits: ["src/index.ts"], shown: "Bun" },
  deno: { runtime: "deno", framework: null, entry: "main.ts", edits: ["main.ts"], shown: "Deno" },
  electron: { runtime: "node", framework: "electron", entry: "src/main.js", edits: ["src/main.js"], shown: "Electron" },
  expo: { runtime: "node", framework: "expo", entry: "app/_layout.tsx", edits: ["app/_layout.tsx"], shown: "Expo" },
  "react-native": {
    runtime: "node",
    framework: "react-native",
    entry: "index.js",
    edits: ["index.js"],
    shown: "React Native",
  },
};

describe.each(Object.entries(CASES))("connect on a %s app", (name, c) => {
  const repo = diskRepo(`${FRAMEWORKS}/${name}`);
  const d = detect(repo, name);
  const first = changes(repo, d, OPTS);
  const code = first.edits.filter((e) => !e.path.endsWith("package.json") && !e.path.endsWith(".gitignore"));

  it("detects the framework, runtime and the file to change", () => {
    expect(d.units).toHaveLength(1);
    const u = d.units[0];
    expect([u?.runtime, u?.framework, u?.entry, u?.extras]).toEqual([c.runtime, c.framework, c.entry, c.extras]);
  });

  it("changes only the files it must; by hand only what it can't do safely", () => {
    expect(code.map((e) => e.path).sort()).toEqual([...c.edits].sort());
    expect(first.manual.map((m) => m.what)).toEqual(c.manual ?? []);
    if (c.edits.length > 0 && name !== "deno") {
      expect(first.edits.map((e) => e.path)).toContain("package.json");
    }
  });

  it("only inserts lines: the rest of each file is byte-identical", () => {
    for (const e of code) {
      if (e.before === null) continue;
      // The Workers wrapper is the one edit that changes a line (export default app → withPagerless(app)).
      const before =
        name === "hono-workers"
          ? e.before.replace("export default app;", "export default withPagerless(app);")
          : e.before;
      expect(insertOnly(before, e.after), `${e.path}:\n${unifiedDiff(e.path, e.before, e.after)}`).toBe(true);
    }
  });

  it("is idempotent: a second run changes nothing", () => {
    const after = applied(repo, first.edits);
    const second = changes(after, detect(after, name), OPTS);
    expect(second.edits.map((e) => unifiedDiff(e.path, e.before, e.after))).toEqual([]);
  });

  it("shows the framework by name in the plan", () => {
    const plan = buildPlan(repo, d, { caps: null, projectName: name, hasVercel: false, install: false });
    const row = renderPlan(plan, style(false)).split("\n")[2] ?? "";
    expect(row).toContain(c.shown);
  });

  it("writes the expected code", () => {
    expect(code.map((e) => unifiedDiff(e.path, e.before, e.after)).join("")).toMatchSnapshot();
  });
});

describe("framework codemods: shapes beyond the fixtures", () => {
  it("restates parameters, or refuses when it can't", () => {
    expect(paramExpr("error: unknown")).toBe("error");
    expect(paramExpr("{ error, event, status }: Input")).toBe("{ error, event, status }");
    expect(paramExpr("ctx?: Context")).toBe("ctx");
    expect(paramExpr("{ request: req }")).toBeNull();
    expect(paramExpr("opts = {}")).toBeNull();
    expect(paramExpr("...args")).toBeNull();
  });

  it("hooks into arrows and functions with block bodies; not expression bodies", () => {
    const arrow =
      "export const handleError: HandleServerError = async ({ error, event, status, message }) => {\n  return { message };\n};\n";
    expect(svelteHooks(arrow)).toBe(
      'import { handleError as pagerlessHandleError } from "pagerless/sveltekit";\n\nexport const handleError: HandleServerError = async ({ error, event, status, message }) => {\n  pagerlessHandleError({ error, event, status, message });\n  return { message };\n};\n',
    );
    expect(svelteHooks("export const handleError = ({ error }) => ({ message: String(error) });\n")).toBeNull();
    expect(hookInto("export function f(a, b = 1) {\n}\n", "f", () => "x()")).toBeNull();
  });

  it("SvelteKit: a new hooks file is one line", () => {
    expect(svelteHooks(null)).toBe('export { handleError } from "pagerless/sveltekit";\n');
  });

  it("Next: a file connect wrote before (pagerless/auto) gets onRequestError only", () => {
    const old =
      'export async function register() {\n  if (process.env.NEXT_RUNTIME === "nodejs") await import("pagerless/auto");\n}\n';
    expect(nextInstrumentation(old, (t) => t.includes("pagerless/auto"))).toBe(
      `${old}\nexport { onRequestError } from "pagerless/next";\n`,
    );
    // An empty one-line register: no line to insert into, so a person does it.
    expect(nextInstrumentation("export const register = () => {};\n", () => false)).toBeNull();
    expect(nextInstrumentation("export const register = () => {\n  setup();\n};\n", () => false)).toBe(
      'import { register as registerPagerless } from "pagerless/next";\n\nexport const register = () => {\n  void registerPagerless();\n  setup();\n};\n\nexport { onRequestError } from "pagerless/next";\n',
    );
  });

  it("Remix: no handleError yet → ours is re-exported", () => {
    const t = 'import { RemixServer } from "@remix-run/react";\n\nexport default function handleRequest() {}\n';
    expect(remixEntry(t, "pagerless/remix")).toBe(`${t}\nexport { handleError } from "pagerless/remix";\n`);
  });

  it("Astro: first in an existing sequence(); a single middleware is left to a person", () => {
    const seq =
      'import { sequence } from "astro:middleware";\n\nexport const onRequest = sequence(\n  auth,\n  locale,\n);\n';
    expect(astroMiddleware(seq)).toBe(
      'import { sequence } from "astro:middleware";\nimport { onRequest as pagerlessOnRequest } from "pagerless/astro";\n\nexport const onRequest = sequence(\n  pagerlessOnRequest,\n  auth,\n  locale,\n);\n',
    );
    expect(astroMiddleware("export const onRequest = defineMiddleware(async (ctx, next) => next());\n")).toBeNull();
  });

  it("Nest: an app with its own global filters is left to a person", () => {
    const t = "const app = await NestFactory.create(AppModule);\napp.useGlobalFilters(new AllExceptionsFilter());\n";
    expect(nestMain(t)).toEqual({ text: t, manual: expect.stringContaining("PagerlessExceptionFilter") });
  });

  it("Express (CommonJS) without its own error handler: before listen(), with require", () => {
    const t =
      'const express = require("express");\nconst app = express();\napp.get("/", (req, res) => res.send("ok"));\napp.listen(3000);\n';
    expect(expressMain(t).text).toBe(
      'const express = require("express");\nconst { pagerlessErrorHandler } = require("pagerless/express");\nconst app = express();\napp.get("/", (req, res) => res.send("ok"));\napp.use(pagerlessErrorHandler());\napp.listen(3000);\n',
    );
  });

  it("a chained creation is not split", () => {
    expect(creation("const app = express()\n  .use(json());\n", "express")).toBeNull();
  });

  it("tRPC: an adapter with its own onError is left to a person", () => {
    const t = "createHTTPServer({\n  router,\n  onError: ({ error }) => log(error),\n}).listen(3000);\n";
    expect(trpcFile(t)).toEqual({ text: t, manual: expect.stringContaining("pagerlessTrpcOnError") });
  });

  it("Electron (ESM) without app imported: init() alone", () => {
    const t = 'import { BrowserWindow } from "electron";\n\nnew BrowserWindow();\n';
    expect(electronMain(t).text).toBe(
      'import { BrowserWindow } from "electron";\nimport { init as initPagerless } from "pagerless/electron";\n\ninitPagerless();\n\nnew BrowserWindow();\n',
    );
  });

  it("React Native: AppState already imported is reused, never imported twice", () => {
    const t =
      'import { AppRegistry, AppState } from "react-native";\n\nAppRegistry.registerComponent("x", () => App);\n';
    const out = reactNativeEntry(t, false).text;
    expect(out.match(/AppState/g)).toHaveLength(2);
    expect(out).toContain("initPagerless({ key: process.env.PAGERLESS_KEY, AppState });");
  });

  it("importLine follows the file's module system", () => {
    expect(importLine('const a = require("a");\n', "x as y", "m")).toBe('const { x: y } = require("m");\n');
    expect(importLine('import a from "a";\n', "x as y", "m")).toBe('import { x as y } from "m";\n');
  });

  it("Deno with a package.json imports pagerless/auto (and adds the dependency)", () => {
    const repo = memoryRepo({
      "deno.json": JSON.stringify({ tasks: { start: "deno run -A main.ts" } }),
      "package.json": JSON.stringify({ dependencies: { hono: "4" } }),
      "main.ts": 'import { Hono } from "hono";\nconst app = new Hono();\nDeno.serve(app.fetch);\n',
    });
    const d = detect(repo, "svc");
    expect(d.units.map((u) => [u.runtime, u.framework])).toEqual([["deno", "hono"]]);
    const c = changes(repo, d, OPTS);
    expect(c.edits.find((e) => e.path === "main.ts")?.after).toMatch(/^import "pagerless\/auto";\n/);
    expect(c.edits.map((e) => e.path)).toContain("package.json");
  });

  it("static Astro sites have no server to hook", () => {
    const repo = memoryRepo({
      "package.json": JSON.stringify({ dependencies: { astro: "5" }, scripts: { start: "astro preview" } }),
    });
    expect(detect(repo, "site").units).toEqual([]);
  });
});
