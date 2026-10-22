import {
  type Action,
  ActionKind,
  ActionTarget,
  type ApprovalProof,
  HumanAnswer,
  ProblemState,
  type ProblemView,
  problemNeedsYou,
} from "@pagerless/schema";
import { Hono } from "hono";
import { z } from "zod";
import { AssertionJson } from "../auth/passkey.js";
import {
  type AppEnv,
  type Ctx,
  parseQuery,
  personOf,
  readJson,
  requireAccount,
  requireUser,
  upstream,
} from "../context.js";
import { ApiError, notFound } from "../errors.js";

export const problems = new Hono<AppEnv>();

problems.get("/", async (c) => {
  const a = await requireAccount(c);
  const q = parseQuery(
    c,
    z.object({ state: ProblemState.optional(), limit: z.coerce.number().int().min(1).max(200).optional() }),
  );
  const list = await upstream(c, "load problems", () =>
    c.var.deps.account(a.accountId).listProblems({ ...(q.state ? { state: q.state } : {}), limit: q.limit ?? 50 }),
  );
  return c.json({ problems: list });
});

const TimelineQuery = z.object({ limit: z.coerce.number().int().min(1).max(500).optional() });

/**
 * ProblemView (web) and { problem, actions } (phones): one superset, from one AccountDO read over
 * indexed per-problem tables (actions by problem, the plain-words timeline, pagedAt).
 */
problems.get("/:id", async (c) => {
  const a = await requireAccount(c);
  const deps = c.var.deps;
  const id = c.req.param("id");
  const q = parseQuery(c, TimelineQuery);
  const detail = await upstream(c, "load this problem", () => deps.account(a.accountId).problemDetail(id, q.limit));
  if (!detail) throw notFound("We couldn't find this problem.");
  const project = await deps.directory.getProject(a.accountId, detail.problem.projectId);
  const view: ProblemView = { ...detail, appName: project?.name ?? "Your app", needsYou: problemNeedsYou(detail) };
  return c.json(view);
});

/**
 * "I'll handle it": AccountDO turns down every fix still waiting for a yes and marks the problem as
 * yours in one transaction, so it can never half-apply.
 */
problems.post("/:id/handle", async (c) => {
  const a = await requireAccount(c, { humanOnly: true });
  const id = c.req.param("id");
  const handled = await upstream(c, "mark this as yours", () =>
    c.var.deps.account(a.accountId).handleProblem(id, personOf(a)),
  );
  return c.json(handled);
});

/** The plain-words timeline on its own (newest `limit` entries, oldest first). */
problems.get("/:id/timeline", async (c) => {
  const a = await requireAccount(c);
  const id = c.req.param("id");
  const q = parseQuery(c, TimelineQuery);
  const acc = c.var.deps.account(a.accountId);
  const problem = await upstream(c, "load this problem", () => acc.getProblem(id));
  if (!problem) throw notFound("We couldn't find this problem.");
  const timeline = await upstream(c, "load the timeline", () => acc.problemTimeline(id, q.limit));
  return c.json({ timeline });
});

problems.post("/:id/ack", async (c) => {
  const a = await requireAccount(c, { humanOnly: true });
  const id = c.req.param("id");
  const problem = await upstream(c, "mark this as yours", () => c.var.deps.account(a.accountId).ack(id, personOf(a)));
  return c.json({ problem });
});

problems.post("/:id/resolve", async (c) => {
  const a = await requireAccount(c);
  const id = c.req.param("id");
  const body = await readJson(c, z.object({ summary: z.string().trim().min(1).max(2000) }));
  const problem = await upstream(c, "close this problem", () =>
    c.var.deps.account(a.accountId).resolve(id, a.actor, body.summary),
  );
  return c.json({ problem });
});

const ProposeBody = z.object({
  kind: ActionKind,
  title: z.string().trim().min(1).max(200),
  params: z.record(z.string(), z.unknown()).default({}),
  target: ActionTarget.nullable().default(null),
  reversible: z.boolean(),
});

