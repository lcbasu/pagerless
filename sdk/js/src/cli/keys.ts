import type { Files, Runner } from "./io.js";
import { CLIENT_KEY_RE, CLIENT_KEY_SLOT } from "./langs/index.js";
import type { KeyTarget } from "./plan.js";

/**
 * Puts the key where each service reads it. The key only ever travels on a child process's stdin or
 * into a 0600 file: never in argv (visible in `ps`), never printed, never logged. Each target is
 * checked first, so a rerun leaves a placed key alone and mints nothing.
 */

export type Placement = { target: KeyTarget; state: "placed" | "already" | "failed" | "skipped"; detail: string };

export type KeyEnv = { endpoint: string | null; awsProfile: string | null };

function aws(env: KeyEnv, region: string | null, args: string[]): string[] {
  // The repo's region (from Terraform) wins; else the shell's AWS_REGION / AWS_DEFAULT_REGION, which the
  // AWS CLI reads itself. Regression: proofsource's `region = var.region` left this empty → NoRegion.
  return [...args, ...(region ? ["--region", region] : []), ...(env.awsProfile ? ["--profile", env.awsProfile] : [])];
}

/** A topic's ARN by its name, from the account the AWS CLI is signed in to. */
async function topicArn(t: Extract<KeyTarget, { kind: "sns" }>, run: Runner, env: KeyEnv): Promise<string | null> {
  const r = await run.run(
    "aws",
    aws(env, t.region, ["sns", "list-topics", "--query", "Topics[].TopicArn", "--output", "text"]),
  );
  if (r.code !== 0) return null;
  return r.stdout.split(/\s+/).find((a) => a.endsWith(`:${t.topic}`)) ?? null;
}

/** True when the target already has PAGERLESS_KEY. Unsure (tool missing, not logged in) is false. */
export async function hasKey(t: KeyTarget, run: Runner, files: Files, env: KeyEnv): Promise<boolean> {
  switch (t.kind) {
    case "wrangler": {
      const r = await run.run("npx", ["--yes", "wrangler", "secret", "list", "--name", t.worker, "--format", "json"], {
        cwd: t.dir,
      });
      return r.code === 0 && /"name"\s*:\s*"PAGERLESS_KEY"/.test(r.stdout);
    }
    case "wrangler-pages": {
      const r = await run.run("npx", ["--yes", "wrangler", "pages", "secret", "list", "--project-name", t.project], {
        cwd: t.dir,
      });
      // A Pages project that isn't in this Cloudflare account has nothing to place: not "missing", or every
      // rerun would ask "Apply these changes?" for a key it then skips (proofsource's obility-site).
      if (r.code !== 0 && /does not exist|project not found/i.test(`${r.stderr}\n${r.stdout}`)) return true;
      return r.code === 0 && /\bPAGERLESS_KEY\b/.test(r.stdout);
    }
    case "ssm": {
      const r = await run.run(
        "aws",
        aws(env, t.region, [
          "ssm",
          "describe-parameters",
          "--parameter-filters",
          `Key=Name,Values=${t.name}`,
          "--query",
          "Parameters[].Name",
          "--output",
          "text",
        ]),
      );
      return r.code === 0 && r.stdout.trim() === t.name;
    }
    case "vercel": {
      const r = await run.run("vercel", ["env", "ls", "production"], { cwd: t.dir });
      return r.code === 0 && /\bPAGERLESS_KEY\b/.test(r.stdout);
    }
    case "sns": {
      const arn = await topicArn(t, run, env);
      if (!arn) return false;
      const r = await run.run(
        "aws",
        aws(env, t.region, [
          "sns",
          "list-subscriptions-by-topic",
          "--topic-arn",
          arn,
          "--query",
          "Subscriptions[].Endpoint",
          "--output",
          "text",
        ]),
      );
      return r.code === 0 && r.stdout.includes(new URL(t.endpoint).host) && r.stdout.includes("/v1/aws/sns");
    }
    case "env-file":
      return /^PAGERLESS_KEY=\S+/m.test(files.read(t.path) ?? "");
    case "in-code":
      return CLIENT_KEY_RE.test(files.read(t.path) ?? "");
    case "build-env":
      return new RegExp(`^${t.name}=pl_pub_\\S+`, "m").test(files.read(t.path) ?? "");
    case "none":
      return true;
  }
}

