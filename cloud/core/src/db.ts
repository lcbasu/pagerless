/**
 * AccountDO SQLite schema. Migrations are append-only: never edit a shipped entry, add a new one.
 * They run in the constructor inside blockConcurrencyWhile, so no request sees a half-migrated DB.
 */
export const MIGRATIONS: readonly string[] = [
  // 1: initial schema
  `
CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v TEXT NOT NULL);

CREATE TABLE projects (
  id TEXT PRIMARY KEY,
  created_at INTEGER NOT NULL,
  last_event_at INTEGER NOT NULL,
  last_heartbeat_at INTEGER
);

CREATE TABLE counters (
  project_id TEXT NOT NULL,
  signal TEXT NOT NULL,
  bucket_start INTEGER NOT NULL,
  count INTEGER NOT NULL,
  prev_count INTEGER NOT NULL,
  ewma REAL,
  PRIMARY KEY (project_id, signal)
);

CREATE TABLE patterns (
  project_id TEXT NOT NULL,
  fingerprint TEXT NOT NULL,
  title TEXT NOT NULL,
  total_count INTEGER NOT NULL,
  first_seen INTEGER NOT NULL,
  last_seen INTEGER NOT NULL,
  bucket_start INTEGER NOT NULL,
  bucket_count INTEGER NOT NULL,
  prev_count INTEGER NOT NULL,
  ewma REAL,
  PRIMARY KEY (project_id, fingerprint)
);

CREATE TABLE problems (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL,
  key TEXT NOT NULL,
  title TEXT NOT NULL,
  state TEXT NOT NULL,
  decision TEXT NOT NULL,
  diagnosis TEXT,
  event_count INTEGER NOT NULL,
  opened_at INTEGER NOT NULL,
  last_seen_at INTEGER NOT NULL,
  acked_at INTEGER,
  acked_by TEXT,
  resolved_at INTEGER,
  summary TEXT
);
CREATE UNIQUE INDEX problems_one_open_per_key ON problems(key) WHERE state != 'resolved';
CREATE INDEX problems_by_state ON problems(state, last_seen_at);
CREATE INDEX problems_by_opened ON problems(opened_at);

CREATE TABLE problem_patterns (
  problem_id TEXT NOT NULL,
  project_id TEXT NOT NULL,
  fingerprint TEXT NOT NULL,
  PRIMARY KEY (problem_id, project_id, fingerprint)
);

CREATE TABLE problem_minutes (
  problem_id TEXT NOT NULL,
  minute INTEGER NOT NULL,
  count INTEGER NOT NULL,
  PRIMARY KEY (problem_id, minute)
);
CREATE INDEX problem_minutes_by_minute ON problem_minutes(minute);

CREATE TABLE samples (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id TEXT NOT NULL,
  fingerprint TEXT NOT NULL,
  at INTEGER NOT NULL,
  type TEXT NOT NULL,
  message TEXT NOT NULL,
  route TEXT,
  stack TEXT
);
CREATE INDEX samples_by_pattern ON samples(project_id, fingerprint, at);
CREATE INDEX samples_by_at ON samples(at);

CREATE TABLE deploys (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id TEXT NOT NULL,
  service TEXT,
  release TEXT NOT NULL,
  at INTEGER NOT NULL
);
CREATE INDEX deploys_by_project ON deploys(project_id, at);

CREATE TABLE actions (
  id TEXT PRIMARY KEY,
  problem_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  title TEXT NOT NULL,
  params TEXT NOT NULL,
  target TEXT,
  proposed_by TEXT NOT NULL,
  policy TEXT NOT NULL,
  policy_reason TEXT,
  state TEXT NOT NULL,
  reversible INTEGER NOT NULL,
  approval TEXT,
  result TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX actions_by_problem ON actions(problem_id);

CREATE TABLE approvals (
  challenge TEXT PRIMARY KEY,
  action_id TEXT NOT NULL,
  person_id TEXT NOT NULL,
  issued_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  used_at INTEGER
);
CREATE INDEX approvals_by_action ON approvals(action_id, person_id, issued_at);

CREATE TABLE passkeys (
  id TEXT PRIMARY KEY,
  person_id TEXT NOT NULL,
  public_key TEXT NOT NULL,
  counter INTEGER NOT NULL,
  transports TEXT,
  created_at INTEGER NOT NULL
);
CREATE INDEX passkeys_by_person ON passkeys(person_id);

CREATE TABLE rules (idx INTEGER PRIMARY KEY, rule TEXT NOT NULL);

CREATE TABLE people (id TEXT PRIMARY KEY, ord INTEGER NOT NULL, json TEXT NOT NULL);

CREATE TABLE channels (id TEXT PRIMARY KEY, person_id TEXT, json TEXT NOT NULL);

CREATE TABLE questions (
  id TEXT PRIMARY KEY,
  problem_id TEXT NOT NULL,
  question TEXT NOT NULL,
  asked_by TEXT NOT NULL,
  asked_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  answer TEXT,
  answered_by TEXT,
  answered_at INTEGER
);

CREATE TABLE processed_events (id TEXT PRIMARY KEY, at INTEGER NOT NULL);
CREATE INDEX processed_events_by_at ON processed_events(at);

CREATE TABLE outbox (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  kind TEXT NOT NULL,
  ref TEXT NOT NULL,
  workflow_id TEXT,
  payload TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  next_attempt_at INTEGER NOT NULL,
  dispatched_at INTEGER,
  last_error TEXT
);
CREATE INDEX outbox_pending ON outbox(next_attempt_at) WHERE dispatched_at IS NULL;
CREATE UNIQUE INDEX outbox_workflow_id ON outbox(workflow_id) WHERE workflow_id IS NOT NULL;

CREATE TABLE audit (
  seq INTEGER PRIMARY KEY,
  at INTEGER NOT NULL,
  actor TEXT NOT NULL,
  kind TEXT NOT NULL,
  data TEXT NOT NULL,
  prev_hash TEXT NOT NULL,
  hash TEXT NOT NULL
);
`,
  // 2: customer secrets, encrypted at rest (see secrets.ts)
  `
CREATE TABLE secrets (
  name TEXT NOT NULL,
  scope TEXT NOT NULL,
  iv TEXT NOT NULL,
  ct TEXT NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (name, scope)
);
ALTER TABLE problems ADD COLUMN first_human_at INTEGER;

CREATE TABLE heartbeats (
  project_id TEXT NOT NULL,
  service TEXT NOT NULL,
  env TEXT NOT NULL,
  last_at INTEGER NOT NULL,
  streak INTEGER NOT NULL,
  armed INTEGER NOT NULL,
  dropped_total INTEGER NOT NULL DEFAULT 0,
  last_dropped_at INTEGER,
  PRIMARY KEY (project_id, service, env)
);
CREATE INDEX heartbeats_armed ON heartbeats(armed, last_at);
`,
  // 3: project → host connections (token in secrets, only its reference here)
  `
CREATE TABLE connections (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL,
  host_id TEXT NOT NULL,
  resource TEXT NOT NULL,
  secret_ref TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX connections_by_project ON connections(project_id, created_at);
`,
  // 4: per-problem timeline written at the source, first-page time, outage history, first heartbeat
  `
CREATE TABLE problem_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  problem_id TEXT NOT NULL,
  at INTEGER NOT NULL,
  kind TEXT NOT NULL,
  text TEXT NOT NULL,
  hot INTEGER NOT NULL DEFAULT 0,
  dedupe TEXT
);
CREATE INDEX problem_events_by_problem ON problem_events(problem_id, id);
CREATE UNIQUE INDEX problem_events_dedupe ON problem_events(dedupe) WHERE dedupe IS NOT NULL;
ALTER TABLE problems ADD COLUMN paged_at INTEGER;
CREATE INDEX problems_by_key ON problems(key, resolved_at);
ALTER TABLE heartbeats ADD COLUMN first_at INTEGER;
UPDATE heartbeats SET first_at = COALESCE((SELECT p.created_at FROM projects p WHERE p.id = heartbeats.project_id), last_at);
INSERT INTO problem_events (problem_id, at, kind, text, hot) SELECT id, opened_at, 'opened', substr('Problem opened: ' || title, 1, 300), 0 FROM problems;
INSERT INTO problem_events (problem_id, at, kind, text, hot) SELECT id, resolved_at, 'resolved', 'Resolved', 0 FROM problems WHERE resolved_at IS NOT NULL;
`,
  // 5: one connection per (project, host, resource). Re-connecting used to add a row each time;
  // keep the newest (the one connectionFor already picked) and enforce the key from now on.
  `
DELETE FROM connections WHERE EXISTS (
  SELECT 1 FROM connections n
  WHERE n.project_id = connections.project_id AND n.host_id = connections.host_id AND n.resource = connections.resource
    AND (n.created_at > connections.created_at OR (n.created_at = connections.created_at AND n.id > connections.id))
);
CREATE UNIQUE INDEX connections_key ON connections(project_id, host_id, resource);
`,
  // 6: per-second traffic (successful requests, payment-route requests, heartbeats) for Fix's verify.
  // Counters are 5-minute buckets, too coarse to say "any traffic since the fix". Kept 1 hour.
  `
CREATE TABLE IF NOT EXISTS traffic (
  project_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  sec INTEGER NOT NULL,
  count INTEGER NOT NULL,
  PRIMARY KEY (project_id, kind, sec)
);
CREATE INDEX IF NOT EXISTS traffic_by_sec ON traffic(sec);
`,
  // 7: scheduled-job check-ins. due_at is the next expected run; alert_at (due + grace) is when a miss
  // is called. Both null while unscheduled or paused. edited = 1 once a person changed it in the app.
  `
CREATE TABLE IF NOT EXISTS checkins (
  project_id TEXT NOT NULL,
  slug TEXT NOT NULL,
  name TEXT NOT NULL,
  every_s INTEGER,
  cron TEXT,
  tz TEXT,
  grace_s INTEGER,
  level TEXT NOT NULL,
  edited INTEGER NOT NULL DEFAULT 0,
  paused INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  last_at INTEGER,
  last_status TEXT,
  last_duration_ms INTEGER,
  due_at INTEGER,
  alert_at INTEGER,
  PRIMARY KEY (project_id, slug)
);
CREATE INDEX IF NOT EXISTS checkins_by_alert ON checkins(alert_at);
`,
  // 8: services and their activity. Every ingested signal but heartbeats goes in service_signals,
  // bounded per service (see Activity in @pagerless/schema); `services` keeps one summary row per
  // (app, service) so facts don't scan the log. Problems remember the service and kind that opened them.
  `
ALTER TABLE problems ADD COLUMN service TEXT;
ALTER TABLE problems ADD COLUMN opened_kind TEXT;
CREATE INDEX IF NOT EXISTS problems_open_by_service ON problems(project_id, service) WHERE state != 'resolved';

CREATE TABLE IF NOT EXISTS services (
  project_id TEXT NOT NULL,
  service TEXT NOT NULL,
  first_at INTEGER NOT NULL,
  last_at INTEGER NOT NULL,
  last_kind TEXT,
  platform TEXT,
  watched_by TEXT NOT NULL DEFAULT '[]',
  kept INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (project_id, service)
);

CREATE TABLE IF NOT EXISTS service_signals (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id TEXT NOT NULL,
  service TEXT NOT NULL,
  env TEXT NOT NULL,
  at INTEGER NOT NULL,
  kind TEXT NOT NULL,
  title TEXT NOT NULL,
  level TEXT,
  count INTEGER NOT NULL,
  tags TEXT NOT NULL,
  problem_id TEXT
);
CREATE INDEX IF NOT EXISTS service_signals_by_service ON service_signals(project_id, service, at);
CREATE INDEX IF NOT EXISTS service_signals_by_at ON service_signals(at);

CREATE TABLE IF NOT EXISTS task_recoveries (
  project_id TEXT NOT NULL,
  service TEXT NOT NULL,
  running_at INTEGER NOT NULL,
  PRIMARY KEY (project_id, service)
);
`,
];

