import type { PasskeyCredential } from "@pagerless/schema";
import type { PasskeyRecord } from "../directory.js";
import type { Deps } from "../env.js";
import { ApiError } from "../errors.js";

/**
 * AccountDO verifies approval assertions against its own copy of each person's passkeys
 * (AccountPasskeysApi). The directory is the source of truth for sign-in; these helpers keep
 * every account the user belongs to in step with it.
 */
export function toAccountCredential(p: PasskeyRecord, personId: string): PasskeyCredential {
  return {
    id: p.id,
    personId,
    publicKey: p.publicKey,
    counter: p.counter,
    ...(p.transports.length ? { transports: p.transports } : {}),
    createdAt: p.createdAt,
  };
}

/** Copies the given passkeys into each target account. Throws a plain 502 if an account can't be reached. */
export async function pushPasskeys(
  deps: Deps,
  passkeys: PasskeyRecord[],
  targets: Array<{ accountId: string; personId: string }>,
): Promise<void> {
  if (passkeys.length === 0) return;
  try {
    await Promise.all(
      targets.map(async (t) => {
        const acc = deps.account(t.accountId);
        const have = new Set((await acc.listPasskeys(t.personId)).map((p) => p.id));
        for (const p of passkeys) if (!have.has(p.id)) await acc.addPasskey(toAccountCredential(p, t.personId));
      }),
    );
  } catch (err) {
    console.error(JSON.stringify({ level: "error", what: "push passkeys to accounts", error: String(err) }));
    throw new ApiError("upstream", "We couldn't save your passkey everywhere it's needed. Please try again.");
  }
}

export async function removePasskeyEverywhere(
  deps: Deps,
  credentialId: string,
  targets: Array<{ accountId: string; personId: string }>,
): Promise<void> {
  try {
    await Promise.all(targets.map((t) => deps.account(t.accountId).removePasskey(t.personId, credentialId)));
  } catch (err) {
    console.error(JSON.stringify({ level: "error", what: "remove passkey from accounts", error: String(err) }));
    throw new ApiError("upstream", "We couldn't remove this passkey everywhere. Please try again.");
  }
}
