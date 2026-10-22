import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { checkPackage, schemaFingerprints } from "./leak-check.mjs";

const SCHEMA = join(dirname(fileURLToPath(import.meta.url)), "../../../packages/schema/src");

/** A fake extracted tarball: package.json, README, LICENSE, dist. */
function pkg(files = {}) {
  const dir = mkdtempSync(join(tmpdir(), "pl-leak-"));
  const all = {
    "package.json": JSON.stringify({ name: "pagerless", homepage: "https://pagerless.dev", license: "MIT" }),
    "README.md": "# pagerless\nDocs: https://pagerless.dev and https://www.npmjs.com/package/pagerless\n",
    LICENSE: "MIT License\n\nCopyright (c) 2026 Lokesh Basu\n\nPermission is hereby granted…\n",
    "dist/index.js": 'export function init(){return"ok"}',
    ...files,
  };
  for (const [p, t] of Object.entries(all)) {
    mkdirSync(dirname(join(dir, p)), { recursive: true });
    writeFileSync(join(dir, p), t);
  }
  return dir;
}

describe("leak check", () => {
  it("passes a clean package (the MIT copyright line may name the owner)", () => {
    expect(checkPackage(pkg(), { fingerprints: schemaFingerprints(SCHEMA) })).toEqual([]);
  });

  it("fails on source maps and embedded source", () => {
    expect(checkPackage(pkg({ "dist/index.js.map": "{}", "dist/x.js": '//# x\n{"sourcesContent":["a"]}' }))).toEqual([
      "dist/index.js.map: source map in the package",
      "dist/x.js: embeds source (sourcesContent)",
    ]);
  });

  it("fails on internal names and notes, wherever they are", () => {
    const f = checkPackage(
      pkg({
        "dist/a.js": "const u='https://pl-prod-web.lokesh-4ec.workers.dev'",
        "dist/b.d.ts": "/** Regression (walkthrough, bug #18): see D-12 and Decision 10. */ export declare const x: 1;",
        "README.md": "Built for proofsource.",
      }),
    );
    expect(f).toEqual(
      expect.arrayContaining([
        'dist/a.js: internal marker "pl-prod"',
        'dist/a.js: internal marker "workers.dev"',
        'dist/a.js: internal marker "lokesh"',
        'dist/b.d.ts: internal marker "walkthrough"',
        'dist/b.d.ts: internal marker "bug #1"',
        'dist/b.d.ts: internal marker "D-12"',
        'dist/b.d.ts: internal marker "Decision 10"',
        'README.md: internal marker "proofsource"',
      ]),
    );
  });

  it("fails on schema code beyond the CLI contract", () => {
    const fingerprints = schemaFingerprints(SCHEMA);
    expect(fingerprints).toContain("payments_failing");
    expect(fingerprints).not.toContain("pagerless-cli");
    const f = checkPackage(pkg({ "dist/cli.mjs": 'const k=["app_silent","payments_failing"]' }), { fingerprints });
    expect(f).toEqual(['dist/cli.mjs: schema code beyond the CLI contract ("app_silent")']);
  });

  it("fails on links to anything but pagerless.dev, npm and json-schema, and on repository/bugs", () => {
    const f = checkPackage(
      pkg({
        "package.json": JSON.stringify({
          name: "pagerless",
          repository: { url: "git+https://github.com/x/pagerless.git" },
          bugs: "https://github.com/x/pagerless/issues",
        }),
      }),
    );
    expect(f).toEqual([
      "package.json: link to github.com",
      "package.json: link to github.com",
      "package.json: repository field (the repo is private)",
      "package.json: bugs field",
    ]);
  });

  it("allows the SDKs' own public repo URLs, and only those", () => {
    const f = checkPackage(
      pkg({
        "README.md":
          'Add https://github.com/lcbasu/pagerless-swift or .package(url: "https://github.com/lcbasu/pagerless-swift.git").\nNot https://github.com/lcbasu/private-thing',
      }),
    );
    expect(f).toEqual(["README.md: link to github.com"]);
  });
});
