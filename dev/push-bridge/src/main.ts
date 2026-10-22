import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { envInt, listen, logger, toServer } from "@pagerless/dev-kit";
import { buildApp } from "./app.js";
import { Bridge, type Exec } from "./bridge.js";

const log = logger("push-bridge");
const port = envInt("PUSH_BRIDGE_PORT", 3400);
const bundleId = process.env.PUSH_BRIDGE_IOS_BUNDLE_ID ?? "dev.pagerless.app";

const exec: Exec = (file, args) =>
  new Promise((resolve, reject) => {
    execFile(file, args, { timeout: 15_000 }, (err, stdout, stderr) => {
      if (err && (err as NodeJS.ErrnoException).code === "ENOENT") return reject(err);
      const code = err ? (typeof err.code === "number" ? err.code : 1) : 0;
      resolve({ code, stdout: String(stdout), stderr: String(stderr) });
    });
  });

const bridge = new Bridge({ exec, bundleId, now: Date.now, id: () => `psh_${randomBytes(8).toString("hex")}`, log });
const bound = await listen(toServer(buildApp(bridge), log), port);
const booted = await bridge.simulatorBooted();
log(
  `listening on http://localhost:${bound} (iOS bundle ${bundleId}; Simulator: ${booted === null ? "xcrun unavailable" : booted ? "booted" : "none booted"})`,
);
