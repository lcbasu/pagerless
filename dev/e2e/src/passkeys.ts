import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { z } from "zod";
import { DATA_DIR } from "./config.js";

/**
 * Passkeys that `make e2e` registered with its virtual authenticators, kept in dev/e2e/.data
 * (git-ignored). A run removes only these before saving a new one: the owner's real passkeys on the
 * same local account (Touch ID in their own browser) are never touched.
 */

const FILE = resolve(DATA_DIR, "e2e-passkeys.json");
const Ids = z.array(z.string());

export function readTestPasskeys(): string[] {
  if (!existsSync(FILE)) return [];
  const parsed = Ids.safeParse(JSON.parse(readFileSync(FILE, "utf8")));
  return parsed.success ? parsed.data : [];
}

export function writeTestPasskeys(ids: string[]): void {
  mkdirSync(DATA_DIR, { recursive: true });
  writeFileSync(FILE, JSON.stringify(ids), { mode: 0o600 });
}

/** The ones to remove: passkeys still on the account that an earlier run recorded as its own. */
export function testPasskeysToRemove(onAccount: string[], recorded: string[]): string[] {
  const mine = new Set(recorded);
  return onAccount.filter((id) => mine.has(id));
}

/** The passkey this run just saved: on the account now, not before. Null unless exactly one is new. */
export function newPasskey(before: string[], after: string[]): string | null {
  const old = new Set(before);
  const added = after.filter((id) => !old.has(id));
  return added.length === 1 ? (added[0] ?? null) : null;
}
