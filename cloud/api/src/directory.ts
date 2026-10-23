import { DurableObject } from "cloudflare:workers";

/**
 * DirectoryDO: the small accounts layer that sits in front of the per-customer AccountDO.
 * Users, sign-in identities, sessions, account membership, invites, passkey credentials,
 * one-time sign-in tokens, OAuth state, WebAuthn challenges, API tokens, ingest-key index
 * and projects.
 *
 * Only hashes of bearer secrets are stored here (sessions, sign-in links, API tokens, ingest keys).
 * Every time-sensitive method takes `at` from the caller so tests control the clock.
 * Single instance for now ("global"); `directoryName()` is the one place to change for sharding.
 */

export type Role = "owner" | "member";
export type User = { id: string; email: string; name: string; createdAt: number };
export type Membership = { accountId: string; accountName: string; personId: string; role: Role; plan: Plan };
export type Plan = "free" | "team";
export type Project = { id: string; name: string; host: string | null; createdAt: number; pausedAt: number | null };
/** A host connection. Secrets live in AccountDO; only their references are kept here. */
export type Connection = {
  id: string;
  accountId: string;
  projectId: string;
  hostId: string;
  resource: string;
  baseUrl: string | null;
  tokenRef: string;
  webhookRef: string;
  createdAt: number;
};
export type PasskeyRecord = {
  id: string;
  userId: string;
  publicKey: string;
  counter: number;
  transports: string[];
  deviceType: string;
  backedUp: boolean;
  name: string;
  createdAt: number;
  lastUsedAt: number | null;
};
export type ChallengeRecord = {
  id: string;
  purpose: string;
  userId: string | null;
  challenge: string;
  expiresAt: number;
};
export type ApiTokenInfo = {
  id: string;
  name: string;
  createdBy: string;
  createdAt: number;
  lastUsedAt: number | null;
  revokedAt: number | null;
};
export type IngestKeyInfo = {
  id: string;
  projectId: string;
  last4: string;
  createdBy: string;
  createdAt: number;
  revokedAt: number | null;
};
/** A CLI waiting for, or holding, an owner's approval (`npx pagerless connect`). Hashes only. */
export type CliGrant = {
  id: string;
  userCode: string;
  client: string;
  host: string | null;
  repo: string | null;
  state: "pending" | "approved" | "denied" | "used";
  accountId: string | null;
  userId: string | null;
  createdAt: number;
  expiresAt: number;
};
export type CliPoll =
  | { status: "pending" | "denied" | "expired" | "used" | "slow_down" }
  | { status: "approved"; accountId: string; userId: string };
export type CliTokenGrant = {
  grantId: string;
  accountId: string;
  userId: string;
  repo: string | null;
  expiresAt: number;
};
export type SigninConsume =
  | { ok: true; email: string; next: string | null }
  | { ok: false; reason: "unknown" | "used" | "expired" };

export function directoryName(): string {
  return "global";
}

type Row = Record<string, ArrayBuffer | string | number | null>;

