import {
  type AuthenticationResponseJSON,
  generateAuthenticationOptions,
  generateRegistrationOptions,
  type RegistrationResponseJSON,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
} from "@simplewebauthn/server";
import { Hono } from "hono";
import { getCookie, setCookie } from "hono/cookie";
import { z } from "zod";
import { type AppEnv, type Ctx, readJson, requireUser } from "../context.js";
import { b64url, fromB64url } from "../crypto.js";
import type { PasskeyRecord } from "../directory.js";
import { ApiError, badRequest, forbidden } from "../errors.js";
import { issueSession, nativeSession } from "./session.js";
import { pushPasskeys } from "./sync.js";

export const PASSKEY_CHALLENGE_TTL_MS = 5 * 60_000;
const LOGIN_COOKIE = "__Secure-pl_pk";

const b64urlStr = z
  .string()
  .regex(/^[A-Za-z0-9_-]+$/)
  .max(16_384);

/** Shape check only; the WebAuthn library does the cryptographic validation. */
export const AssertionJson = z.looseObject({
  id: b64urlStr,
  rawId: b64urlStr,
  type: z.literal("public-key"),
  clientExtensionResults: z.record(z.string(), z.unknown()).default({}),
  response: z.looseObject({
    clientDataJSON: b64urlStr,
    authenticatorData: b64urlStr,
    signature: b64urlStr,
    userHandle: b64urlStr.optional(),
  }),
});
const AttestationJson = z.looseObject({
  id: b64urlStr,
  rawId: b64urlStr,
  type: z.literal("public-key"),
  clientExtensionResults: z.record(z.string(), z.unknown()).default({}),
  response: z.looseObject({
    clientDataJSON: b64urlStr,
    attestationObject: b64urlStr,
    transports: z.array(z.string().max(20)).max(10).optional(),
  }),
});

export function expectedOrigins(c: Ctx): string[] {
  const { config } = c.var.deps;
  return [...new Set([...config.webOrigins, config.apiOrigin])];
}

/**
 * Verifies a WebAuthn assertion against one stored challenge and the stored credential.
 * Requires user verification (Face ID / fingerprint / PIN), checks origin, rpId and the
 * signature counter, and records the new counter. Throws a plain-words 403 on any failure.
 */
export async function verifyAssertion(
  c: Ctx,
  input: { response: z.infer<typeof AssertionJson>; expectedChallenge: string; userId: string | null },
): Promise<PasskeyRecord> {
  const { directory, now, config } = c.var.deps;
  const cred = await directory.getPasskey(input.response.id);
  if (!cred) throw forbidden("We don't recognise this passkey.");
  if (input.userId !== null && cred.userId !== input.userId) throw forbidden("This passkey belongs to someone else.");
  const handle = input.response.response.userHandle;
  if (handle && new TextDecoder().decode(fromB64url(handle)) !== cred.userId) {
    throw forbidden("This passkey belongs to someone else.");
  }
  let verified = false;
  let newCounter = cred.counter;
  try {
    const r = await verifyAuthenticationResponse({
      // Shape validated above; the library re-validates every field it reads.
      response: input.response as unknown as AuthenticationResponseJSON,
      expectedChallenge: input.expectedChallenge,
      expectedOrigin: expectedOrigins(c),
      expectedRPID: config.rpId,
      credential: {
        id: cred.id,
        publicKey: fromB64url(cred.publicKey),
        counter: cred.counter,
        transports: cred.transports,
      },
      requireUserVerification: true,
    });
    verified = r.verified;
    newCounter = r.authenticationInfo.newCounter;
  } catch {
    verified = false;
  }
  if (!verified) throw forbidden("The passkey check failed. Please try again.");
  await directory.markPasskeyUsed(cred.id, newCounter, now());
  return cred;
}

export const passkeyAuth = new Hono<AppEnv>();

passkeyAuth.post("/register/options", async (c) => {
  const { user } = requireUser(c);
  const { directory, random, now, config } = c.var.deps;
  const existing = await directory.listPasskeys(user.id);
  const options = await generateRegistrationOptions({
    rpName: config.rpName,
    rpID: config.rpId,
    userName: user.email,
    userDisplayName: user.name,
    userID: new Uint8Array(new TextEncoder().encode(user.id)),
    challenge: random(32),
    attestationType: "none",
    excludeCredentials: existing.map((p) => ({ id: p.id, transports: p.transports })),
    authenticatorSelection: { residentKey: "required", userVerification: "required" },
    timeout: PASSKEY_CHALLENGE_TTL_MS,
  });
  await directory.putChallenge({
    id: `register:${user.id}`,
    purpose: "register",
    userId: user.id,
    challenge: options.challenge,
    expiresAt: now() + PASSKEY_CHALLENGE_TTL_MS,
  });
  return c.json(options);
});

