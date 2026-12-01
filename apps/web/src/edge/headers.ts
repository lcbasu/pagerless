/**
 * Security headers for the web app's pages. Kept out of worker.ts: the Workers runtime treats every
 * named export of the entry module as a handler, and a string export stops the Worker from starting.
 */

/**
 * Content Security Policy for the app. The built app loads only its own scripts, styles and fonts and
 * talks only to its own origin; `data:` images are the status favicon (components/Shell.tsx).
 * frame-ancestors 'none' keeps approval screens out of other sites' frames (clickjacking).
 * The one outside script is Cloudflare Web Analytics, which Cloudflare's edge inserts into the page
 * (not our build): its beacon script and the address it reports to.
 */
const CF_ANALYTICS_SCRIPT = "https://static.cloudflareinsights.com";
const CF_ANALYTICS_REPORT = "https://cloudflareinsights.com";

export const APP_CSP = [
  "default-src 'self'",
  `script-src 'self' ${CF_ANALYTICS_SCRIPT}`,
  "style-src 'self'",
  "img-src 'self' data:",
  "font-src 'self'",
  `connect-src 'self' ${CF_ANALYTICS_REPORT}`,
  "manifest-src 'self'",
  "worker-src 'none'",
  "frame-src 'none'",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'self'",
  "frame-ancestors 'none'",
  "upgrade-insecure-requests",
].join("; ");

/** Headers on every app response (never on api responses, which set their own). */
export const APP_HEADERS: Readonly<Record<string, string>> = {
  "Content-Security-Policy": APP_CSP,
  "Strict-Transport-Security": "max-age=31536000; includeSubDomains",
  "X-Frame-Options": "DENY",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "strict-origin-when-cross-origin",
  "Permissions-Policy": "camera=(), microphone=(), geolocation=(), payment=(), usb=(), interest-cohort=()",
  "Cross-Origin-Opener-Policy": "same-origin",
};

/** A copy of the response with APP_HEADERS set (asset responses have immutable headers). */
export function withAppHeaders(res: Response): Response {
  const out = new Response(res.body, res);
  for (const [k, v] of Object.entries(APP_HEADERS)) out.headers.set(k, v);
  return out;
}
