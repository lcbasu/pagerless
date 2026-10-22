import { close } from "../global.js";
import { attempt, report, routeOf, waitUntilOf } from "./core.js";

/**
 * `pagerless/nuxt`: a Nitro plugin. In `server/plugins/pagerless.ts`:
 *
 *   export { default } from "pagerless/nuxt";
 *
 * Nitro hands every error it catches (API routes, server rendering, middleware) to its `error` hook;
 * 5xx and crashes are reported, 4xx (createError({ statusCode: 404 })) are not. On edge presets the
 * send is kept alive with the request's waitUntil. `nuxtAppPlugin` does the same for Vue errors in
 * a Nuxt app plugin (server rendering and the browser).
 */

export interface NitroAppLike {
  hooks: { hook(name: string, fn: (...args: unknown[]) => unknown): unknown };
}

interface H3EventLike {
  method?: string;
  path?: string;
  waitUntil?: unknown;
  context?: {
    waitUntil?: unknown;
    cloudflare?: { env?: unknown; context?: { waitUntil?: unknown } };
    matchedRoute?: { path?: string };
  };
}

function onNitroError(error: unknown, ctx?: { event?: H3EventLike }): void {
  const event = ctx?.event;
  report(error, {
    framework: "nuxt",
    route: event ? routeOf(event.method, event.context?.matchedRoute?.path ?? event.path) : undefined,
    env: attempt(() => event?.context?.cloudflare?.env),
    waitUntil:
      waitUntilOf(event) ??
      waitUntilOf(event?.context) ??
      waitUntilOf(attempt(() => event?.context?.cloudflare?.context)),
  });
}

/** The Nitro plugin: `export default defineNitroPlugin(pagerlessNitro)` or re-export the default. */
export function pagerlessNitro(nitroApp: NitroAppLike): void {
  try {
    nitroApp.hooks.hook("error", onNitroError as (...args: unknown[]) => unknown);
    nitroApp.hooks.hook("close", (() => close()) as (...args: unknown[]) => unknown);
  } catch {
    // An unexpected Nitro shape leaves the app as it was.
  }
}

export interface NuxtAppLike {
  hook(name: string, fn: (...args: unknown[]) => unknown): unknown;
}

/** For a Nuxt app plugin: `export default defineNuxtPlugin(nuxtAppPlugin)`. Reports Vue errors. */
export function nuxtAppPlugin(nuxtApp: NuxtAppLike): void {
  try {
    const onVue = (err: unknown, _instance: unknown, info: unknown): void => {
      report(err, { framework: "nuxt", tags: typeof info === "string" ? { vue_info: info.slice(0, 100) } : undefined });
    };
    nuxtApp.hook("vue:error", onVue as (...args: unknown[]) => unknown);
    nuxtApp.hook("app:error", ((err: unknown) => report(err, { framework: "nuxt" })) as (
      ...args: unknown[]
    ) => unknown);
  } catch {
    // leave the app as it was
  }
}

export default pagerlessNitro;
