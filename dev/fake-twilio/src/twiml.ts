/**
 * Just enough TwiML for an alert call: <Say> text, one <Gather> (action, method, numDigits),
 * <Hangup>. Anything else is reported as unsupported so a call flow that relies on it fails loudly.
 * Input is untrusted: we never execute it, we only extract text and attributes.
 */

export type Gather = { action: string | null; method: "GET" | "POST"; numDigits: number | null };
export type TwimlDoc = { says: string[]; gather: Gather | null; hangup: boolean; unsupported: string[] };

const SUPPORTED = new Set(["Response", "Say", "Gather", "Hangup", "Pause"]);

export function decodeXml(s: string): string {
  return s
    .replace(/&#x([0-9a-f]+);/gi, (_, h: string) => String.fromCodePoint(Number.parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d: string) => String.fromCodePoint(Number(d)))
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&quot;", '"')
    .replaceAll("&apos;", "'")
    .replaceAll("&amp;", "&");
}

function attrs(s: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const m of s.matchAll(/([A-Za-z_][\w-]*)\s*=\s*("([^"]*)"|'([^']*)')/g)) {
    out[m[1] as string] = decodeXml(m[3] ?? m[4] ?? "");
  }
  return out;
}

export function parseTwiml(xml: string): TwimlDoc {
  if (!/<Response[\s>/]/.test(xml)) throw new Error("TwiML has no <Response> element");
  const doc: TwimlDoc = { says: [], gather: null, hangup: false, unsupported: [] };
  for (const m of xml.matchAll(/<([A-Za-z]+)\b([^>]*?)(\/?)>/g)) {
    const tag = m[1] as string;
    if (!SUPPORTED.has(tag) && !doc.unsupported.includes(tag)) doc.unsupported.push(tag);
    if (tag === "Gather" && !doc.gather) {
      const a = attrs(m[2] ?? "");
      const n = a.numDigits ? Number(a.numDigits) : null;
      doc.gather = {
        action: a.action ?? null,
        method: a.method?.toUpperCase() === "GET" ? "GET" : "POST",
        numDigits: n !== null && Number.isInteger(n) && n > 0 ? n : null,
      };
    }
    if (tag === "Hangup") doc.hangup = true;
  }
  for (const m of xml.matchAll(/<Say\b[^>]*>([\s\S]*?)<\/Say>/g)) {
    const text = decodeXml((m[1] ?? "").replace(/<[^>]+>/g, "")).trim();
    if (text) doc.says.push(text);
  }
  return doc;
}
