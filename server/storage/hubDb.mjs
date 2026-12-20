/**
 * `hub.db` for Local Web App mode (Node 22 built-in `node:sqlite`).
 * Mirrors `src-tauri/src/storage/hub_db.rs` and Technical Spec §8.2 / §9.
 * Money is stored strictly as integer minor units (`cost_usd_micros`, `cost_inr_paise`).
 */

import { mkdirSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";

const require = createRequire(import.meta.url);
const { DatabaseSync } = require("node:sqlite");

const MIGRATION_001 = `
CREATE TABLE IF NOT EXISTS settings (
    key   TEXT PRIMARY KEY,
    value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS providers (
    id             TEXT PRIMARY KEY,
    label          TEXT NOT NULL,
    base_url       TEXT,
    key_ref        TEXT,
    tier           TEXT NOT NULL CHECK (tier IN ('free', 'paid', 'unknown')),
    default_models TEXT NOT NULL DEFAULT '{}'
);

CREATE TABLE IF NOT EXISTS profile (
    id           INTEGER PRIMARY KEY CHECK (id = 1),
    locale       TEXT NOT NULL DEFAULT 'en-IN',
    currency     TEXT NOT NULL DEFAULT 'INR',
    display_name TEXT NOT NULL DEFAULT '',
    household    TEXT NOT NULL DEFAULT '[]'
);

CREATE TABLE IF NOT EXISTS module_registry (
    module_id           TEXT PRIMARY KEY,
    version             TEXT NOT NULL,
    enabled             INTEGER NOT NULL DEFAULT 1,
    granted_permissions TEXT NOT NULL DEFAULT '{}'
);

CREATE TABLE IF NOT EXISTS grants (
    from_module TEXT NOT NULL,
    to_module   TEXT NOT NULL,
    scope       TEXT NOT NULL,
    granted_at  TEXT NOT NULL,
    PRIMARY KEY (from_module, to_module, scope)
);

CREATE TABLE IF NOT EXISTS audit_log (
    id              TEXT PRIMARY KEY,
    ts              TEXT NOT NULL,
    module          TEXT NOT NULL,
    agent           TEXT NOT NULL,
    provider        TEXT NOT NULL,
    model           TEXT NOT NULL,
    tier            TEXT NOT NULL CHECK (tier IN ('local', 'cloud_redacted', 'cloud_full')),
    redacted        INTEGER NOT NULL,
    tokens_in       INTEGER NOT NULL,
    tokens_out      INTEGER NOT NULL,
    cost_usd_micros INTEGER NOT NULL,
    payload_hash    TEXT NOT NULL,
    payload_blob    TEXT
);

CREATE INDEX IF NOT EXISTS idx_audit_log_ts ON audit_log(ts);
CREATE INDEX IF NOT EXISTS idx_audit_log_module ON audit_log(module);
CREATE INDEX IF NOT EXISTS idx_audit_log_provider ON audit_log(provider);

CREATE TABLE IF NOT EXISTS cost_ledger (
    id              TEXT PRIMARY KEY,
    ts              TEXT NOT NULL,
    module          TEXT NOT NULL,
    agent           TEXT NOT NULL,
    provider        TEXT NOT NULL,
    model           TEXT NOT NULL,
    tokens_in       INTEGER NOT NULL,
    tokens_out      INTEGER NOT NULL,
    cost_usd_micros INTEGER NOT NULL,
    cost_inr_paise  INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_cost_ledger_ts ON cost_ledger(ts);
CREATE INDEX IF NOT EXISTS idx_cost_ledger_module ON cost_ledger(module);

CREATE TABLE IF NOT EXISTS jobs (
    id       TEXT PRIMARY KEY,
    module   TEXT NOT NULL,
    agent    TEXT NOT NULL,
    cron     TEXT NOT NULL,
    last_run TEXT,
    status   TEXT NOT NULL DEFAULT 'idle'
);

INSERT OR IGNORE INTO settings (key, value) VALUES ('store_sent_payloads', 'true');
INSERT OR IGNORE INTO settings (key, value) VALUES ('audit_retention_days', '90');
INSERT OR IGNORE INTO settings (key, value) VALUES ('global_monthly_cap_inr_paise', '50000');
INSERT OR IGNORE INTO settings (key, value) VALUES ('usd_to_inr_rate_paise', '8500');
INSERT OR IGNORE INTO profile (id, locale, currency, display_name, household)
    VALUES (1, 'en-IN', 'INR', '', '[]');
`;

const MIGRATION_002 = `
CREATE TABLE IF NOT EXISTS response_feedback (
    id         TEXT PRIMARY KEY,
    ts         TEXT NOT NULL,
    audit_id   TEXT,
    module     TEXT NOT NULL,
    agent      TEXT NOT NULL,
    rating     TEXT NOT NULL CHECK (rating IN ('up', 'down')),
    reason     TEXT,
    comment    TEXT
);

CREATE INDEX IF NOT EXISTS idx_feedback_module ON response_feedback(module);

CREATE TABLE IF NOT EXISTS learning_lessons (
    id         TEXT PRIMARY KEY,
    ts         TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    module     TEXT NOT NULL,
    source     TEXT NOT NULL CHECK (source IN ('safeguard', 'feedback', 'manual')),
    status     TEXT NOT NULL CHECK (status IN ('pending', 'approved', 'disabled')),
    code       TEXT,
    text       TEXT NOT NULL,
    UNIQUE(module, text)
);

CREATE INDEX IF NOT EXISTS idx_lessons_module_status ON learning_lessons(module, status);

CREATE TABLE IF NOT EXISTS eval_runs (
    id          TEXT PRIMARY KEY,
    ts          TEXT NOT NULL,
    total_cases INTEGER NOT NULL,
    passed      INTEGER NOT NULL,
    score_pct   INTEGER NOT NULL,
    details_json TEXT NOT NULL
);
`;

const MIGRATIONS = [
  [1, MIGRATION_001],
  [2, MIGRATION_002],
];

export class HubDb {
  /** @param {string} dbPath */
  constructor(dbPath) {
    if (dbPath !== ":memory:") {
      mkdirSync(dirname(dbPath), { recursive: true });
    }
    this.path = dbPath;
    this.conn = new DatabaseSync(dbPath);
    this.runMigrations();
  }

  static openDefault(dataDir) {
    return new HubDb(join(dataDir, "hub.db"));
  }

  static openInMemory() {
    return new HubDb(":memory:");
  }

  runMigrations() {
    this.conn.exec(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        version    INTEGER PRIMARY KEY,
        applied_at TEXT NOT NULL
      );
    `);

    const row = this.conn
      .prepare("SELECT COALESCE(MAX(version), 0) AS v FROM schema_migrations")
      .get();
    const currentVersion = Number(row?.v ?? 0);

    for (const [version, sql] of MIGRATIONS) {
      if (version <= currentVersion) continue;
      this.conn.exec("BEGIN");
      try {
        this.conn.exec(sql);
        this.conn
          .prepare("INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)")
          .run(version, new Date().toISOString());
        this.conn.exec("COMMIT");
      } catch (err) {
        this.conn.exec("ROLLBACK");
        throw err;
      }
    }
  }

  getSetting(key) {
    const row = this.conn.prepare("SELECT value FROM settings WHERE key = ?").get(key);
    return row ? String(row.value) : null;
  }

  setSetting(key, value) {
    this.conn
      .prepare(
        `INSERT INTO settings (key, value) VALUES (?, ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value`
      )
      .run(key, String(value));
  }

  close() {
    this.conn.close();
  }
}
