import { join } from "node:path";
import { type CliCapabilities, type CliDeploy, type CliReport, connectedLine } from "@pagerless/schema/cli";
import { SDK_VERSION } from "../version.js";
import { type CliApi, CliApiError, cliApi, DEFAULT_API } from "./api.js";
import { awsTarget, pickAwsAuth } from "./awsauth.js";
import { changes } from "./codemod.js";
import { alarmCount, detect, type Unit } from "./detect.js";
import { commitAndOpenPr, dirtyPaths, headVersion, isGitRepo, type PrResult, startBranch } from "./git.js";
import { type Files, type Runner, redacting, type Term } from "./io.js";
import { hasKey, type KeyEnv, type Placement, placeKey, targetId } from "./keys.js";
import { isDevice } from "./langs/index.js";
import { buildPlan, keyWhere, type Plan, renderDiff, renderPlan, style } from "./plan.js";
import type { Repo } from "./repo.js";

export type ConnectArgs = {
  dryRun: boolean;
  yes: boolean;
  api: string;
  project: string | null;
  awsProfile: string | null;
  install: boolean;
  open: boolean;
  /** Put the edits on a branch and open a pull request (git repos). */
  pr: boolean;
};

export type ConnectDeps = {
  /** Absolute path of the repo. */
  root: string;
  repoName: string;
  repo: Repo;
  files: Files;
  term: Term;
  run: Runner;
  fetch: typeof fetch;
  sleep: (ms: number) => Promise<void>;
  hostname: string;
};

export const USAGE: string = `Usage: npx pagerless connect [options]

Connects every service in this repo to Pagerless: signs you in, finds your services, alarms and
scheduled jobs, shows the exact changes, and applies them when you say yes.

Options
  --dry-run            Show the plan and diff; change nothing, no sign-in
  --yes                Apply without asking (CI). Sign-in still needs your approval in the browser
  --project <name>     Pagerless app to connect to (default: the repo's folder name)
  --aws-profile <p>    AWS CLI profile for SSM (default: your current one)
  --api <url>          Pagerless server (default: ${DEFAULT_API}, or PAGERLESS_API)
  --no-install         Don't run npm/pnpm install or go get
  --no-open            Print links instead of opening the browser
  --no-pr              Leave the edits uncommitted instead of opening a pull request
`;

export function parseArgs(
  argv: string[],
  env: Record<string, string | undefined>,
): { command: "connect"; args: ConnectArgs } | { command: "help" | "version" } | { error: string } {
  const [cmd, ...rest] = argv;
  if (cmd === undefined || cmd === "help" || cmd === "--help" || cmd === "-h") return { command: "help" };
  if (cmd === "--version" || cmd === "-v" || cmd === "version") return { command: "version" };
  if (cmd !== "connect") return { error: `Unknown command "${cmd}". Try: npx pagerless connect` };
  const args: ConnectArgs = {
    dryRun: false,
    yes: false,
    api: env.PAGERLESS_API ?? DEFAULT_API,
    project: null,
    awsProfile: env.AWS_PROFILE ?? null,
    install: true,
    open: true,
    pr: true,
  };
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i] ?? "";
    const value = (): string | null => {
      const [, inline] = a.split("=", 2);
      if (inline !== undefined) return inline;
      const v = rest[i + 1];
      i++;
      return v ?? null;
    };
    const flag = a.split("=")[0];
    if (flag === "--dry-run") args.dryRun = true;
    else if (flag === "--yes" || flag === "-y") args.yes = true;
    else if (flag === "--no-install") args.install = false;
    else if (flag === "--no-open") args.open = false;
    else if (flag === "--no-pr") args.pr = false;
    else if (flag === "--api" || flag === "--project" || flag === "--aws-profile") {
      const v = value();
      if (!v) return { error: `${flag} needs a value.` };
      if (flag === "--api") {
        if (!/^https?:\/\/[^\s/]+/.test(v)) return { error: "--api must be a URL like https://app.pagerless.dev" };
        args.api = v;
      } else if (flag === "--project") args.project = v;
      else args.awsProfile = v;
    } else if (flag === "--help" || flag === "-h") return { command: "help" };
    else return { error: `Unknown option ${a}. See npx pagerless --help` };
  }
  return { command: "connect", args };
}