passkeyAuth.post("/register/verify", async (c) => {
  const { user } = requireUser(c);
  const { directory, now, config } = c.var.deps;
  const body = await readJson(c, z.object({ response: AttestationJson, name: z.string().trim().max(60).optional() }));
  const saved = await directory.takeChallenge(`register:${user.id}`, now());
  if (!saved) throw new ApiError("gone", "This passkey setup timed out. Please start again.");
  let info: Awaited<ReturnType<typeof verifyRegistrationResponse>>;
  try {
    info = await verifyRegistrationResponse({
      response: body.response as unknown as RegistrationResponseJSON,
      expectedChallenge: saved.challenge,
      expectedOrigin: expectedOrigins(c),
      expectedRPID: config.rpId,
      requireUserVerification: true,
    });
  } catch {
    throw badRequest("We couldn't save this passkey. Please try again.");
  }
  if (!info.verified) throw badRequest("We couldn't save this passkey. Please try again.");
  const { credential, credentialDeviceType, credentialBackedUp } = info.registrationInfo;
  if (await directory.getPasskey(credential.id)) throw new ApiError("conflict", "This passkey is already saved.");
  const at = now();
  const record: PasskeyRecord = {
    id: credential.id,
    userId: user.id,
    publicKey: b64url(credential.publicKey),
    counter: credential.counter,
    transports: credential.transports ?? body.response.response.transports ?? [],
    deviceType: credentialDeviceType,
    backedUp: credentialBackedUp,
    name: body.name || "Passkey",
    createdAt: at,
    lastUsedAt: null,
  };
  // AccountDO copies first: it verifies approvals, so a passkey it doesn't know would fail at 3 a.m.
  const memberships = await directory.listMemberships(user.id);
  await pushPasskeys(c.var.deps, [record], memberships);
  await directory.addPasskey(record);
  return c.json({ ok: true, passkey: publicPasskey(record) }, 201);
});

passkeyAuth.post("/login/options", async (c) => {
  const { directory, random, now, config } = c.var.deps;
  const challengeId = b64url(random(16));
  const options = await generateAuthenticationOptions({
    rpID: config.rpId,
    challenge: random(32),
    userVerification: "required",
    timeout: PASSKEY_CHALLENGE_TTL_MS,
  });
  await directory.putChallenge({
    id: `login:${challengeId}`,
    purpose: "login",
    userId: null,
    challenge: options.challenge,
    expiresAt: now() + PASSKEY_CHALLENGE_TTL_MS,
  });
  // Browsers get the challenge id in a short-lived cookie too, so they can post back just `{ response }`.
  setCookie(c, LOGIN_COOKIE, challengeId, {
    httpOnly: true,
    secure: true,
    sameSite: "Strict",
    path: "/v1/auth/passkey",
    maxAge: PASSKEY_CHALLENGE_TTL_MS / 1000,
  });
  return c.json({ ...options, challengeId });
});

passkeyAuth.post("/login/verify", async (c) => {
  const { directory, now } = c.var.deps;
  const body = await readJson(c, z.object({ challengeId: b64urlStr.max(64).optional(), response: AssertionJson }));
  const challengeId = body.challengeId ?? getCookie(c, LOGIN_COOKIE);
  if (!challengeId) throw badRequest("Start the passkey sign-in again.");
  const saved = await directory.takeChallenge(`login:${challengeId}`, now());
  if (!saved) throw new ApiError("gone", "This sign-in timed out. Please try again.");
  const cred = await verifyAssertion(c, { response: body.response, expectedChallenge: saved.challenge, userId: null });
  const user = await directory.getUser(cred.userId);
  if (!user) throw forbidden("We don't recognise this passkey.");
  const token = await issueSession(c, user.id);
  return c.json({ ok: true, user, ...(await nativeSession(c, token, user.id)) });
});

export function publicPasskey(p: PasskeyRecord) {
  return {
    id: p.id,
    name: p.name,
    deviceType: p.deviceType,
    backedUp: p.backedUp,
    createdAt: p.createdAt,
    lastUsedAt: p.lastUsedAt,
  };
}
