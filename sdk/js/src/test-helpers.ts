import { IngestBatch } from "@pagerless/schema";
import { Client } from "./client.js";
import { type Config, resolveConfig } from "./config.js";
import type { OutgoingEvent, PagerlessOptions } from "./types.js";

export interface Sent {
  url: string;
  headers: Record<string, string>;
  events: OutgoingEvent[];
}

/** A fake ingest endpoint: records batches (validated with the real zod schema) and returns `status`. */
export function fakeIngest(status: number | (() => number | Response) = 202): {
  fetch: typeof fetch;
  sent: Sent[];
  events: () => OutgoingEvent[];
} {
  const sent: Sent[] = [];
  const f = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const body = JSON.parse(String(init?.body)) as unknown;
    const parsed = IngestBatch.parse(body); // throws (→ test failure) on any contract drift
    sent.push({
      url: String(input),
      headers: Object.fromEntries(new Headers(init?.headers).entries()),
      events: parsed.events as OutgoingEvent[],
    });
    const s = typeof status === "function" ? status() : status;
    return s instanceof Response ? s : new Response(null, { status: s });
  };
  return { fetch: f as typeof fetch, sent, events: () => sent.flatMap((s) => s.events) };
}

export interface Clock {
  now: () => number;
  advance: (ms: number) => void;
}

export function clock(start = 1_792_670_400_000): Clock {
  let t = start;
  return { now: () => t, advance: (ms) => (t += ms) };
}

export function testConfig(overrides: PagerlessOptions = {}): Config {
  const cfg = resolveConfig({
    key: "pl_test_abcdefgh1234",
    endpoint: "http://localhost:8787/ingest/v1/events",
    service: "shop",
    environment: "production",
    release: "2026.10.22-1",
    timers: false,
    envSource: {},
    ...overrides,
  });
  if (!cfg) throw new Error("test config must resolve");
  return cfg;
}

export function testClient(
  overrides: PagerlessOptions = {},
  ingest: ReturnType<typeof fakeIngest> = fakeIngest(),
  c: Clock = clock(),
): { client: Client; ingest: ReturnType<typeof fakeIngest>; clock: Clock } {
  let n = 0;
  const client = new Client(testConfig(overrides), {
    fetch: overrides.fetch ?? ingest.fetch,
    now: c.now,
    random: () => 0.5,
    id: () => `evt_${String(++n).padStart(8, "0")}`,
  });
  return { client, ingest, clock: c };
}