/** People and agents (API tokens) propose; policy in AccountDO decides alone / ask / never. */
problems.post("/:id/actions", async (c) => {
  const a = await requireAccount(c);
  const body = await readJson(c, ProposeBody);
  const action = await upstream(c, "propose this fix", () =>
    c.var.deps.account(a.accountId).proposeAction({
      problemId: c.req.param("id"),
      ...body,
      proposedBy: a.role === "agent" ? "agent" : "human",
      actor: a.actor,
    }),
  );
  return c.json({ action }, 201);
});

export const actions = new Hono<AppEnv>();

actions.get("/:id", async (c) => {
  const a = await requireAccount(c);
  const action = await upstream(c, "load this fix", () => c.var.deps.account(a.accountId).getAction(c.req.param("id")));
  if (!action) throw notFound("We couldn't find this fix.");
  return c.json({ action });
});

/**
 * A yes for a fix that is no longer waiting for one (a second tap, another device, a retry):
 * a plain 409 the clients can show as is (bug #13).
 */
export function notAwaitingYes(state: Action["state"]): ApiError {
  const conflict = (code: string, message: string) =>
    new ApiError("conflict", message, { state }, { code, status: 409 });
  switch (state) {
    case "approved":
    case "running":
    case "verifying":
      return conflict("already_running", "This fix is already running.");
    case "done":
      return conflict("already_done", "This fix is already done.");
    default:
      return conflict("invalid_state", "This fix isn't waiting for a yes any more. Refresh to see where it is.");
  }
}

/**
 * A passkey AccountDO doesn't have for this person (another device, removed, never copied): a typed
 * 403 the clients can show as is, checked here so AccountDO never throws (workerd logs that as
 * uncaught).
 */
export function passkeyUnknown(): ApiError {
  return new ApiError(
    "forbidden",
    "This device's passkey isn't saved for you. Save one, then try again.",
    {},
    { code: "passkey_unknown", status: 403 },
  );
}

/**
 * AccountDO is the authority on state; this pre-check only keeps the common repeat (a second yes)
 * from becoming a thrown error inside AccountDO, which workerd logs as uncaught.
 */
async function requireAwaitingYes(c: Ctx, acc: ReturnType<Ctx["var"]["deps"]["account"]>, actionId: string) {
  const action = await upstream(c, "load this fix", () => acc.getAction(actionId));
  if (!action) throw notFound("We couldn't find this fix.");
  if (action.state !== "awaiting_approval") throw notAwaitingYes(action.state);
}

/** A typed invalid_state from AccountDO (lost a race) gets the same plain answer as the pre-check. */
async function explainInvalidState<T>(
  acc: ReturnType<Ctx["var"]["deps"]["account"]>,
  actionId: string,
  fn: () => Promise<T>,
): Promise<T> {
  try {
    return await fn();
  } catch (err) {
    if (err instanceof ApiError && err.code === "invalid_state") {
      const now = await acc.getAction(actionId).catch(() => null);
      if (now && now.state !== "awaiting_approval") throw notAwaitingYes(now.state);
    }
    throw err;
  }
}

/**
 * Step 1 of approving: AccountDO issues a challenge bound to this one action and person.
 * Returns WebAuthn request options the browser or phone passes straight to the authenticator.
 */
actions.post("/:id/challenge", async (c) => {
  const a = await requireAccount(c, { humanOnly: true });
  const { user } = requireUser(c);
  const actionId = c.req.param("id");
  const acc = c.var.deps.account(a.accountId);
  await requireAwaitingYes(c, acc, actionId);
  const challenge = await explainInvalidState(acc, actionId, () =>
    upstream(c, "start the approval", () => acc.requestApproval(actionId, personOf(a))),
  );
  const passkeys = await c.var.deps.directory.listPasskeys(user.id);
  return c.json({
    ...challenge,
    publicKey: {
      challenge: challenge.challenge,
      rpId: c.var.deps.config.rpId,
      allowCredentials: passkeys.map((p) => ({ id: p.id, type: "public-key", transports: p.transports })),
      userVerification: "required",
      timeout: Math.max(0, challenge.expiresAt - c.var.deps.now()),
    },
  });
});

