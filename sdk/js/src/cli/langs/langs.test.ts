import { describe, expect, it } from "vitest";
import { changes } from "../codemod.js";
import { type ConnectArgs, connect } from "../connect.js";
import { detect } from "../detect.js";
import type { Files, Runner, Term } from "../io.js";
import { buildPlan, renderPlan, style } from "../plan.js";
import { diskRepo, memoryRepo, type Repo } from "../repo.js";
import { DEVICES } from "../testing.js";
import { addGradleDependency, androidStart } from "./android.js";
import { extensionBackground } from "./extension.js";
import { addPubDependency, flutterMain } from "./flutter.js";
import { CLIENT_KEY_SLOT } from "./index.js";
import { addSwiftImport, swiftEntryKind, swiftStart } from "./swift.js";

const OPTS = { projectSlug: "shop" };

// These tests drive every language's codemod, including SDKs that aren't published yet. Set at load:
// some suites compute their plan while being collected.
process.env.PAGERLESS_PREVIEW_SDKS = "1";

describe("SDKs that aren't published", () => {
  it("are listed but never edited: a dependency that doesn't resolve breaks the build (proofsource Android, 0.2.1)", () => {
    delete process.env.PAGERLESS_PREVIEW_SDKS;
    try {
      const repo = diskRepo(`${DEVICES}/android`);
      const d = detect(repo, "shop");
      expect(d.units.some((u) => u.runtime === "android")).toBe(true);
      expect(changes(repo, d, OPTS).edits).toEqual([]);
      const plan = buildPlan(repo, d, { caps: null, projectName: "shop", hasVercel: false, install: true });
      expect(plan.keys.map((k) => k.target)).toEqual([{ kind: "none", why: "SDK not out yet" }]);
    } finally {
      process.env.PAGERLESS_PREVIEW_SDKS = "1";
    }
  });
});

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
  units: Array<{ runtime: string; framework: string | null; entry: string | null }>;
  edits: string[];
  /** Lines the entry gains (trimmed). */
  adds: string[];
  manual?: RegExp;
  shown: string;
};

const CASES: Record<string, Case> = {
  swiftui: {
    units: [{ runtime: "swift", framework: "swiftui", entry: "Shop/ShopApp.swift" }],
    edits: ["Shop/ShopApp.swift"],
    adds: ["import Pagerless", "init() {", `Pagerless.start(key: "${CLIENT_KEY_SLOT}")`, "}"],
    manual: /github\.com\/lcbasu\/pagerless-swift/,
    shown: "Swift · swiftui",
  },
  uikit: {
    units: [{ runtime: "swift", framework: "uikit", entry: "Notes/AppDelegate.swift" }],
    edits: ["Notes/AppDelegate.swift"],
    adds: ["import Pagerless", `Pagerless.start(key: "${CLIENT_KEY_SLOT}")`],
    manual: /Add Package Dependencies/,
    shown: "Swift · uikit",
  },
  android: {
    units: [{ runtime: "android", framework: "compose", entry: "app/src/main/java/com/example/shop/MainActivity.kt" }],
    edits: ["app/build.gradle.kts", "app/src/main/java/com/example/shop/MainActivity.kt"],
    adds: ["import dev.pagerless.android.Pagerless", `Pagerless.start(this, "${CLIENT_KEY_SLOT}")`],
    shown: "Android · compose",
  },
  "android-java": {
    units: [{ runtime: "android", framework: "views", entry: "app/src/main/java/com/example/notes/NotesApp.java" }],
    edits: ["app/build.gradle", "app/src/main/java/com/example/notes/NotesApp.java"],
    adds: ["import dev.pagerless.android.Pagerless;", `Pagerless.start(this, "${CLIENT_KEY_SLOT}");`],
    shown: "Android · views",
  },
  flutter: {
    // Flutter's own ios/ and android/ shells are not separate apps.
    units: [{ runtime: "flutter", framework: "flutter", entry: "lib/main.dart" }],
    edits: ["lib/main.dart", "pubspec.yaml"],
    adds: ["import 'package:pagerless/flutter.dart';", `PagerlessFlutter.init(key: '${CLIENT_KEY_SLOT}');`],
    shown: "Flutter",
  },
  extension: {
    // Its package.json is the bundler's, not a Node service.
    units: [{ runtime: "extension", framework: "mv3", entry: "src/background.ts" }],
    edits: ["package.json", "src/background.ts"],
    adds: ['import { init } from "pagerless/extension";', `init({ key: "${CLIENT_KEY_SLOT}" });`],
    shown: "Browser extension · mv3",
  },
  "extension-wxt": {
    units: [{ runtime: "extension", framework: "wxt", entry: "entrypoints/background.ts" }],
    edits: ["entrypoints/background.ts", "package.json"],
    adds: ['import { init } from "pagerless/extension";', `init({ key: "${CLIENT_KEY_SLOT}" });`],
    shown: "Browser extension · wxt",
  },
};

