import react from "@vitejs/plugin-react";
import { defineConfig } from "vitest/config";
import { aasaPlugin } from "./src/lib/aasa";

/** Local api (cloud/api via wrangler dev). The web app only talks to it through /v1 and /mcp. */
const API = process.env.PAGERLESS_API_URL ?? "http://localhost:8787";

export default defineConfig({
  // iOS universal links and passkeys: PAGERLESS_IOS_APP_ID = "<team id>.<bundle id>" at build time.
  plugins: [react(), aasaPlugin(process.env.PAGERLESS_IOS_APP_ID || undefined)],
  server: {
    port: 5180,
    strictPort: true,
    proxy: {
      "/v1": { target: API },
      "/mcp": { target: API },
      "/ingest": { target: API },
    },
  },
  preview: { port: 5180, strictPort: true },
  build: { sourcemap: true, target: "es2022" },
  test: {
    environment: "jsdom",
    setupFiles: ["./src/test-setup.ts"],
    css: false,
    env: { TZ: "UTC" },
  },
});