/** Runs `connect`. Returns the process exit code. */
export async function connect(args: ConnectArgs, deps: ConnectDeps): Promise<number> {
  const term = redacting(deps.term);
  const s = style(term.color);
  const say = (t = "") => term.out(`${t}\n`);
  // Child processes run from the repo; plan paths are repo-relative.
  const run: Runner = {
    run: (c, a, o = {}) => deps.run.run(c, a, { ...o, cwd: join(deps.root, ...(o.cwd ?? ".").split("/")) }),
    has: (c) => deps.run.has(c),
  };
  let token: string | null = null;
  const api = cliApi({ base: args.api, fetch: deps.fetch, token: () => token });

  say(`${s.bold("pagerless connect")} ${s.dim(`· ${deps.repoName} · v${SDK_VERSION}`)}`);
  say();

  try {
    let caps: CliCapabilities | null = null;
    let project: { id: string; name: string } | null = null;
    if (!args.dryRun) {
      const signed = await signIn(api, args, deps, term, s);
      if (!signed) return 2;
      token = signed.token;
      term.hide(signed.token);
      project = await chooseProject(api, args.project ?? deps.repoName, term, s);
      caps = await api.capabilities();
      say(`${s.green("✓")} Signed in to ${signed.account}. App: ${project.name}`);
      say();
    }

    const d = detect(deps.repo, deps.repoName);
    if (d.units.length === 0 && d.alarms.length === 0 && d.jobs.length === 0 && d.tools.length === 0) {
      say(
        "Didn't find a service here (Node, Go, Cloudflare, Python, Terraform for AWS, or an iOS, Android, Flutter or browser-extension app).",
      );
      say(
        "Run this from the root of your repo, or add Pagerless by hand: npm i pagerless, then import 'pagerless/auto'.",
      );
      return 1;
    }
    const hasVercel = !args.dryRun && (await run.has("vercel"));
    const plan = buildPlan(deps.repo, d, {
      caps,
      projectName: project?.name ?? args.project ?? deps.repoName,
      hasVercel,
      install: args.install,
      toolsPage: `${api.base}/apps${project ? `/${encodeURIComponent(project.id)}/tools` : ""}`,
    });
    const showPlan = () => {
      say(renderPlan(plan, s));
      const diff = renderDiff(plan, s);
      if (diff) {
        say(s.bold(`Changes (${plan.change.edits.length} file${plan.change.edits.length === 1 ? "" : "s"})`));
        term.out(diff);
        say();
      }
    };

    if (args.dryRun) {
      showPlan();
      say(s.dim("Dry run: nothing was changed and nothing was sent. Run without --dry-run to sign in and apply."));
      return 0;
    }
    plan.cloudflareConnected = await cloudflareAllConnected(api, plan, project);

    const env: KeyEnv = { endpoint: caps?.eventsUrl ?? null, awsProfile: args.awsProfile };
    // No --aws-profile: find the profile that reaches the account the Terraform deploys to.
    const needsAws = [...plan.keys.map((k) => k.target), ...plan.alarms].some(
      (t) => t.kind === "ssm" || t.kind === "sns",
    );
    if (needsAws && !args.awsProfile && (await run.has("aws"))) {
      const auth = await pickAwsAuth(run, awsTarget(deps.repo, d.tfDir));
      if (auth.state === "profile") {
        env.awsProfile = auth.profile;
        say(`${s.green("✓")} AWS: profile ${auth.profile} (account ${auth.account})`);
      } else if (auth.state === "none") say(`${s.amber("!")} AWS: ${auth.why}`);
    }
    const missing = await missingKeys(plan, run, deps.files, env);
    // An earlier run's edits still uncommitted (one without the PR step, or one that stopped) go in this PR.
    const owned = args.pr ? await ownedByConnect(run, deps.repo, plan) : [];
    if (plan.change.edits.length === 0 && missing.length === 0 && owned.length === 0) {
      // A rerun with nothing to do: one line, not the whole plan again.
      const r = await report(api, plan, project);
      say(`${s.green("✓")} Already connected: ${connectedLine(r).replace(/^Connected /, "")}. Nothing to change.`);
      return 0;
    }
    showPlan();
    if (!args.yes) {
      if (!term.interactive) {
        say("Not a terminal, so not applying. Rerun with --yes to apply without asking.");
        return 1;
      }
      if (!(await term.confirm("Apply these changes?", true))) {
        say("Nothing changed.");
        return 0;
      }
    }

    const editPaths = plan.change.edits.map((e) => e.path);
    const branch = args.pr ? await startBranch(run, editPaths, owned, editPaths.length > 0 || owned.length > 0) : null;
    if (branch && !("skip" in branch))
      say(`${s.green("✓")} ${branch.created ? "On a new branch" : "On branch"}: ${branch.branch}`);

    for (const e of plan.change.edits) deps.files.write(e.path, e.after);
    say(`${s.green("✓")} Edited ${plan.change.edits.length} file${plan.change.edits.length === 1 ? "" : "s"}`);

    const placements = await placeKeys(api, project, missing, run, deps.files, env, term);
    for (const p of placements) {
      const mark = p.state === "placed" ? s.green("✓") : p.state === "failed" ? s.red("✗") : s.dim("·");
      say(`${mark} Key → ${p.detail}`);
    }

    for (const c of plan.installs) {
      const r = await run.run(c.cmd, c.args, { cwd: c.cwd });
      const where = c.cwd === "." ? "" : ` (${c.cwd})`;
      if (r.code === 0) say(`${s.green("✓")} ${c.cmd} ${c.args.join(" ")}${where}`);
      else
        say(
          `${s.red("✗")} ${c.cmd} ${c.args.join(" ")}${where}: ${lastLine(r.stderr)}. Run it yourself, then you're done.`,
        );
    }

    // A PR that doesn't build never opens: build what changed with the repo's own tools first.
    const broken: string[] = [];
    for (const c of plan.checks) {
      if (c.cmd === "terraform" && !(await run.has("terraform"))) continue;
      const r = await run.run(c.cmd, c.args, { cwd: c.cwd });
      const where = c.cwd === "." ? "" : ` (${c.cwd})`;
      if (r.code === 0) say(`${s.green("✓")} ${c.why}${where}`);
      else {
        broken.push(`${c.why}${where}`);
        say(`${s.red("✗")} ${c.why}${where}: ${lastLine(r.stderr || r.stdout)}`);
      }
    }

    await connectHosts(api, plan, project, caps, args, term, s);

    if (branch && !("quiet" in branch && branch.quiet)) {
      const pr: PrResult =
        "skip" in branch
          ? { state: "skipped", why: branch.skip }
          : broken.length > 0
            ? { state: "skipped", why: `${broken.join(", ")} failed, so nothing was committed` }
            : await commitAndOpenPr(run, branch, {
                editPaths: [...new Set([...editPaths, ...owned])],
                secretPaths: plan.keys.flatMap((k) => (k.target.kind === "env-file" ? [k.target.path] : [])),
                publicPaths: plan.keys.flatMap((k) =>
                  k.target.kind === "build-env" && onlyClientKeys(deps.files.read(k.target.path))
                    ? [k.target.path]
                    : [],
                ),
                title: "Connect to Pagerless",
                body: prBody(plan),
                // One question, default no, never under --yes: the hook belongs to the repo's owners.
                skipHook:
                  term.interactive && !args.yes
                    ? (why) =>
                        term.confirm(
                          `Your commit hook stopped the commit (${why}). Commit connect's changes without it? Your CI still checks the PR.`,
                          false,
                        )
                    : undefined,
              });
      if (pr.state === "opened") say(`${s.green("✓")} Pull request: ${pr.url}`);
      else if (pr.state === "committed")
        say(`${s.amber("·")} Committed on ${pr.branch}, no pull request yet: ${pr.why}`);
      else say(`${s.dim("·")} No pull request: ${pr.why}. Review the edits with git diff.`);
    }

    const r = await report(api, plan, project);
    say();
    say(s.bold(`${connectedLine(r)}.`));
    const next = nextSteps(plan, placements.filter((p) => p.state === "placed").length);
    if (next.length === 0) say("  Nothing to deploy: everything was already in place.");
    for (const line of next) say(`  ${line}`);
    if (placements.some((p) => p.state === "failed")) {
      say(
        s.amber("Some keys weren't placed (see ✗ above). Fix that, then run connect again: it only does what's left."),
      );
      return 1;
    }
    return 0;
  } catch (e) {
    if (e instanceof CliApiError) {
      term.err(`${s.red("✗")} ${e.message}\n`);
      return 1;
    }
    throw e;
  }
}

