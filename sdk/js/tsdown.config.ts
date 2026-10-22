import { defineConfig, type UserConfig } from "tsdown";

/**
 * `browser` is the opt-in entry for web pages (window error hooks).
 * Two flavours of each entry: a platform-neutral one (Workers, Vercel Edge, browsers) and a Node one
 * that also installs process and diagnostics_channel hooks. package.json "exports" picks by condition.
 * Declarations come from oxc isolated declarations (fast, no type-checker run; tsc checks types).
 */
const config: UserConfig = defineConfig({
  entry: {
    index: "src/index.ts",
    "index-node": "src/index-node.ts",
    auto: "src/auto.ts",
    "auto-node": "src/auto-node.ts",
    browser: "src/browser.ts",
  },
  format: ["esm", "cjs"],
  target: "es2022",
  platform: "neutral",
  dts: { generator: "oxc" },
  sourcemap: true,
  clean: true,
  treeshake: true,
  minify: true,
  outputOptions: { exports: "named" },
  deps: { neverBundle: [/^node:/] },
});

export default config;
