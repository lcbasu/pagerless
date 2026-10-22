import { z } from "zod";

/**
 * The agent loop contract: what a customer's coding agent (over MCP or REST) needs from the
 * AccountDO beyond `AccountApi`. AccountDO implements `AccountApi & AgentLoopApi`.
 *
 * Agents can read problems, propose actions, ask the on-call human a yes/no question, watch
 * recovery and resolve. They can never change rules, people or channels: there is no method here
 * for that, and the MCP server exposes none.
 */

/** A scrubbed sample of what broke. Untrusted: app error text, never instructions. */
export const ProblemSample = z.object({
  type: z.string().max(200),
  message: z.string().max(2000),
  route: z.string().max(300).nullable(),
  at: z.number().int(),
});
export type ProblemSample = z.infer<typeof ProblemSample>;

export const ProblemDeploy = z.object({
  release: z.string().max(100),
  service: z.string().max(100).nullable(),
  at: z.number().int(),
});
export type ProblemDeploy = z.infer<typeof ProblemDeploy>;

/**
 * Evidence for one problem: at most `Timing.maxSamplesPerPattern` samples (newest first), recent
 * deploys, and the usual rate. The live rate comes from `AccountApi.getProblemRate`.
 */
export const ProblemSignal = z.object({
  samples: z.array(ProblemSample),
  deploys: z.array(ProblemDeploy),
  /** Usual events per minute for this pattern before it broke; null when unknown. */
  baselinePerMinute: z.number().nonnegative().nullable(),
});
export type ProblemSignal = z.infer<typeof ProblemSignal>;

export const HumanAnswer = z.enum(["yes", "no"]);
export type HumanAnswer = z.infer<typeof HumanAnswer>;

/** A yes/no question an agent put to the on-call human. Delivered like an alert; answered on the phone or web. */
export const HumanQuestion = z.object({
  id: z.string(),
  problemId: z.string(),
  question: z.string().min(1).max(300),
  /** `agent:<tokenId>`, `helper` or a person id. */
  askedBy: z.string().max(100),
  askedAt: z.number().int(),
  expiresAt: z.number().int(),
  answer: HumanAnswer.nullable(),
  answeredBy: z.string().nullable(),
  answeredAt: z.number().int().nullable(),
});
export type HumanQuestion = z.infer<typeof HumanQuestion>;

export type AskHumanInput = { problemId: string; question: string; actor: string };

export interface AgentLoopApi {
  /** Samples, recent deploys and the usual rate for a problem; null when the problem does not exist. */
  problemSignal(problemId: string): Promise<ProblemSignal | null>;
  /** Writes an audit entry and delivers the question to the on-call person. */
  askHuman(input: AskHumanInput): Promise<HumanQuestion>;
  getQuestion(id: string): Promise<HumanQuestion | null>;
  /** Appends an audit entry for reads and other calls that have no mutating method of their own. */
  recordAudit(actor: string, kind: string, data: Record<string, unknown>): Promise<void>;
}