/** An earlier connect pinned an earlier version ("pagerless": "^0.2.0"): still connect's own change. */
function sameIgnoringVersion(a: string | null, b: string): boolean {
  const norm = (t: string) => t.replace(/("pagerless"\s*:\s*")[~^]?\d+\.\d+\.\d+(")/g, "$1*$2");
  return a !== null && norm(a) === norm(b);
}

const LOCKFILE = /(^|\/)(package-lock\.json|pnpm-lock\.yaml|yarn\.lock|go\.mod|go\.sum|go\.work\.sum)$/;
const dirOf = (p: string) => (p.includes("/") ? p.slice(0, p.lastIndexOf("/")) : ".");

/**
 * Uncommitted files whose every change is connect's own: running connect on the last commit gives
 * exactly what's on disk (after this run's edits). Plus the lockfiles its installs changed next to them.
 * Anything with a change of the person's own fails the comparison and stays out.
 */
export async function ownedByConnect(run: Runner, repo: Repo, plan: Plan): Promise<string[]> {
  if (!(await isGitRepo(run))) return [];
  const dirty = [...(await dirtyPaths(run))];
  if (dirty.length === 0) return [];
  const head = new Map<string, string | null>();
  for (const p of dirty) head.set(p, await headVersion(run, p));
  const base: Repo = {
    files: repo.files.filter((f) => !(head.has(f) && head.get(f) === null)),
    read: (p) => (head.has(p) ? (head.get(p) ?? null) : repo.read(p)),
  };
  const fromHead = changes(base, detect(base, plan.detection.repoName), {
    projectSlug: plan.projectSlug,
    snsEndpoint: plan.snsEndpoint,
  }).edits;
  const planned = new Map(plan.change.edits.map((e) => [e.path, e.after]));
  const owned = fromHead
    .filter((e) => dirty.includes(e.path) || planned.has(e.path))
    .filter((e) => sameIgnoringVersion(planned.get(e.path) ?? repo.read(e.path), e.after))
    .map((e) => e.path);
  if (owned.length === 0) return [];
  const dirs = new Set([".", ...owned.map(dirOf)]);
  return [...new Set([...owned, ...dirty.filter((p) => LOCKFILE.test(p) && dirs.has(dirOf(p)))])];
}

