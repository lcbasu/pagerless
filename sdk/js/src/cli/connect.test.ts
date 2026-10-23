import { describe, expect, it } from "vitest";
import { changes } from "./codemod.js";
import {
  type ConnectArgs,
  type ConnectDeps,
  cloudflareTokenUrl,
  connect,
  ownedByConnect,
  parseArgs,
} from "./connect.js";
import { detect } from "./detect.js";
import type { Files, Runner, Term } from "./io.js";
import { buildPlan } from "./plan.js";
import { diskRepo, memoryRepo, type Repo } from "./repo.js";
import { FIXTURE, MONO } from "./testing.js";

const KEY = "pl_live_0123456789abcdef0123456789abcdef";
const CLI_TOKEN = "plc_fake-cli-token-abcdefghijklmnop";

/** The repo plus everything written to it, so a second run sees the first run's result. */
function workspace(base: Repo) {
  const files: Record<string, string> = {};
  for (const f of base.files) files[f] = base.read(f) ?? "";
  const modes = new Map<string, number>();
  const fs: Files = {
    write(path, text, o) {
      files[path] = text;
      if (o?.mode !== undefined) modes.set(path, o.mode);
    },
    read: (path) => files[path] ?? null,
  };
  return { files, modes, fs, repo: () => memoryRepo(files) };
}

function fakeTerm(o: { answers?: boolean[] } = {}) {
  const out: string[] = [];
  const err: string[] = [];
  const answers = [...(o.answers ?? [])];
  const term: Term = {
    interactive: o.answers !== undefined,
    color: false,
    out: (t) => out.push(t),
    err: (t) => err.push(t),
    confirm: async (q) => {
      out.push(`? ${q}\n`);
      return answers.shift() ?? false;
    },
    secret: async () => "",
    open: async () => true,
  };
  return { term, out, err, text: () => out.join("") + err.join("") };
}

/** wrangler, aws, npm and go, remembering which secrets were set. */
function fakeRunner() {
  const calls: Array<{ cmd: string; args: string[]; input?: string; cwd?: string }> = [];
  const secrets = new Map<string, string>();
  const runner: Runner = {
    async run(cmd, args, o = {}) {
      calls.push({ cmd, args, input: o.input, cwd: o.cwd });
      const a = args.join(" ");
      const ok = (stdout = "") => ({ code: 0, stdout, stderr: "" });
      if (a.includes("wrangler secret list")) {
        const name = args[args.indexOf("--name") + 1] ?? "";
        return ok(JSON.stringify(secrets.has(`w:${name}`) ? [{ name: "PAGERLESS_KEY", type: "secret_text" }] : []));
      }
      if (a.includes("wrangler secret put")) {
        secrets.set(`w:${args[args.indexOf("--name") + 1]}`, o.input ?? "");
        return ok("✨ Success! Uploaded secret PAGERLESS_KEY");
      }
      if (a.includes("wrangler pages secret list")) {
        const p = args[args.indexOf("--project-name") + 1] ?? "";
        return ok(secrets.has(`p:${p}`) ? "  - PAGERLESS_KEY: Value Encrypted" : "");
      }
      if (a.includes("wrangler pages secret put")) {
        secrets.set(`p:${args[args.indexOf("--project-name") + 1]}`, o.input ?? "");
        return ok();
      }
      if (cmd === "aws" && args[1] === "list-topics") {
        return ok("arn:aws:sns:us-east-1:111:proofsource-alerts\tarn:aws:sns:us-east-1:111:proofsource-critical\n");
      }
      if (cmd === "aws" && args[1] === "list-subscriptions-by-topic") {
        const arn = args[args.indexOf("--topic-arn") + 1] ?? "";
        // AWS shows basic-auth endpoints with the password masked.
        return ok(secrets.has(`sns:${arn}`) ? "https://pagerless:****@events.pagerless.dev/v1/aws/sns\n" : "\n");
      }
      if (cmd === "aws" && args[1] === "subscribe") {
        secrets.set(`sns:${args[args.indexOf("--topic-arn") + 1]}`, o.input ?? "");
        return ok('{ "SubscriptionArn": "pending confirmation" }');
      }
      if (cmd === "aws" && args[1] === "describe-parameters") {
        return ok(secrets.has("ssm") ? "/pagerless/proofsource/key\n" : "\n");
      }
      if (cmd === "aws" && args[1] === "put-parameter") {
        secrets.set("ssm", o.input ?? "");
        return ok('{ "Version": 1, "Tier": "Standard" }');
      }
      return ok();
    },
    has: async () => false,
  };
  return { runner, calls, secrets };
}

