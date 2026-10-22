import { joinPath, type Repo } from "../repo.js";

/** Line helpers for the device codemods. Every edit only inserts whole lines; nothing existing changes. */

export function lines(text: string): string[] {
  return text.split("\n");
}

/** Inserts `add` after line `i` (0-based); -1 inserts at the top. */
export function insertAfter(text: string, i: number, add: string[]): string {
  const ls = lines(text);
  ls.splice(i + 1, 0, ...add);
  return ls.join("\n");
}

/** Index of the last line matching `re` before the first line matching `stop` (or the end), else -1. */
export function lastMatch(text: string, re: RegExp, stop?: RegExp): number {
  let at = -1;
  const ls = lines(text);
  for (let i = 0; i < ls.length; i++) {
    const l = ls[i] ?? "";
    if (stop?.test(l)) break;
    if (re.test(l)) at = i;
  }
  return at;
}

export function firstMatch(text: string, re: RegExp, from = 0): number {
  const ls = lines(text);
  for (let i = from; i < ls.length; i++) if (re.test(ls[i] ?? "")) return i;
  return -1;
}

export function indentOf(line: string | undefined): string {
  return /^[ \t]*/.exec(line ?? "")?.[0] ?? "";
}

/** The indent one level deeper than `line`, guessed from the line after it or four spaces. */
export function innerIndent(text: string, i: number): string {
  const ls = lines(text);
  const outer = indentOf(ls[i]);
  for (let j = i + 1; j < ls.length; j++) {
    const l = ls[j] ?? "";
    if (l.trim() === "") continue;
    const ind = indentOf(l);
    return ind.length > outer.length ? ind : `${outer}    `;
  }
  return `${outer}    `;
}

/** The nearest folder at or above `dir` (repo-relative) for which `has` is true, else null. */
export function ancestor(dir: string, has: (d: string) => boolean): string | null {
  let cur = dir;
  for (;;) {
    if (has(cur)) return cur;
    if (cur === "." || cur === "") return null;
    const i = cur.lastIndexOf("/");
    cur = i < 0 ? "." : cur.slice(0, i);
  }
}

/**
 * True when `dir` is the native shell of a cross-platform app (Flutter's ios/ and android/, React
 * Native's): that app's own SDK covers it, so the Swift and Android detectors leave it alone.
 */
export function insideCrossPlatformApp(repo: Repo, dir: string): boolean {
  const parent = dir.includes("/") ? dir.slice(0, dir.lastIndexOf("/")) : ".";
  if (dir === ".") return false;
  return (
    ancestor(parent, (d) => {
      const pubspec = repo.read(joinPath(d, "pubspec.yaml"));
      if (pubspec && /^\s+sdk:\s*flutter\s*$/m.test(pubspec)) return true;
      const pkg = repo.read(joinPath(d, "package.json"));
      return pkg !== null && /"(react-native|expo)"\s*:/.test(pkg);
    }) !== null
  );
}
