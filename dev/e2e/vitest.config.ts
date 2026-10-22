import { defineConfig } from "vitest/config";

/** Unit tests for the harness itself (no stack needed): `pnpm --filter @pagerless/e2e test`. */
export default defineConfig({
  test: { include: ["src/**/*.test.ts"] },
});
