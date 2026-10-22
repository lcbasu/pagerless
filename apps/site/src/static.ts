import { SITE } from "./site.ts";

/**
 * Workers Static Assets headers. HTML revalidates (a deploy shows at once); hashed files are immutable.
 * Security headers on everything: the site has no third-party script, so the CSP is tight.
 */
export function headersFile(): string {
  const csp = [
    "default-src 'self'",
    "script-src 'self' 'unsafe-inline'",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data:",
    "font-src 'self'",
    "connect-src 'self'",
    "base-uri 'none'",
    "form-action 'none'",
    "frame-ancestors 'none'",
    "object-src 'none'",
  ].join("; ");
  return `/*
  Content-Security-Policy: ${csp}
  Strict-Transport-Security: max-age=31536000; includeSubDomains; preload
  X-Content-Type-Options: nosniff
  Referrer-Policy: strict-origin-when-cross-origin
  Permissions-Policy: camera=(), microphone=(), geolocation=(), interest-cohort=()
  Cross-Origin-Opener-Policy: same-origin
  X-Frame-Options: DENY
  Cache-Control: public, max-age=0, must-revalidate

/f/*
  Cache-Control: public, max-age=31536000, immutable
  Access-Control-Allow-Origin: *

/js/*
  Cache-Control: public, max-age=31536000, immutable

/og/*
  Cache-Control: public, max-age=31536000, immutable

/*.md
  Content-Type: text/markdown; charset=utf-8
  X-Robots-Tag: noindex

/llms.txt
  Content-Type: text/plain; charset=utf-8

/llms-full.txt
  Content-Type: text/plain; charset=utf-8

/.well-known/apple-app-site-association
  Content-Type: application/json

/.well-known/*.json
  Content-Type: application/json
  Access-Control-Allow-Origin: *
`;
}

/**
 * App paths that used to live on the bare domain move to the app address (path kept). API paths use
 * 308 so a POST keeps its method and body.
 */
export const APP_PATHS = [
  "/signup",
  "/login",
  "/auth/*",
  "/connect",
  "/setup",
  "/setup/*",
  "/home",
  "/problems",
  "/problems/*",
  "/p/*",
  "/apps",
  "/rules",
  "/people",
  "/alerts",
  "/plan",
  "/weekly",
];
export const API_PATHS = ["/v1/*", "/mcp", "/mcp/*", "/ingest/*", "/health"];

export function redirectsFile(): string {
  const line = (from: string, code: number) => {
    const to = from.endsWith("/*") ? `${SITE.app}${from.slice(0, -1)}:splat` : `${SITE.app}${from}`;
    return `${from} ${to} ${code}`;
  };
  return `${[...APP_PATHS.map((p) => line(p, 301)), ...API_PATHS.map((p) => line(p, 308)), "/index.html / 301"].join("\n")}\n`;
}
