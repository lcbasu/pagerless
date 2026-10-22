import { AccountError, type Action } from "@pagerless/schema";
import { describe, expect, it, vi } from "vitest";
import { SESSION_COOKIE } from "../src/context.js";
import { SoftAuthenticator } from "./authenticator.js";
import { email, harness, WEB } from "./harness.js";

type H = ReturnType<typeof harness>;

async function registerPasskey(h: H): Promise<SoftAuthenticator> {
  const auth = await SoftAuthenticator.create("localhost", WEB);
  const opts = (await (await h.req("POST", "/v1/auth/passkey/register/options", { json: {} })).json()) as {
    challenge: string;
    user: { id: string };
    authenticatorSelection: { userVerification: string; residentKey: string };
  };
  expect(opts.authenticatorSelection).toMatchObject({ userVerification: "required", residentKey: "required" });
  const res = await h.req("POST", "/v1/auth/passkey/register/verify", {
    json: { response: await auth.register(opts), name: "Maya's iPhone" },
  });
  expect(res.status, await res.clone().text()).toBe(201);
  return auth;
}

async function passkeyLogin(h: H, auth: SoftAuthenticator, o: { origin?: string; uv?: boolean } = {}) {
  const opts = (await (await h.req("POST", "/v1/auth/passkey/login/options", { json: {} })).json()) as {
    challengeId: string;
    challenge: string;
    userVerification: string;
  };
  expect(opts.userVerification).toBe("required");
  return h.req("POST", "/v1/auth/passkey/login/verify", {
    json: { challengeId: opts.challengeId, response: await auth.assert(opts.challenge, o) },
  });
}

function seedAction(h: H, accountId: string, id = "act_0001"): Action {
  const acc = h.account(accountId);
  acc.addProblem({ id: "prb_pay", title: "Payments stopped working" });
  const action: Action = {
    id,
    problemId: "prb_pay",
    kind: "undo_update",
    title: "Undo the 3:08 update",
    params: {},
    target: null,
    proposedBy: "helper",
    policy: "ask",
    state: "awaiting_approval",
    reversible: true,
    approval: null,
    result: null,
    createdAt: 1,
    updatedAt: 1,
  };
  acc.actions.set(id, action);
  return action;
}

type Challenge = { actionId: string; challenge: string; publicKey: { challenge: string; allowCredentials: unknown[] } };

async function challenge(h: H, actionId: string): Promise<Challenge> {
  const res = await h.req("POST", `/v1/actions/${actionId}/challenge`, { json: {} });
  expect(res.status).toBe(200);
  return (await res.json()) as Challenge;
}

describe("passkeys (WebAuthn)", () => {
  it("registers a passkey, copies it to AccountDO, then logs in with it", async () => {
    const h = harness();
    const me = await h.signIn(email());
    const auth = await registerPasskey(h);
    expect(me.acc.passkeys).toEqual([
      expect.objectContaining({ id: auth.id, personId: me.personId, counter: 0, transports: ["internal"] }),
    ]);

    h.jar.clear();
    const res = await passkeyLogin(h, auth);
    expect(res.status).toBe(200);
    expect(((await res.json()) as { user: { id: string } }).user.id).toBe(me.userId);
    expect(h.jar.has(SESSION_COOKIE)).toBe(true);
  });

  it("needs a signed-in person to register", async () => {
    const h = harness();
    expect((await h.req("POST", "/v1/auth/passkey/register/options", { json: {} })).status).toBe(401);
  });

  it("refuses a login signed for another site, without user verification, or replayed", async () => {
    const h = harness();
    await h.signIn(email());
    const auth = await registerPasskey(h);
    h.jar.clear();
    expect((await passkeyLogin(h, auth, { origin: "https://evil.example" })).status).toBe(403);
    expect((await passkeyLogin(h, auth, { uv: false })).status).toBe(403);
    expect(h.jar.has(SESSION_COOKIE)).toBe(false);

    const opts = (await (await h.req("POST", "/v1/auth/passkey/login/options", { json: {} })).json()) as {
      challengeId: string;
      challenge: string;
    };
    const response = await auth.assert(opts.challenge);
    const body = { json: { challengeId: opts.challengeId, response } };
    expect((await h.req("POST", "/v1/auth/passkey/login/verify", body)).status).toBe(200);
    expect((await h.req("POST", "/v1/auth/passkey/login/verify", body)).status).toBe(410);
  });

  it("removes a passkey from the directory and from AccountDO", async () => {
    const h = harness();
    const me = await h.signIn(email());
    const auth = await registerPasskey(h);
    expect((await h.req("DELETE", `/v1/me/passkeys/${auth.id}`)).status).toBe(200);
    expect(me.acc.passkeys).toEqual([]);
    h.jar.clear();
    expect((await passkeyLogin(h, auth)).status).toBe(403);
  });
});

