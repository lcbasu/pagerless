import react from "@vitejs/plugin-react";
import { defineConfig } from "vitest/config";

/** Local api (cloud/api via wrangler dev). The web app only talks to it through /v1 and /mcp. */
const API = process.env.PAGERLESS_API_URL ?? "http://localhost:8787";

export default defineConfig({
  plugins: [react()],
  server: {
    port: 5180,
    strictPort: true,
    proxy: {
      "/v1": { target: API },
      "/mcp": { target: API },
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
