import { describe, expect, it } from "vitest";
import { awsTarget, pickAwsAuth } from "./awsauth.js";
import type { Runner } from "./io.js";
import { memoryRepo } from "./repo.js";

const PROOFSOURCE = memoryRepo({
  Makefile: "PROD_ENV     ?= grovio\nexport PROD_ENV\n",
  "infra/prod/env/grovio.tfvars": 'account_id   = "831926583882"\n',
  "infra/prod/main.tf": "",
});

/** The AWS CLI: which account each profile (or none) signs in to. */
function sts(accounts: Record<string, string>): Runner & { asked: string[] } {
  const asked: string[] = [];
  return {
    asked,
    run: async (_c, args) => {
      const i = args.indexOf("--profile");
      const p = i >= 0 ? (args[i + 1] ?? "") : "(default)";
      asked.push(p);
      const a = accounts[p];
      return a
        ? { code: 0, stdout: `${a}\n`, stderr: "" }
        : { code: 255, stdout: "", stderr: "Unable to locate credentials" };
    },
    has: async () => true,
  };
}

describe("which AWS profile connect uses", () => {
  it("reads the profile and account from the repo (proofsource: PROD_ENV ?= grovio)", () => {
    expect(awsTarget(PROOFSOURCE, "infra/prod")).toEqual({ profiles: ["grovio"], account: "831926583882" });
  });

  it("uses the repo's profile when the shell isn't signed in (was NoCredentials on proofsource)", async () => {
    const run = sts({ grovio: "831926583882" });
    expect(await pickAwsAuth(run, awsTarget(PROOFSOURCE, "infra/prod"))).toEqual({
      state: "profile",
      profile: "grovio",
      account: "831926583882",
    });
  });

  it("never uses credentials for another account", async () => {
    const run = sts({ "(default)": "111111111111", grovio: "222222222222" });
    const r = await pickAwsAuth(run, awsTarget(PROOFSOURCE, "infra/prod"));
    expect(r.state).toBe("none");
  });

  it("keeps the shell's own credentials when they are already in the right account", async () => {
    const run = sts({ "(default)": "831926583882" });
    expect(await pickAwsAuth(run, awsTarget(PROOFSOURCE, "infra/prod"))).toMatchObject({ state: "default" });
    expect(run.asked).toEqual(["(default)"]);
  });
});
