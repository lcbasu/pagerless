import type { z } from "zod";

export type ErrorCode =
  | "bad_request"
  | "unauthorized"
  | "forbidden"
  | "not_found"
  | "conflict"
  | "gone"
  | "rate_limited"
  | "plan_limit"
  | "not_configured"
  | "not_implemented"
  | "upstream"
  | "internal";

const STATUS: Record<ErrorCode, number> = {
  bad_request: 400,
  unauthorized: 401,
  forbidden: 403,
  not_found: 404,
  conflict: 409,
  gone: 410,
  rate_limited: 429,
  plan_limit: 402,
  not_configured: 503,
  not_implemented: 501,
  upstream: 502,
  internal: 500,
};

/** An error whose message is safe to show a user (plain words, no internals). */
export class ApiError extends Error {
  readonly status: number;
  /** Machine code clients switch on: an ErrorCode, or a more specific one such as `challenge_expired`. */
  readonly code: string;
  constructor(
    code: ErrorCode,
    message: string,
    readonly details?: unknown,
    specific?: { code: string; status: number },
  ) {
    super(message);
    this.name = "ApiError";
    this.code = specific?.code ?? code;
    this.status = specific?.status ?? STATUS[code];
  }
}

export const badRequest = (m: string, d?: unknown) => new ApiError("bad_request", m, d);
export const unauthorized = (m = "Please sign in.") => new ApiError("unauthorized", m);
export const forbidden = (m = "You don't have access to this.") => new ApiError("forbidden", m);
export const notFound = (m = "Not found.") => new ApiError("not_found", m);

export function zodIssues(err: z.ZodError): Array<{ path: string; message: string }> {
  return err.issues.map((i) => ({ path: i.path.join("."), message: i.message }));
}

export function errorBody(code: string, message: string, requestId: string, details?: unknown) {
  return { error: { code, message, requestId, ...(details === undefined ? {} : { details }) } };
}
