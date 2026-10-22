/**
 * The web app's Worker in a deployed environment: one public origin for the app and its api.
 * Static files come from Workers Static Assets; /v1, /mcp, /ingest and /health go to pl-<env>-api
 * over a service binding. Same origin as in local dev (Vite proxies the same paths), so the session
 * cookie stays first-party and passkeys have one stable RP ID (workers.dev is a public suffix:
 * a web Worker and an api Worker on two workers.dev hosts are two different sites).
 */

type Fetcher = { fetch(request: Request): Promise<Response> };
/** APP_ORIGIN: the one app address (https://app.pagerless.dev). Unset on workers.dev-only deploys. */
export type WebEnv = { API: Fetcher; ASSETS: Fetcher; APP_ORIGIN?: string };

const API_PATHS = /^\/(?:v1|mcp|ingest)(?:\/|$)|^\/health$/;

/** True for paths the api answers; everything else is the app. */
export function isApiPath(pathname: string): boolean {
  return API_PATHS.test(pathname);
}

/** What the marketing site (the bare domain) serves itself: the landing page and its files. */
const MARKETING_PATHS = /^\/$|^\/assets\/|^\/favicon\.svg$|^\/\.well-known\//;

export function isMarketingPath(pathname: string): boolean {
  return MARKETING_PATHS.test(pathname);
}

/**
 * The bare domain (pagerless.dev) is the marketing site: it serves the landing page, its assets and
 * /.well-known (passkeys for pagerless.dev need it there). Every other path, and any other host, moves
 * to the app address with path and query kept: one origin for the app's cookies and passkeys.
 */
export function redirectTo(url: URL, appOrigin: string | undefined): string | null {
  if (!appOrigin) return null;
  const app = new URL(appOrigin);
  if (url.host === app.host) return null;
  const marketingHost = app.host.replace(/^app\./, "");
  if (url.host === marketingHost && isMarketingPath(url.pathname)) return null;
  return `${app.origin}${url.pathname}${url.search}`;
}

export default {
  fetch(request: Request, env: WebEnv): Promise<Response> {
    const url = new URL(request.url);
    const to = redirectTo(url, env.APP_ORIGIN);
    if (to) return Promise.resolve(Response.redirect(to, 301));
    return isApiPath(url.pathname) ? env.API.fetch(request) : env.ASSETS.fetch(request);
  },
};
