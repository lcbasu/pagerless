import { createHmac, timingSafeEqual } from "node:crypto";

/**
 * Twilio's request signature (twilio.com/docs/usage/webhooks/webhooks-security):
 * take the full URL Twilio requested (with query string), append each POST parameter sorted
 * by name as name+value with no delimiters (repeated names: each value, values sorted), then
 * base64(HMAC-SHA1(authToken, that string)). Sent as `X-Twilio-Signature`.
 * For GET requests the parameters are in the URL, so nothing is appended.
 */
export function twilioSignature(authToken: string, url: string, params: URLSearchParams | null): string {
  let data = url;
  if (params) {
    const keys = [...new Set(params.keys())].sort();
    for (const k of keys) {
      for (const v of params.getAll(k).sort()) data += k + v;
    }
  }
  return createHmac("sha1", authToken).update(data, "utf8").digest("base64");
}

export function validateTwilioSignature(
  authToken: string,
  signature: string,
  url: string,
  params: URLSearchParams | null,
): boolean {
  const want = Buffer.from(twilioSignature(authToken, url, params));
  const got = Buffer.from(signature);
  return want.length === got.length && timingSafeEqual(want, got);
}

export const SIGNATURE_HEADER = "X-Twilio-Signature";
