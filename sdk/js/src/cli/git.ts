import type { Runner } from "./io.js";

/**
 * connect's changes go on their own branch and into a pull request, so they're reviewed like any other
 * change instead of sitting loose in the working tree. Only what connect wrote is committed: never the
 * person's own uncommitted work, never a file that holds a secret key.
 */

export type GitStart = { branch: string; base: string | null; dirty: Set<string>; created?: boolean };

export type PrResult =
  | { state: "opened"; url: string; branch: string }
  | { state: "committed"; branch: string; why: string }
  | { state: "skipped"; why: string };

export const BRANCH = "pagerless/connect";

/** A server key: it must never be committed (client keys, pl_pub_, are publishable). */
const SERVER_KEY = /\bpl_live_[A-Za-z0-9]+/;

async function git(run: Runner, args: string[], input?: string) {
  return run.run("git", args, input === undefined ? {} : { input });
}

/** Paths with uncommitted changes (porcelain v1, -z: renames carry a second path). */
export async function dirtyPaths(run: Runner): Promise<Set<string>> {
  const r = await git(run, ["status", "--porcelain", "-z", "--untracked-files=all"]);
  const out = new Set<string>();
  const parts = r.stdout.split("\0");
  for (let i = 0; i < parts.length; i++) {
    const p = parts[i] ?? "";
    if (p.length < 4) continue;
    out.add(p.slice(3));
    if (p[0] === "R" || p[0] === "C") i++;
  }
  return out;
}

/** A file as of the last commit; null when it isn't in HEAD (new, or not a git repo). */
export async function headVersion(run: Runner, path: string): Promise<string | null> {
  const r = await git(run, ["show", `HEAD:${path}`]);
  return r.code === 0 ? r.stdout : null;
}

export async function isGitRepo(run: Runner): Promise<boolean> {
  const r = await git(run, ["rev-parse", "--is-inside-work-tree"]);
  return r.code === 0 && r.stdout.trim() === "true";
}

/**
 * Before anything is written: makes a fresh branch from where the person is. Returns why not when the
 * repo can't take a clean PR (not git, or a file connect edits already has the person's own changes).
 */
