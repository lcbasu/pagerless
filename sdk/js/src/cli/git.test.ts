import { describe, expect, it } from "vitest";
import { BRANCH, commitAndOpenPr, startBranch } from "./git.js";
import type { Runner } from "./io.js";

/** git and gh, as far as connect sees them: a working tree whose dirty set the test controls. */
function fakeGit(o: { dirty?: string[]; branches?: string[]; gh?: boolean; remote?: string; staged?: string } = {}) {
  const dirty = new Set(o.dirty ?? []);
  const branches = new Set(o.branches ?? []);
  const calls: Array<{ cmd: string; args: string[]; input?: string }> = [];
  const ok = (stdout = "") => ({ code: 0, stdout, stderr: "" });
  const run: Runner = {
    async run(cmd, args, opts = {}) {
      calls.push({ cmd, args, input: opts.input });
      if (cmd === "gh") return ok("https://github.com/acme/shop/pull/7\n");
      const [sub] = args;
      if (sub === "rev-parse" && args[1] === "--is-inside-work-tree") return ok("true\n");
      if (sub === "rev-parse")
        return branches.has(String(args.at(-1)).replace("refs/heads/", ""))
          ? ok()
          : { code: 1, stdout: "", stderr: "" };
      if (sub === "status") return ok([...dirty].map((p) => ` M ${p}\0`).join(""));
      if (sub === "symbolic-ref") return ok("main\n");
      if (sub === "diff") return ok(o.staged ?? "");
      if (sub === "remote") return ok(o.remote ?? "origin\n");
      return ok();
    },
    has: async (c) => c === "gh" && o.gh !== false,
  };
  return { run, calls, dirty };
}

describe("connect's pull request", () => {
  it("branches first, commits only its own changes (never the key file or your work), opens the PR", async () => {
    const g = fakeGit({ dirty: ["notes.md"] });
    const start = await startBranch(g.run, ["api/main.go"]);
    if ("skip" in start) throw new Error(start.skip);
    expect(start).toMatchObject({ branch: BRANCH, base: "main" });
    // connect writes its edit, a .env with the server key, and the install touches go.sum.
    for (const p of ["api/main.go", "api/.env", "api/go.sum"]) g.dirty.add(p);
    const r = await commitAndOpenPr(g.run, start, {
      editPaths: ["api/main.go"],
      secretPaths: ["api/.env"],
      title: "Connect to Pagerless",
      body: "body",
    });
    expect(r).toEqual({ state: "opened", url: "https://github.com/acme/shop/pull/7", branch: BRANCH });
    const add = g.calls.find((c) => c.args[0] === "add");
    expect(add?.args).toEqual(["add", "--", "api/main.go", "api/go.sum"]);
    const gh = g.calls.find((c) => c.cmd === "gh");
    expect(gh?.args).toEqual(expect.arrayContaining(["--head", BRANCH, "--base", "main", "--body-file", "-"]));
  });

  it("never commits a server key, whatever the plan said", async () => {
    const g = fakeGit({ staged: "+PAGERLESS_KEY=pl_live_abc123\n" });
    const start = await startBranch(g.run, ["a.ts"]);
    if ("skip" in start) throw new Error(start.skip);
    g.dirty.add("a.ts");
    const r = await commitAndOpenPr(g.run, start, { editPaths: ["a.ts"], secretPaths: [], title: "t", body: "b" });
    expect(r.state).toBe("skipped");
    expect(g.calls.some((c) => c.args[0] === "commit" || c.args[0] === "push")).toBe(false);
  });

  it("leaves edits uncommitted when a file it edits already has your own changes", async () => {
    const g = fakeGit({ dirty: ["api/main.go"] });
    expect(await startBranch(g.run, ["api/main.go"])).toMatchObject({ skip: expect.stringContaining("api/main.go") });
    expect(g.calls.some((c) => c.args[0] === "switch")).toBe(false);
  });

  it("picks a fresh branch name on a rerun, and says how far it got without gh", async () => {
    const g = fakeGit({ branches: [BRANCH], gh: false });
    const start = await startBranch(g.run, ["a.ts"]);
    if ("skip" in start) throw new Error(start.skip);
    expect(start.branch).toBe(`${BRANCH}-2`);
    g.dirty.add("a.ts");
    const r = await commitAndOpenPr(g.run, start, { editPaths: ["a.ts"], secretPaths: [], title: "t", body: "b" });
    expect(r).toMatchObject({ state: "committed", branch: `${BRANCH}-2`, why: expect.stringContaining("gh") });
  });
});

describe("a browser app's client key file", () => {
  it("is committed even when .gitignore covers .env.* (proofsource dashboard), and never with a secret", async () => {
    const g = fakeGit();
    const start = await startBranch(g.run, ["a.ts"]);
    if ("skip" in start) throw new Error(start.skip);
    g.dirty.add("a.ts");
    await commitAndOpenPr(g.run, start, {
      editPaths: ["a.ts"],
      secretPaths: [],
      publicPaths: ["apps/dashboard/.env.production"],
      title: "t",
      body: "b",
    });
    const adds = g.calls.filter((c) => c.args[0] === "add").map((c) => c.args);
    expect(adds).toContainEqual(["add", "--force", "--", "apps/dashboard/.env.production"]);
  });
});

