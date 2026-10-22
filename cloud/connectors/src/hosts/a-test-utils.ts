import type { ConnectorContext } from "@pagerless/schema";

/** Test-only: a scripted fetch that records every call. Not exported from the package index. */
export type RecordedCall = { method: string; url: string; headers: Record<string, string>; body: unknown };

export type Reply = { status?: number; body?: unknown; headers?: Record<string, string> } | Error;

export function mockFetch(replies: Reply[]): { fetch: typeof fetch; calls: RecordedCall[] } {
  const calls: RecordedCall[] = [];
  const queue = [...replies];
  const fn = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const headers: Record<string, string> = {};
    new Headers(init?.headers).forEach((v, k) => {
      headers[k] = v;
    });
    const rawBody = init?.body;
    let body: unknown;
    if (typeof rawBody === "string") {
      try {
        body = JSON.parse(rawBody);
      } catch {
        body = rawBody;
      }
    }
    calls.push({ method: init?.method ?? "GET", url: String(input), headers, body });
    const reply = queue.shift();
    if (!reply) throw new Error(`unexpected request: ${init?.method ?? "GET"} ${String(input)}`);
    if (reply instanceof Error) throw reply;
    const status = reply.status ?? 200;
    const text =
      reply.body === undefined ? null : typeof reply.body === "string" ? reply.body : JSON.stringify(reply.body);
    return new Response(status === 204 ? null : text, { status, headers: reply.headers });
  };
  return { fetch: fn as typeof fetch, calls };
}

export function ctxWith(replies: Reply[], accessToken = "tok_test"): { ctx: ConnectorContext; calls: RecordedCall[] } {
  const { fetch, calls } = mockFetch(replies);
  return { ctx: { accessToken, fetch, now: () => Date.UTC(2026, 9, 22, 3, 10) }, calls };
}