/** cloud/api, as far as the CLI sees it. */
function fakeServer(o: { approveAfter?: number; deny?: boolean; connected?: string[] } = {}) {
  let polls = 0;
  const projects: Array<{ id: string; name: string }> = [];
  const requests: Array<{ method: string; path: string; body: unknown; auth: string | null }> = [];
  let keysMinted = 0;
  const reports: unknown[] = [];
  const json = (data: unknown, status = 200) =>
    new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json" } });
  const fetch: typeof globalThis.fetch = async (input, init) => {
    const url = new URL(String(input));
    const method = init?.method ?? "GET";
    const body = init?.body ? JSON.parse(String(init.body)) : null;
    const auth = new Headers(init?.headers).get("authorization");
    requests.push({ method, path: url.pathname, body, auth });
    const authed = auth === `Bearer ${CLI_TOKEN}`;
    switch (`${method} ${url.pathname}`) {
      case "POST /v1/cli/authorize":
        return json(
          {
            userCode: "BCDF-GHJK",
            verifyUrl: "https://app.pagerless.dev/connect?code=BCDF-GHJK",
            pollToken: "plp_poll",
            interval: 3,
            expiresIn: 600,
          },
          201,
        );
      case "POST /v1/cli/token":
        polls++;
        if (o.deny) return json({ status: "denied" });
        if (polls < (o.approveAfter ?? 2)) return json({ status: "pending" });
        return json({
          status: "approved",
          token: CLI_TOKEN,
          expiresAt: 9,
          account: { id: "acc_1", name: "Proofsource" },
        });
      case "GET /v1/projects":
        return authed ? json({ projects }) : json({ error: { code: "unauthorized", message: "no" } }, 401);
      case "POST /v1/projects": {
        const p = { id: `prj_${projects.length + 1}`, name: body.name };
        projects.push(p);
        return json({ project: p }, 201);
      }
      case "GET /v1/cli/capabilities":
        return json({ eventsUrl: null, snsEndpoint: "https://events.pagerless.dev/v1/aws/sns", awsRole: null });
      case "GET /v1/connections":
        return json({
          connections: (o.connected ?? []).map((resource) => ({ hostId: "cloudflare", resource })),
        });
      case "POST /v1/cli/report":
        reports.push(body);
        return json({ ok: true }, 201);
    }
    if (method === "POST" && /^\/v1\/projects\/[^/]+\/keys$/.test(url.pathname)) {
      keysMinted++;
      return json({ key: KEY, id: "key_1", projectId: "prj_1", last4: KEY.slice(-4), createdAt: 1 }, 201);
    }
    return json({ error: { code: "not_found", message: `no route ${method} ${url.pathname}` } }, 404);
  };
  return { fetch, requests, projects, reports, minted: () => keysMinted };
}

const ARGS: ConnectArgs = {
  dryRun: false,
  yes: true,
  api: "https://app.pagerless.dev",
  project: null,
  awsProfile: null,
  install: true,
  open: false,
  pr: true,
};

function deps(o: { repo: Repo; files: Files; term: Term; run: Runner; fetch: typeof fetch }): ConnectDeps {
  return { root: "/repo", repoName: "proofsource", hostname: "lokesh-mbp", sleep: async () => {}, ...o };
}

describe("npx pagerless connect --dry-run (proofsource-shaped repo)", () => {
  it("prints the short plan and an insert-only diff, sends nothing, writes nothing", async () => {
    const t = fakeTerm();
    const w = workspace(diskRepo(MONO));
    const srv = fakeServer();
    const r = fakeRunner();
    const code = await connect(
      { ...ARGS, dryRun: true, yes: false },
      deps({ repo: w.repo(), files: w.fs, term: t.term, run: r.runner, fetch: srv.fetch }),
    );
    expect(code).toBe(0);
    expect(srv.requests).toEqual([]);
    expect(r.calls).toEqual([]);
    expect(t.text()).toMatchSnapshot();
  });
});