describe.each(Object.entries(CASES))("connect on a %s app", (name, c) => {
  const repo = diskRepo(`${DEVICES}/${name}`);
  const d = detect(repo, name);
  const ch = changes(repo, d, OPTS);

  it("finds the app and its entry", () => {
    expect(d.units.map((u) => ({ runtime: u.runtime, framework: u.framework, entry: u.entry }))).toEqual(c.units);
  });

  it("only inserts lines, in the expected files", () => {
    expect(ch.edits.map((e) => e.path).sort()).toEqual([...c.edits].sort());
    // package.json is edited as JSON (an inline "dependencies": {} gains its entry on the same line).
    for (const e of ch.edits)
      if (!e.path.endsWith("package.json")) expect(insertOnly(e.before ?? "", e.after), e.path).toBe(true);
    const entry = ch.edits.find((e) => e.path === c.units[0]?.entry);
    const added = (entry?.after ?? "").split("\n").map((l) => l.trim());
    for (const line of c.adds) expect(added).toContain(line);
  });

  it("says what is left by hand, and nothing else", () => {
    if (c.manual) expect(ch.manual.map((m) => m.what).join("\n")).toMatch(c.manual);
    else expect(ch.manual).toEqual([]);
  });

  it("changes nothing the second time", () => {
    const again = changes(applied(repo, ch.edits), detect(applied(repo, ch.edits), name), OPTS);
    expect(again.edits).toEqual([]);
  });

  it("puts a client key in the app's code, never a server key file", () => {
    const plan = buildPlan(repo, d, { caps: null, projectName: "Shop", hasVercel: false, install: true });
    expect(plan.keys.map((k) => k.target)).toEqual([{ kind: "in-code", path: c.units[0]?.entry }]);
    expect(renderPlan(plan, style(false))).toContain(c.shown);
    expect(plan.change.edits.some((e) => e.path.endsWith(".env.local") || e.path.endsWith(".gitignore"))).toBe(false);
  });
});

describe("Swift edits", () => {
  it("knows SwiftUI, UIKit and AppKit entries, and ignores files without @main", () => {
    expect(swiftEntryKind("@main\nstruct A: App {")).toBe("swiftui");
    expect(swiftEntryKind("@main\nclass D: UIResponder, UIApplicationDelegate {\n didFinishLaunchingWithOptions")).toBe(
      "uikit",
    );
    expect(
      swiftEntryKind("@main\nclass D: NSObject, NSApplicationDelegate {\n func applicationDidFinishLaunching("),
    ).toBe("appkit");
    expect(swiftEntryKind("struct A: App {")).toBeNull();
  });

  it("starts first in an existing init()", () => {
    const text = "import SwiftUI\n\n@main\nstruct A: App {\n    init() {\n        setUp()\n    }\n}\n";
    expect(swiftStart(text, "swiftui")).toBe(
      `import SwiftUI\n\n@main\nstruct A: App {\n    init() {\n        Pagerless.start(key: "${CLIENT_KEY_SLOT}")\n        setUp()\n    }\n}\n`,
    );
  });

  it("adds the import once, after the last import", () => {
    const t = addSwiftImport("import SwiftUI\nimport Combine\n\n@main\nstruct A: App {}\n");
    expect(t).toBe("import SwiftUI\nimport Combine\nimport Pagerless\n\n@main\nstruct A: App {}\n");
    expect(addSwiftImport(t)).toBe(t);
  });

  it("gives up (by hand) when it can't find the launch point", () => {
    expect(swiftStart("@main\nclass D: UIApplicationDelegate {}", "uikit")).toBeNull();
  });
});

describe("Android edits", () => {
  it("adds the dependency in Kotlin and Groovy DSL, once", () => {
    const kts = 'dependencies {\n    implementation("a:b:1")\n}\n';
    const out = addGradleDependency(kts, true);
    expect(out).toContain('    implementation("dev.pagerless:pagerless-android:0.1.0")');
    expect(addGradleDependency(out ?? "", true)).toBe(out);
    expect(addGradleDependency("dependencies {\n}\n", false)).toContain(
      "implementation 'dev.pagerless:pagerless-android:0.1.0'",
    );
    expect(addGradleDependency("android {}\n", true)).toBeNull();
  });

  it("needs a super.onCreate to start after", () => {
    expect(androidStart("package a\n\nclass A : Activity()\n", false)).toBeNull();
  });
});

