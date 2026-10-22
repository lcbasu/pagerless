import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

// apps/ios is not a pnpm workspace package (it is an Xcode project), so borrow zod from the
// schema package: the fixtures are validated with exactly the zod the contract uses.
export default defineConfig({
  resolve: {
    alias: { zod: fileURLToPath(new URL("../../../packages/schema/node_modules/zod", import.meta.url)) },
  },
  test: { include: ["*.test.ts"] },
});
