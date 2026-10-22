/** Small crypto and encoding helpers. Pure where possible; randomness is injected. */

export type Random = (n: number) => Uint8Array<ArrayBuffer>;

export const platformRandom: Random = (n) => {
  const b = new Uint8Array(n);
  crypto.getRandomValues(b);
  return b;
};

const enc = new TextEncoder();

export function b64url(bytes: Uint8Array): string {
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function fromB64url(s: string): Uint8Array<ArrayBuffer> {
  const pad = s.length % 4 === 0 ? "" : "=".repeat(4 - (s.length % 4));
  const bin = atob(s.replace(/-/g, "+").replace(/_/g, "/") + pad);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export function b64(bytes: Uint8Array): string {
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s);
}

export function hex(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

export async function sha256Hex(input: string): Promise<string> {
  return hex(new Uint8Array(await crypto.subtle.digest("SHA-256", enc.encode(input))));
}

export async function sha256B64url(input: string): Promise<string> {
  return b64url(new Uint8Array(await crypto.subtle.digest("SHA-256", enc.encode(input))));
}

async function hmac(alg: "SHA-1" | "SHA-256", key: string, msg: string): Promise<Uint8Array> {
  const k = await crypto.subtle.importKey("raw", enc.encode(key), { name: "HMAC", hash: alg }, false, ["sign"]);
  return new Uint8Array(await crypto.subtle.sign("HMAC", k, enc.encode(msg)));
}

export async function hmacSha1B64(key: string, msg: string): Promise<string> {
  return b64(await hmac("SHA-1", key, msg));
}

export async function hmacSha1Hex(key: string, msg: string): Promise<string> {
  return hex(await hmac("SHA-1", key, msg));
}

export async function hmacSha256Hex(key: string, msg: string): Promise<string> {
  return hex(await hmac("SHA-256", key, msg));
}

/** Constant-time string compare. Length is not secret here (all compared values have public formats). */
export function safeEqual(a: string, b: string): boolean {
  const ab = enc.encode(a);
  const bb = enc.encode(b);
  if (ab.byteLength !== bb.byteLength) return false;
  return crypto.subtle.timingSafeEqual(ab, bb);
}

const CROCKFORD = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";

/** ULID: 48-bit ms time + 80 random bits, Crockford base32, 26 chars, sortable by time. */
export function ulid(now: number, random: Random): string {
  let t = Math.floor(now);
  let time = "";
  for (let i = 0; i < 10; i++) {
    time = (CROCKFORD[t % 32] ?? "0") + time;
    t = Math.floor(t / 32);
  }
  const r = random(16);
  let rand = "";
  for (let i = 0; i < 16; i++) rand += CROCKFORD[(r[i] ?? 0) % 32];
  return time + rand;
}

export function newId(prefix: string, now: number, random: Random): string {
  return `${prefix}_${ulid(now, random).toLowerCase()}`;
}

/** Opaque bearer secret with a recognizable prefix (so secret scanners can find leaked ones). */
export function newSecret(prefix: string, random: Random, bytes = 32): string {
  return `${prefix}${b64url(random(bytes))}`;
}
