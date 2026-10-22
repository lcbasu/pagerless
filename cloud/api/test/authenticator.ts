import { isoCBOR } from "@simplewebauthn/server/helpers";
import { b64url } from "../src/crypto.js";

/**
 * A software WebAuthn authenticator (ES256, "none" attestation, user verification on) for tests.
 * Produces the same JSON a browser's navigator.credentials returns, signed with a real P-256 key.
 */

const enc = new TextEncoder();

async function sha256(b: Uint8Array): Promise<Uint8Array> {
  return new Uint8Array(await crypto.subtle.digest("SHA-256", b));
}

function concat(...parts: Uint8Array[]): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}

function u32(n: number): Uint8Array {
  return new Uint8Array([(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255]);
}

/** WebCrypto returns raw r||s; WebAuthn wants an ASN.1 DER ECDSA signature. */
function derFromRaw(raw: Uint8Array): Uint8Array {
  const int = (b: Uint8Array) => {
    let i = 0;
    while (i < b.length - 1 && b[i] === 0) i++;
    let v = b.slice(i);
    if ((v[0] ?? 0) & 0x80) v = concat(new Uint8Array([0]), v);
    return concat(new Uint8Array([0x02, v.length]), v);
  };
  const body = concat(int(raw.slice(0, 32)), int(raw.slice(32)));
  return concat(new Uint8Array([0x30, body.length]), body);
}

const UP = 0x01;
const UV = 0x04;
const AT = 0x40;

export class SoftAuthenticator {
  counter = 0;
  private constructor(
    readonly rpId: string,
    readonly origin: string,
    readonly credentialId: Uint8Array,
    private readonly keys: CryptoKeyPair,
    private userHandle: Uint8Array | null = null,
  ) {}

  static async create(rpId: string, origin: string): Promise<SoftAuthenticator> {
    const keys = (await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, [
      "sign",
      "verify",
    ])) as CryptoKeyPair;
    return new SoftAuthenticator(rpId, origin, crypto.getRandomValues(new Uint8Array(16)), keys);
  }

  get id(): string {
    return b64url(this.credentialId);
  }

  /** Answers PublicKeyCredentialCreationOptionsJSON. */
  async register(options: { challenge: string; user: { id: string } }) {
    this.userHandle = Uint8Array.from(atob(options.user.id.replace(/-/g, "+").replace(/_/g, "/")), (ch) =>
      ch.charCodeAt(0),
    );
    const jwk = (await crypto.subtle.exportKey("jwk", this.keys.publicKey)) as JsonWebKey;
    const b = (s: string | undefined) =>
      Uint8Array.from(atob((s ?? "").replace(/-/g, "+").replace(/_/g, "/")), (ch) => ch.charCodeAt(0));
    const cose = isoCBOR.encode(
      new Map<number, number | Uint8Array>([
        [1, 2],
        [3, -7],
        [-1, 1],
        [-2, b(jwk.x)],
        [-3, b(jwk.y)],
      ]),
    );
    const authData = concat(
      await sha256(enc.encode(this.rpId)),
      new Uint8Array([UP | UV | AT]),
      u32(this.counter),
      new Uint8Array(16),
      new Uint8Array([0, this.credentialId.length]),
      this.credentialId,
      cose,
    );
    const clientDataJSON = enc.encode(
      JSON.stringify({
        type: "webauthn.create",
        challenge: options.challenge,
        origin: this.origin,
        crossOrigin: false,
      }),
    );
    const attestationObject = isoCBOR.encode(
      new Map<string, unknown>([
        ["fmt", "none"],
        ["attStmt", new Map()],
        ["authData", authData],
      ]) as unknown as Parameters<typeof isoCBOR.encode>[0],
    );
    return {
      id: this.id,
      rawId: this.id,
      type: "public-key" as const,
      clientExtensionResults: {},
      response: {
        clientDataJSON: b64url(clientDataJSON),
        attestationObject: b64url(attestationObject),
        transports: ["internal"],
      },
    };
  }

  /** Answers PublicKeyCredentialRequestOptionsJSON. `origin` overrides for phishing tests. */
  async assert(challenge: string, opts: { origin?: string; uv?: boolean } = {}) {
    this.counter += 1;
    const authData = concat(
      await sha256(enc.encode(this.rpId)),
      new Uint8Array([UP | (opts.uv === false ? 0 : UV)]),
      u32(this.counter),
    );
    const clientDataJSON = enc.encode(
      JSON.stringify({ type: "webauthn.get", challenge, origin: opts.origin ?? this.origin, crossOrigin: false }),
    );
    const raw = new Uint8Array(
      await crypto.subtle.sign(
        { name: "ECDSA", hash: "SHA-256" },
        this.keys.privateKey,
        concat(authData, await sha256(clientDataJSON)),
      ),
    );
    return {
      id: this.id,
      rawId: this.id,
      type: "public-key" as const,
      clientExtensionResults: {},
      response: {
        clientDataJSON: b64url(clientDataJSON),
        authenticatorData: b64url(authData),
        signature: b64url(derFromRaw(raw)),
        ...(this.userHandle ? { userHandle: b64url(this.userHandle) } : {}),
      },
    };
  }
}