export async function startBranch(
  run: Runner,
  editPaths: string[],
  /** Uncommitted files that hold only an earlier connect run's changes: they belong in this PR. */
  owned: string[] = [],
  /** False when there's nothing new to commit: only a rerun on connect's own branch goes on (to push). */
  create = true,
): Promise<GitStart | { skip: string; quiet?: boolean }> {
  if (!(await isGitRepo(run))) return { skip: "not a git repo" };
  const dirty = await dirtyPaths(run);
  for (const p of owned) dirty.delete(p);
  const mixed = editPaths.filter((p) => dirty.has(p));
  if (mixed.length > 0)
    return { skip: `${mixed[0]} already has your own uncommitted changes, so the edits stay uncommitted` };
  const head = await git(run, ["symbolic-ref", "--quiet", "--short", "HEAD"]);
  const current = head.code === 0 && head.stdout.trim() ? head.stdout.trim() : null;
  // A rerun on connect's own branch keeps using it.
  if (current && (current === BRANCH || current.startsWith(`${BRANCH}-`))) {
    const up = await git(run, ["rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{upstream}"]);
    const fromUp = up.code === 0 ? up.stdout.trim().replace(/^origin\//, "") : "";
    return { branch: current, base: fromUp && fromUp !== current ? fromUp : null, dirty };
  }
  if (!create) return { skip: "nothing to commit", quiet: true };
  const base = current;
  for (let n = 1; n <= 20; n++) {
    const branch = n === 1 ? BRANCH : `${BRANCH}-${n}`;
    const exists = await git(run, ["rev-parse", "--verify", "--quiet", `refs/heads/${branch}`]);
    if (exists.code === 0) continue;
    const sw = await git(run, ["switch", "-c", branch]);
    if (sw.code !== 0) return { skip: `couldn't make branch ${branch}: ${last(sw.stderr)}` };
    return { branch, base, dirty, created: true };
  }
  return { skip: `branches ${BRANCH} to ${BRANCH}-20 already exist` };
}

/**
 * After edits and installs: commits what connect changed (edits plus lockfiles the installs touched),
 * pushes, opens the PR. `secretPaths` (env files holding a server key) are never added.
 */
export async function commitAndOpenPr(
  run: Runner,
  start: GitStart,
  o: {
    editPaths: string[];
    secretPaths: string[];
    /** Files holding only publishable client keys: added even when .gitignore covers them (.env.*). */
    publicPaths?: string[];
    title: string;
    body: string;
    /** Asked once when the person's commit hook blocks the commit; true commits without it. */
    skipHook?: (why: string) => Promise<boolean>;
  },
): Promise<PrResult> {
  const secret = new Set(o.secretPaths);
  const now = await dirtyPaths(run);
  const ours = [...new Set([...o.editPaths, ...[...now].filter((p) => !start.dirty.has(p))])].filter(
    (p) => now.has(p) && !secret.has(p),
  );
  const forced: string[] = [];
  for (const p of o.publicPaths ?? []) if (!secret.has(p) && (await differsFromHead(run, p))) forced.push(p);
  if (ours.length === 0 && forced.length === 0) {
    // Committed already (by hand, after a pre-commit hook stopped connect's commit): push and open the PR.
    if (await ahead(run, start)) return pushAndOpen(run, start, o);
    return { state: "skipped", why: "nothing to commit" };
  }
  if (ours.length > 0) {
    const add = await git(run, ["add", "--", ...ours]);
    if (add.code !== 0) return { state: "skipped", why: `git add: ${last(add.stderr)}` };
  }
  if (forced.length > 0) {
    const add = await git(run, ["add", "--force", "--", ...forced]);
    if (add.code !== 0) return { state: "skipped", why: `git add: ${last(add.stderr)}` };
  }
  const added = [...ours, ...forced];
  // Belt and braces: whatever the plan said, a server key in the staged diff stops the commit.
  const staged = await git(run, ["diff", "--cached"]);
  if (SERVER_KEY.test(staged.stdout)) {
    await git(run, ["reset", "--quiet", "--", ...added]);
    return { state: "skipped", why: "a secret key was in the changes, so nothing was committed" };
  }
  const commit = await git(run, ["commit", "--quiet", "--file", "-"], `${o.title}\n\n${o.body}\n`);
  if (commit.code !== 0) {
    // Their hooks are theirs: skipped only when they say so, for this one commit of connect's own changes.
    const why = last(commit.stderr);
    if (o.skipHook && (await o.skipHook(why))) {
      const again = await git(run, ["commit", "--quiet", "--no-verify", "--file", "-"], `${o.title}\n\n${o.body}\n`);
      if (again.code === 0) return pushAndOpen(run, start, o);
      return { state: "skipped", why: `git commit: ${last(again.stderr)}` };
    }
    return {
      state: "skipped",
      why: `your commit hook stopped the commit (${last(commit.stderr)}). The changes are staged on ${start.branch}: commit them with git commit, then run connect again to open the PR`,
    };
  }
  return pushAndOpen(run, start, o);
}

/** A file (gitignored ones too) whose content isn't what HEAD has. */
async function differsFromHead(run: Runner, path: string): Promise<boolean> {
  const now = await git(run, ["hash-object", "--", path]);
  const head = await git(run, ["rev-parse", "--quiet", "--verify", `HEAD:${path}`]);
  return now.code === 0 && (head.code !== 0 || head.stdout.trim() !== now.stdout.trim());
}

/** The branch has commits its base (or upstream) doesn't. */
async function ahead(run: Runner, start: GitStart): Promise<boolean> {
  for (const ref of ["@{upstream}", start.base ? `origin/${start.base}` : "origin/HEAD"]) {
    const r = await git(run, ["rev-list", "--count", `${ref}..HEAD`]);
    if (r.code === 0) return Number(r.stdout.trim()) > 0;
  }
  return false;
}

async function pushAndOpen(run: Runner, start: GitStart, o: { title: string; body: string }): Promise<PrResult> {
  const by = (why: string): PrResult => ({ state: "committed", branch: start.branch, why });
  const remote = await git(run, ["remote"]);
  if (remote.code !== 0 || !remote.stdout.split(/\s+/).includes("origin")) return by("no origin remote to push to");
  const push = await git(run, ["push", "--set-upstream", "origin", start.branch]);
  if (push.code !== 0) return by(`git push: ${last(push.stderr)}`);
  if (!(await run.has("gh"))) return by("pushed; install the GitHub CLI (gh) to have the PR opened for you");
  const pr = await run.run(
    "gh",
    [
      "pr",
      "create",
      "--head",
      start.branch,
      ...(start.base ? ["--base", start.base] : []),
      "--title",
      o.title,
      "--body-file",
      "-",
    ],
    { input: o.body },
  );
  if (pr.code !== 0) {
    // A rerun: the PR is already open, and the push above updated it.
    const open = await run.run("gh", ["pr", "view", start.branch, "--json", "url", "--jq", ".url"]);
    const existing = /https:\/\/\S+/.exec(open.stdout)?.[0];
    if (open.code === 0 && existing) return { state: "opened", url: existing, branch: start.branch };
    return by(`pushed; gh pr create: ${last(pr.stderr)}`);
  }
  const url = /https:\/\/\S+/.exec(pr.stdout)?.[0];
  return url ? { state: "opened", url, branch: start.branch } : by("pushed; gh didn't print the PR link");
}

function last(t: string): string {
  return t.trim().split("\n").at(-1)?.slice(0, 200) || "failed";
}
