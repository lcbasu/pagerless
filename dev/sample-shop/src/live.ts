import type { Logger } from "@pagerless/dev-kit";
import { z } from "zod";

export const LiveDeployment = z.object({
  projectId: z.string(),
  id: z.string(),
  label: z.string(),
  buggy: z.boolean(),
});
export type LiveDeployment = z.infer<typeof LiveDeployment>;

export class HostUnreachable extends Error {}

/**
 * Which build is the shop "running"? On a real host the code itself changes on deploy; here the
 * shop asks fake-host which deployment is live and behaves accordingly. Cached for `ttlMs` so a
 * traffic burst doesn't hammer the host; on a failed refresh the last known answer is kept and the
 * failure is logged. With no answer at all, checkout fails loudly rather than guessing.
 */
export class LiveWatcher {
  private cached: { at: number; value: LiveDeployment } | null = null;
  private inflight: Promise<LiveDeployment> | null = null;

  constructor(
    private readonly d: {
      hostUrl: string;
      projectId: string | null;
      fetch: typeof fetch;
      now: () => number;
      log: Logger;
      ttlMs?: number;
    },
  ) {}

  async get(): Promise<LiveDeployment> {
    const ttl = this.d.ttlMs ?? 1000;
    if (this.cached && this.d.now() - this.cached.at < ttl) return this.cached.value;
    this.inflight ??= this.refresh().finally(() => {
      this.inflight = null;
    });
    return this.inflight;
  }

  private async refresh(): Promise<LiveDeployment> {
    const u = new URL("/_control/live", this.d.hostUrl);
    if (this.d.projectId) u.searchParams.set("projectId", this.d.projectId);
    try {
      const res = await this.d.fetch(u);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const value = LiveDeployment.parse(await res.json());
      if (this.cached && this.cached.value.id !== value.id) {
        this.d.log("live deployment changed", { from: this.cached.value.label, to: value.label });
      }
      this.cached = { at: this.d.now(), value };
      return value;
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      if (this.cached) {
        this.d.log("ERROR fake-host refresh failed; keeping last known deployment", { error: msg });
        return this.cached.value;
      }
      throw new HostUnreachable(`Cannot reach fake-host at ${this.d.hostUrl}: ${msg}`);
    }
  }
}
