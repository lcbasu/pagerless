import { describe, expect, it } from "vitest";
import { zoneToSave } from "./timeZone";

describe("zoneToSave", () => {
  it("an owner saves the browser zone when the account has none or a different one", () => {
    expect(zoneToSave({ role: "owner", accountZone: null, browserZone: "Asia/Kolkata" })).toBe("Asia/Kolkata");
    expect(zoneToSave({ role: "owner", accountZone: "UTC", browserZone: "Asia/Kolkata" })).toBe("Asia/Kolkata");
  });

  it("never when it already matches, for members, or when the browser has no zone", () => {
    expect(zoneToSave({ role: "owner", accountZone: "Asia/Kolkata", browserZone: "Asia/Kolkata" })).toBeNull();
    expect(zoneToSave({ role: "member", accountZone: null, browserZone: "Asia/Kolkata" })).toBeNull();
    expect(zoneToSave({ role: "owner", accountZone: null, browserZone: undefined })).toBeNull();
    expect(zoneToSave({ role: "owner", accountZone: null, browserZone: " " })).toBeNull();
  });
});
