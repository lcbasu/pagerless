import { defineConfig } from "vitest/config";

// Tests build the whole site into their own folder, so they never clobber dist/ (deploys) or .dev-dist/ (preview).
export default defineConfig({ test: { env: { SITE_OUT: "node_modules/.tmp/test-dist" } } });