const b64u = z
  .string()
  .regex(/^[A-Za-z0-9_-]+$/)
  .max(16_384);
/** Browsers send the WebAuthn JSON (`response`); phones may send the ApprovalProof fields flat. */
const ApproveBody = z.union([
  z.object({ method: z.literal("passkey"), response: AssertionJson }),
  z.object({
    method: z.literal("passkey"),
    credentialId: b64u,
    clientDataJSON: b64u,
    authenticatorData: b64u,
    signature: b64u,
  }),
  z.object({ method: z.literal("tap") }),
]);
/** The web client wraps the proof: `{ proof }`. */
const ApproveRequest = z.union([ApproveBody, z.object({ proof: ApproveBody }).transform((x) => x.proof)]);

/**
 * Step 2: the signed assertion goes to AccountDO unchanged. AccountDO checks it against the
 * challenge it issued for this action (single use, not expired) and the person's stored passkey.
 */
actions.post("/:id/approve", async (c) => {
  const a = await requireAccount(c, { humanOnly: true });
  const p = requireUser(c);
  const body = await readJson(c, ApproveRequest);
  let proof: ApprovalProof;
  if (body.method === "tap") {
    // The session hash, never the session token: proof data ends up in the audit log.
    proof = { method: "tap", sessionId: p.sessionHash };
  } else if ("response" in body) {
    proof = {
      method: "passkey",
      credentialId: body.response.id,
      clientDataJSON: body.response.response.clientDataJSON,
      authenticatorData: body.response.response.authenticatorData,
      signature: body.response.response.signature,
    };
  } else {
    proof = {
      method: "passkey",
      credentialId: body.credentialId,
      clientDataJSON: body.clientDataJSON,
      authenticatorData: body.authenticatorData,
      signature: body.signature,
    };
  }
  // No state pre-check here: AccountDO's replay and challenge checks answer a repeated proof precisely.
  const acc = c.var.deps.account(a.accountId);
  const actionId = c.req.param("id");
  if (proof.method === "passkey") {
    const credentialId = proof.credentialId;
    const saved = await upstream(c, "check your passkey", () => acc.listPasskeys(personOf(a)));
    if (!saved.some((k) => k.id === credentialId)) throw passkeyUnknown();
  }
  const action = await explainInvalidState(acc, actionId, () =>
    upstream(c, "approve this fix", () => acc.approve(actionId, personOf(a), proof)),
  );
  return c.json({ action });
});

actions.post("/:id/reject", async (c) => {
  const a = await requireAccount(c, { humanOnly: true });
  const action = await upstream(c, "turn down this fix", () =>
    c.var.deps.account(a.accountId).reject(c.req.param("id"), personOf(a)),
  );
  return c.json({ action });
});

export const questions = new Hono<AppEnv>();

questions.get("/:id", async (c) => {
  const a = await requireAccount(c);
  const q = await upstream(c, "load this question", () =>
    c.var.deps.account(a.accountId).getQuestion(c.req.param("id")),
  );
  if (!q) throw notFound("We couldn't find this question.");
  return c.json({ question: q });
});

questions.post("/:id/answer", async (c) => {
  const a = await requireAccount(c, { humanOnly: true });
  const body = await readJson(c, z.object({ answer: HumanAnswer }));
  const question = await upstream(c, "send your answer", () =>
    c.var.deps.account(a.accountId).answerQuestion(c.req.param("id"), personOf(a), body.answer),
  );
  return c.json({ question });
});