describe("Flutter edits", () => {
  it("adds the package under dependencies with the file's indent", () => {
    expect(addPubDependency("name: a\ndependencies:\n    flutter:\n      sdk: flutter\n")).toBe(
      "name: a\ndependencies:\n    pagerless: ^0.1.0\n    flutter:\n      sdk: flutter\n",
    );
  });

  it("handles async main and leaves arrow main to a person", () => {
    expect(flutterMain("Future<void> main() async {\n  await x();\n}\n")).toContain(
      `  PagerlessFlutter.init(key: '${CLIENT_KEY_SLOT}');\n  await x();`,
    );
    expect(flutterMain("void main() => runApp(const A());\n")).toBeNull();
  });
});

describe("extension edits", () => {
  it("starts at the top of a plain service worker", () => {
    expect(extensionBackground("chrome.runtime.onInstalled.addListener(() => {});\n", false)).toBe(
      `import { init } from "pagerless/extension";\ninit({ key: "${CLIENT_KEY_SLOT}" });\n\nchrome.runtime.onInstalled.addListener(() => {});\n`,
    );
  });

  it("starts inside WXT's defineBackground, not at import time", () => {
    const out = extensionBackground("export default defineBackground(() => {\n  go();\n});\n", true) ?? "";
    expect(out.split("\n")).toEqual([
      'import { init } from "pagerless/extension";',
      "",
      "export default defineBackground(() => {",
      `  init({ key: "${CLIENT_KEY_SLOT}" });`,
      "  go();",
      "});",
      "",
    ]);
  });

  it("asks for a bundler when there's no package.json", () => {
    const repo = memoryRepo({
      "manifest.json": JSON.stringify({ manifest_version: 3, name: "X", background: { service_worker: "bg.js" } }),
      "bg.js": "self.addEventListener('install', () => {});\n",
    });
    const ch = changes(repo, detect(repo, "x"), OPTS);
    expect(ch.edits).toEqual([]);
    expect(ch.manual[0]?.what).toMatch(/no bundler/);
  });

  it("skips MV2 manifests", () => {
    const repo = memoryRepo({ "manifest.json": JSON.stringify({ manifest_version: 2, name: "Old" }) });
    expect(detect(repo, "x").units).toEqual([]);
  });
});

// ------------------------------------------------------------------ end to end: the client key lands in code

const CLIENT = "pl_pub_0123456789abcdef0123456789abcdef";
const SERVER = "pl_live_0123456789abcdef0123456789abcdef";
const TOKEN = "plc_fake-cli-token-abcdefghijklmnop";

function fakeServer() {
  const minted: unknown[] = [];
  const reports: unknown[] = [];
  const json = (data: unknown, status = 200) =>
    new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json" } });
  const fetch: typeof globalThis.fetch = async (input, init) => {
    const url = new URL(String(input));
    const method = init?.method ?? "GET";
    const body = init?.body ? JSON.parse(String(init.body)) : null;
    switch (`${method} ${url.pathname}`) {
      case "POST /v1/cli/authorize":
        return json(
          {
            userCode: "BCDF-GHJK",
            verifyUrl: "https://app.pagerless.dev/connect",
            pollToken: "plp_x",
            interval: 1,
            expiresIn: 600,
          },
          201,
        );
      case "POST /v1/cli/token":
        return json({ status: "approved", token: TOKEN, expiresAt: 9, account: { id: "acc_1", name: "Shop" } });
      case "GET /v1/projects":
        return json({ projects: [{ id: "prj_1", name: "Shop" }] });
      case "GET /v1/cli/capabilities":
        return json({ eventsUrl: null, snsEndpoint: "https://events.pagerless.dev/v1/aws/sns", awsRole: null });
      case "POST /v1/cli/report":
        reports.push(body);
        return json({ ok: true }, 201);
      case "POST /v1/projects/prj_1/keys": {
        minted.push(body);
        const key = body?.kind === "client" ? CLIENT : SERVER;
        return json({ key, id: "key_1", projectId: "prj_1", last4: key.slice(-4), createdAt: 1 }, 201);
      }
    }
    return json({ error: { code: "not_found", message: "no" } }, 404);
  };
  return { fetch, minted, reports };
}

