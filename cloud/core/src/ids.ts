import { IdPrefix } from "@pagerless/schema";

const CROCKFORD = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";

export type Random = (bytes: number) => Uint8Array;

export const cryptoRandom: Random = (n) => crypto.getRandomValues(new Uint8Array(n));

/** ULID: 48-bit ms timestamp + 80 bits of randomness, Crockford base32, lexicographically time-ordered. */
export function ulid(now: number, random: Random): string {
  let t = Math.max(0, Math.floor(now));
  let time = "";
  for (let i = 0; i < 10; i++) {
    time = CROCKFORD[t % 32] + time;
    t = Math.floor(t / 32);
  }
  const r = random(16);
  let rand = "";
  for (let i = 0; i < 16; i++) rand += CROCKFORD[(r[i] as number) % 32];
  return time + rand;
}

export function newId(prefix: keyof typeof IdPrefix, now: number, random: Random): string {
  return `${IdPrefix[prefix]}_${ulid(now, random)}`;
}
