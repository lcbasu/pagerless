import { describe, expect, it } from "vitest";
import { newPasskey, testPasskeysToRemove } from "./passkeys.js";

describe("e2e passkeys", () => {
  it("removes only passkeys earlier runs recorded, never the owner's own (regression: it removed all)", () => {
    expect(testPasskeysToRemove(["pk_touch_id", "pk_e2e_old"], ["pk_e2e_old", "pk_e2e_gone"])).toEqual(["pk_e2e_old"]);
    expect(testPasskeysToRemove(["pk_touch_id"], [])).toEqual([]);
  });

  it("finds the one passkey this run saved", () => {
    expect(newPasskey(["pk_touch_id"], ["pk_touch_id", "pk_new"])).toBe("pk_new");
    expect(newPasskey(["a"], ["a"])).toBeNull();
    expect(newPasskey([], ["x", "y"])).toBeNull();
  });
});