describe("a rerun", () => {
  it("keeps using connect's own branch, and counts an earlier run's files as its own", async () => {
    const g = fakeGit({ dirty: ["api/main.go", "notes.md"] });
    const sym = g.run.run;
    g.run.run = async (cmd, args, o) =>
      cmd === "git" && args[0] === "symbolic-ref" ? { code: 0, stdout: `${BRANCH}\n`, stderr: "" } : sym(cmd, args, o);
    const start = await startBranch(g.run, ["infra/pagerless.tf"], ["api/main.go"]);
    if ("skip" in start) throw new Error(start.skip);
    expect(start.branch).toBe(BRANCH);
    expect(g.calls.some((c) => c.args[0] === "switch")).toBe(false);
    expect(start.dirty.has("api/main.go")).toBe(false);
    expect(start.dirty.has("notes.md")).toBe(true);
  });
});

describe("when the person's own commit hook is in the way (proofsource: pre-commit runs CI on a box)", () => {
  const hooked = (
    g: ReturnType<typeof fakeGit>,
    over: (args: string[]) => { code: number; stdout: string; stderr: string } | null,
  ) => {
    const base = g.run.run;
    g.run.run = async (cmd, args, o) => {
      g.calls.push({ cmd, args, input: o?.input });
      return (cmd === "git" && over(args)) || base(cmd, args, o);
    };
  };

  it("never skips the hook, and says how to finish", async () => {
    const g = fakeGit();
    hooked(g, (a) =>
      a[0] === "commit" ? { code: 2, stdout: "", stderr: "pre-commit failed on the box (exit 2)." } : null,
    );
    const start = await startBranch(g.run, ["a.ts"]);
    if ("skip" in start) throw new Error(start.skip);
    g.dirty.add("a.ts");
    const r = await commitAndOpenPr(g.run, start, { editPaths: ["a.ts"], secretPaths: [], title: "t", body: "b" });
    expect(r).toMatchObject({ state: "skipped", why: expect.stringContaining("git commit, then run connect again") });
    expect(g.calls.some((c) => c.args.includes("--no-verify"))).toBe(false);
    expect(g.calls.some((c) => c.args[0] === "push")).toBe(false);
  });

  it("on the rerun, pushes the commit the person made and opens the PR (or finds the open one)", async () => {
    const g = fakeGit();
    hooked(g, (a) =>
      a[0] === "symbolic-ref"
        ? { code: 0, stdout: `${BRANCH}\n`, stderr: "" }
        : a[0] === "rev-list"
          ? { code: 0, stdout: "1\n", stderr: "" }
          : null,
    );
    const start = await startBranch(g.run, [], [], false);
    if ("skip" in start) throw new Error(start.skip);
    const r = await commitAndOpenPr(g.run, start, { editPaths: [], secretPaths: [], title: "t", body: "b" });
    expect(r).toMatchObject({ state: "opened", url: "https://github.com/acme/shop/pull/7" });
    expect(g.calls.some((c) => c.args[0] === "commit")).toBe(false);
    expect(g.calls.some((c) => c.args[0] === "push")).toBe(true);
  });

  it("does nothing on a branch that isn't connect's when there's nothing new", async () => {
    const g = fakeGit();
    expect(await startBranch(g.run, [], [], false)).toMatchObject({ quiet: true });
    expect(g.calls.some((c) => c.args[0] === "switch")).toBe(false);
  });
});

describe("a blocked commit, with the person's say-so", () => {
  it("commits without the hook only when they agree, then pushes and opens the PR", async () => {
    for (const yes of [true, false]) {
      const g = fakeGit();
      const base = g.run.run;
      g.run.run = async (cmd, args, o) =>
        cmd === "git" && args[0] === "commit" && !args.includes("--no-verify")
          ? { code: 2, stdout: "", stderr: "pre-commit failed on the box (exit 2)." }
          : base(cmd, args, o);
      const start = await startBranch(g.run, ["a.ts"]);
      if ("skip" in start) throw new Error(start.skip);
      g.dirty.add("a.ts");
      const asked: string[] = [];
      const r = await commitAndOpenPr(g.run, start, {
        editPaths: ["a.ts"],
        secretPaths: [],
        title: "t",
        body: "b",
        skipHook: async (why) => {
          asked.push(why);
          return yes;
        },
      });
      expect(asked).toEqual(["pre-commit failed on the box (exit 2)."]);
      expect(r.state).toBe(yes ? "opened" : "skipped");
      expect(g.calls.some((c) => c.args.includes("--no-verify"))).toBe(yes);
    }
  });
});
