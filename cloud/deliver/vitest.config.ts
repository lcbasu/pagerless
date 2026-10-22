import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

/**
 * Two projects: adapter/unit tests in Node (pure request builders, injected fetch and clock), and
 * RPC tests in workerd through a real DELIVER service binding (test/wrangler.jsonc).
 */
export default defineConfig({
  test: {
    projects: [
      { test: { name: "unit", include: ["src/**/*.test.ts"] } },
      {
        plugins: [cloudflareTest({ main: "./test/worker.ts", wrangler: { configPath: "./test/wrangler.jsonc" } })],
        test: { name: "workerd", include: ["test/**/*.test.ts"] },
      },
    ],
  },
});
