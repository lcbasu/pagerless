import { afterAll, describe, expect, it } from "vitest";
import { z } from "zod";
import { openWeb, SESSION_COOKIE, type WebSession } from "../src/browser.js";
import { greetingFor, signInLink } from "../src/checks.js";
import { Api } from "../src/clients/api.js";
import { extractToken, Mailpit } from "../src/clients/dev.js";
import { people, urls } from "../src/config.js";
import { Http } from "../src/http.js";
import { waitFor } from "../src/poll.js";

/**
 * Sign-in as people actually do it (the walkthrough of 22 Oct found both broken while maya.e2e was
 * green, because it signs in over JSON):
 * - a browser asks for a link on /login, opens it from the email, presses Continue, lands on /home;
 * - the iPhone app posts the emailed token with no Origin header and reads `session` back.
 * Each run sends one link to Maya (cloud/api allows 5 per 15 min) and one to a brand-new address.
 */

const mail = new Mailpit();

async function linkFor(email: string, since: number): Promise<string> {
  const origins = [new URL(urls.web).origin, new URL(urls.api).origin];
  const link = await waitFor(
    async () => {
      for (const m of await mail.since(email, since)) {
        const l = signInLink(m.text, origins);
        if (l) return l;
      }
      return null;
    },
    (l) => l !== null,
    { what: `the sign-in email for ${email} in Mailpit`, timeoutMs: 20_000 },
  );
  if (!link) throw new Error("unreachable: waitFor returned no link");
  return link;
}

describe("sign-in", () => {
  let web: WebSession | null = null;
  afterAll(async () => {
    await web?.close();
  });

  it("browser: 'Email me a sign-in link' on /login → open the emailed link → Continue → /home with a session cookie", async () => {
    web = await openWeb(null);
    const { page, context } = web;
    await page.goto("/login");
    await page.waitForLoadState("networkidle");

    // The email option may be a toggle that reveals the field, or the field may be on the page already.
    const field = page.getByRole("textbox", { name: /email/i });
    if (!(await field.isVisible())) {
      await page
        .getByRole("button", { name: /email me a sign-in link/i })
        .or(page.getByRole("link", { name: /email me a sign-in link/i }))
        .first()
        .click({ timeout: 10_000 });
    }
    await field.fill(people.maya.email, { timeout: 10_000 });
    const since = Date.now();
    await page
      .getByRole("button", { name: /send|email me/i })
      .last()
      .click();
    await page.getByText(/check your email/i).waitFor({ timeout: 15_000 });

    const link = await linkFor(people.maya.email, since);
    await page.goto(link);
    await page.getByRole("button", { name: /continue/i }).click();
    await page.waitForURL((u) => u.origin === new URL(urls.web).origin && u.pathname === "/home", {
      timeout: 15_000,
    });

    // The dashboard, not the marketing page: its h1 is the time-of-day greeting.
    const h1 = page.getByRole("heading", { level: 1 });
    await h1.first().waitFor({ timeout: 15_000 });
    const hour = await page.evaluate(() => new Date().getHours());
    expect(await h1.first().innerText()).toMatch(new RegExp(`^${greetingFor(hour)}`));

    const cookies = await context.cookies(urls.web);
    const session = cookies.find((c) => c.name === SESSION_COOKIE);
    expect(session?.value, `${SESSION_COOKIE} is set for ${urls.web}`).toBeTruthy();
    // The cookie is a real session: /v1/me answers for Maya with it.
    const me = await new Api(session?.value ?? "").me();
    expect(me.user.email).toBe(people.maya.email);
  });

  it("native: /v1/auth/email/verify with no Origin returns { session: { token, personId|null, expiresAt } } (apps/ios SignInResponse)", async () => {
    // A brand-new address every run: no membership yet, so personId must be allowed to be null.
    const email = `newcomer-${Date.now()}@mayasshop.com`;
    const anon = new Api(null);
    const since = Date.now();
    await anon.startEmailLink(email);
    const link = await linkFor(email, since);
    const token = extractToken(link);
    expect(token, link).toBeTruthy();

    // Node's fetch sends no Origin header, exactly like URLSession in the app.
    const http = new Http({ base: urls.api, owner: "cloud/api" });
    const SignInResponse = z.looseObject({
      user: z.looseObject({ id: z.string(), email: z.string() }),
      isNew: z.boolean(),
      session: z.object({
        token: z.string().min(16),
        personId: z.string().nullable(),
        expiresAt: z.number().int(),
      }),
    });
    const r = await http.post("/v1/auth/email/verify", SignInResponse, { token });
    expect(r.user.email).toBe(email);
    expect(r.isNew, "a first sign-in creates the user").toBe(true);
    // personId is a string or null (the schema above), never missing: the app decodes it as String?.
    expect("personId" in r.session).toBe(true);
    expect(r.session.expiresAt).toBeGreaterThan(Date.now());
    // The token works as a Bearer token.
    expect((await new Api(r.session.token).me()).user.email).toBe(email);
  });
});