/** Every line is NAME=pl_pub_…: safe to commit even where .gitignore says .env.* (it ships in the app). */
export function onlyClientKeys(text: string | null): boolean {
  const lines = (text ?? "").split("\n").filter((l) => l.trim() !== "");
  return lines.length > 0 && lines.every((l) => /^[A-Z][A-Z0-9_]*=pl_pub_[0-9a-f]{32}$/.test(l));
}

function lastLine(t: string): string {
  return t.trim().split("\n").at(-1)?.slice(0, 200) ?? "failed";
}

async function signIn(
  api: CliApi,
  args: ConnectArgs,
  deps: ConnectDeps,
  term: Term,
  s: ReturnType<typeof style>,
): Promise<{ token: string; account: string } | null> {
  const start = await api.authorize({
    client: { name: "pagerless-cli", version: SDK_VERSION },
    host: deps.hostname.slice(0, 100) || null,
    repo: deps.repoName.slice(0, 100) || null,
  });
  term.out(`Sign in: ${s.bold(start.verifyUrl)}\n`);
  term.out(`Check the page shows ${s.bold(start.userCode)}, then Allow with your passkey.\n`);
  if (args.open && term.interactive) await term.open(start.verifyUrl);
  let interval = start.interval * 1000;
  const deadline = start.expiresIn * 1000;
  let waited = 0;
  while (waited <= deadline) {
    await deps.sleep(interval);
    waited += interval;
    const r = await api.poll(start.pollToken);
    if (r.status === "approved") return { token: r.token, account: r.account.name };
    if (r.status === "slow_down") interval = r.interval * 1000;
    else if (r.status === "denied") {
      term.out("Denied on the page. Nothing was changed.\n");
      return null;
    } else if (r.status === "expired" || r.status === "used") break;
  }
  term.out("The code expired. Run npx pagerless connect again.\n");
  return null;
}

