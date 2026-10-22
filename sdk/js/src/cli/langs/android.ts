import type { Unit } from "../detect.js";
import { baseName, dirOf, filesUnder, joinPath, type Repo } from "../repo.js";
import { firstMatch, indentOf, insertAfter, insideCrossPlatformApp, lastMatch } from "./text.js";
import { CLIENT_KEY_SLOT, type Lang, type LangChange } from "./types.js";

/** Android apps: a Gradle module with the application plugin, started from its Application or launcher Activity. */

export const ANDROID_ARTIFACT = "dev.pagerless:pagerless-android";
export const ANDROID_VERSION = "0.1.0";

const APP_PLUGIN = /com\.android\.application|alias\(libs\.plugins\.android\.application\)/;

function buildFile(repo: Repo, dir: string): string | null {
  for (const f of ["build.gradle.kts", "build.gradle"]) {
    const p = joinPath(dir, f);
    if (repo.read(p) !== null) return p;
  }
  return null;
}

/** The class the app starts in: its Application subclass, else the launcher Activity. */
export function androidEntry(repo: Repo, dir: string): { path: string; kind: "application" | "activity" } | null {
  const sources = filesUnder(repo, joinPath(dir, "src/main")).filter((f) => /\.(kt|java)$/.test(f));
  for (const f of sources) {
    const t = repo.read(f) ?? "";
    if (
      /class\s+\w+[^{]*:\s*(?:android\.app\.)?Application\(\)/.test(t) ||
      /class\s+\w+\s+extends\s+(?:android\.app\.)?Application\b/.test(t)
    )
      return { path: f, kind: "application" };
  }
  const manifest = repo.read(joinPath(dir, "src/main/AndroidManifest.xml")) ?? "";
  for (const m of manifest.matchAll(/<activity\b[^>]*?(?:\/>|>[\s\S]*?<\/activity>)/g)) {
    const block = m[0];
    if (!/android\.intent\.category\.LAUNCHER/.test(block)) continue;
    const name = /android:name\s*=\s*"([^"]+)"/.exec(block)?.[1];
    if (!name) continue;
    const cls = name.split(".").at(-1) ?? name;
    const file = sources.find((f) => baseName(f) === `${cls}.kt` || baseName(f) === `${cls}.java`);
    if (file) return { path: file, kind: "activity" };
  }
  return null;
}

function detect(repo: Repo): Unit[] {
  const units: Unit[] = [];
  for (const f of repo.files) {
    if (!/(^|\/)build\.gradle(\.kts)?$/.test(f)) continue;
    const dir = dirOf(f);
    if (units.some((u) => u.dir === dir)) continue;
    // The root build file lists the plugin with `apply false`; the app module applies it.
    if (!(repo.read(f) ?? "").split("\n").some((l) => APP_PLUGIN.test(l) && !/apply\s*\(?\s*false/.test(l))) continue;
    if (insideCrossPlatformApp(repo, dir)) continue;
    const entry = androidEntry(repo, dir);
    const compose = /compose\s*=\s*true|compose\s+true|androidx\.compose/.test(repo.read(f) ?? "");
    units.push({
      name: dir === "." ? "android" : baseName(dir),
      dir,
      runtime: "android",
      framework: compose ? "compose" : "views",
      entry: entry?.path ?? null,
      deploy: { kind: "local" },
    });
  }
  return units;
}

/** `implementation("dev.pagerless:pagerless-android:…")` as the first line of the top-level dependencies block. */
export function addGradleDependency(text: string, kts: boolean): string | null {
  if (text.includes(ANDROID_ARTIFACT)) return text;
  const at = firstMatch(text, /^dependencies\s*\{\s*$/);
  if (at < 0) return null;
  const dep = `${ANDROID_ARTIFACT}:${ANDROID_VERSION}`;
  return insertAfter(text, at, [kts ? `    implementation("${dep}")` : `    implementation '${dep}'`]);
}

/** Imports Pagerless and starts it right after super.onCreate. Null when there is no such line. */
export function androidStart(text: string, java: boolean): string | null {
  if (/\bPagerless\.start\(/.test(text)) return text;
  const sup = firstMatch(text, /^\s*super\.onCreate\([^)]*\)\s*;?\s*$/);
  if (sup < 0) return null;
  const end = java ? ";" : "";
  let out = insertAfter(text, sup, [
    `${indentOf(text.split("\n")[sup])}Pagerless.start(this, "${CLIENT_KEY_SLOT}")${end}`,
  ]);
  if (!/^import\s+dev\.pagerless\.android\.Pagerless\b/m.test(out)) {
    const imp = lastMatch(
      out,
      /^import\s+[\w.*]+/,
      /^\s*(?:@|public\s+|internal\s+|open\s+|abstract\s+|final\s+)*class\b/,
    );
    const pkg = firstMatch(out, /^package\s+/);
    const line = `import dev.pagerless.android.Pagerless${end}`;
    out = imp >= 0 ? insertAfter(out, imp, [line]) : insertAfter(out, pkg, pkg >= 0 ? ["", line] : [line, ""]);
  }
  return out;
}

function change(repo: Repo, u: Unit): LangChange {
  const out: LangChange = { edits: [], manual: [] };
  const gradle = buildFile(repo, u.dir);
  if (gradle) {
    const before = repo.read(gradle) ?? "";
    const after = addGradleDependency(before, gradle.endsWith(".kts"));
    if (after === null)
      out.manual.push(`add implementation("${ANDROID_ARTIFACT}:${ANDROID_VERSION}") to ${gradle}'s dependencies`);
    else if (after !== before) out.edits.push({ path: gradle, before, after, why: "add the Pagerless library" });
  }
  if (!u.entry) {
    out.manual.push(`call Pagerless.start(this, key) in your Application's onCreate (${u.dir})`);
    return out;
  }
  const before = repo.read(u.entry);
  if (before === null) return out;
  const after = androidStart(before, u.entry.endsWith(".java"));
  if (after === null) out.manual.push(`call Pagerless.start(this, key) right after super.onCreate in ${u.entry}`);
  else if (after !== before)
    out.edits.push({ path: u.entry, before, after, why: "start Pagerless when the app starts" });
  return out;
}

export const android: Lang = { runtime: "android", available: false, label: "Android", detect, change };