function term() {
  const out: string[] = [];
  const t: Term = {
    interactive: false,
    color: false,
    out: (s) => out.push(s),
    err: (s) => out.push(s),
    confirm: async () => true,
    secret: async () => "",
    open: async () => true,
  };
  return { t, text: () => out.join("") };
}

const ARGS: ConnectArgs = {
  dryRun: false,
  yes: true,
  api: "https://app.pagerless.dev",
  project: "Shop",
  awsProfile: null,
  install: true,
  open: false,
  pr: true,
};

describe("npx pagerless connect --yes on a Flutter app", () => {
  it("mints one client key, writes it into main.dart, never prints it, and a rerun changes nothing", async () => {
    const base = diskRepo(`${DEVICES}/flutter`);
    const files: Record<string, string> = {};
    for (const f of base.files) files[f] = base.read(f) ?? "";
    const fs: Files = {
      write: (p, text) => {
        files[p] = text;
      },
      read: (p) => files[p] ?? null,
    };
    const calls: string[] = [];
    const run: Runner = {
      run: async (cmd, args) => {
        calls.push([cmd, ...args].join(" "));
        return { code: 0, stdout: "", stderr: "" };
      },
      has: async () => false,
    };
    const srv = fakeServer();
    const tm = term();
    const go = () =>
      connect(ARGS, {
        root: "/repo",
        repoName: "shop_app",
        hostname: "laptop",
        sleep: async () => {},
        repo: memoryRepo(files),
        files: fs,
        term: tm.t,
        run,
        fetch: srv.fetch,
      });

    expect(await go()).toBe(0);
    expect(srv.minted).toEqual([{ kind: "client" }]);
    expect(files["lib/main.dart"]).toContain(`PagerlessFlutter.init(key: '${CLIENT}');`);
    expect(files["lib/main.dart"]).not.toContain(CLIENT_KEY_SLOT);
    expect(files["pubspec.yaml"]).toContain("  pagerless: ^0.1.0");
    expect(calls).toContain("flutter pub get");
    expect(tm.text()).not.toContain(CLIENT);
    expect(srv.reports[0]).toMatchObject({
      units: [{ name: "shop_app", runtime: "node", framework: "flutter (flutter)" }],
    });

    expect(await go()).toBe(0);
    expect(srv.minted).toHaveLength(1);
    expect(tm.text()).toContain("Already connected");
  });
});

describe("an extension bundled from the repo root, with only a popup (proofsource apps/extension)", () => {
  const repo = memoryRepo({
    "package.json": JSON.stringify({ name: "proofsource", workspaces: ["apps/dashboard"], dependencies: {} }, null, 2),
    "apps/extension/manifest.json": JSON.stringify({
      manifest_version: 3,
      name: "Proofsource: AI visibility",
      action: { default_popup: "popup.html" },
    }),
    "apps/extension/popup.html": '<script src="popup.js"></script>',
    "apps/extension/build.mjs": 'import { build } from "esbuild";\n',
    "apps/extension/src/popup.ts": 'import { render } from "./view";\n\nrender();\n',
  });
  const d = detect(repo, "proofsource");
  const ch = changes(repo, d, OPTS);

  it("starts Pagerless in the popup script (no background worker to start it in)", () => {
    const popup = ch.edits.find((e) => e.path === "apps/extension/src/popup.ts")?.after ?? "";
    expect(popup).toContain('import { init } from "pagerless/extension";');
    expect(popup).toContain(`init({ key: "${CLIENT_KEY_SLOT}" });`);
    expect(ch.manual).toEqual([]);
  });

  it("adds the dependency where esbuild resolves it: the root package.json", () => {
    const root = ch.edits.find((e) => e.path === "package.json")?.after ?? "";
    expect(JSON.parse(root).dependencies.pagerless).toMatch(/^\^\d+\.\d+\.\d+$/);
  });

  it("gets a client key in that script", () => {
    const plan = buildPlan(repo, d, { caps: null, projectName: "proofsource", hasVercel: false, install: true });
    const ext = plan.keys.find((k) => k.unit.runtime === "extension");
    expect(ext?.target).toEqual({ kind: "in-code", path: "apps/extension/src/popup.ts" });
  });

  it("stays a by-hand step when nothing bundles the folder (an import couldn't resolve)", () => {
    const plain = memoryRepo({
      "package.json": "{}",
      "ext/manifest.json": JSON.stringify({ manifest_version: 3, action: { default_popup: "popup.html" } }),
      "ext/popup.js": "console.log(1);\n",
    });
    const c = changes(plain, detect(plain, "x"), OPTS);
    expect(c.edits).toEqual([]);
    expect(c.manual.length).toBe(1);
  });
});
