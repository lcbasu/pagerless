import type { IngestEvent, SignalKind } from "@pagerless/schema";

/** What an AWS message maps to: one event, or a plain reason it was dropped. */
export type Mapped = { kind: "event"; event: IngestEvent } | { kind: "ignored"; reason: string };

/** Where an AWS signal's service runs (tags.service_platform). Core reads it as ServiceFacts.platform. */
export type ServicePlatform = "ecs" | "lambda" | "aws";

/**
 * Tags every AWS signal carries for core: `kind` (a SignalKind) and `service_platform`. Core logs the
 * signal under that kind whether or not it opens or closes a problem.
 */
export function signalTags(
  kind: SignalKind,
  platform: ServicePlatform,
): { kind: SignalKind; service_platform: string } {
  return { kind, service_platform: platform };
}

/** Control characters and runs of whitespace out; capped. Display-only text stays one plain line. */
export function plain(text: string, max: number): string {
  // biome-ignore lint/suspicious/noControlCharactersInRegex: stripping them is the point.
  const one = text.replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e]+/g, " ");
  return one.replace(/\s+/g, " ").trim().slice(0, max);
}

/** A tag value: plain and within the wire limit. */
export const tagValue = (text: string): string => plain(text, 256);

export async function sha(text: string): Promise<string> {
  const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  let hex = "";
  for (const b of new Uint8Array(d)) hex += b.toString(16).padStart(2, "0");
  return hex.slice(0, 40);
}

export function parseTime(s: string | undefined): number | null {
  if (!s) return null;
  // CloudWatch uses "2026-10-22T08:15:02.123+0000"; Date.parse wants "+00:00".
  const t = Date.parse(s.replace(/([+-]\d{2})(\d{2})$/, "$1:$2"));
  return Number.isFinite(t) && t >= 0 ? Math.floor(t) : null;
}

/** Last part of an ARN path: "arn:aws:ecs:…:cluster/prod" → "prod". */
export function arnName(arn: string | undefined): string | undefined {
  if (!arn) return undefined;
  const last = arn.split(/[/:]/).pop();
  return last ? last : undefined;
}
