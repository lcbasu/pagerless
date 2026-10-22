import { randomBytes } from "node:crypto";
import { dataFile, envInt, JsonStore, listen, logger, toServer } from "@pagerless/dev-kit";
import { buildApp } from "./app.js";
import { Calls, CallsState } from "./calls.js";
import { DEV_ACCOUNT_SID, DEV_AUTH_TOKEN } from "./dev-account.js";

const log = logger("fake-twilio");
const port = envInt("FAKE_TWILIO_PORT", 3300);

/** FAKE_TWILIO_ACCOUNTS="ACxxx:token,ACyyy:token" */
function parseAccounts(raw: string | undefined): Map<string, string> {
  if (!raw) return new Map([[DEV_ACCOUNT_SID, DEV_AUTH_TOKEN]]);
  const m = new Map<string, string>();
  for (const pair of raw.split(",")) {
    const [sid, token] = pair.trim().split(":");
    if (!sid?.startsWith("AC") || !token) throw new Error(`FAKE_TWILIO_ACCOUNTS entry "${pair}" must be AC...:token`);
    m.set(sid, token);
  }
  return m;
}

const accounts = parseAccounts(process.env.FAKE_TWILIO_ACCOUNTS);
const store = new JsonStore(
  dataFile("fake-twilio.json"),
  () => ({ calls: [], messages: [] }),
  (raw) => CallsState.parse(raw),
);
const calls = new Calls({
  store,
  accounts,
  fetch,
  now: Date.now,
  callSid: () => `CA${randomBytes(16).toString("hex")}`,
  log,
});
const schedule = (job: () => Promise<unknown>) => {
  setTimeout(() => {
    job().catch((e: unknown) => log("ERROR call job crashed", { error: e instanceof Error ? e.stack : String(e) }));
  }, 250);
};

const bound = await listen(toServer(buildApp({ calls, accounts, schedule, log }), log), port);
log(`listening on http://localhost:${bound} (accounts: ${[...accounts.keys()].join(", ")})`);
