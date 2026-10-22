import { describe, expect, it } from "vitest";
import { appHref } from "./Landing";

describe("landing page links into the app", () => {
  it("on the marketing site (pagerless.dev) they go to app.pagerless.dev; elsewhere they stay in-app", () => {
    expect(appHref("/signup", "pagerless.dev")).toBe("https://app.pagerless.dev/signup");
    expect(appHref("/login", "pagerless.dev")).toBe("https://app.pagerless.dev/login");
    expect(appHref("/signup", "app.pagerless.dev")).toBeNull();
    expect(appHref("/signup", "pl-prod-web.lokesh-4ec.workers.dev")).toBeNull();
    expect(appHref("/signup", "localhost:5180")).toBeNull();
  });
});