describe("passkey-signed approvals", () => {
  it("issues a challenge for one action and passes the signed assertion through to AccountDO", async () => {
    const h = harness();
    const me = await h.signIn(email());
    const auth = await registerPasskey(h);
    seedAction(h, me.accountId);

    const ch = await challenge(h, "act_0001");
    expect(ch.publicKey.challenge).toBe(ch.challenge);
    expect(ch.publicKey.allowCredentials).toEqual([expect.objectContaining({ id: auth.id })]);
    const response = await auth.assert(ch.challenge);
    const res = await h.req("POST", "/v1/actions/act_0001/approve", { json: { method: "passkey", response } });
    expect(res.status).toBe(200);
    expect(((await res.json()) as { action: Action }).action.state).toBe("approved");
    expect(me.acc.approvals).toEqual([
      {
        actionId: "act_0001",
        personId: me.personId,
        proof: {
          method: "passkey",
          credentialId: auth.id,
          clientDataJSON: response.response.clientDataJSON,
          authenticatorData: response.response.authenticatorData,
          signature: response.response.signature,
        },
      },
    ]);
  });

  it("rejects a replayed approval", async () => {
    const h = harness();
    const me = await h.signIn(email());
    const auth = await registerPasskey(h);
    seedAction(h, me.accountId);
    const ch = await challenge(h, "act_0001");
    const body = { json: { method: "passkey", response: await auth.assert(ch.challenge) } };
    expect((await h.req("POST", "/v1/actions/act_0001/approve", body)).status).toBe(200);
    const again = await h.req("POST", "/v1/actions/act_0001/approve", body);
    expect(again.status).toBe(409);
    expect(((await again.json()) as { error: { code: string } }).error.code).toBe("challenge_used");
  });

  it("rejects a signature made for a different action", async () => {
    const h = harness();
    const me = await h.signIn(email());
    const auth = await registerPasskey(h);
    seedAction(h, me.accountId, "act_0001");
    seedAction(h, me.accountId, "act_0002");
    const chA = await challenge(h, "act_0001");
    await challenge(h, "act_0002");
    const res = await h.req("POST", "/v1/actions/act_0002/approve", {
      json: { method: "passkey", response: await auth.assert(chA.challenge) },
    });
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({
      error: { code: "challenge_mismatch", message: "This approval was for a different fix." },
    });
    expect(me.acc.approvals).toEqual([]);
  });

  it("accepts the flat ApprovalProof a phone sends", async () => {
    const h = harness();
    const me = await h.signIn(email());
    const auth = await registerPasskey(h);
    seedAction(h, me.accountId);
    const ch = await challenge(h, "act_0001");
    const r = (await auth.assert(ch.challenge)).response;
    const res = await h.req("POST", "/v1/actions/act_0001/approve", {
      json: {
        method: "passkey",
        credentialId: auth.id,
        clientDataJSON: r.clientDataJSON,
        authenticatorData: r.authenticatorData,
        signature: r.signature,
      },
    });
    expect(res.status).toBe(200);
  });

  it("passes a tap as the session hash, never the session token", async () => {
    const h = harness();
    const me = await h.signIn(email());
    seedAction(h, me.accountId);
    await challenge(h, "act_0001");
    const res = await h.req("POST", "/v1/actions/act_0001/approve", { json: { method: "tap" } });
    // The fake AccountDO, like the real one for risky fixes, insists on a passkey.
    expect(res.status).toBe(403);
    expect(((await res.json()) as { error: { details: { reason: string } } }).error.details.reason).toBe(
      "passkey_required",
    );
  });

  it("keeps accounts apart: another account's action is not found, and its header is refused", async () => {
    const maya = harness();
    const m = await maya.signIn(email("maya"));
    seedAction(maya, m.accountId);

    const eve = harness();
    // Same in-memory AccountDOs: share Maya's fake so the action really exists elsewhere.
    for (const [id, acc] of maya.accounts) eve.accounts.set(id, acc);
    await eve.signIn(email("eve"));
    expect((await eve.req("POST", "/v1/actions/act_0001/challenge", { json: {} })).status).toBe(404);
    const viaHeader = await eve.req("POST", "/v1/actions/act_0001/challenge", {
      json: {},
      headers: { "x-pagerless-account": m.accountId },
    });
    expect(viaHeader.status).toBe(403);
    expect(m.acc.challenges.size).toBe(0);
  });

  it("refuses approvals from an agent token", async () => {
    const h = harness();
    const me = await h.signIn(email());
    seedAction(h, me.accountId);
    const tok = (await (await h.req("POST", "/v1/tokens", { json: { name: "Claude Code" } })).json()) as {
      token: string;
    };
    h.jar.clear();
    const res = await h.req("POST", "/v1/actions/act_0001/approve", {
      json: { method: "tap" },
      headers: { authorization: `Bearer ${tok.token}` },
      origin: null,
    });
    expect(res.status).toBe(403);
  });

  it("rejects and acks", async () => {
    const h = harness();
    const me = await h.signIn(email());
    seedAction(h, me.accountId);
    const rej = await h.req("POST", "/v1/actions/act_0001/reject", { json: {} });
    expect(((await rej.json()) as { action: Action }).action.state).toBe("rejected");
    const ack = await h.req("POST", "/v1/problems/prb_pay/ack", { json: {} });
    expect(ack.status).toBe(200);
    expect(me.acc.acks).toEqual([{ problemId: "prb_pay", personId: me.personId }]);
  });
});

