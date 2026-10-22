import { describe, expect, it } from "vitest";
import { browserAlertFailures, greetingFor, repeatedSentences, saysCouldNotConfirm, signInLink } from "./checks.js";

const web = "http://localhost:5180";
const api = "http://localhost:8787";
const tok = "AbCdEfGhIjKlMnOpQrStUvWxYz012345";

describe("signInLink", () => {
  it("finds the new web link and the old api link", () => {
    expect(signInLink(`Tap: ${web}/auth/verify?token=${tok}\n`, [web, api])).toBe(`${web}/auth/verify?token=${tok}`);
    expect(signInLink(`<a href="${api}/v1/auth/email/verify?token=${tok}">Sign in</a>`, [web, api])).toBe(
      `${api}/v1/auth/email/verify?token=${tok}`,
    );
  });

  it("decodes &amp; and ignores links on other origins or paths", () => {
    expect(signInLink(`${web}/auth/verify?x=1&amp;token=${tok}`, [web])).toBe(`${web}/auth/verify?x=1&token=${tok}`);
    expect(signInLink(`https://evil.test/auth/verify?token=${tok}`, [web, api])).toBeNull();
    expect(signInLink(`${web}/help?token=${tok}`, [web, api])).toBeNull();
    expect(signInLink(`${web}/auth/verify`, [web])).toBeNull();
  });
});

describe("repeatedSentences", () => {
  it("flags a sentence said twice inside one <Say>", () => {
    const said = [
      "This is Pagerless. Payments are failing. This is Pagerless. Payments are failing. Press 1 if you are on it.",
    ];
    expect(repeatedSentences(said)).toEqual(["this is pagerless", "payments are failing"]);
  });

  it("allows the whole line repeated as a second <Say> (the TwiML repeats it after a pause)", () => {
    const line = "This is Pagerless. Payments are failing. Press 1 if you are on it.";
    expect(repeatedSentences([line, line, "We did not hear a key. Goodbye."])).toEqual([]);
  });
});

describe("timeline checks", () => {
  const t = (text: string) => ({ at: 1, text, hot: false });
  it("finds browser-alert failure lines only", () => {
    const tl = [
      t("Paged Maya by iPhone push"),
      t("Couldn't reach Maya by browser alert"),
      t("Paged Maya by browser alert"),
    ];
    expect(browserAlertFailures(tl).map((x) => x.text)).toEqual(["Couldn't reach Maya by browser alert"]);
  });
  it("recognises a 'couldn't confirm' line", () => {
    expect(saysCouldNotConfirm([t("Verified: Undo the 3:08 update worked")])).toBe(false);
    expect(saysCouldNotConfirm([t("Couldn't confirm the fix worked: no traffic since the undo")])).toBe(true);
    expect(saysCouldNotConfirm([t("We could not confirm Undo the 3:08 update")])).toBe(true);
  });
});

describe("greetingFor", () => {
  it("matches apps/web's time-of-day greeting", () => {
    expect([0, 4, 5, 11, 12, 17, 18, 23].map(greetingFor)).toEqual([
      "Hello",
      "Hello",
      "Good morning",
      "Good morning",
      "Good afternoon",
      "Good afternoon",
      "Good evening",
      "Good evening",
    ]);
  });
});
