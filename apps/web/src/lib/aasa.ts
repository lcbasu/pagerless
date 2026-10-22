import type { Plugin } from "vite";

/**
 * apple-app-site-association for the web host (bug #16): sign-in links, problem pages and alert
 * short links open the iOS app when it is installed, and the app may use this domain's passkeys.
 * Served at /.well-known/apple-app-site-association as JSON, with no redirect (Apple's rule).
 */

/** "<Apple team id>.<bundle id>". The team id is a placeholder until the Apple account is set up. */
export const DEFAULT_IOS_APP_ID = "TEAMID.dev.pagerless.app";
export const AASA_PATH = "/.well-known/apple-app-site-association";

/** Paths the app handles; everything else stays in the browser. */
export const APP_LINK_PATHS = ["/auth/verify", "/problems/*", "/p/*"] as const;

const APP_ID = /^[A-Z0-9]{1,20}\.[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+$/;

export function appleAppSiteAssociation(appId: string) {
  if (!APP_ID.test(appId)) throw new Error(`PAGERLESS_IOS_APP_ID must look like TEAMID.bundle.id, got "${appId}"`);
  return {
    applinks: {
      details: [{ appIDs: [appId], components: APP_LINK_PATHS.map((path) => ({ "/": path })) }],
    },
    webcredentials: { apps: [appId] },
  };
}

/** Vite: serves the file in dev and writes it into the build, from PAGERLESS_IOS_APP_ID. */
export function aasaPlugin(appId: string = DEFAULT_IOS_APP_ID): Plugin {
  const body = JSON.stringify(appleAppSiteAssociation(appId));
  return {
    name: "pagerless-aasa",
    configureServer(server) {
      server.middlewares.use(AASA_PATH, (_req, res) => {
        res.setHeader("content-type", "application/json");
        res.end(body);
      });
    },
    generateBundle() {
      this.emitFile({ type: "asset", fileName: AASA_PATH.slice(1), source: body });
    },
  };
}
