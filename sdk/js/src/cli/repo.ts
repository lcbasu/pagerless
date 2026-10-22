import { execFileSync } from "node:child_process";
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
  ".claude",
  ".idea",
  ".vscode",
]);

/** True when any folder on the path is one we never read (agent worktrees, dependencies, builds). */
export function skipped(path: string): boolean {
  return path
    .split("/")
    .slice(0, -1)
    .some((d) => SKIP_DIRS.has(d));
}

/** Files git would commit: tracked plus untracked-but-not-ignored. Null when this isn't a git repo. */
function gitFiles(root: string): string[] | null {
  try {
    const out = execFileSync("git", ["ls-files", "-z", "--cached", "--others", "--exclude-standard"], {
      cwd: root,
      maxBuffer: 64 * 1024 * 1024,
      stdio: ["ignore", "pipe", "ignore"],
    }).toString();
    return out.split("\0").filter(Boolean);
  } catch {
    return null;
  }
}
const MAX_FILES = 60_000;
const MAX_BYTES = 512 * 1024;

export function memoryRepo(files: Record<string, string>): Repo {
  const map = new Map(Object.entries(files));
  return { files: [...map.keys()].sort(), read: (p) => map.get(p) ?? null };
}

/**
 * The repo's own files: what git tracks (respecting .gitignore), or a walk when it isn't a git repo.
 * SKIP_DIRS are dropped either way (an agent's worktree under .claude/ is someone else's copy). Reads lazily.
 */
export function diskRepo(root: string): Repo {
  const files: string[] = [];
  const tracked = gitFiles(root);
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
  if (tracked) {
    for (const f of tracked) {
      if (files.length >= MAX_FILES) break;
      if (skipped(f)) continue;
      try {
        if (statSync(join(root, ...f.split("/"))).size <= MAX_BYTES) files.push(f);
      } catch {
        // Deleted but still tracked: nothing to read.
      }
    }
  } else walk(root);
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
