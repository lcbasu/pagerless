import { AccountError, type PasskeyCredential } from "@pagerless/schema";
import { verifyAuthenticationResponse } from "@simplewebauthn/server";
import { fromBase64url } from "./hash.js";

export type PasskeyAssertion = {
  credentialId: string;
  clientDataJSON: string;
  authenticatorData: string;
  signature: string;
};

export type RelyingParty = { rpId: string; origins: string[] };

/** Reads the challenge out of clientDataJSON (base64url JSON). Throws proof_invalid when malformed. */
export function challengeOf(clientDataJSON: string): string {
  try {
    const parsed: unknown = JSON.parse(new TextDecoder().decode(fromBase64url(clientDataJSON)));
    if (parsed && typeof parsed === "object" && "challenge" in parsed && typeof parsed.challenge === "string") {
      return parsed.challenge;
    }
  } catch {
    // fall through to the typed error below
  }
  throw new AccountError("proof_invalid", "clientDataJSON is not a WebAuthn client data object");
}

/**
 * Verifies a WebAuthn assertion: type webauthn.get, challenge, origin, RP ID hash, user present and
 * verified (Face ID / fingerprint), signature over authenticatorData‖sha256(clientDataJSON) with the
 * stored COSE key, and a non-decreasing signature counter. Returns the new counter.
 */
export async function verifyPasskey(
  assertion: PasskeyAssertion,
  credential: PasskeyCredential,
  expectedChallenge: string,
  rp: RelyingParty,
): Promise<number> {
  let result: Awaited<ReturnType<typeof verifyAuthenticationResponse>>;
  try {
    result = await verifyAuthenticationResponse({
      response: {
        id: assertion.credentialId,
        rawId: assertion.credentialId,
        type: "public-key",
        clientExtensionResults: {},
        response: {
          clientDataJSON: assertion.clientDataJSON,
          authenticatorData: assertion.authenticatorData,
          signature: assertion.signature,
        },
      },
      expectedChallenge,
      expectedOrigin: rp.origins,
      expectedRPID: rp.rpId,
      credential: {
        id: credential.id,
        publicKey: fromBase64url(credential.publicKey),
        counter: credential.counter,
        ...(credential.transports ? { transports: credential.transports } : {}),
      },
      requireUserVerification: true,
    });
  } catch (err) {
    throw new AccountError("proof_invalid", `passkey check failed: ${err instanceof Error ? err.message : "unknown"}`);
  }
  if (!result.verified) throw new AccountError("proof_invalid", "passkey signature did not verify");
  return result.authenticationInfo.newCounter;
}
