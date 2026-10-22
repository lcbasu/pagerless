import { describe, expect, it } from "vitest";
import { mapPasskeyError, PasskeyCancelled, PasskeyUnavailable } from "./passkey";

const named = (name: string, message = "x") => Object.assign(new Error(message), { name });

describe("mapPasskeyError (bug #6)", () => {
  it("tells a cancel from a browser that can't do passkeys, by WebAuthn error type", () => {
    expect(mapPasskeyError(named("NotAllowedError"))).toBeInstanceOf(PasskeyCancelled);
    expect(mapPasskeyError(named("AbortError"))).toBeInstanceOf(PasskeyCancelled);
    expect(mapPasskeyError(named("NotSupportedError"))).toBeInstanceOf(PasskeyUnavailable);
    // @simplewebauthn/browser throws a plain Error when WebAuthn is missing.
    expect(mapPasskeyError(new Error("WebAuthn is not supported in this browser"))).toBeInstanceOf(PasskeyUnavailable);
    const other = named("SecurityError");
    expect(mapPasskeyError(other)).toBe(other);
  });
});
