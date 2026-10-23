import { describe, expect, it } from "vitest";
import type { Files, Runner } from "./io.js";
import { hasKey, placeKey } from "./keys.js";

const env = { endpoint: null, awsProfile: null };
function mem(init: Record<string, string> = {}): Files & { all: Record<string, string> } {
  const all = { ...init };
  return {
    all,
    read: (p) => all[p] ?? null,
    write: (p, t) => {
      all[p] = t;
    },
  };
}
const runner = (code: number, stderr = ""): Runner => ({
  run: async () => ({ code, stdout: "", stderr }),
  has: async () => true,
});

describe("key placement", () => {
  it("skips a Pages project that isn't in this Cloudflare account instead of failing (proofsource: obility-site)", async () => {
    const t = { kind: "wrangler-pages", project: "obility-site", dir: "apps/obility" } as const;
    const p = await placeKey(
      t,
      "pl_live_x",
      runner(1, "✘ [ERROR] Project not found. The specified project name does not match"),
      mem(),
      env,
    );
    expect(p.state).toBe("skipped");
  });

  it("gives a browser build a client key and refuses the secret one", async () => {
    const t = { kind: "build-env", path: "apps/dashboard/.env.production", name: "VITE_PAGERLESS_KEY" } as const;
    const files = mem({ "apps/dashboard/.env.production": "VITE_API=https://api\nVITE_PAGERLESS_KEY=old\n" });
    expect((await placeKey(t, "pl_live_0123456789abcdef", runner(0), files, env)).state).toBe("failed");
    const pub = `pl_pub_${"a".repeat(32)}`;
    expect((await placeKey(t, pub, runner(0), files, env)).state).toBe("placed");
    expect(files.all["apps/dashboard/.env.production"]).toBe(`VITE_API=https://api\nVITE_PAGERLESS_KEY=${pub}\n`);
    expect(await hasKey(t, runner(0), files, env)).toBe(true);
  });
});

describe("onlyClientKeys", () => {
  it("allows only publishable key lines", async () => {
    const { onlyClientKeys } = await import("./connect.js");
    const pub = `pl_pub_${"b".repeat(32)}`;
    expect(onlyClientKeys(`VITE_PAGERLESS_KEY=${pub}\n`)).toBe(true);
    expect(onlyClientKeys(`VITE_PAGERLESS_KEY=${pub}\nVITE_STRIPE_SECRET=sk_live_x\n`)).toBe(false);
    expect(onlyClientKeys("PAGERLESS_KEY=pl_live_abc\n")).toBe(false);
    expect(onlyClientKeys("")).toBe(false);
  });
});

describe("a rerun with nothing left to do (proofsource, 0.2.10)", () => {
  it("doesn't count a Pages project missing from the account as a missing key", async () => {
    const t = { kind: "wrangler-pages", project: "obility-site", dir: "apps/obility" } as const;
    const r: Runner = {
      run: async () => ({
        code: 1,
        stdout: "",
        stderr: "✘ [ERROR] Project not found. The specified project name does not match",
      }),
      has: async () => true,
    };
    expect(await hasKey(t, r, mem(), env)).toBe(true);
  });
});
