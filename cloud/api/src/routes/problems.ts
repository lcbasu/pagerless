import {
  type Action,
  ActionKind,
  ActionTarget,
  type ApprovalProof,
  type AuditEntry,
  HumanAnswer,
  ProblemState,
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
import { notFound } from "../errors.js";

/** Audit pages scanned for a timeline. The contract has no per-problem audit query yet. */
const AUDIT_PAGE = 500;
const AUDIT_MAX_PAGES = 20;

async function problemAudit(c: Ctx, accountId: string, problemId: string): Promise<AuditEntry[]> {
  const acc = c.var.deps.account(accountId);
  const out: AuditEntry[] = [];
  let from = 0;
  for (let page = 0; page < AUDIT_MAX_PAGES; page++) {
    const batch = await upstream(c, "load the timeline", () => acc.audit(from, AUDIT_PAGE));
    for (const e of batch) if (e.data.problemId === problemId) out.push(e);
    if (batch.length < AUDIT_PAGE) break;
    from = (batch[batch.length - 1]?.seq ?? from) + 1;
  }
  return out;
}

/** Actions for a problem, found through the audit trail (every action write carries actionId). */
async function problemActions(c: Ctx, accountId: string, entries: AuditEntry[]): Promise<Action[]> {
  const ids = [...new Set(entries.map((e) => e.data.actionId).filter((x): x is string => typeof x === "string"))];
  const acc = c.var.deps.account(accountId);
  const actions = await Promise.all(ids.map((id) => upstream(c, "load the fixes", () => acc.getAction(id))));
  return actions.filter((a): a is Action => a !== null).sort((a, b) => a.createdAt - b.createdAt);
}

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

/** Plain words for an audit entry. Unknown kinds fall back to the kind itself, humanized. */
export function timelineText(e: AuditEntry): string {
  const title = typeof e.data.title === "string" ? e.data.title : null;
  const summary = typeof e.data.summary === "string" ? e.data.summary : null;
  const words = e.kind.replace(/[._]/g, " ").trim();
  const base = words.charAt(0).toUpperCase() + words.slice(1);
  return (summary ?? (title ? `${base}: ${title}` : base)).slice(0, 300);
}

const HOT = /open|page|call|fail|wake|broke|escalat/i;
const PAGED = /^(deliver|delivery|escalat|page|call)/i;

/** ProblemView (web) and { problem, actions } (phones): one superset. */
problems.get("/:id", async (c) => {
  const a = await requireAccount(c);
  const deps = c.var.deps;
  const id = c.req.param("id");
  const problem = await upstream(c, "load this problem", () => deps.account(a.accountId).getProblem(id));
  if (!problem) throw notFound("We couldn't find this problem.");
  const entries = await problemAudit(c, a.accountId, id);
  const project = await deps.directory.getProject(a.accountId, problem.projectId);
  const paged = entries.find((e) => PAGED.test(e.kind));
  return c.json({
    problem,
    actions: await problemActions(c, a.accountId, entries),
    timeline: entries.map((e) => ({ at: e.at, text: timelineText(e), hot: HOT.test(e.kind) })),
    appName: project?.name ?? "Your app",
    pagedAt: paged?.at ?? null,
  });
});

/**
 * "I'll handle it": turns down every fix still waiting for a yes, then marks the problem as yours.
 * Two AccountDO calls (the contract has no single method); each is idempotent to retry.
 */
problems.post("/:id/handle", async (c) => {
  const a = await requireAccount(c, { humanOnly: true });
  const id = c.req.param("id");
  const acc = c.var.deps.account(a.accountId);
  const problem = await upstream(c, "load this problem", () => acc.getProblem(id));
  if (!problem) throw notFound("We couldn't find this problem.");
  const pending = (await problemActions(c, a.accountId, await problemAudit(c, a.accountId, id))).filter(
    (x) => x.state === "proposed" || x.state === "awaiting_approval",
  );
  const rejected = await Promise.all(
    pending.map((x) => upstream(c, "turn down the fix", () => acc.reject(x.id, personOf(a)))),
  );
  const acked = await upstream(c, "mark this as yours", () => acc.ack(id, personOf(a)));
  return c.json({ problem: acked, actions: rejected });
});

problems.get("/:id/timeline", async (c) => {
  const a = await requireAccount(c);
  const id = c.req.param("id");
  const problem = await upstream(c, "load this problem", () => c.var.deps.account(a.accountId).getProblem(id));
  if (!problem) throw notFound("We couldn't find this problem.");
  const entries = await problemAudit(c, a.accountId, id);
  return c.json({
    timeline: entries.map((e) => ({ seq: e.seq, at: e.at, actor: e.actor, kind: e.kind, data: e.data })),
  });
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
 * Step 1 of approving: AccountDO issues a challenge bound to this one action and person.
 * Returns WebAuthn request options the browser or phone passes straight to the authenticator.
 */
actions.post("/:id/challenge", async (c) => {
  const a = await requireAccount(c, { humanOnly: true });
  const { user } = requireUser(c);
  const actionId = c.req.param("id");
  const acc = c.var.deps.account(a.accountId);
  const challenge = await upstream(c, "start the approval", () => acc.requestApproval(actionId, personOf(a)));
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
  const action = await upstream(c, "approve this fix", () =>
    c.var.deps.account(a.accountId).approve(c.req.param("id"), personOf(a), proof),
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
