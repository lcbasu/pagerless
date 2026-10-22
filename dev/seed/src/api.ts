/**
 * Every HTTP call the seed makes to cloud/api, in one place, so aligning with the real routes is a
 * one-file change. Routes follow what other clients already call (apps/ios Endpoints.swift:
 * /v1/auth/email/start|verify, /v1/people, /v1/channels) and the documented intent for the rest
 * (projects, ingest keys, rule presets, secrets, host connections).
 *
 * Responses are read tolerantly (`{ id }` or `{ project: { id } }`) because the api is landing in
 * parallel; anything we cannot read is an ApiError with the route in it, never a silent default.
 */

export class ApiError extends Error {
  constructor(
    readonly method: string,
    readonly path: string,
    readonly status: number,
    detail: string,
  ) {
    const hint = status === 404 ? " (route not on this branch yet? align dev/seed/src/api.ts with cloud/api)" : "";
    super(`${method} ${path} → ${status}: ${detail}${hint}`);
    this.name = "ApiError";
  }
}

export type Session = { token: string; personId: string };

type Json = Record<string, unknown>;

export class PagerlessApi {
  constructor(
    private readonly baseUrl: string,
    private readonly fetchFn: typeof fetch,
    private readonly session: Session | null = null,
  ) {}

  as(session: Session): PagerlessApi {
    return new PagerlessApi(this.baseUrl, this.fetchFn, session);
  }

  async request<T = Json>(method: string, path: string, body?: unknown): Promise<T> {
    const headers: Record<string, string> = { accept: "application/json" };
    if (body !== undefined) headers["content-type"] = "application/json";
    if (this.session) headers.authorization = `Bearer ${this.session.token}`;
    let res: Response;
    try {
      res = await this.fetchFn(new URL(path, this.baseUrl), {
        method,
        headers,
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      });
    } catch (e) {
      throw new ApiError(method, path, 0, `api unreachable at ${this.baseUrl} (${(e as Error).message})`);
    }
    const text = await res.text();
    if (!res.ok) throw new ApiError(method, path, res.status, text.slice(0, 300));
    if (!text) return {} as T;
    try {
      return JSON.parse(text) as T;
    } catch {
      throw new ApiError(method, path, res.status, "response is not JSON");
    }
  }

  // ---- Auth (email link; the link lands in the shared Mailpit) ----
  startEmailLink(email: string): Promise<unknown> {
    return this.request("POST", "/v1/auth/email/start", { email });
  }
  async verifyEmailLink(token: string): Promise<Session> {
    const r = await this.request<Json>("POST", "/v1/auth/email/verify", { token });
    const s = (r.session as Json | undefined) ?? r;
    const t = s.token;
    const personId = s.personId;
    if (typeof t !== "string" || typeof personId !== "string") {
      throw new ApiError("POST", "/v1/auth/email/verify", 200, "no {token, personId} in response");
    }
    return { token: t, personId };
  }

  // ---- Projects and ingest keys ----
  async listProjects(): Promise<Array<{ id: string; name: string }>> {
    const r = await this.request<Json | unknown[]>("GET", "/v1/projects");
    return listOf(r, "projects") as Array<{ id: string; name: string }>;
  }
  async createProject(name: string): Promise<string> {
    return pickId(await this.request("POST", "/v1/projects", { name }), "project", "POST /v1/projects");
  }
  /** The raw key is returned once; only its hash is stored server-side. */
  async createIngestKey(projectId: string, label: string): Promise<string> {
    const path = `/v1/projects/${encodeURIComponent(projectId)}/keys`;
    const r = await this.request<Json>("POST", path, { label });
    const key = r.key ?? (r.ingestKey as Json | undefined)?.key ?? r.secret;
    if (typeof key !== "string") throw new ApiError("POST", path, 200, "no key in response");
    return key;
  }

  // ---- People ----
  async listPeople(): Promise<Array<{ id: string; email: string }>> {
    return listOf(await this.request("GET", "/v1/people"), "people") as Array<{ id: string; email: string }>;
  }
  async upsertPerson(p: {
    id?: string;
    name: string;
    email: string;
    role: "owner" | "member";
    order: number;
    phoneE164: string | null;
  }): Promise<string> {
    if (p.id) {
      await this.request("PUT", `/v1/people/${encodeURIComponent(p.id)}`, p);
      return p.id;
    }
    return pickId(await this.request("POST", "/v1/people", p), "person", "POST /v1/people");
  }

  // ---- Rules ----
  applyPreset(preset: "careful" | "balanced" | "handsoff"): Promise<unknown> {
    return this.request("POST", "/v1/rules/preset", { preset });
  }

  // ---- Account settings ----
  setTimeZone(timeZone: string): Promise<unknown> {
    return this.request("PUT", "/v1/settings", { timeZone });
  }

  // ---- Secrets: channel config holds references (`secret:<name>:<scope>`), never raw values ----
  async putSecret(name: string, scope: string, value: string): Promise<string> {
    const path = `/v1/secrets/${encodeURIComponent(name)}/${encodeURIComponent(scope)}`;
    const r = await this.request<Json>("PUT", path, { value });
    return typeof r.ref === "string" ? r.ref : `secret:${name}:${scope}`;
  }

  // ---- Channels ----
  async listChannels(): Promise<Array<{ id: string; kind: string; personId: string | null; config: Json }>> {
    return listOf(await this.request("GET", "/v1/channels"), "channels") as Array<{
      id: string;
      kind: string;
      personId: string | null;
      config: Json;
    }>;
  }
  async createChannel(c: {
    kind: string;
    personId: string | null;
    config: Record<string, string>;
    levels: Array<"wake" | "tell" | "log">;
  }): Promise<string> {
    return pickId(await this.request("POST", "/v1/channels", c), "channel", "POST /v1/channels");
  }

  // ---- Host connections ----
  async createConnection(c: {
    projectId: string;
    hostId: string;
    resource: string;
    accessToken: string;
    baseUrl: string;
  }): Promise<{ id: string; webhook: { url: string; secret: string } | null }> {
    const r = await this.request<Json>("POST", "/v1/connections", c);
    const id = pickId(r, "connection", "POST /v1/connections");
    const w = (r.webhook ?? (r.connection as Json | undefined)?.webhook) as Json | undefined;
    const webhook =
      w && typeof w.url === "string" && typeof w.secret === "string" ? { url: w.url, secret: w.secret } : null;
    return { id, webhook };
  }
}

function pickId(r: unknown, key: string, route: string): string {
  const o = r as Json;
  const id = o.id ?? (o[key] as Json | undefined)?.id;
  if (typeof id !== "string") {
    const [method = "", path = ""] = route.split(" ");
    throw new ApiError(method, path, 200, `no id in response`);
  }
  return id;
}

function listOf(r: unknown, key: string): Json[] {
  if (Array.isArray(r)) return r as Json[];
  const v = (r as Json)[key];
  return Array.isArray(v) ? (v as Json[]) : [];
}