describe("npx pagerless connect --dry-run", () => {
  it("prints the plan and the diff against the fixture, sends nothing, writes nothing", async () => {
    const t = fakeTerm();
    const w = workspace(diskRepo(FIXTURE));
    const srv = fakeServer();
    const r = fakeRunner();
    const code = await connect(
      { ...ARGS, dryRun: true, yes: false },
      deps({ repo: w.repo(), files: w.fs, term: t.term, run: r.runner, fetch: srv.fetch }),
    );
    expect(code).toBe(0);
    expect(srv.requests).toEqual([]);
    expect(r.calls).toEqual([]);
    expect(t.text()).toMatchSnapshot();
  });
});

describe("npx pagerless connect --yes", () => {
  it("signs in, edits, places keys and subscribes alarm topics without ever printing the key, reports", async () => {
    const t = fakeTerm();
    const w = workspace(diskRepo(FIXTURE));
    const srv = fakeServer();
    const r = fakeRunner();
    const code = await connect(
      ARGS,
      deps({ repo: w.repo(), files: w.fs, term: t.term, run: r.runner, fetch: srv.fetch }),
    );
    expect(t.err.join("")).toBe("");
    expect(code).toBe(0);

    // The key went only where it belongs: child stdin and the 0600 key file.
    expect(t.text()).not.toContain(KEY);
    expect(t.text()).not.toContain(CLI_TOKEN);
    for (const c of r.calls) expect(c.args.join(" ")).not.toContain(KEY);
    expect(r.calls.filter((c) => c.input === KEY).map((c) => `${c.cmd} ${c.args.join(" ")}`)).toEqual([
      "aws ssm put-parameter --name /pagerless/proofsource/key --type SecureString --overwrite --value file:///dev/stdin --region us-east-1",
      "npx --yes wrangler secret put PAGERLESS_KEY --name proofsource-edge",
      "npx --yes wrangler pages secret put PAGERLESS_KEY --project-name proofsource-web",
    ]);
    // SNS: the key rides only in the endpoint on stdin, as basic auth; never in argv. Regression: the
    // JSON-on-stdin form failed on macOS ("Permission denied: /dev/stdin"); this is SSM's form, which works.
    const subs = r.calls.filter((c) => c.args[1] === "subscribe");
    expect(subs.map((c) => [c.args[c.args.indexOf("--topic-arn") + 1], c.input])).toEqual([
      ["arn:aws:sns:us-east-1:111:proofsource-alerts", `https://pagerless:${KEY}@events.pagerless.dev/v1/aws/sns`],
      ["arn:aws:sns:us-east-1:111:proofsource-critical", `https://pagerless:${KEY}@events.pagerless.dev/v1/aws/sns`],
    ]);
    for (const c of subs) expect(c.args).not.toContain("--cli-input-json");
    for (const c of subs) expect(c.args.join(" ")).not.toContain(KEY);
    for (const c of subs) expect(c.args).toContain("file:///dev/stdin");
    expect(w.files["shopify-app/.env.local"]).toBe(`PAGERLESS_KEY=${KEY}\n`);
    expect(w.modes.get("shopify-app/.env.local")).toBe(0o600);
    expect(w.files["shopify-app/.gitignore"]).toBe(".env.local\n");
    for (const [path, text] of Object.entries(w.files)) {
      if (path !== "shopify-app/.env.local") expect(text, path).not.toContain(KEY);
    }
    expect(srv.minted()).toBe(1);

    // Edits landed; the CLI token only went to the api.
    expect(w.files["edge/src/index.ts"]).toContain("export default withPagerless({");
    expect(w.files["infra/pagerless.tf"]).not.toContain(KEY);
    expect(
      srv.requests.filter((q) => q.path.startsWith("/v1/projects")).every((q) => q.auth === `Bearer ${CLI_TOKEN}`),
    ).toBe(true);
    expect(srv.reports).toEqual([
      {
        projectId: "prj_1",
        units: expect.arrayContaining([
          {
            name: "api",
            runtime: "go",
            framework: "gin",
            deploy: { kind: "ecs", names: ["proofsource-api", "api"] },
          },
        ]),
        services: 7,
        alarms: 4,
        jobs: 7,
      },
    ]);
    expect(t.text()).toContain("Connected 7 services · 4 alarms · 7 jobs.");
    expect(t.text()).toContain("After merging: terraform apply in infra/");
    // The edits were built before any commit (a PR that does not build never opens).
    expect(r.calls.some((c) => c.cmd === "go" && c.args[0] === "build")).toBe(true);
  });

  it("a second run changes nothing and mints no key", async () => {
    const w = workspace(diskRepo(FIXTURE));
    const srv = fakeServer();
    const r = fakeRunner();
    await connect(ARGS, deps({ repo: w.repo(), files: w.fs, term: fakeTerm().term, run: r.runner, fetch: srv.fetch }));
    const before = JSON.stringify(w.files);
    const again = fakeTerm();
    const code = await connect(
      ARGS,
      deps({ repo: w.repo(), files: w.fs, term: again.term, run: r.runner, fetch: srv.fetch }),
    );
    expect(code).toBe(0);
    // One line, not the whole plan again (0.2.11 printed every service, alarm and job first).
    expect(again.text()).toMatch(/✓ Already connected: \d+ services · \d+ alarms · \d+ jobs\. Nothing to change\./);
    expect(again.text()).not.toContain("services in proofsource");
    expect(JSON.stringify(w.files)).toBe(before);
    expect(srv.minted()).toBe(1);
    expect(srv.projects).toHaveLength(1);
  });

  it("stops cleanly when the owner denies on the page", async () => {
    const t = fakeTerm();
    const w = workspace(diskRepo(FIXTURE));
    const r = fakeRunner();
    const code = await connect(
      ARGS,
      deps({ repo: w.repo(), files: w.fs, term: t.term, run: r.runner, fetch: fakeServer({ deny: true }).fetch }),
    );
    expect(code).toBe(2);
    expect(t.text()).toContain("Denied on the page. Nothing was changed.");
    expect(r.calls).toEqual([]);
  });

  it("without --yes, asks first; 'no' changes nothing", async () => {
    const t = fakeTerm({ answers: [false] });
    const w = workspace(diskRepo(FIXTURE));
    const before = JSON.stringify(w.files);
    const r = fakeRunner();
    const code = await connect(
      { ...ARGS, yes: false },
      deps({ repo: w.repo(), files: w.fs, term: t.term, run: r.runner, fetch: fakeServer().fetch }),
    );
    expect(code).toBe(0);
    expect(t.text()).toContain("? Apply these changes?");
    expect(JSON.stringify(w.files)).toBe(before);
    expect(r.calls.some((c) => c.args.includes("put") || c.args.includes("put-parameter"))).toBe(false);
  });

  it("a key tool that fails says so, without the key, and exits non-zero", async () => {
    const t = fakeTerm();
    const w = workspace(diskRepo(FIXTURE));
    const r = fakeRunner();
    const failing: Runner = {
      ...r.runner,
      run: async (cmd, args, o) =>
        cmd === "aws" && args[1] === "put-parameter"
          ? { code: 255, stdout: "", stderr: `An error occurred (AccessDenied) for value ${o?.input}` }
          : r.runner.run(cmd, args, o),
    };
    const code = await connect(
      ARGS,
      deps({ repo: w.repo(), files: w.fs, term: t.term, run: failing, fetch: fakeServer().fetch }),
    );
    expect(code).toBe(1);
    expect(t.text()).toContain(
      "✗ Key → aws ssm put-parameter: An error occurred (AccessDenied) for value [key hidden]",
    );
    expect(t.text()).not.toContain(KEY);
  });
});

