import { type Browser, type BrowserContext, type CDPSession, chromium, type Page } from "playwright";
import { urls } from "./config.js";

/**
 * Chromium with a CDP WebAuthn virtual authenticator: a platform authenticator (internal transport,
 * resident keys, user verification that always succeeds), standing in for Touch ID / Face ID.
 * Registration and approval run the real WebAuthn ceremonies in the page, against the real api.
 */

export type WebSession = {
  browser: Browser;
  context: BrowserContext;
  page: Page;
  cdp: CDPSession;
  authenticatorId: string;
  close: () => Promise<void>;
};

/** cloud/api's session cookie (`__Host-` prefix: Secure, Path=/, no Domain). Chromium treats localhost as secure. */
export const SESSION_COOKIE = "__Host-pl_session";

/** `sessionToken` null: a signed-out browser (the sign-in tests start there). */
export async function openWeb(sessionToken: string | null): Promise<WebSession> {
  const browser = await chromium.launch({ headless: process.env.E2E_HEADED !== "1" });
  const context = await browser.newContext({ baseURL: urls.web });
  // Host-only cookie for the web origin's host (CDP rejects a Secure cookie given as an http:// url).
  const host = new URL(urls.web).hostname;
  if (sessionToken !== null)
    await context.addCookies([
      {
        name: SESSION_COOKIE,
        value: sessionToken,
        domain: host,
        path: "/",
        secure: true,
        httpOnly: true,
        sameSite: "Lax",
      },
    ]);
  const page = await context.newPage();
  const cdp = await context.newCDPSession(page);
  await cdp.send("WebAuthn.enable", { enableUI: false });
  const { authenticatorId } = await cdp.send("WebAuthn.addVirtualAuthenticator", {
    options: {
      protocol: "ctap2",
      transport: "internal",
      hasResidentKey: true,
      hasUserVerification: true,
      isUserVerified: true,
      automaticPresenceSimulation: true,
    },
  });
  return {
    browser,
    context,
    page,
    cdp,
    authenticatorId,
    close: async () => {
      await context.close().catch(() => {});
      await browser.close();
    },
  };
}