const SCHEMA = `
CREATE TABLE IF NOT EXISTS users (id TEXT PRIMARY KEY, email TEXT NOT NULL UNIQUE, name TEXT NOT NULL, created_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS identities (provider TEXT NOT NULL, subject TEXT NOT NULL, user_id TEXT NOT NULL, PRIMARY KEY (provider, subject));
CREATE TABLE IF NOT EXISTS sessions (hash TEXT PRIMARY KEY, user_id TEXT NOT NULL, created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL, last_seen_at INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS sessions_user ON sessions (user_id);
CREATE TABLE IF NOT EXISTS accounts (id TEXT PRIMARY KEY, name TEXT NOT NULL, plan TEXT NOT NULL, created_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS memberships (user_id TEXT NOT NULL, account_id TEXT NOT NULL, person_id TEXT NOT NULL, role TEXT NOT NULL, created_at INTEGER NOT NULL, PRIMARY KEY (user_id, account_id));
CREATE INDEX IF NOT EXISTS memberships_account ON memberships (account_id);
CREATE TABLE IF NOT EXISTS invites (email TEXT NOT NULL, account_id TEXT NOT NULL, person_id TEXT NOT NULL, role TEXT NOT NULL, invited_by TEXT NOT NULL, created_at INTEGER NOT NULL, PRIMARY KEY (email, account_id));
CREATE TABLE IF NOT EXISTS signin_tokens (hash TEXT PRIMARY KEY, email TEXT NOT NULL, next TEXT, created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL, used_at INTEGER);
CREATE INDEX IF NOT EXISTS signin_tokens_email ON signin_tokens (email, created_at);
CREATE TABLE IF NOT EXISTS oauth_states (state TEXT PRIMARY KEY, provider TEXT NOT NULL, verifier TEXT NOT NULL, next TEXT, expires_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS challenges (id TEXT PRIMARY KEY, purpose TEXT NOT NULL, user_id TEXT, challenge TEXT NOT NULL, expires_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS passkeys (id TEXT PRIMARY KEY, user_id TEXT NOT NULL, public_key TEXT NOT NULL, counter INTEGER NOT NULL, transports TEXT NOT NULL, device_type TEXT NOT NULL, backed_up INTEGER NOT NULL, name TEXT NOT NULL, created_at INTEGER NOT NULL, last_used_at INTEGER);
CREATE INDEX IF NOT EXISTS passkeys_user ON passkeys (user_id);
CREATE TABLE IF NOT EXISTS api_tokens (id TEXT PRIMARY KEY, hash TEXT NOT NULL UNIQUE, account_id TEXT NOT NULL, name TEXT NOT NULL, created_by TEXT NOT NULL, created_at INTEGER NOT NULL, last_used_at INTEGER, revoked_at INTEGER);
CREATE INDEX IF NOT EXISTS api_tokens_account ON api_tokens (account_id);
CREATE TABLE IF NOT EXISTS ingest_keys (id TEXT PRIMARY KEY, hash TEXT NOT NULL UNIQUE, account_id TEXT NOT NULL, project_id TEXT NOT NULL, last4 TEXT NOT NULL, created_by TEXT NOT NULL, created_at INTEGER NOT NULL, revoked_at INTEGER);
CREATE INDEX IF NOT EXISTS ingest_keys_account ON ingest_keys (account_id);
CREATE TABLE IF NOT EXISTS projects (id TEXT PRIMARY KEY, account_id TEXT NOT NULL, name TEXT NOT NULL, host TEXT, created_at INTEGER NOT NULL, paused_at INTEGER);
CREATE INDEX IF NOT EXISTS projects_account ON projects (account_id);
CREATE TABLE IF NOT EXISTS connections (id TEXT PRIMARY KEY, account_id TEXT NOT NULL, project_id TEXT NOT NULL, host_id TEXT NOT NULL, resource TEXT NOT NULL, base_url TEXT, token_ref TEXT NOT NULL, webhook_ref TEXT NOT NULL, created_at INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS connections_account ON connections (account_id);
CREATE TABLE IF NOT EXISTS cli_grants (id TEXT PRIMARY KEY, poll_hash TEXT NOT NULL UNIQUE, user_code TEXT NOT NULL UNIQUE, client TEXT NOT NULL, host TEXT, repo TEXT, state TEXT NOT NULL, account_id TEXT, user_id TEXT, token_hash TEXT UNIQUE, token_expires_at INTEGER, created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL, last_poll_at INTEGER);
CREATE TABLE IF NOT EXISTS cli_reports (account_id TEXT NOT NULL, project_id TEXT NOT NULL, repo TEXT, report TEXT NOT NULL, at INTEGER NOT NULL, PRIMARY KEY (account_id, project_id));
CREATE TABLE IF NOT EXISTS account_external_ids (account_id TEXT PRIMARY KEY, external_id TEXT NOT NULL, created_at INTEGER NOT NULL);
`;

/** last_seen_at / last_used_at are only rewritten this often, to keep hot reads cheap. */
const TOUCH_EVERY_MS = 5 * 60_000;

function str(r: Row, k: string): string {
  const v = r[k];
  return typeof v === "string" ? v : String(v ?? "");
}
function num(r: Row, k: string): number {
  const v = r[k];
  return typeof v === "number" ? v : Number(v ?? 0);
}
function numOrNull(r: Row, k: string): number | null {
  const v = r[k];
  return v === null || v === undefined ? null : Number(v);
}

export class DirectoryDO extends DurableObject {
  private readonly sql: SqlStorage;

  constructor(ctx: DurableObjectState, env: Cloudflare.Env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    this.sql.exec(SCHEMA);
  }