describe("arguments and links", () => {
  it("parses flags, rejects unknown ones", () => {
    expect(parseArgs(["connect", "--dry-run", "--project=shop", "--aws-profile", "prod"], {})).toMatchObject({
      command: "connect",
      args: { dryRun: true, project: "shop", awsProfile: "prod", api: "https://app.pagerless.dev" },
    });
    expect(parseArgs(["connect"], { PAGERLESS_API: "http://localhost:8787" })).toMatchObject({
      args: { api: "http://localhost:8787" },
    });
    expect(parseArgs(["connect", "--nope"], {})).toEqual({ error: "Unknown option --nope. See npx pagerless --help" });
    expect(parseArgs([], {})).toEqual({ command: "help" });
  });

  it("the Cloudflare token page asks only for Workers and Pages edit", () => {
    const u = new URL(cloudflareTokenUrl());
    expect(u.host).toBe("dash.cloudflare.com");
    expect(JSON.parse(u.searchParams.get("permissionGroupKeys") ?? "[]")).toEqual([
      { key: "workers_scripts", type: "edit" },
      { key: "page", type: "edit" },
    ]);
  });
});

describe("a rerun asks only for what's missing", () => {
  const cloudflare = (srv: ReturnType<typeof fakeServer>) =>
    srv.requests.length > 0 && srv.requests.some((r) => r.path === "/v1/connections");
  const ask = /undo a bad Cloudflare deploy/;

  it("asks for a Cloudflare token when undo isn't connected, and not again once it is (0.2.1 asked every time)", async () => {
    const first = fakeTerm({ answers: [true, false] });
    const w = workspace(diskRepo(MONO));
    const srv = fakeServer();
    await connect(
      { ...ARGS, yes: false },
      deps({ repo: w.repo(), files: w.fs, term: first.term, run: fakeRunner().runner, fetch: srv.fetch }),
    );
    expect(cloudflare(srv)).toBe(true);
    expect(first.text()).toMatch(ask);

    const d = detect(w.repo(), "proofsource");
    const all = d.units.flatMap((u) =>
      u.deploy.kind === "cloudflare-worker"
        ? [u.deploy.name]
        : u.deploy.kind === "cloudflare-pages"
          ? [u.deploy.project]
          : [],
    );
    expect(all.length).toBeGreaterThan(0);
    const again = fakeTerm({ answers: [true, true] });
    await connect(
      { ...ARGS, yes: false },
      deps({
        repo: w.repo(),
        files: w.fs,
        term: again.term,
        run: fakeRunner().runner,
        fetch: fakeServer({ connected: all }).fetch,
      }),
    );
    expect(again.text()).not.toMatch(ask);
  });
});

