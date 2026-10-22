import { defineConfig, type UserConfig } from "tsdown";

/**
 * `browser` is the opt-in entry for web pages (window error hooks); `extension` for browser extensions.
 * Two flavours of each entry: a platform-neutral one (Workers, Vercel Edge, browsers) and a Node one
 * that also installs process and diagnostics_channel hooks. package.json "exports" picks by condition.
 * Declarations come from oxc isolated declarations (fast, no type-checker run; tsc checks types).
 */
/**
 * One entry per framework (src/frameworks). Platform-neutral ones also get a `-node` build that
 * starts Pagerless with the Node hooks on import; package.json "exports" picks by condition.
 */
const NEUTRAL_AND_NODE = ["next", "nuxt", "sveltekit", "astro", "remix", "react-router", "hono", "trpc"];
const SINGLE = ["nestjs", "express", "fastify", "koa", "electron", "electron-renderer", "react-native", "react"];

function frameworkEntries(): Record<string, string> {
  const out: Record<string, string> = {};
  for (const n of NEUTRAL_AND_NODE) {
    out[n] = `src/frameworks/${n}.ts`;
    out[`${n}-node`] = `src/frameworks/${n}-node.ts`;
  }
  for (const n of SINGLE) out[n] = `src/frameworks/${n}.ts`;
  return out;
}

const sdk: UserConfig = {
  entry: {
    index: "src/index.ts",
    "index-node": "src/index-node.ts",
    auto: "src/auto.ts",
    "auto-node": "src/auto-node.ts",
    browser: "src/browser.ts",
    extension: "src/extension.ts",
    ...frameworkEntries(),
  },
  format: ["esm", "cjs"],
  target: "es2022",
  platform: "neutral",
  dts: { generator: "oxc" },
  // No source maps in the package: they would ship the commented source (leak check enforces it).
  sourcemap: false,
  clean: true,
  treeshake: true,
  minify: true,
  outputOptions: { exports: "named" },
  // Frameworks the integrations import at runtime are the app's own copy (optional peer dependencies).
  deps: { neverBundle: [/^node:/, /^@nestjs\//, /^react$/] },
};

/**
 * `npx pagerless connect`: Node only, ESM, no declarations. zod and @pagerless/schema are bundled
 * into this entry alone, so the SDK entries above stay dependency-free.
 */
const cli: UserConfig = {
  entry: { cli: "src/cli.ts" },
  format: ["esm"],
  target: "node18",
  platform: "node",
  dts: false,
  sourcemap: false,
  clean: false,
  treeshake: true,
  minify: true,
  // Only the CLI contract (@pagerless/schema/cli) is bundled, never the rest of the schema package.
  deps: { neverBundle: [/^node:/], alwaysBundle: [/^zod/, /^@pagerless\/schema\/cli$/] },
};

const config: UserConfig[] = defineConfig([sdk, cli]);

export default config;
