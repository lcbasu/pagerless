import { describe, expect, it } from "vitest";
import { AccountSettings, AccountSettingsBody, TimeZone } from "./wire.js";

describe("TimeZone", () => {
  it("accepts IANA zones the runtime knows, trimmed", () => {
    expect(TimeZone.parse("Asia/Kolkata")).toBe("Asia/Kolkata");
    expect(TimeZone.parse(" UTC ")).toBe("UTC");
  });

  it("rejects typos, empty and oversized values", () => {
    for (const bad of ["Mars/Olympus", "", "Asia/Kolkatta", "x".repeat(65)]) {
      expect(TimeZone.safeParse(bad).success).toBe(false);
    }
  });
});

describe("AccountSettings", () => {
  it("timeZone may be null (not known yet); the body requires one", () => {
    expect(AccountSettings.parse({ timeZone: null })).toEqual({ timeZone: null });
    expect(AccountSettingsBody.safeParse({}).success).toBe(false);
    expect(AccountSettingsBody.parse({ timeZone: "Europe/London" })).toEqual({ timeZone: "Europe/London" });
  });
});