async function chooseProject(api: CliApi, name: string, term: Term, s: ReturnType<typeof style>) {
  const list = await api.projects();
  const same = list.find((p) => p.name.toLowerCase() === name.toLowerCase());
  if (same) return same;
  try {
    return await api.createProject(name);
  } catch (e) {
    if (!(e instanceof CliApiError) || e.code !== "plan_limit" || list.length === 0) throw e;
    // Free plan full: use an existing app rather than stop.
    const first = list[0] as { id: string; name: string };
    term.out(`${s.amber("!")} ${e.message} Using "${first.name}" instead (pass --project to choose).\n`);
    return first;
  }
}

async function missingKeys(plan: Plan, run: Runner, files: Files, env: KeyEnv) {
  const seen = new Set<string>();
  const out: Plan["keys"][number]["target"][] = [];
  for (const target of [...plan.keys.map((k) => k.target), ...plan.alarms]) {
    const id = targetId(target);
    if (seen.has(id) || target.kind === "none") continue;
    seen.add(id);
    if (!(await hasKey(target, run, files, env))) out.push(target);
  }
  return out;
}

/** One new key for whatever is missing a key; nothing minted when everything already has one. */
async function placeKeys(
  api: CliApi,
  project: { id: string } | null,
  targets: Plan["keys"][number]["target"][],
  run: Runner,
  files: Files,
  env: KeyEnv,
  term: ReturnType<typeof redacting>,
): Promise<Placement[]> {
  if (targets.length === 0 || !project) return [];
  const out: Placement[] = [];
  // Servers get one secret key; apps on people's devices get one publishable client key.
  for (const kind of ["server", "client"] as const) {
    const isClient = (t: (typeof targets)[number]) => t.kind === "in-code" || t.kind === "build-env";
    const mine = targets.filter((t) => isClient(t) === (kind === "client"));
    if (mine.length === 0) continue;
    const { key } = await api.mintKey(project.id, kind);
    term.hide(key);
    for (const t of mine) out.push(await placeKey(t, key, run, files, env));
  }
  return out;
}

