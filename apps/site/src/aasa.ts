/**
 * apple-app-site-association for pagerless.dev. Passkeys belong to the registrable domain
 * (infra/scripts/render.mjs hosts(): rpId = pagerless.dev), so the iOS app's webcredentials claim must be
 * served here, on the bare domain, as well as on the app host. Same content as apps/web/src/lib/aasa.ts
 * (aasa.test.ts checks they agree).
 */
export const DEFAULT_IOS_APP_ID = "TEAMID.dev.pagerless.app";
export const APP_LINK_PATHS = ["/auth/verify", "/problems/*", "/p/*"] as const;

export function appleAppSiteAssociation(appId: string = DEFAULT_IOS_APP_ID) {
  return {
    applinks: { details: [{ appIDs: [appId], components: APP_LINK_PATHS.map((path) => ({ "/": path })) }] },
    webcredentials: { apps: [appId] },
  };
}
