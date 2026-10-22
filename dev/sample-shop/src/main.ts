import { randomBytes } from "node:crypto";
import { envInt, listen, logger, toServer } from "@pagerless/dev-kit";
import { buildApp } from "./app.js";
import { ENV_LOCAL, loadEnvLocal } from "./env.js";
import { LiveWatcher } from "./live.js";
import { createReporter, DEFAULT_ENDPOINT } from "./pagerless.js";

const log = logger("sample-shop");
const loaded = loadEnvLocal();
if (loaded.length) log(`loaded ${loaded.join(", ")} from ${ENV_LOCAL}`);

// The SDK reads these too; set the service name before it loads.
process.env.PAGERLESS_SERVICE ??= "mayas-shop";
process.env.PAGERLESS_ENDPOINT ??= DEFAULT_ENDPOINT;

const port = envInt("SAMPLE_SHOP_PORT", 3100);
const reporter = await createReporter({
  key: process.env.PAGERLESS_KEY ?? null,
  endpoint: process.env.PAGERLESS_ENDPOINT,
  service: process.env.PAGERLESS_SERVICE,
  env: process.env.PAGERLESS_ENV ?? "production",
  fetch,
  now: Date.now,
  log,
});
const live = new LiveWatcher({
  hostUrl: process.env.FAKE_HOST_URL ?? "http://localhost:3200",
  projectId: process.env.FAKE_HOST_PROJECT_ID ?? null,
  fetch,
  now: Date.now,
  log,
});
const { router } = buildApp({
  live,
  reporter,
  rand: Math.random,
  orderId: () => randomBytes(8).toString("hex"),
  now: Date.now,
  log,
});

const server = toServer(router, log);
const bound = await listen(server, port);
log(`listening on http://localhost:${bound} (reporter: ${reporter.mode})`);

for (const sig of ["SIGINT", "SIGTERM"] as const) {
  process.once(sig, () => {
    void reporter.stop().finally(() => process.exit(0));
  });
}
