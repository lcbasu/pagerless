import { randomBytes } from "node:crypto";
import { dataFile, envInt, JsonStore, listen, logger, sleep, toServer } from "@pagerless/dev-kit";
import { buildApp } from "./app.js";
import { HostState, initialState, type Webhook } from "./model.js";
import { WebhookSender } from "./webhooks.js";

const log = logger("fake-host");
const port = envInt("FAKE_HOST_PORT", 3200);
const tokens = (process.env.FAKE_HOST_TOKENS ?? "fake-host-dev-token")
  .split(",")
  .map((t) => t.trim())
  .filter(Boolean);
const envHook: Webhook | null =
  process.env.FAKE_HOST_WEBHOOK_URL && process.env.FAKE_HOST_WEBHOOK_SECRET
    ? { url: process.env.FAKE_HOST_WEBHOOK_URL, secret: process.env.FAKE_HOST_WEBHOOK_SECRET }
    : null;

const ids = {
  deployment: () => `dpl_${randomBytes(12).toString("hex")}`,
  event: () => `evt_${randomBytes(12).toString("hex")}`,
};
const store = new JsonStore(
  dataFile("fake-host.json"),
  () => initialState(Date.now(), ids, envHook),
  (raw) => HostState.parse(raw),
);
const webhooks = new WebhookSender({ fetch, now: Date.now, sleep, log });
const server = toServer(buildApp({ store, webhooks, tokens, now: Date.now, ids, log }), log);

const bound = await listen(server, port);
log(`listening on http://localhost:${bound} (state: ${dataFile("fake-host.json")})`);