  private rows(query: string, ...binds: unknown[]): Row[] {
    return this.sql.exec<Row>(query, ...binds).toArray();
  }
  private first(query: string, ...binds: unknown[]): Row | null {
    return this.rows(query, ...binds)[0] ?? null;
  }

  // ---------------------------------------------------------------- users

  private toUser(r: Row): User {
    return { id: str(r, "id"), email: str(r, "email"), name: str(r, "name"), createdAt: num(r, "created_at") };
  }
  async getUser(id: string): Promise<User | null> {
    const r = this.first("SELECT * FROM users WHERE id = ?", id);
    return r ? this.toUser(r) : null;
  }
  async findUserByEmail(email: string): Promise<User | null> {
    const r = this.first("SELECT * FROM users WHERE email = ?", email);
    return r ? this.toUser(r) : null;
  }
  async findUserByIdentity(provider: string, subject: string): Promise<User | null> {
    const r = this.first(
      "SELECT u.* FROM identities i JOIN users u ON u.id = i.user_id WHERE i.provider = ? AND i.subject = ?",
      provider,
      subject,
    );
    return r ? this.toUser(r) : null;
  }
  async createUser(u: User): Promise<User> {
    this.sql.exec(
      "INSERT INTO users (id, email, name, created_at) VALUES (?, ?, ?, ?)",
      u.id,
      u.email,
      u.name,
      u.createdAt,
    );
    return u;
  }
  async linkIdentity(provider: string, subject: string, userId: string): Promise<void> {
    this.sql.exec(
      "INSERT OR IGNORE INTO identities (provider, subject, user_id) VALUES (?, ?, ?)",
      provider,
      subject,
      userId,
    );
  }

  // ---------------------------------------------------------------- sessions

  async createSession(s: { hash: string; userId: string; at: number; expiresAt: number }): Promise<void> {
    this.sql.exec(
      "INSERT INTO sessions (hash, user_id, created_at, expires_at, last_seen_at) VALUES (?, ?, ?, ?, ?)",
      s.hash,
      s.userId,
      s.at,
      s.expiresAt,
      s.at,
    );
  }
  async getSession(hash: string, at: number): Promise<{ user: User; expiresAt: number } | null> {
    const r = this.first(
      "SELECT s.expires_at, s.last_seen_at, u.* FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.hash = ?",
      hash,
    );
    if (!r) return null;
    if (num(r, "expires_at") <= at) {
      this.sql.exec("DELETE FROM sessions WHERE hash = ?", hash);
      return null;
    }
    if (at - num(r, "last_seen_at") > TOUCH_EVERY_MS) {
      this.sql.exec("UPDATE sessions SET last_seen_at = ? WHERE hash = ?", at, hash);
    }
    return { user: this.toUser(r), expiresAt: num(r, "expires_at") };
  }
  async deleteSession(hash: string): Promise<void> {
    this.sql.exec("DELETE FROM sessions WHERE hash = ?", hash);
  }

  // ---------------------------------------------------------------- accounts