describe("an earlier run's uncommitted edits", () => {
  it("are connect's own and go in the PR; a file with the person's change stays out (proofsource: no PR in 0.2.2)", async () => {
    const head = diskRepo(MONO);
    const d0 = detect(head, "proofsource");
    const earlier = changes(head, d0, { projectSlug: "proofsource" }).edits;
    expect(earlier.length).toBeGreaterThan(2);
    const files: Record<string, string> = {};
    for (const f of head.files) files[f] = head.read(f) ?? "";
    for (const e of earlier) files[e.path] = e.after;
    // The person also edited one of connect's files, and a file of their own.
    const [mixed] = earlier.filter((e) => e.before !== null);
    if (!mixed) throw new Error("fixture has no edited file");
    files[mixed.path] = `${files[mixed.path]}\n// mine\n`;
    files["notes.md"] = "mine";
    const working = memoryRepo(files);
    const dirty = [...earlier.map((e) => e.path), "notes.md"];
    const git: Runner = {
      run: async (_c, args) => {
        if (args[0] === "rev-parse") return { code: 0, stdout: "true\n", stderr: "" };
        if (args[0] === "status") return { code: 0, stdout: dirty.map((p) => ` M ${p}\0`).join(""), stderr: "" };
        if (args[0] === "show") {
          const t = head.read(String(args[1]).replace(/^HEAD:/, ""));
          return t === null ? { code: 128, stdout: "", stderr: "" } : { code: 0, stdout: t, stderr: "" };
        }
        return { code: 0, stdout: "", stderr: "" };
      },
      has: async () => true,
    };
    const plan = buildPlan(working, detect(working, "proofsource"), {
      caps: null,
      projectName: "proofsource",
      hasVercel: false,
      install: true,
    });
    const owned = await ownedByConnect(git, working, plan);
    for (const e of earlier) if (e.path !== mixed.path) expect(owned).toContain(e.path);
    expect(owned).not.toContain(mixed.path);
    expect(owned).not.toContain("notes.md");
  });
});

describe("a change that doesn't build", () => {
  it("never reaches a commit or a PR", async () => {
    const t = fakeTerm();
    const w = workspace(diskRepo(FIXTURE));
    const r = fakeRunner();
    const calls: string[] = [];
    const run: Runner = {
      run: async (cmd, args, o) => {
        calls.push(`${cmd} ${args[0]}`);
        if (cmd === "go" && args[0] === "build")
          return { code: 1, stdout: "", stderr: "main.go:3: undefined: pagerless" };
        if (cmd === "git" && args[1] === "--is-inside-work-tree") return { code: 0, stdout: "true\n", stderr: "" };
        if (cmd === "git" && args[1] === "--verify") return { code: 1, stdout: "", stderr: "" };
        return r.runner.run(cmd, args, o);
      },
      has: async (c) => c === "gh",
    };
    await connect(ARGS, deps({ repo: w.repo(), files: w.fs, term: t.term, run, fetch: fakeServer().fetch }));
    expect(t.text()).toContain("✗ build");
    expect(t.text()).toMatch(/No pull request: build.* failed, so nothing was committed/);
    expect(calls).not.toContain("git commit");
    expect(calls).not.toContain("gh pr");
  });
});