/** Cloudflare: a token page with Workers/Pages edit filled in. AWS: CloudFormation quick-create. Clicks stay the person's. */
async function connectHosts(
  api: CliApi,
  plan: Plan,
  project: { id: string } | null,
  caps: CliCapabilities | null,
  args: ConnectArgs,
  term: ReturnType<typeof redacting>,
  s: ReturnType<typeof style>,
): Promise<void> {
  const say = (t: string) => term.out(`${t}\n`);
  const cfResource = (u: (typeof plan.detection.units)[number]) =>
    u.deploy.kind === "cloudflare-worker"
      ? u.deploy.name
      : u.deploy.kind === "cloudflare-pages"
        ? u.deploy.project
        : u.name;
  // Already connected ones are done: a rerun asks only for what's missing (it asked again in 0.2.1).
  const have = project
    ? new Set(
        (await api.connections(project.id).catch(() => []))
          .filter((c) => c.hostId === "cloudflare")
          .map((c) => c.resource),
      )
    : new Set<string>();
  const cf = plan.detection.units.filter(
    (u) => (u.deploy.kind === "cloudflare-worker" || u.deploy.kind === "cloudflare-pages") && !have.has(cfResource(u)),
  );
  if (cf.length > 0 && project && term.interactive && !args.yes) {
    if (
      await term.confirm("Let Pagerless undo a bad Cloudflare deploy? Opens a token page, you paste the token.", true)
    ) {
      const url = cloudflareTokenUrl();
      say(`  ${url}`);
      if (args.open) await term.open(url);
      const pasted = await term.secret("  Paste the token (hidden): ");
      if (pasted) {
        term.hide(pasted);
        for (const u of cf) {
          await api.connectHost({
            projectId: project.id,
            hostId: "cloudflare",
            resource: cfResource(u),
            accessToken: pasted,
          });
        }
        say(`${s.green("✓")} Cloudflare connected for ${cf.length} service${cf.length === 1 ? "" : "s"}`);
      }
    }
  } else if (cf.length > 0) {
    say(`${s.dim("·")} Cloudflare undo: rerun connect in a terminal (without --yes) to add a token`);
  }
  const awsUnits = plan.detection.ecs.length > 0 || plan.detection.units.some((u) => u.deploy.kind === "lambda");
  if (awsUnits && caps?.awsRole) {
    const url = awsQuickCreateUrl(caps.awsRole, plan.detection.awsRegion);
    say(`${s.dim("·")} AWS undo: create the role with one click (your AWS account, your click):`);
    say(`  ${url}`);
    if (args.open && term.interactive && !args.yes) await term.open(url);
  }
}

export function cloudflareTokenUrl(): string {
  const perms = JSON.stringify([
    { key: "workers_scripts", type: "edit" },
    { key: "page", type: "edit" },
  ]);
  return `https://dash.cloudflare.com/profile/api-tokens?permissionGroupKeys=${encodeURIComponent(perms)}&name=${encodeURIComponent("Pagerless undo")}&accountId=*&zoneId=all`;
}

export function awsQuickCreateUrl(role: NonNullable<CliCapabilities["awsRole"]>, region: string | null): string {
  const q = new URLSearchParams({
    templateURL: role.templateUrl,
    stackName: "pagerless-undo",
    param_ExternalId: role.externalId,
    param_PagerlessPrincipal: role.principalArn,
  });
  const r = region ?? "us-east-1";
  return `https://${r}.console.aws.amazon.com/cloudformation/home?region=${r}#/stacks/quickcreate?${q.toString()}`;
}

async function report(api: CliApi, plan: Plan, project: { id: string } | null): Promise<CliReport> {
  const r = buildReport(plan, project?.id ?? "local");
  if (project) await api.report(r);
  return r;
}

/** The report's body (POST /v1/cli/report): names only, never keys. */
export function buildReport(plan: Plan, projectId: string): CliReport {
  const d = plan.detection;
  return {
    projectId,
    units: d.units.slice(0, 100).map((u) => {
      // The report's runtimes predate Bun and Deno (and servers still check them): they go as node,
      // with the runtime in the framework label.
      const rt = u.runtime;
      // Apps on people's devices too, until the report's runtimes name them: "swift (swiftui)".
      if (isDevice(rt))
        return {
          name: u.name.slice(0, 100),
          runtime: "node",
          framework: `${rt} (${u.framework ?? rt})`.slice(0, 100),
          deploy: reportDeploy(u),
        };
      const js = rt === "bun" || rt === "deno";
      const framework = js ? `${rt}${u.framework && u.framework !== rt ? ` (${u.framework})` : ""}` : u.framework;
      return {
        name: u.name.slice(0, 100),
        runtime: rt === "bun" || rt === "deno" ? "node" : rt,
        framework: framework?.slice(0, 100) ?? null,
        deploy: reportDeploy(u),
      };
    }),
    services: d.units.length,
    alarms: plan.alarms.length > 0 ? alarmCount(d).n : 0,
    jobs: d.jobs.length,
  };
}

