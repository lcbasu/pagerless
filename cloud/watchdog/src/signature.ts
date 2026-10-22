/**
 * Twilio's "press 1" callback check: `X-Twilio-Signature`, base64 HMAC-SHA1 over URL + sorted params.
 * Canary acks use the shared Pagerless-Signature format (`verifyWebhook` in @pagerless/schema).
 * https://www.twilio.com/docs/usage/security#validating-requests
 */

const enc = new TextEncoder();

/** Constant-time compare on equal-length strings. */
function safeEqual(a: string, b: string): boolean {
  const x = enc.encode(a);
  const y = enc.encode(b);
  if (x.length !== y.length) return false;
  let diff = 0;
  for (let i = 0; i < x.length; i++) diff |= (x[i] ?? 0) ^ (y[i] ?? 0);
  return diff === 0;
}

export async function twilioSignature(authToken: string, url: string, params: URLSearchParams): Promise<string> {
  let data = url;
  for (const k of [...new Set(params.keys())].sort()) for (const v of params.getAll(k)) data += k + v;
  const key = await crypto.subtle.importKey("raw", enc.encode(authToken), { name: "HMAC", hash: "SHA-1" }, false, [
    "sign",
  ]);
  const sig = new Uint8Array(await crypto.subtle.sign("HMAC", key, enc.encode(data)));
  return btoa(String.fromCharCode(...sig));
}

export async function verifyTwilio(
  authToken: string,
  header: string | null,
  url: string,
  params: URLSearchParams,
): Promise<boolean> {
  if (!header) return false;
  return safeEqual(header, await twilioSignature(authToken, url, params));
}
