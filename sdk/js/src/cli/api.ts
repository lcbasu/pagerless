import {
  type CliAuthorizeBody,
  CliAuthorizeStart,
  CliCapabilities,
  type CliReport,
  CliTokenPoll,
} from "@pagerless/schema/cli";
import { z } from "zod";

/** The CLI's view of the Pagerless api. Every reply is checked with the shared schema before use. */

export const DEFAULT_API = "https://app.pagerless.dev";

export class CliApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "CliApiError";
  }
}

const ErrorBody = z.object({ error: z.object({ code: z.string(), message: z.string().max(500) }) });
const ProjectRef = z.object({ id: z.string(), name: z.string() });
const KeyReply = z.object({ key: z.string().startsWith("pl_"), id: z.string() });

export interface CliApi {
  readonly base: string;
  authorize(b: CliAuthorizeBody): Promise<CliAuthorizeStart>;
  poll(pollToken: string): Promise<CliTokenPoll>;
  capabilities(): Promise<CliCapabilities>;
  projects(): Promise<Array<{ id: string; name: string }>>;
  createProject(name: string): Promise<{ id: string; name: string }>;
  mintKey(projectId: string, kind?: "server" | "client"): Promise<{ key: string; id: string }>;
  report(r: CliReport): Promise<{ ok: boolean }>;
  connectHost(b: { projectId: string; hostId: string; resource: string; accessToken: string }): Promise<{ id: string }>;
  /** Hosts already connected for undo, so a rerun doesn't ask for a token again. */
  connections(projectId: string): Promise<Array<{ hostId: string; resource: string }>>;
}

export function cliApi(o: { base: string; fetch: typeof fetch; token?: () => string | null }): CliApi {
  const base = o.base.replace(/\/$/, "");
  async function call<S extends z.ZodType>(
    method: "GET" | "POST",
    path: string,
    schema: S,
    body?: unknown,
  ): Promise<z.infer<S>> {
    const headers: Record<string, string> = { accept: "application/json", "user-agent": "pagerless-cli" };
    const token = o.token?.() ?? null;
    if (token) headers.authorization = `Bearer ${token}`;
    if (body !== undefined) headers["content-type"] = "application/json";
    let res: Response;
    try {
      res = await o.fetch(`${base}${path}`, {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
      });
    } catch {
      throw new CliApiError(0, "network", `Couldn't reach ${base}. Check your connection and try again.`);
    }
    let json: unknown = null;
    try {
      json = await res.json();
    } catch {
      json = null;
    }
    if (!res.ok) {
      const e = ErrorBody.safeParse(json);
      throw new CliApiError(
        res.status,
        e.success ? e.data.error.code : `http_${res.status}`,
        e.success ? e.data.error.message : `Pagerless answered ${res.status}.`,
      );
    }
    const parsed = schema.safeParse(json);
    if (!parsed.success)
      throw new CliApiError(
        res.status,
        "bad_response",
        "Pagerless sent a reply this version can't read. Update with npx pagerless@latest.",
      );
    return parsed.data;
  }
  return {
    base,
    authorize: (b: CliAuthorizeBody) => call("POST", "/v1/cli/authorize", CliAuthorizeStart, b),
    poll: (pollToken: string) => call("POST", "/v1/cli/token", CliTokenPoll, { pollToken }),
    capabilities: () => call("GET", "/v1/cli/capabilities", CliCapabilities),
    projects: () => call("GET", "/v1/projects", z.object({ projects: z.array(ProjectRef) })).then((r) => r.projects),
    createProject: (name: string) =>
      call("POST", "/v1/projects", z.object({ project: ProjectRef }), { name, host: null }).then((r) => r.project),
    /** "client": a publishable pl_pub_ key for apps on people's devices (events only). */
    mintKey: (projectId: string, kind: "server" | "client" = "server") =>
      call("POST", `/v1/projects/${encodeURIComponent(projectId)}/keys`, KeyReply, kind === "client" ? { kind } : {}),
    report: (r: CliReport) => call("POST", "/v1/cli/report", z.object({ ok: z.boolean() }), r),
    connectHost: (b: { projectId: string; hostId: string; resource: string; accessToken: string }) =>
      call("POST", "/v1/connections", z.looseObject({ id: z.string() }), b),
    connections: (projectId: string) =>
      call(
        "GET",
        `/v1/connections?project=${encodeURIComponent(projectId)}`,
        z.object({ connections: z.array(z.looseObject({ hostId: z.string(), resource: z.string() })) }),
      ).then((r) => r.connections),
  };
}