  async createAccount(a: { id: string; name: string; plan: Plan; at: number }): Promise<void> {
    this.sql.exec("INSERT INTO accounts (id, name, plan, created_at) VALUES (?, ?, ?, ?)", a.id, a.name, a.plan, a.at);
  }
  async getAccount(id: string): Promise<{ id: string; name: string; plan: Plan; createdAt: number } | null> {
    const r = this.first("SELECT * FROM accounts WHERE id = ?", id);
    if (!r) return null;
    return { id: str(r, "id"), name: str(r, "name"), plan: str(r, "plan") as Plan, createdAt: num(r, "created_at") };
  }
  async addMembership(m: {
    userId: string;
    accountId: string;
    personId: string;
    role: Role;
    at: number;
  }): Promise<void> {
    this.sql.exec(
      "INSERT OR REPLACE INTO memberships (user_id, account_id, person_id, role, created_at) VALUES (?, ?, ?, ?, ?)",
      m.userId,
      m.accountId,
      m.personId,
      m.role,
      m.at,
    );
  }
  async listMemberships(userId: string): Promise<Membership[]> {
    return this.rows(
      `SELECT m.account_id, m.person_id, m.role, a.name, a.plan FROM memberships m
       JOIN accounts a ON a.id = m.account_id WHERE m.user_id = ? ORDER BY m.created_at`,
      userId,
    ).map((r) => ({
      accountId: str(r, "account_id"),
      accountName: str(r, "name"),
      personId: str(r, "person_id"),
      role: str(r, "role") as Role,
      plan: str(r, "plan") as Plan,
    }));
  }
  async countSeats(accountId: string): Promise<number> {
    const members = num(this.first("SELECT COUNT(*) AS n FROM memberships WHERE account_id = ?", accountId) ?? {}, "n");
    const invites = num(this.first("SELECT COUNT(*) AS n FROM invites WHERE account_id = ?", accountId) ?? {}, "n");
    return members + invites;
  }
  async createInvite(i: {
    email: string;
    accountId: string;
    personId: string;
    role: Role;
    invitedBy: string;
    at: number;
  }): Promise<void> {
    this.sql.exec(
      "INSERT OR REPLACE INTO invites (email, account_id, person_id, role, invited_by, created_at) VALUES (?, ?, ?, ?, ?, ?)",
      i.email,
      i.accountId,
      i.personId,
      i.role,
      i.invitedBy,
      i.at,
    );
  }
  /** Turns every pending invite for this email into a membership. Returns the memberships it created. */
  async acceptInvites(
    email: string,
    userId: string,
    at: number,
  ): Promise<Array<{ accountId: string; personId: string }>> {
    const invites = this.rows("SELECT * FROM invites WHERE email = ?", email);
    const accepted: Array<{ accountId: string; personId: string }> = [];
    for (const r of invites) {
      const written = this.sql.exec(
        "INSERT OR IGNORE INTO memberships (user_id, account_id, person_id, role, created_at) VALUES (?, ?, ?, ?, ?)",
        userId,
        str(r, "account_id"),
        str(r, "person_id"),
        str(r, "role"),
        at,
      ).rowsWritten;
      if (written > 0) accepted.push({ accountId: str(r, "account_id"), personId: str(r, "person_id") });
    }
    this.sql.exec("DELETE FROM invites WHERE email = ?", email);
    return accepted;
  }

  // ---------------------------------------------------------------- sign-in links

  async createSigninToken(t: { hash: string; email: string; next: string | null; at: number; expiresAt: number }) {
    this.sql.exec(
      "INSERT INTO signin_tokens (hash, email, next, created_at, expires_at) VALUES (?, ?, ?, ?, ?)",
      t.hash,
      t.email,
      t.next,
      t.at,
      t.expiresAt,
    );
    // Housekeeping: old links are useless; keep the table small.
    this.sql.exec("DELETE FROM signin_tokens WHERE expires_at < ?", t.at - 86_400_000);
  }
  async countSigninTokensSince(email: string, since: number): Promise<number> {
    return num(
      this.first("SELECT COUNT(*) AS n FROM signin_tokens WHERE email = ? AND created_at >= ?", email, since) ?? {},
      "n",
    );
  }
  /** Single use: the DO is single-threaded, so check-and-mark is atomic. */
  async consumeSigninToken(hash: string, at: number): Promise<SigninConsume> {
    const r = this.first("SELECT * FROM signin_tokens WHERE hash = ?", hash);
    if (!r) return { ok: false, reason: "unknown" };
    if (r.used_at !== null) return { ok: false, reason: "used" };
    if (num(r, "expires_at") <= at) return { ok: false, reason: "expired" };
    this.sql.exec("UPDATE signin_tokens SET used_at = ? WHERE hash = ?", at, hash);
    const next = r.next;
    return { ok: true, email: str(r, "email"), next: typeof next === "string" ? next : null };
  }

  // ---------------------------------------------------------------- OAuth state

  async putOAuthState(s: {
    state: string;
    provider: string;
    verifier: string;
    next: string | null;
    expiresAt: number;
  }) {
    this.sql.exec(
      "INSERT INTO oauth_states (state, provider, verifier, next, expires_at) VALUES (?, ?, ?, ?, ?)",
      s.state,
      s.provider,
      s.verifier,
      s.next,
      s.expiresAt,
    );
  }
  /** Always deletes: a state value is usable once, even when the caller then fails. */
  async takeOAuthState(
    state: string,
    at: number,
  ): Promise<{ provider: string; verifier: string; next: string | null } | null> {
    const r = this.first("SELECT * FROM oauth_states WHERE state = ?", state);
    this.sql.exec("DELETE FROM oauth_states WHERE state = ? OR expires_at < ?", state, at);
    if (!r || num(r, "expires_at") <= at) return null;
    const next = r.next;
    return { provider: str(r, "provider"), verifier: str(r, "verifier"), next: typeof next === "string" ? next : null };
  }

