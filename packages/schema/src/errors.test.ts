import { describe, expect, it } from "vitest";
import { AccountError, accountErrorCode } from "./contracts.js";

describe("accountErrorCode", () => {
  it("reads the code from a typed error", () => {
    expect(accountErrorCode(new AccountError("approval_expired", "too late"))).toBe("approval_expired");
  });

  it("reads the code from a plain Error after RPC serialisation", () => {
    expect(accountErrorCode(new Error("[proof_invalid] bad signature"))).toBe("proof_invalid");
  });

  it("returns null for unknown codes and non-errors", () => {
    expect(accountErrorCode(new Error("[nope] x"))).toBeNull();
    expect(accountErrorCode("[not_found] x")).toBeNull();
  });
});
