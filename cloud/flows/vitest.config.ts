import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

export default defineConfig({
  plugins: [
    cloudflareTest({
      main: "./test/worker.ts",
      wrangler: { configPath: "./test/wrangler.jsonc" },
    }),
  ],
  test: {
    include: ["src/**/*.test.ts", "test/**/*.test.ts"],
    // Workflow tests drive the local Workflows engine (several Durable Object round trips per step).
    // Files share one engine, and an introspection session is per binding, so run files one at a
    // time: a slow test in one file can't hold ESCALATE's session while another file needs it.
    fileParallelism: false,
    // Real waits are gone (disableSleeps; FLOWS_RETRY_DELAY_MS for retry backoff), so what is left is
    // CPU. 5 s is too tight on a busy machine, and one timeout used to cascade (the timed-out test
    // keeps its introspection session), failing every later test in the file.
    testTimeout: 20_000,
  },
});