/**
 * Where a unit runs and the names it has there (ECS service, task family and container; Lambda
 * functions; Worker; Pages project), so signals that arrive under those names belong to it.
 * Only names the server accepts: literal, at most 100 characters, no control characters or <>, 20 at most.
 */
export function reportDeploy(u: Unit): CliDeploy {
  const d = u.deploy;
  const raw =
    d.kind === "ecs"
      ? d.names
      : d.kind === "lambda"
        ? d.functions
        : d.kind === "cloudflare-worker"
          ? [d.name]
          : d.kind === "cloudflare-pages"
            ? [d.project]
            : [];
  const names: string[] = [];
  for (const r of raw) {
    const n = r.trim();
    if (!n || n.length > 100 || n.includes("${") || !/^[^\p{Cc}<>]*$/u.test(n) || names.includes(n)) continue;
    names.push(n);
  }
  return { kind: d.kind, names: names.slice(0, 20) };
}

/** What the person does next: their usual deploys. */
/** The PR description: what changed and why, what's left. Never a key: keys live in secret stores. */
export function prBody(plan: Plan): string {
  const edits = plan.change.edits.map((e) => `- \`${e.path}\`: ${e.why}`);
  const next = nextSteps(plan).map((l) => `- ${l}`);
  return [
    "Made by `npx pagerless connect`: every service here now tells Pagerless when it breaks.",
    "",
    "## Changes",
    ...edits,
    "",
    "Keys aren't in this PR: they were put in your secret stores (Workers secrets, SSM and the like).",
    ...(next.length > 0 ? ["", "## After merging", ...next] : []),
  ].join("\n");
}

/** Every Cloudflare service already has undo access (asked of the server; unsure is false). */
async function cloudflareAllConnected(api: CliApi, plan: Plan, project: { id: string } | null): Promise<boolean> {
  const cf = plan.detection.units.filter(
    (u) => u.deploy.kind === "cloudflare-worker" || u.deploy.kind === "cloudflare-pages",
  );
  if (!project || cf.length === 0) return false;
  const have = new Set(
    (await api.connections(project.id).catch(() => [])).filter((c) => c.hostId === "cloudflare").map((c) => c.resource),
  );
  return cf.every((u) =>
    have.has(
      u.deploy.kind === "cloudflare-worker"
        ? u.deploy.name
        : u.deploy.kind === "cloudflare-pages"
          ? u.deploy.project
          : u.name,
    ),
  );
}

/** `placed`: keys this run put somewhere new (null in the PR body, written before keys are placed). */
export function nextSteps(plan: Plan, placed: number | null = null): string[] {
  const d = plan.detection;
  const out: string[] = [];
  // Nothing edited and no key newly placed: nothing to merge or deploy (it said "Run make deploy" anyway).
  if (plan.change.edits.length === 0 && placed === 0) return [];
  const tf = plan.change.edits.some((e) => e.path.endsWith(".tf"));
  const deploy = plan.deploy ? `run ${plan.deploy}` : "deploy as usual";
  const lit = "Your setup screen lights up when the first service checks in.";
  if (tf && d.tfDir) out.push(`After merging: terraform apply in ${d.tfDir}/ (gives ECS its key), then ${deploy}.`);
  else if (plan.change.edits.length > 0) out.push(`After merging: ${deploy}.`);
  const keys = [...new Set(plan.keys.map((k) => keyWhere(k.target)))];
  if (keys.length > 0 && out.length === 0)
    out.push(`${deploy[0]?.toUpperCase()}${deploy.slice(1)} so services pick up their new key.`);
  if (out.length > 0) out.push(lit);
  return out;
}
