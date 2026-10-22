/**
 * The web app's Worker in a deployed environment: one public origin for the app and its api.
 * Static files come from Workers Static Assets; /v1, /mcp, /ingest and /health go to pl-<env>-api
 * over a service binding. Same origin as in local dev (Vite proxies the same paths), so the session
 * cookie stays first-party and passkeys have one stable RP ID (workers.dev is a public suffix:
 * a web Worker and an api Worker on two workers.dev hosts are two different sites).
 */

type Fetcher = { fetch(request: Request): Promise<Response> };
export type WebEnv = { API: Fetcher; ASSETS: Fetcher };

const API_PATHS = /^\/(?:v1|mcp|ingest)(?:\/|$)|^\/health$/;

/** True for paths the api answers; everything else is the app. */
export function isApiPath(pathname: string): boolean {
  return API_PATHS.test(pathname);
}

export default {
  fetch(request: Request, env: WebEnv): Promise<Response> {
    return isApiPath(new URL(request.url).pathname) ? env.API.fetch(request) : env.ASSETS.fetch(request);
  },
};
