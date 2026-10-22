import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Logger } from "@pagerless/dev-kit";
import { z } from "zod";

/**
 * Forwards dev pushes to the iOS Simulator with `xcrun simctl push booted <bundleId> <file>`.
 * Android pushes are logged (FCM on an emulator is a separate path). Every push is kept in a
 * ring buffer (last 100) so e2e can assert what the phone would have received.
 */

export const PushRequest = z.object({
  platform: z.enum(["ios", "android"]),
  deviceToken: z.string().min(1).max(512),
  /** APNs payload for iOS (must carry an `aps` object); FCM-style data for Android. */
  payload: z.record(z.string(), z.unknown()),
});
export type PushRequest = z.infer<typeof PushRequest>;

export type PushStatus = "delivered" | "skipped_no_simulator" | "skipped_no_xcrun" | "failed" | "logged";

export type PushRecord = {
  id: string;
  at: number;
  platform: PushRequest["platform"];
  deviceToken: string;
  payload: Record<string, unknown>;
  status: PushStatus;
  detail: string;
};

export type ExecResult = { code: number; stdout: string; stderr: string };
/** Runs a command without a shell (argv only), so payload content can never be interpreted. */
export type Exec = (file: string, args: string[]) => Promise<ExecResult>;

export type BridgeDeps = {
  exec: Exec;
  bundleId: string;
  now: () => number;
  id: () => string;
  log: Logger;
  /** Overridable for tests. */
  writePayload?: (json: string) => Promise<{ path: string; cleanup: () => Promise<void> }>;
};

const MAX_KEEP = 100;

async function tempPayload(json: string): Promise<{ path: string; cleanup: () => Promise<void> }> {
  const dir = await mkdtemp(join(tmpdir(), "pl-push-"));
  const path = join(dir, "payload.apns");
  await writeFile(path, json);
  return { path, cleanup: () => rm(dir, { recursive: true, force: true }) };
}

export class InvalidPayload extends Error {}

export class Bridge {
  readonly pushes: PushRecord[] = [];

  constructor(private readonly d: BridgeDeps) {}

  async push(req: PushRequest): Promise<PushRecord> {
    if (req.platform === "ios") {
      const aps = req.payload.aps;
      if (typeof aps !== "object" || aps === null || Array.isArray(aps)) {
        throw new InvalidPayload("iOS payload must contain an 'aps' object");
      }
    }
    const { status, detail } = req.platform === "ios" ? await this.toSimulator(req.payload) : this.logAndroid(req);
    const rec: PushRecord = {
      id: this.d.id(),
      at: this.d.now(),
      platform: req.platform,
      deviceToken: req.deviceToken,
      payload: req.payload,
      status,
      detail,
    };
    this.pushes.push(rec);
    if (this.pushes.length > MAX_KEEP) this.pushes.splice(0, this.pushes.length - MAX_KEEP);
    return rec;
  }

  clear(): void {
    this.pushes.length = 0;
  }

  /** True when at least one Simulator is booted; null when xcrun is unavailable (not a Mac / no Xcode). */
  async simulatorBooted(): Promise<boolean | null> {
    let r: ExecResult;
    try {
      r = await this.d.exec("xcrun", ["simctl", "list", "devices", "booted", "-j"]);
    } catch {
      return null;
    }
    if (r.code !== 0) return null;
    try {
      const parsed = JSON.parse(r.stdout) as { devices?: Record<string, Array<{ state?: string }>> };
      return Object.values(parsed.devices ?? {}).some((list) => list.some((d) => d.state === "Booted"));
    } catch {
      return null;
    }
  }

  private async toSimulator(payload: Record<string, unknown>): Promise<{ status: PushStatus; detail: string }> {
    const booted = await this.simulatorBooted();
    if (booted === null) {
      this.d.log("push skipped: xcrun simctl is not available on this machine (kept for e2e)");
      return { status: "skipped_no_xcrun", detail: "xcrun simctl not available" };
    }
    if (!booted) {
      this.d.log("push skipped: no iOS Simulator is booted (boot one in Xcode to see it; kept for e2e)");
      return { status: "skipped_no_simulator", detail: "No booted Simulator" };
    }
    const file = await (this.d.writePayload ?? tempPayload)(JSON.stringify(payload));
    try {
      const r = await this.d.exec("xcrun", ["simctl", "push", "booted", this.d.bundleId, file.path]);
      if (r.code !== 0) {
        const detail = (r.stderr || r.stdout).trim().slice(0, 500) || `exit ${r.code}`;
        this.d.log("ERROR simctl push failed", { bundleId: this.d.bundleId, detail });
        return { status: "failed", detail };
      }
      this.d.log("push delivered to Simulator", { bundleId: this.d.bundleId });
      return { status: "delivered", detail: r.stdout.trim().slice(0, 500) };
    } finally {
      await file.cleanup();
    }
  }

  private logAndroid(req: PushRequest): { status: PushStatus; detail: string } {
    this.d.log("android push (logged only)", {
      deviceToken: `${req.deviceToken.slice(0, 8)}…`,
      keys: Object.keys(req.payload),
    });
    return { status: "logged", detail: "Android pushes are logged in dev" };
  }
}
