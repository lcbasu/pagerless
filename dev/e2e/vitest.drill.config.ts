import { defineConfig } from "vitest/config";

/** make drill: failure drills against the running local stack (make dev). */
export default defineConfig({
  test: {
    include: ["tests/drill.e2e.ts"],
    globalSetup: ["tests/global-setup.ts"],
    fileParallelism: false,
    retry: 0,
    testTimeout: 300_000,
    hookTimeout: 300_000,
    reporters: ["verbose"],
  },
});