const ADD_COLUMN = /^\s*ALTER\s+TABLE\s+\S+\s+ADD\s+COLUMN\s/i;

/**
 * SQLite has no ADD COLUMN IF NOT EXISTS: a column that is already there (a migration re-run after a
 * partial restore) is not an error. Every other failure still throws and rolls the migration back.
 */
function execIdempotent(sql: SqlStorage, stmt: string): void {
  try {
    sql.exec(stmt);
  } catch (err) {
    if (ADD_COLUMN.test(stmt) && err instanceof Error && /duplicate column name/i.test(err.message)) return;
    throw err;
  }
}

/** Runs pending migrations. Must be called inside blockConcurrencyWhile. */
export function migrate(sql: SqlStorage, storage: DurableObjectStorage): number {
  sql.exec("CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v TEXT NOT NULL)");
  const row = sql.exec<{ v: string }>("SELECT v FROM meta WHERE k = 'schema_version'").toArray()[0];
  let version = row ? Number(row.v) : 0;
  while (version < MIGRATIONS.length) {
    const migration = MIGRATIONS[version] as string;
    storage.transactionSync(() => {
      for (const stmt of migration.split(/;\s*\n/)) {
        if (stmt.trim()) execIdempotent(sql, stmt);
      }
      sql.exec("INSERT OR REPLACE INTO meta (k, v) VALUES ('schema_version', ?)", String(version + 1));
    });
    version++;
  }
  return version;
}