  // ---------------------------------------------------------------- WebAuthn challenges

  async putChallenge(c: ChallengeRecord): Promise<void> {
    this.sql.exec(
      "INSERT OR REPLACE INTO challenges (id, purpose, user_id, challenge, expires_at) VALUES (?, ?, ?, ?, ?)",
      c.id,
      c.purpose,
      c.userId,
      c.challenge,
      c.expiresAt,
    );
  }
  /** Single use: deleted on read whether or not the caller's verification then succeeds. */
  async takeChallenge(id: string, at: number): Promise<ChallengeRecord | null> {
    const r = this.first("SELECT * FROM challenges WHERE id = ?", id);
    this.sql.exec("DELETE FROM challenges WHERE id = ? OR expires_at < ?", id, at);
    if (!r || num(r, "expires_at") <= at) return null;
    const userId = r.user_id;
    return {
      id: str(r, "id"),
      purpose: str(r, "purpose"),
      userId: typeof userId === "string" ? userId : null,
      challenge: str(r, "challenge"),
      expiresAt: num(r, "expires_at"),
    };
  }

  // ---------------------------------------------------------------- passkeys

  private toPasskey(r: Row): PasskeyRecord {
    return {
      id: str(r, "id"),
      userId: str(r, "user_id"),
      publicKey: str(r, "public_key"),
      counter: num(r, "counter"),
      transports: JSON.parse(str(r, "transports")) as string[],
      deviceType: str(r, "device_type"),
      backedUp: num(r, "backed_up") === 1,
      name: str(r, "name"),
      createdAt: num(r, "created_at"),
      lastUsedAt: numOrNull(r, "last_used_at"),
    };
  }
  async addPasskey(p: PasskeyRecord): Promise<void> {
    this.sql.exec(
      `INSERT INTO passkeys (id, user_id, public_key, counter, transports, device_type, backed_up, name, created_at, last_used_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      p.id,
      p.userId,
      p.publicKey,
      p.counter,
      JSON.stringify(p.transports),
      p.deviceType,
      p.backedUp ? 1 : 0,
      p.name,
      p.createdAt,
      p.lastUsedAt,
    );
  }
  async getPasskey(id: string): Promise<PasskeyRecord | null> {
    const r = this.first("SELECT * FROM passkeys WHERE id = ?", id);
    return r ? this.toPasskey(r) : null;
  }
  async listPasskeys(userId: string): Promise<PasskeyRecord[]> {
    return this.rows("SELECT * FROM passkeys WHERE user_id = ? ORDER BY created_at", userId).map((r) =>
      this.toPasskey(r),
    );
  }
  async markPasskeyUsed(id: string, counter: number, at: number): Promise<void> {
    this.sql.exec("UPDATE passkeys SET counter = ?, last_used_at = ? WHERE id = ?", counter, at, id);
  }
  async deletePasskey(userId: string, id: string): Promise<boolean> {
    return this.sql.exec("DELETE FROM passkeys WHERE id = ? AND user_id = ?", id, userId).rowsWritten > 0;
  }

  // ---------------------------------------------------------------- API tokens (MCP + agent REST)

  async createApiToken(t: {
    id: string;
    hash: string;
    accountId: string;
    name: string;
    createdBy: string;
    at: number;
  }) {
    this.sql.exec(
      "INSERT INTO api_tokens (id, hash, account_id, name, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?)",
      t.id,
      t.hash,
      t.accountId,
      t.name,
      t.createdBy,
      t.at,
    );
  }
  async listApiTokens(accountId: string): Promise<ApiTokenInfo[]> {
    return this.rows("SELECT * FROM api_tokens WHERE account_id = ? ORDER BY created_at", accountId).map((r) => ({
      id: str(r, "id"),
      name: str(r, "name"),
      createdBy: str(r, "created_by"),
      createdAt: num(r, "created_at"),
      lastUsedAt: numOrNull(r, "last_used_at"),
      revokedAt: numOrNull(r, "revoked_at"),
    }));
  }
  async revokeApiToken(accountId: string, id: string, at: number): Promise<boolean> {
    return (
      this.sql.exec(
        "UPDATE api_tokens SET revoked_at = ? WHERE id = ? AND account_id = ? AND revoked_at IS NULL",
        at,
        id,
        accountId,
      ).rowsWritten > 0
    );
  }
  async resolveApiToken(hash: string, at: number): Promise<{ id: string; accountId: string; name: string } | null> {
    const r = this.first("SELECT * FROM api_tokens WHERE hash = ? AND revoked_at IS NULL", hash);
    if (!r) return null;
    const last = numOrNull(r, "last_used_at");
    if (last === null || at - last > TOUCH_EVERY_MS) {
      this.sql.exec("UPDATE api_tokens SET last_used_at = ? WHERE hash = ?", at, hash);
    }
    return { id: str(r, "id"), accountId: str(r, "account_id"), name: str(r, "name") };
  }

  // ---------------------------------------------------------------- ingest keys (index; KV holds the hot lookup)

  async createIngestKey(k: {
    id: string;
    hash: string;
    accountId: string;
    projectId: string;
    last4: string;
    createdBy: string;
    at: number;
  }) {
    this.sql.exec(
      "INSERT INTO ingest_keys (id, hash, account_id, project_id, last4, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
      k.id,
      k.hash,
      k.accountId,
      k.projectId,
      k.last4,
      k.createdBy,
      k.at,
    );
  }
  async listIngestKeys(accountId: string, projectId: string): Promise<IngestKeyInfo[]> {
    return this.rows(
      "SELECT * FROM ingest_keys WHERE account_id = ? AND project_id = ? ORDER BY created_at",
      accountId,
      projectId,
    ).map((r) => ({
      id: str(r, "id"),
      projectId: str(r, "project_id"),
      last4: str(r, "last4"),
      createdBy: str(r, "created_by"),
      createdAt: num(r, "created_at"),
      revokedAt: numOrNull(r, "revoked_at"),
    }));
  }
  /** One key's KV hash, for rewriting its record (saved webhook secrets). */
  async getIngestKey(
    accountId: string,
    id: string,
  ): Promise<{ hash: string; projectId: string; revokedAt: number | null } | null> {
    const r = this.first("SELECT * FROM ingest_keys WHERE id = ? AND account_id = ?", id, accountId);
    if (!r) return null;
    return { hash: str(r, "hash"), projectId: str(r, "project_id"), revokedAt: numOrNull(r, "revoked_at") };
  }
  async revokeIngestKey(
    accountId: string,
    id: string,
    at: number,
  ): Promise<{ hash: string; projectId: string } | null> {
    const r = this.first("SELECT * FROM ingest_keys WHERE id = ? AND account_id = ?", id, accountId);
    if (!r) return null;
    this.sql.exec("UPDATE ingest_keys SET revoked_at = COALESCE(revoked_at, ?) WHERE id = ?", at, id);
    return { hash: str(r, "hash"), projectId: str(r, "project_id") };
  }

  // ---------------------------------------------------------------- projects ("apps" on the dashboard)

  private toProject(r: Row): Project {
    const host = r.host;
    return {
      id: str(r, "id"),
      name: str(r, "name"),
      host: typeof host === "string" ? host : null,
      createdAt: num(r, "created_at"),
      pausedAt: numOrNull(r, "paused_at"),
    };
  }
  async createProject(p: { id: string; accountId: string; name: string; host: string | null; at: number }) {
    this.sql.exec(
      "INSERT INTO projects (id, account_id, name, host, created_at) VALUES (?, ?, ?, ?, ?)",
      p.id,
      p.accountId,
      p.name,
      p.host,
      p.at,
    );
  }
  async listProjects(accountId: string): Promise<Project[]> {
    return this.rows("SELECT * FROM projects WHERE account_id = ? ORDER BY created_at", accountId).map((r) =>
      this.toProject(r),
    );
  }
  async getProject(accountId: string, id: string): Promise<Project | null> {
    const r = this.first("SELECT * FROM projects WHERE id = ? AND account_id = ?", id, accountId);
    return r ? this.toProject(r) : null;
  }
  async updateProject(
    accountId: string,
    id: string,
    patch: { name?: string; host?: string | null; paused?: boolean },
    at: number,
  ): Promise<Project | null> {
    const cur = await this.getProject(accountId, id);
    if (!cur) return null;
    const pausedAt = patch.paused === undefined ? cur.pausedAt : patch.paused ? (cur.pausedAt ?? at) : null;
    this.sql.exec(
      "UPDATE projects SET name = ?, host = ?, paused_at = ? WHERE id = ?",
      patch.name ?? cur.name,
      patch.host === undefined ? cur.host : patch.host,
      pausedAt,
      id,
    );
    return this.getProject(accountId, id);
  }

  // ---------------------------------------------------------------- host connections

  private toConnection(r: Row): Connection {
    const base = r.base_url;
    return {
      id: str(r, "id"),
      accountId: str(r, "account_id"),
      projectId: str(r, "project_id"),
      hostId: str(r, "host_id"),
      resource: str(r, "resource"),
      baseUrl: typeof base === "string" ? base : null,
      tokenRef: str(r, "token_ref"),
      webhookRef: str(r, "webhook_ref"),
      createdAt: num(r, "created_at"),
    };
  }
  /**
   * Routing entry for one connection, keyed like AccountDO's (account, project, host, resource):
   * replaces the entry with the same id and drops stale entries for the same key (left by
   * re-connects before connections were idempotent), so old webhook addresses stop routing.
   */
  async upsertConnection(x: Connection): Promise<void> {
    this.sql.exec(
      "DELETE FROM connections WHERE account_id = ? AND project_id = ? AND host_id = ? AND resource = ? AND id != ?",
      x.accountId,
      x.projectId,
      x.hostId,
      x.resource,
      x.id,
    );
    this.sql.exec(
      `INSERT OR REPLACE INTO connections (id, account_id, project_id, host_id, resource, base_url, token_ref, webhook_ref, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      x.id,
      x.accountId,
      x.projectId,
      x.hostId,
      x.resource,
      x.baseUrl,
      x.tokenRef,
      x.webhookRef,
      x.createdAt,
    );
  }
  /** By id alone: host webhooks arrive unauthenticated and are then verified with the connection's secret. */
  async getConnection(id: string): Promise<Connection | null> {
    const r = this.first("SELECT * FROM connections WHERE id = ?", id);
    return r ? this.toConnection(r) : null;
  }
  async listConnections(accountId: string): Promise<Connection[]> {
    return this.rows("SELECT * FROM connections WHERE account_id = ? ORDER BY created_at", accountId).map((r) =>
      this.toConnection(r),
    );
  }

  // ---------------------------------------------------------------- CLI device sign-in

  private toCliGrant(r: Row): CliGrant {
    const opt = (k: string) => (typeof r[k] === "string" ? str(r, k) : null);
    return {
      id: str(r, "id"),
      userCode: str(r, "user_code"),
      client: str(r, "client"),
      host: opt("host"),
      repo: opt("repo"),
      state: str(r, "state") as CliGrant["state"],
      accountId: opt("account_id"),
      userId: opt("user_id"),
      createdAt: num(r, "created_at"),
      expiresAt: num(r, "expires_at"),
    };
  }
  /** False when the user code is taken (the caller draws another). Clears long-expired grants. */
  async createCliGrant(g: {
    id: string;
    pollHash: string;
    userCode: string;
    client: string;
    host: string | null;
    repo: string | null;
    at: number;
    expiresAt: number;
  }): Promise<boolean> {
    this.sql.exec(
      "DELETE FROM cli_grants WHERE expires_at < ? AND (token_expires_at IS NULL OR token_expires_at < ?)",
      g.at,
      g.at,
    );
    if (this.first("SELECT 1 AS x FROM cli_grants WHERE user_code = ?", g.userCode)) return false;
    this.sql.exec(
      `INSERT INTO cli_grants (id, poll_hash, user_code, client, host, repo, state, created_at, expires_at)
       VALUES (?, ?, ?, ?, ?, ?, 'pending', ?, ?)`,
      g.id,
      g.pollHash,
      g.userCode,
      g.client,
      g.host,
      g.repo,
      g.at,
      g.expiresAt,
    );
    return true;
  }
  /** The grant behind a code on screen, while it can still be decided or picked up. */
  async getCliGrant(userCode: string, at: number): Promise<CliGrant | null> {
    const r = this.first("SELECT * FROM cli_grants WHERE user_code = ?", userCode);
    if (!r || num(r, "expires_at") <= at) return null;
    return this.toCliGrant(r);
  }
  /** Approve or deny once, while pending and unexpired. Returns false when it was already decided. */
  async decideCliGrant(
    userCode: string,
    d: { approve: true; accountId: string; userId: string } | { approve: false; userId: string },
    at: number,
  ): Promise<boolean> {
    const cur = this.sql.exec(
      "UPDATE cli_grants SET state = ?, account_id = ?, user_id = ? WHERE user_code = ? AND state = 'pending' AND expires_at > ?",
      d.approve ? "approved" : "denied",
      d.approve ? d.accountId : null,
      d.userId,
      userCode,
      at,
    );
    return cur.rowsWritten > 0;
  }
  /**
   * One poll. An approved grant hands its token out exactly once: the token's hash is stored and the
   * grant becomes "used" in the same step, so a second poll (or a stolen poll token) gets nothing.
   */
  async pollCliGrant(
    pollHash: string,
    at: number,
    o: { minIntervalMs: number; tokenHash: string; tokenExpiresAt: number },
  ): Promise<CliPoll> {
    const r = this.first("SELECT * FROM cli_grants WHERE poll_hash = ?", pollHash);
    if (!r) return { status: "expired" };
    const g = this.toCliGrant(r);
    if (g.state === "used") return { status: "used" };
    if (g.state === "denied") return { status: "denied" };
    if (g.expiresAt <= at) return { status: "expired" };
    const last = numOrNull(r, "last_poll_at");
    this.sql.exec("UPDATE cli_grants SET last_poll_at = ? WHERE id = ?", at, g.id);
    if (g.state === "pending") {
      return last !== null && at - last < o.minIntervalMs ? { status: "slow_down" } : { status: "pending" };
    }
    if (!g.accountId || !g.userId) return { status: "expired" };
    this.sql.exec(
      "UPDATE cli_grants SET state = 'used', token_hash = ?, token_expires_at = ? WHERE id = ? AND state = 'approved'",
      o.tokenHash,
      o.tokenExpiresAt,
      g.id,
    );
    return { status: "approved", accountId: g.accountId, userId: g.userId };
  }
  async resolveCliToken(tokenHash: string, at: number): Promise<CliTokenGrant | null> {
    const r = this.first("SELECT * FROM cli_grants WHERE token_hash = ? AND state = 'used'", tokenHash);
    if (!r || num(r, "token_expires_at") <= at) return null;
    const accountId = r.account_id;
    const userId = r.user_id;
    if (typeof accountId !== "string" || typeof userId !== "string") return null;
    // Still a member? A removed person's CLI token stops working at once.
    if (!this.first("SELECT 1 AS x FROM memberships WHERE user_id = ? AND account_id = ?", userId, accountId)) {
      return null;
    }
    return {
      grantId: str(r, "id"),
      accountId,
      userId,
      repo: typeof r.repo === "string" ? r.repo : null,
      expiresAt: num(r, "token_expires_at"),
    };
  }

  async putCliReport(x: { accountId: string; projectId: string; repo: string | null; report: string; at: number }) {
    this.sql.exec(
      "INSERT OR REPLACE INTO cli_reports (account_id, project_id, repo, report, at) VALUES (?, ?, ?, ?, ?)",
      x.accountId,
      x.projectId,
      x.repo,
      x.report,
      x.at,
    );
  }
  async latestCliReport(accountId: string): Promise<{ report: string; repo: string | null; at: number } | null> {
    const r = this.first("SELECT * FROM cli_reports WHERE account_id = ? ORDER BY at DESC LIMIT 1", accountId);
    if (!r) return null;
    return { report: str(r, "report"), repo: typeof r.repo === "string" ? r.repo : null, at: num(r, "at") };
  }
  /** The last `connect` report for one app (reports are kept per app). */
  async cliReportFor(
    accountId: string,
    projectId: string,
  ): Promise<{ report: string; repo: string | null; at: number } | null> {
    const r = this.first("SELECT * FROM cli_reports WHERE account_id = ? AND project_id = ?", accountId, projectId);
    if (!r) return null;
    return { report: str(r, "report"), repo: typeof r.repo === "string" ? r.repo : null, at: num(r, "at") };
  }

  /** The account's AWS ExternalId: made once, then stable (it is baked into the customer's IAM role). */
  async externalId(accountId: string, fresh: string, at: number): Promise<string> {
    this.sql.exec(
      "INSERT OR IGNORE INTO account_external_ids (account_id, external_id, created_at) VALUES (?, ?, ?)",
      accountId,
      fresh,
      at,
    );
    return str(
      this.first("SELECT external_id FROM account_external_ids WHERE account_id = ?", accountId) ?? {},
      "external_id",
    );
  }
}
