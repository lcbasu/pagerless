import { SDK_VERSION } from "../../version.js";
import { addDependency } from "../codemod.js";
import type { Unit } from "../detect.js";
import { baseName, dirOf, joinPath, type Repo } from "../repo.js";
import { firstMatch, innerIndent, insertAfter, lastMatch } from "./text.js";
import { CLIENT_KEY_SLOT, type Lang, type LangChange } from "./types.js";

/**
 * Browser extensions (Chrome, Edge, Firefox; Manifest V3): a manifest.json with a background service
 * worker, or a WXT project's entrypoints/background.ts. The background owns sending; content scripts
 * and pages relay their errors to it.
 */

const INIT = `init({ key: "${CLIENT_KEY_SLOT}" });`;
const IMPORT = `import { init } from "pagerless/extension";`;

type Manifest = {
  manifest_version?: number;
  name?: string;
  background?: { service_worker?: string; scripts?: string[] };
  action?: { default_popup?: string };
  options_page?: string;
  options_ui?: { page?: string };
  side_panel?: { default_path?: string };
  content_scripts?: Array<{ js?: string[] }>;
};

function readManifest(repo: Repo, path: string): Manifest | null {
  try {
    const m = JSON.parse(repo.read(path) ?? "") as Manifest;
    return m && typeof m === "object" && m.manifest_version === 3 ? m : null;
  } catch {
    return null;
  }
}

/** A bundler builds this folder: its own script or config (esbuild's build.mjs, Vite, webpack, Rollup). */
const BUNDLER = /^(build|bundle)\.[cm]?[jt]s$|^(vite|webpack|rollup|esbuild)\.config\.[cm]?[jt]s$/;

/** The folder with the package.json a bundler builds the extension from: the manifest's own, or its parent's (public/). */
function packageDir(repo: Repo, dir: string): string | null {
  const parent = dir === "." ? null : dir.includes("/") ? dir.slice(0, dir.lastIndexOf("/")) : ".";
  for (const d of parent === null ? [dir] : [dir, parent])
    if (repo.read(joinPath(d, "package.json")) !== null) return d;
  return null;
}

/**
 * A bundled extension with no package.json of its own resolves imports from an ancestor's node_modules
 * (proofsource's apps/extension: esbuild from the repo root), so that package.json takes the dependency.
 * Null when nothing bundles the folder: then an import couldn't resolve.
 */
/** Something bundles this folder: a bundler script/config in it, or a bundler in its package.json. */
function bundles(repo: Repo, dir: string): boolean {
  const prefix = dir === "." ? "" : `${dir}/`;
  if (
    repo.files.some((f) => f.startsWith(prefix) && !f.slice(prefix.length).includes("/") && BUNDLER.test(baseName(f)))
  )
    return true;
  const pkg = repo.read(joinPath(dir, "package.json"));
  return pkg !== null && /"(vite|webpack|esbuild|rollup|parcel|@crxjs\/vite-plugin|plasmo|wxt)"\s*:/.test(pkg);
}

export function ancestorPackage(repo: Repo, dir: string): string | null {
  if (!bundles(repo, dir) || dir === ".") return null;
  for (let d = dirOf(dir); ; d = dirOf(d)) {
    if (repo.read(joinPath(d, "package.json")) !== null) return d;
    if (d === ".") return null;
  }
}

/** The page script to start in when there is no background worker: popup, options or side panel. */
function pageSource(repo: Repo, dir: string, m: Manifest): string | null {
  const page = m.action?.default_popup ?? m.options_ui?.page ?? m.options_page ?? m.side_panel?.default_path;
  if (!page) return null;
  const stem = baseName(page).replace(/\.html?$/, "");
  const candidates = ["src/", ""].flatMap((sub) =>
    ["ts", "tsx", "js", "jsx"].map((ext) => joinPath(dir, `${sub}${stem}.${ext}`)),
  );
  return candidates.find((p) => repo.read(p) !== null) ?? null;
}

