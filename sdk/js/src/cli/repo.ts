import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, posix, relative, sep } from "node:path";

/**
 * A read-only view of the repo being connected. Detection and codemods only ever see this, so they
 * are pure and tests can hand them an in-memory repo.
 */
export interface Repo {
  /** Repo-relative POSIX paths of every file worth looking at, sorted. */
  readonly files: readonly string[];
  read(path: string): string | null;
}

/** Folders that are never the app's own source. */
const SKIP_DIRS = new Set([
  "node_modules",
  ".git",
  "dist",
  "build",
  ".next",
  ".vercel",
  ".wrangler",
  ".terraform",
  ".turbo",
  "vendor",
  "__pycache__",
  ".venv",
  "venv",
  "coverage",
  ".cache",
]);
const MAX_FILES = 20_000;
const MAX_BYTES = 512 * 1024;

export function memoryRepo(files: Record<string, string>): Repo {
  const map = new Map(Object.entries(files));
  return { files: [...map.keys()].sort(), read: (p) => map.get(p) ?? null };
}

/** Walks `root` once (skipping SKIP_DIRS and big files); reads lazily. */
export function diskRepo(root: string): Repo {
  const files: string[] = [];
  const walk = (dir: string): void => {
    let names: string[];
    try {
      names = readdirSync(dir);
    } catch {
      return;
    }
    for (const name of names.sort()) {
      if (files.length >= MAX_FILES) return;
      const abs = join(dir, name);
      let st: ReturnType<typeof statSync>;
      try {
        st = statSync(abs);
      } catch {
        continue;
      }
      if (st.isDirectory()) {
        if (!SKIP_DIRS.has(name)) walk(abs);
      } else if (st.isFile() && st.size <= MAX_BYTES) {
        files.push(relative(root, abs).split(sep).join("/"));
      }
    }
  };
  walk(root);
  const cache = new Map<string, string | null>();
  return {
    files: files.sort(),
    read(path) {
      if (!cache.has(path)) {
        try {
          cache.set(path, readFileSync(join(root, ...path.split("/")), "utf8"));
        } catch {
          cache.set(path, null);
        }
      }
      return cache.get(path) ?? null;
    },
  };
}

export function dirOf(path: string): string {
  const d = posix.dirname(path);
  return d === "." ? "." : d;
}

export function joinPath(dir: string, path: string): string {
  return dir === "." ? posix.normalize(path) : posix.normalize(posix.join(dir, path));
}

export function baseName(path: string): string {
  return posix.basename(path);
}

/** Files directly in `dir` (not below it). */
export function filesIn(repo: Repo, dir: string): string[] {
  return repo.files.filter((f) => dirOf(f) === dir);
}

/** Files at or below `dir`. */
export function filesUnder(repo: Repo, dir: string): string[] {
  return dir === "." ? [...repo.files] : repo.files.filter((f) => f.startsWith(`${dir}/`));
}
