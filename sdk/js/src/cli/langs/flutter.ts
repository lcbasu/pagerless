import type { Unit } from "../detect.js";
import { baseName, dirOf, joinPath, type Repo } from "../repo.js";
import { firstMatch, innerIndent, insertAfter, lastMatch } from "./text.js";
import { CLIENT_KEY_SLOT, type Lang, type LangChange } from "./types.js";

/** Flutter apps: pubspec.yaml on the Flutter SDK with a lib/main.dart. */

export const DART_VERSION = "^0.1.0";

function detect(repo: Repo): Unit[] {
  const units: Unit[] = [];
  for (const f of repo.files) {
    if (baseName(f) !== "pubspec.yaml") continue;
    const text = repo.read(f) ?? "";
    if (!/^\s+sdk:\s*flutter\s*$/m.test(text)) continue;
    const dir = dirOf(f);
    const main = joinPath(dir, "lib/main.dart");
    if (repo.read(main) === null) continue; // a package, not an app
    const name = /^name:\s*([\w-]+)/m.exec(text)?.[1] ?? (dir === "." ? "flutter" : baseName(dir));
    units.push({ name, dir, runtime: "flutter", framework: "flutter", entry: main, deploy: { kind: "local" } });
  }
  return units;
}

/** `pagerless: ^0.1.0` as the first entry under the top-level `dependencies:`. */
export function addPubDependency(text: string): string | null {
  if (/^\s+pagerless\s*:/m.test(text)) return text;
  const at = firstMatch(text, /^dependencies:\s*$/);
  if (at < 0) return null;
  return insertAfter(text, at, [`${innerIndent(text, at)}pagerless: ${DART_VERSION}`]);
}

/** Imports the Flutter entry and calls PagerlessFlutter.init first thing in main(). */
export function flutterMain(text: string): string | null {
  if (/\bPagerlessFlutter\.(init|run)\(/.test(text)) return text;
  const main = firstMatch(text, /^(?:Future<void>|void)\s+main\s*\([^)]*\)\s*(?:async\s*)?\{\s*$/);
  if (main < 0) return null;
  let out = insertAfter(text, main, [`${innerIndent(text, main)}PagerlessFlutter.init(key: '${CLIENT_KEY_SLOT}');`]);
  if (!/package:pagerless\/flutter\.dart/.test(out)) {
    const imp = lastMatch(out, /^import\s+['"]/, /^(?:Future<void>|void)\s+main\b/);
    out = insertAfter(
      out,
      imp,
      imp < 0 ? ["import 'package:pagerless/flutter.dart';", ""] : ["import 'package:pagerless/flutter.dart';"],
    );
  }
  return out;
}

function change(repo: Repo, u: Unit): LangChange {
  const out: LangChange = { edits: [], manual: [] };
  const pubspec = joinPath(u.dir, "pubspec.yaml");
  const pBefore = repo.read(pubspec) ?? "";
  const pAfter = addPubDependency(pBefore);
  if (pAfter === null) out.manual.push(`add pagerless: ${DART_VERSION} under dependencies in ${pubspec}`);
  else if (pAfter !== pBefore)
    out.edits.push({ path: pubspec, before: pBefore, after: pAfter, why: "add the pagerless package" });
  if (!u.entry) return out;
  const before = repo.read(u.entry);
  if (before === null) return out;
  const after = flutterMain(before);
  if (after === null) out.manual.push(`call PagerlessFlutter.init(key: …) first thing in main() in ${u.entry}`);
  else if (after !== before) out.edits.push({ path: u.entry, before, after, why: "report Flutter and Dart errors" });
  return out;
}

export const flutter: Lang = {
  runtime: "flutter",
  available: false,
  label: "Flutter",
  detect,
  change,
  install: (u) => ({ cmd: "flutter", args: ["pub", "get"], cwd: u.dir, why: "fetch the pagerless package" }),
};