function detect(repo: Repo): Unit[] {
  const units: Unit[] = [];
  for (const f of repo.files) {
    if (baseName(f) !== "manifest.json") continue;
    const m = readManifest(repo, f);
    if (!m) continue;
    const dir = dirOf(f);
    const worker = m.background?.service_worker ?? m.background?.scripts?.[0] ?? null;
    const pkg = packageDir(repo, dir);
    // The manifest names the built file; bundlers (Vite, CRXJS) resolve it from the project folder, and
    // the source may be TypeScript.
    const rel = worker?.replace(/^\.?\//, "") ?? null;
    const src = rel
      ? [dir, ...(pkg && pkg !== dir ? [pkg] : [])]
          .flatMap((d) => [joinPath(d, rel), joinPath(d, rel.replace(/\.js$/, ".ts"))])
          .find((p) => repo.read(p) !== null)
      : undefined;
    units.push({
      name:
        (m.name && !m.name.startsWith("__MSG_") ? m.name : baseName(dir === "." ? "extension" : dir))
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, "-")
          .replace(/^-|-$/g, "")
          .slice(0, 40) || "extension",
      dir: pkg ?? dir,
      runtime: "extension",
      framework: "mv3",
      // No background: start in the popup/options page, but only when it's bundled (an import must resolve).
      entry:
        src ??
        (worker || !(bundles(repo, dir) || (pkg !== null && bundles(repo, pkg))) ? null : pageSource(repo, dir, m)),
      deploy: { kind: "local" },
    });
  }
  // WXT generates its manifest; the background is entrypoints/background.ts.
  for (const f of repo.files) {
    if (!/(^|\/)wxt\.config\.[cm]?[jt]s$/.test(f)) continue;
    const dir = dirOf(f);
    if (units.some((u) => u.dir === dir)) continue;
    const entry = ["entrypoints/background.ts", "src/entrypoints/background.ts", "entrypoints/background/index.ts"]
      .map((p) => joinPath(dir, p))
      .find((p) => repo.read(p) !== null);
    units.push({
      name: dir === "." ? "extension" : baseName(dir),
      dir,
      runtime: "extension",
      framework: "wxt",
      entry: entry ?? null,
      deploy: { kind: "local" },
    });
  }
  return units;
}

/** Imports pagerless/extension and starts it at the top of the background service worker. */
export function extensionBackground(text: string, wxt: boolean): string | null {
  if (/["']pagerless\/extension["']/.test(text)) return text;
  const imp = lastMatch(text, /^import\s.+["'];?\s*$/);
  if (wxt) {
    const at = firstMatch(text, /defineBackground\(\s*(?:\(\s*\)\s*=>|function\s*\(\s*\))\s*\{\s*$/);
    if (at < 0) return null;
    const started = insertAfter(text, at, [`${innerIndent(text, at)}${INIT}`]);
    return insertAfter(started, imp, imp < 0 ? [IMPORT, ""] : [IMPORT]);
  }
  return insertAfter(text, imp, imp < 0 ? [IMPORT, INIT, ""] : [IMPORT, INIT]);
}

function change(repo: Repo, u: Unit): LangChange {
  const out: LangChange = { edits: [], manual: [] };
  const own = joinPath(u.dir, "package.json");
  const up = repo.read(own) === null ? ancestorPackage(repo, u.dir) : null;
  const pkg = up === null ? own : joinPath(up, "package.json");
  const pBefore = repo.read(pkg);
  if (pBefore === null) {
    out.manual.push(
      `this extension has no bundler (no package.json): bundle pagerless/extension into ${u.entry ?? "the service worker"} and call init({ key }) there`,
    );
    return out;
  }
  // Nowhere to start it: no dependency either (an unused package is noise in the PR).
  if (!u.entry) {
    out.manual.push(
      `import { init } from "pagerless/extension" and call init({ key }) in your background service worker`,
    );
    return out;
  }
  const pAfter = addDependency(pBefore, "pagerless", `^${SDK_VERSION}`);
  if (pAfter === null) out.manual.push(`add "pagerless" to ${pkg}'s dependencies`);
  else if (pAfter !== pBefore)
    out.edits.push({ path: pkg, before: pBefore, after: pAfter, why: "add the pagerless package" });
  const before = repo.read(u.entry);
  if (before === null) return out;
  const after = extensionBackground(before, u.framework === "wxt");
  if (after === null) out.manual.push(`call init({ key }) from "pagerless/extension" at the start of ${u.entry}`);
  else if (after !== before)
    out.edits.push({ path: u.entry, before, after, why: "report the extension's errors (content scripts relay here)" });
  return out;
}

export const extension: Lang = { runtime: "extension", available: true, label: "Browser extension", detect, change };
