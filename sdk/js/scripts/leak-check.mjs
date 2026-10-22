#!/usr/bin/env node
// Leak check for the published `pagerless` package. Runs on the `npm pack` output before
// `npm publish` (make publish-sdk-js) and fails the publish on anything internal:
// source maps, internal names and notes, schema code beyond the CLI contract, foreign URLs.
//
//   node scripts/leak-check.mjs            packs sdk/js, extracts it, checks it
//   node scripts/leak-check.mjs <dir>      checks an already extracted package dir
import { execFileSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

/** Internal names and notes that must never ship. */
export const MARKERS = [
  /AccountDO/,
  /DirectoryDO/,
  /pl-prod/,
  /pl-staging/,
  /workers\.dev/,
  /\bFloor\b/,
  /PRESETS/,
  /policy engine/i,
  /system prompt/i,
  /walkthrough/i,
  /bug #\d/i,
  /\b[DP]-\d+\b/,
  /\bDecision \d+\b/,
  /proofsource/i,
  /kovoslabs/i,
  /mayasshop/i,
  /lokesh/i,
];

/** Hosts README.md and package.json may link to. */
const ALLOWED_HOST = /(^|\.)pagerless\.dev$|(^|\.)npmjs\.(com|org)$|^json-schema\.org$/;
/** The SDKs' own public repos (Swift packages and Go modules install from their git URL). */
const PUBLIC_SDK_REPO = /^github\.com\/lcbasu\/pagerless-(swift|go)(\.git)?\/?$/;

/**
 * Schema files the package may contain code from: the CLI's own contract, and the public alert
 * webhook contract (tool names, URL shape, payload templates; the same text the web page shows).
 */
const SCHEMA_ALLOWED = new Set(["cli.ts", "hooks.ts"]);

function walk(dir) {
  const out = [];
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) out.push(...walk(p));
    else out.push(p);
  }
  return out;
}

/**
 * Snake_case literals from the schema's internal modules ("payments_failing", "undo_update"): minifiers
 * rename identifiers but keep strings, so these show when schema code was bundled.
 */
export function schemaFingerprints(schemaSrc) {
  const own = new Set();
  const allowed = new Set();
  for (const f of readdirSync(schemaSrc)) {
    if (!f.endsWith(".ts") || f.endsWith(".test.ts")) continue;
    const text = readFileSync(join(schemaSrc, f), "utf8");
    const lits = [...text.matchAll(/"([a-z][a-z0-9]*(?:_[a-z0-9]+)+)"/g)].map((m) => m[1]);
    for (const l of lits) (SCHEMA_ALLOWED.has(f) ? allowed : own).add(l);
  }
  return [...own].filter((l) => !allowed.has(l) && l.length >= 8);
}

/** Every problem in an extracted package dir, as "file: what". Empty means clean. */
export function checkPackage(dir, opts = {}) {
  const findings = [];
  const fingerprints = opts.fingerprints ?? [];
  // The MIT copyright line names the owner, and must: it is the one allowed mention.
  const copyright = /^Copyright \(c\) \d{4} .+$/gm;
  for (const file of walk(dir)) {
    const rel = relative(dir, file).split("\\").join("/");
    if (rel.endsWith(".map")) {
      findings.push(`${rel}: source map in the package`);
      continue;
    }
    let text = readFileSync(file, "utf8");
    if (text.includes('"sourcesContent"')) findings.push(`${rel}: embeds source (sourcesContent)`);
    if (/(^|\/)LICENSE$/.test(rel)) text = text.replace(copyright, "");
    for (const re of MARKERS) {
      const m = re.exec(text);
      if (m) findings.push(`${rel}: internal marker "${m[0]}"`);
    }
    if (/\.(c|m)?js$/.test(rel)) {
      for (const f of fingerprints) {
        if (text.includes(`"${f}"`) || text.includes(`'${f}'`) || text.includes(`\`${f}\``)) {
          findings.push(`${rel}: schema code beyond the CLI contract ("${f}")`);
          break;
        }
      }
    }
    if (rel === "README.md" || rel === "package.json") {
      for (const m of text.matchAll(/https?:\/\/([^/\s)"'`>]+)([^\s)"'`>]*)/g)) {
        if (ALLOWED_HOST.test(m[1] ?? "") || PUBLIC_SDK_REPO.test(`${m[1]}${m[2]}`)) continue;
        findings.push(`${rel}: link to ${m[1]}`);
      }
    }
    if (rel === "package.json") {
      const pkg = JSON.parse(text);
      if (pkg.repository) findings.push("package.json: repository field (the repo is private)");
      if (pkg.bugs) findings.push("package.json: bugs field");
    }
  }
  return findings;
}

/** Packs sdk/js with npm and returns the extracted `package/` dir. */
export function packAndExtract(pkgDir) {
  const dest = mkdtempSync(join(tmpdir(), "pl-pack-"));
  const out = execFileSync("npm", ["pack", "--json", "--pack-destination", dest], { cwd: pkgDir }).toString();
  const [info] = JSON.parse(out);
  execFileSync("tar", ["xzf", join(dest, info.filename)], { cwd: dest });
  return { dir: join(dest, "package"), files: info.files.map((f) => f.path).sort() };
}

const isMain = process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1];
if (isMain) {
  const here = dirname(fileURLToPath(import.meta.url));
  const pkgDir = join(here, "..");
  const arg = process.argv[2];
  const { dir, files } = arg ? { dir: arg, files: null } : packAndExtract(pkgDir);
  if (files) console.log(`Packed ${files.length} files:\n  ${files.join("\n  ")}`);
  const findings = checkPackage(dir, { fingerprints: schemaFingerprints(join(pkgDir, "../../packages/schema/src")) });
  if (findings.length > 0) {
    console.error(`Leak check FAILED (${findings.length}):\n  ${findings.join("\n  ")}`);
    process.exit(1);
  }
  console.log("Leak check passed: no source maps, internal names, schema internals or foreign links.");
}
