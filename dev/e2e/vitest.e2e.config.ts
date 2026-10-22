import { defineConfig } from "vitest/config";

/**
 * make e2e: Maya's night against the running local stack (make dev). One file, steps in order,
 * no retries (a flaky step is a bug to fix, not to hide), generous per-step timeouts.
 */
export default defineConfig({
  test: {
    // Sign-in first (fast, independent), then the night. Both run in one process, one file at a time.
    include: ["tests/auth.e2e.ts", "tests/maya.e2e.ts"],
    sequence: { shuffle: false },
    globalSetup: ["tests/global-setup.ts"],
    fileParallelism: false,
    retry: 0,
    testTimeout: 180_000,
    hookTimeout: 180_000,
    reporters: ["verbose"],
  },
});