describe("approving a fix that is already under way (bug #13)", () => {
  // Regression (walkthrough, 22 Oct): a second "Yes" after the fix started logged
  // "Uncaught AccountError: [invalid_state] action is verifying, not awaiting approval".
  it("a second challenge is a clean 409 and never reaches AccountDO", async () => {
    const h = harness();
    const me = await h.signIn(email());
    const a = seedAction(h, me.accountId);
    me.acc.actions.set(a.id, { ...a, state: "verifying" });
    const asked = vi.spyOn(me.acc, "requestApproval");
    const logged = vi.spyOn(console, "error");
    const res = await h.req("POST", `/v1/actions/${a.id}/challenge`, { json: {} });
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({
      error: { code: "already_running", message: "This fix is already running." },
    });
    expect(asked).not.toHaveBeenCalled();
    expect(logged).not.toHaveBeenCalled();
    logged.mockRestore();
  });

  it("says done, or no longer waiting, for the other states", async () => {
    const h = harness();
    const me = await h.signIn(email());
    const a = seedAction(h, me.accountId);
    me.acc.actions.set(a.id, { ...a, state: "done" });
    const done = await h.req("POST", `/v1/actions/${a.id}/challenge`, { json: {} });
    expect(done.status).toBe(409);
    expect(await done.json()).toMatchObject({ error: { code: "already_done", message: "This fix is already done." } });
    me.acc.actions.set(a.id, { ...a, state: "rejected" });
    const gone = await h.req("POST", `/v1/actions/${a.id}/challenge`, { json: {} });
    expect(gone.status).toBe(409);
    expect(await gone.json()).toMatchObject({
      error: {
        code: "invalid_state",
        message: "This fix isn't waiting for a yes any more. Refresh to see where it is.",
      },
    });
  });

  it("B5: a passkey AccountDO doesn't know is a typed 403 (passkey_unknown), with no error log", async () => {
    // Walkthrough, 22 Oct: "Uncaught AccountError: [proof_invalid] passkey is not registered to this person".
    const h = harness();
    const me = await h.signIn(email());
    const auth = await registerPasskey(h);
    seedAction(h, me.accountId);
    const ch = await challenge(h, "act_0001");
    me.acc.passkeys = []; // the directory has it; AccountDO doesn't
    const approve = vi.spyOn(me.acc, "approve");
    const logged = vi.spyOn(console, "error");
    const res = await h.req("POST", "/v1/actions/act_0001/approve", {
      json: { method: "passkey", response: await auth.assert(ch.challenge) },
    });
    expect(res.status).toBe(403);
    expect(await res.json()).toMatchObject({
      error: {
        code: "passkey_unknown",
        message: "This device's passkey isn't saved for you. Save one, then try again.",
      },
    });
    expect(approve).not.toHaveBeenCalled();
    expect(logged).not.toHaveBeenCalled();
    logged.mockRestore();
  });

  it("an approve that loses the race to a running fix is the same clean 409, with no error log", async () => {
    const h = harness();
    const me = await h.signIn(email());
    const a = seedAction(h, me.accountId);
    me.acc.approve = async () => {
      me.acc.actions.set(a.id, { ...a, state: "verifying" });
      throw new AccountError("invalid_state", "action is verifying, not awaiting approval");
    };
    const logged = vi.spyOn(console, "error");
    const res = await h.req("POST", `/v1/actions/${a.id}/approve`, { json: { method: "tap" } });
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({
      error: { code: "already_running", message: "This fix is already running." },
    });
    expect(logged).not.toHaveBeenCalled();
    logged.mockRestore();
  });
});
