import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

/**
 * pl-core, pl-deliver and pl-ingest are other packages' Workers. Tests inject in-memory fakes for
 * them (test/harness.ts), so here they only need to exist for the bindings to resolve.
 */
const stub = (extra = "") => ({
  modules: true,
  compatibilityDate: "2026-10-15",
  script: `import { DurableObject } from "cloudflare:workers";
${extra}
export default { fetch() { return new Response("stub", { status: 503 }); } };`,
});

export default defineConfig({
  plugins: [
    cloudflareTest({
      wrangler: { configPath: "./wrangler.jsonc" },
      miniflare: {
        workers: [
          {
            name: "pl-core",
            ...stub("export class AccountDO extends DurableObject {}"),
            durableObjects: { ACCOUNT: "AccountDO" },
          },
          { name: "pl-deliver", ...stub() },
          { name: "pl-ingest", ...stub() },
        ],
      },
    }),
  ],
});
