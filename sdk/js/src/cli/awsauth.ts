import type { Runner } from "./io.js";
import type { Repo } from "./repo.js";

/**
 * Which AWS CLI profile reaches the account the repo's Terraform deploys to, so nobody has to know to
 * pass --aws-profile. Candidates come from the repo itself (env/<name>.tfvars, `PROD_ENV ?= grovio`,
 * `AWS_PROFILE ?= x` in a Makefile); a profile is used only when `aws sts get-caller-identity` says it
 * is in the expected account, so a profile for another account is never written to.
 */

export type AwsTarget = { profiles: string[]; account: string | null };

/** Pure: profile names the repo points at, and the account its Terraform pins, if any. */
export function awsTarget(repo: Repo, tfDir: string | null): AwsTarget {
  const profiles: string[] = [];
  const add = (p: string | undefined) => {
    if (p && /^[\w.-]{1,64}$/.test(p) && !profiles.includes(p)) profiles.push(p);
  };
  for (const f of repo.files.filter((x) => /(^|\/)(GNU)?[Mm]akefile$|\.mk$/.test(x))) {
    const text = repo.read(f) ?? "";
    for (const m of text.matchAll(/^\s*(?:export\s+)?AWS_PROFILE\s*[?:]?=\s*([\w.-]+)\s*$/gm)) add(m[1]);
    for (const m of text.matchAll(/^\s*(?:export\s+)?PROD_ENV\s*[?:]?=\s*([\w.-]+)\s*$/gm)) add(m[1]);
  }
  const accounts = new Map<string, string>();
  if (tfDir) {
    const prefix = tfDir === "." ? "" : `${tfDir}/`;
    for (const f of repo.files.filter((x) => x.startsWith(prefix) && x.endsWith(".tfvars"))) {
      const name = /(?:^|\/)env\/([\w.-]+)\.tfvars$/.exec(f)?.[1];
      const account = /^\s*account_id\s*=\s*"(\d{12})"/m.exec(repo.read(f) ?? "")?.[1];
      if (name) add(name);
      if (name && account) accounts.set(name, account);
    }
  }
  const first = profiles.find((p) => accounts.has(p));
  return { profiles, account: (first ? accounts.get(first) : [...accounts.values()][0]) ?? null };
}

export type AwsAuth =
  | { state: "default"; account: string }
  | { state: "profile"; profile: string; account: string }
  | { state: "none"; why: string };

async function accountOf(run: Runner, profile: string | null): Promise<string | null> {
  const r = await run.run("aws", [
    "sts",
    "get-caller-identity",
    "--query",
    "Account",
    "--output",
    "text",
    ...(profile ? ["--profile", profile] : []),
  ]);
  const a = r.stdout.trim();
  return r.code === 0 && /^\d{12}$/.test(a) ? a : null;
}

/** The shell's own credentials when they're in the right account, else the repo's profile that is. */
export async function pickAwsAuth(run: Runner, t: AwsTarget): Promise<AwsAuth> {
  const mine = await accountOf(run, null);
  if (mine && (t.account === null || mine === t.account)) return { state: "default", account: mine };
  for (const p of t.profiles) {
    const a = await accountOf(run, p);
    if (a && (t.account === null || a === t.account)) return { state: "profile", profile: p, account: a };
  }
  const want = t.account ? `account ${t.account}` : "your AWS account";
  const hint = t.profiles[0] ? ` (sign in profile ${t.profiles[0]}, or set AWS_PROFILE)` : "";
  return { state: "none", why: `the AWS CLI isn't signed in to ${want}${hint}` };
}
