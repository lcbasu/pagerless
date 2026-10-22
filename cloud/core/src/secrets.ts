import { AccountError } from "@pagerless/schema";
import { base64url, fromBase64url } from "./hash.js";

/**
 * Envelope encryption for customer secrets (AES-256-GCM).
 * - Master key: env SECRETS_MASTER_KEY, 32 bytes base64/base64url (a Worker secret, never in code).
 * - Data key: 32 random bytes per account, stored only wrapped (AES-GCM under the master key).
 * - Each secret: fresh 96-bit IV, AAD = its reference, so a ciphertext can't be moved to another name.
 */

const enc = new TextEncoder();
const dec = new TextDecoder();

async function aesKey(raw: Uint8Array): Promise<CryptoKey> {
  return crypto.subtle.importKey("raw", raw, { name: "AES-GCM" }, false, ["encrypt", "decrypt"]);
}

export function parseMasterKey(value: string | undefined): Uint8Array {
  if (!value) throw new AccountError("invalid_state", "SECRETS_MASTER_KEY is not configured");
  let raw: Uint8Array;
  try {
    raw = fromBase64url(value.trim());
  } catch {
    throw new AccountError("invalid_state", "SECRETS_MASTER_KEY is not valid base64");
  }
  if (raw.length !== 32) throw new AccountError("invalid_state", "SECRETS_MASTER_KEY must be 32 bytes");
  return raw;
}

export type Sealed = { iv: string; ct: string };

export async function seal(keyRaw: Uint8Array, plaintext: Uint8Array, aad: string, iv: Uint8Array): Promise<Sealed> {
  const ct = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv, additionalData: enc.encode(aad) },
    await aesKey(keyRaw),
    plaintext,
  );
  return { iv: base64url(iv), ct: base64url(new Uint8Array(ct)) };
}

export async function open(keyRaw: Uint8Array, sealed: Sealed, aad: string): Promise<Uint8Array> {
  try {
    const pt = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: fromBase64url(sealed.iv), additionalData: enc.encode(aad) },
      await aesKey(keyRaw),
      fromBase64url(sealed.ct),
    );
    return new Uint8Array(pt);
  } catch {
    throw new AccountError("invalid_state", "a stored secret could not be decrypted (wrong master key?)");
  }
}

export const encodeText = (s: string): Uint8Array => enc.encode(s);
export const decodeText = (b: Uint8Array): string => dec.decode(b);

export const DATA_KEY_AAD = "pagerless:data-key:v1";
