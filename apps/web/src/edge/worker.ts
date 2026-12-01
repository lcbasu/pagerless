/**
 * The web app's Worker in a deployed environment: one public origin for the app and its api.
 * Static files come from Workers Static Assets; /v1, /mcp, /ingest and /health go to pl-<env>-api
 * over a service binding. Same origin as in local dev (Vite proxies the same paths), so the session
 * cookie stays first-party and passkeys have one stable RP ID (workers.dev is a public suffix:
 * a web Worker and an api Worker on two workers.dev hosts are two different sites).
 */

import { withAppHeaders } from "./headers";

type Fetcher = { fetch(request: Request): Promise<Response> };
/** APP_ORIGIN: the one app address (https://app.pagerless.dev). Unset on workers.dev-only deploys. */
export type WebEnv = { API: Fetcher; ASSETS: Fetcher; APP_ORIGIN?: string };

const API_PATHS = /^\/(?:v1|mcp|ingest)(?:\/|$)|^\/health$/;

/** True for paths the api answers; everything else is the app. */
export function isApiPath(pathname: string): boolean {
  return API_PATHS.test(pathname);
}

/**
 * The app has one address (app.pagerless.dev): any other host that reaches this Worker moves there with
 * path and query kept, so cookies and passkeys stay on one origin. The bare domain is not served here:
 * it is the marketing site, apps/site (pl-<env>-site).
 */
export function redirectTo(url: URL, appOrigin: string | undefined): string | null {
  if (!appOrigin) return null;
  const app = new URL(appOrigin);
  return url.host === app.host ? null : `${app.origin}${url.pathname}${url.search}`;
}

export default {
  async fetch(request: Request, env: WebEnv): Promise<Response> {
    const url = new URL(request.url);
    const to = redirectTo(url, env.APP_ORIGIN);
    if (to) return Response.redirect(to, 301);
    if (isApiPath(url.pathname)) return env.API.fetch(request);
    return withAppHeaders(await env.ASSETS.fetch(request));
  },
};
