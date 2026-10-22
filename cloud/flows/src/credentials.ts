/**
 * Access tokens for host connections. Tokens are only ever read inside a step that uses them;
 * they are never returned from a step (step outputs are persisted) or logged.
 */
export interface Credentials {
  /** Short-lived access token for a connection. Throws MissingCredentials when there is none. */
  accessToken(connectionId: string): Promise<string>;
}

export class MissingCredentials extends Error {
  constructor(readonly connectionId: string) {
    super(`no access token for connection ${connectionId}`);
    this.name = "MissingCredentials";
  }
}

const CONNECTION_ID = /^[A-Za-z0-9_-]{1,64}$/;

/**
 * Env-backed lookup, for local dev and as the first production adapter:
 * 1. `PL_CONNECTIONS` secret: JSON object { connectionId: token }.
 * 2. `PL_CONN_<CONNECTIONID uppercased>` secret, one per connection.
 */
export function envCredentials(env: object): Credentials {
  const vars = env as Record<string, unknown>;
  let map: Record<string, unknown> | null = null;
  const raw = vars.PL_CONNECTIONS;
  if (typeof raw === "string" && raw.trim() !== "") {
    const parsed: unknown = JSON.parse(raw);
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new TypeError("PL_CONNECTIONS must be a JSON object of connectionId → token");
    }
    map = parsed as Record<string, unknown>;
  }
  return {
    async accessToken(connectionId) {
      if (!CONNECTION_ID.test(connectionId)) throw new MissingCredentials(connectionId);
      const fromMap = map?.[connectionId];
      if (typeof fromMap === "string" && fromMap !== "") return fromMap;
      const single = vars[`PL_CONN_${connectionId.toUpperCase()}`];
      if (typeof single === "string" && single !== "") return single;
      throw new MissingCredentials(connectionId);
    },
  };
}