/** Sends the key to one target. `detail` is safe to print: it never contains the key. */
export async function placeKey(t: KeyTarget, key: string, run: Runner, files: Files, env: KeyEnv): Promise<Placement> {
  const fail = (what: string, stderr: string): Placement => ({
    target: t,
    state: "failed",
    // Tools can echo their input in errors; the caller's terminal also redacts, this is belt and braces.
    detail: `${what}: ${stderr.split(key).join("[key hidden]").trim().split("\n").slice(-1)[0] ?? "failed"}`,
  });
  switch (t.kind) {
    case "wrangler": {
      const r = await run.run("npx", ["--yes", "wrangler", "secret", "put", "PAGERLESS_KEY", "--name", t.worker], {
        cwd: t.dir,
        input: key,
      });
      if (r.code !== 0) return fail("wrangler secret put", r.stderr);
      if (env.endpoint)
        await run.run("npx", ["--yes", "wrangler", "secret", "put", "PAGERLESS_ENDPOINT", "--name", t.worker], {
          cwd: t.dir,
          input: env.endpoint,
        });
      return { target: t, state: "placed", detail: `wrangler secret on ${t.worker}` };
    }
    case "wrangler-pages": {
      const r = await run.run(
        "npx",
        ["--yes", "wrangler", "pages", "secret", "put", "PAGERLESS_KEY", "--project-name", t.project],
        { cwd: t.dir, input: key },
      );
      if (r.code !== 0) {
        // A Pages project named in the repo but not in this Cloudflare account (another brand, another
        // account, never created): nothing to set, so skip it plainly instead of failing.
        if (/does not exist|project not found/i.test(r.stderr))
          return {
            target: t,
            state: "skipped",
            detail: `Pages project ${t.project} isn't in this Cloudflare account; skipped`,
          };
        return fail("wrangler pages secret put", r.stderr);
      }
      return { target: t, state: "placed", detail: `Pages secret on ${t.project}` };
    }
    case "ssm": {
      // file:///dev/stdin: the AWS CLI reads the value from stdin, so it is never an argument.
      const r = await run.run(
        "aws",
        aws(env, t.region, [
          "ssm",
          "put-parameter",
          "--name",
          t.name,
          "--type",
          "SecureString",
          "--overwrite",
          "--value",
          "file:///dev/stdin",
        ]),
        { input: key },
      );
      if (r.code !== 0) return fail("aws ssm put-parameter", r.stderr);
      return { target: t, state: "placed", detail: `SSM SecureString ${t.name}` };
    }
    case "vercel": {
      const r = await run.run("vercel", ["env", "add", "PAGERLESS_KEY", "production"], { cwd: t.dir, input: key });
      if (r.code !== 0) return fail("vercel env add", r.stderr);
      return { target: t, state: "placed", detail: "Vercel production env" };
    }
    case "sns": {
      const arn = await topicArn(t, run, env);
      if (!arn)
        return {
          target: t,
          state: "failed",
          detail: `SNS topic ${t.topic}: not found in your AWS account (aws sns list-topics)`,
        };
      // The key rides in the subscription URL as basic auth (SNS can't send headers), so the endpoint goes
      // in on stdin like SSM's value. (--cli-input-json from stdin failed: "Permission denied: /dev/stdin".)
      const u = new URL(t.endpoint);
      u.username = "pagerless";
      u.password = key;
      const r = await run.run(
        "aws",
        aws(env, t.region, [
          "sns",
          "subscribe",
          "--topic-arn",
          arn,
          "--protocol",
          "https",
          "--notification-endpoint",
          "file:///dev/stdin",
          "--return-subscription-arn",
        ]),
        { input: u.toString() },
      );
      if (r.code !== 0) return fail(`aws sns subscribe (${t.topic})`, r.stderr);
      return { target: t, state: "placed", detail: `alarms on ${t.topic} → Pagerless` };
    }
    case "env-file": {
      const prev = files.read(t.path) ?? "";
      const lines = [`PAGERLESS_KEY=${key}`, ...(env.endpoint ? [`PAGERLESS_ENDPOINT=${env.endpoint}`] : [])];
      const kept = prev.split("\n").filter((l) => l !== "" && !/^PAGERLESS_(KEY|ENDPOINT)=/.test(l));
      files.write(t.path, `${[...kept, ...lines].join("\n")}\n`, { mode: 0o600 });
      return { target: t, state: "placed", detail: t.path };
    }
    case "in-code": {
      // A client key is publishable (it ships inside the app), so it goes in the code that starts Pagerless.
      const text = files.read(t.path) ?? "";
      if (!text.includes(CLIENT_KEY_SLOT))
        return { target: t, state: "skipped", detail: `${t.path}: put your client key in the Pagerless start call` };
      files.write(t.path, text.split(CLIENT_KEY_SLOT).join(key));
      return { target: t, state: "placed", detail: `client key in ${t.path}` };
    }
    case "build-env": {
      // Only ever a publishable client key: anything here ends up in the browser bundle.
      if (!CLIENT_KEY_RE.test(key))
        return { target: t, state: "failed", detail: `${t.path}: refused a secret key for a browser build` };
      const prev = files.read(t.path) ?? "";
      const kept = prev.split("\n").filter((l) => l !== "" && !l.startsWith(`${t.name}=`));
      files.write(t.path, `${[...kept, `${t.name}=${key}`].join("\n")}\n`);
      return { target: t, state: "placed", detail: `${t.name} in ${t.path} (publishable client key)` };
    }
    case "none":
      return { target: t, state: "skipped", detail: t.why };
  }
}

/** The same place twice (two Workers in one SSM parameter) is one placement. */
export function targetId(t: KeyTarget): string {
  switch (t.kind) {
    case "wrangler":
      return `wrangler:${t.worker}`;
    case "wrangler-pages":
      return `pages:${t.project}`;
    case "ssm":
      return `ssm:${t.name}`;
    case "vercel":
      return `vercel:${t.dir}`;
    case "sns":
      return `sns:${t.topic}`;
    case "env-file":
      return `file:${t.path}`;
    case "in-code":
      return `code:${t.path}`;
    case "build-env":
      return `build-env:${t.path}:${t.name}`;
    case "none":
      return "none";
  }
}
