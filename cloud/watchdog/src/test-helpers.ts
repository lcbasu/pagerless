import type { Fetch } from "./pager.js";

/** Records every outbound request and answers with a per-host status (default 200). */
export class FakeNet {
  readonly requests: Request[] = [];
  readonly bodies: string[] = [];
  status: Record<string, number> = {};
  failHosts = new Set<string>();

  readonly fetch: Fetch = async (input, init) => {
    const req = new Request(input, init);
    this.requests.push(req.clone());
    this.bodies.push(await req.clone().text());
    const host = new URL(req.url).host;
    if (this.failHosts.has(host)) throw new TypeError("network down");
    return new Response("{}", { status: this.status[host] ?? 200 });
  };

  /** Requests whose URL contains `part` (e.g. "/Calls.json", "/Messages.json", "/emails", "/v1/events"). */
  to(part: string): Request[] {
    return this.requests.filter((r) => r.url.includes(part));
  }

  bodiesTo(part: string): string[] {
    return this.requests.flatMap((r, i) => (r.url.includes(part) ? [this.bodies[i] ?? ""] : []));
  }

  clear(): void {
    this.requests.length = 0;
    this.bodies.length = 0;
  }
}

/**
 * Far in the future on purpose: Durable Object alarms run on the real clock, so an alarm armed from a
 * fake clock that is already in the past fires on its own before the test can run it.
 */
export const T0 = Date.UTC(2099, 9, 22, 3, 8, 0);
