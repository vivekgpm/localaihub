//! `hub.db` — SQLCipher-encrypted core database (Technical Spec §8.2, §9).
//!
//! Stores settings, providers, shared profile, module registry, cross-module
//! grants, audit log, cost ledger, and scheduled jobs. Per-module domain data
//! (e.g. Finance transactions) never lives here.
//!
//! Note on §8.6 vs §9: `agent_memory` (`facts.md`, `logbook.md`, `lessons.md`)
//! is intentionally kept in each module's own DB (per §8.6) rather than here,
//! to preserve strict per-module isolation on export and uninstall.
//!
//! Money is stored strictly as integer minor units (`cost_usd_micros`,
//! `cost_inr_paise`) — never floats (AGENTS.md).

use crate::vault::Vault;
use rusqlite::{params, Connection};
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use uuid::Uuid;

const HUB_DB_KEY_ID: &str = "hub-db-key";
const HUB_DB_FILENAME: &str = "hub.db";

const MIGRATION_001: &str = r#"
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

-- Spec §7.3 defaults: store sent payloads ON by default for the audit view.
INSERT OR IGNORE INTO settings (key, value) VALUES ('store_sent_payloads', 'true');
INSERT OR IGNORE INTO settings (key, value) VALUES ('audit_retention_days', '90');
INSERT OR IGNORE INTO settings (key, value) VALUES ('global_monthly_cap_inr_paise', '50000');
INSERT OR IGNORE INTO settings (key, value) VALUES ('usd_to_inr_rate_paise', '8500');
INSERT OR IGNORE INTO profile (id, locale, currency, display_name, household)
    VALUES (1, 'en-IN', 'INR', '', '[]');
"#;

const MIGRATIONS: &[(i64, &str)] = &[(1, MIGRATION_001)];

pub struct HubDb {
    path: PathBuf,
    conn: Mutex<Connection>,
}

impl HubDb {
    /// Opens (creating and migrating if needed) the encrypted `hub.db` under
    /// `app_data_dir`. The key lives exclusively in the OS keychain.
    pub fn open_encrypted(app_data_dir: &Path) -> anyhow::Result<Self> {
        std::fs::create_dir_all(app_data_dir)?;
        let path = app_data_dir.join(HUB_DB_FILENAME);
        let key = get_or_create_hub_key()?;

        let conn = Connection::open(&path)?;
        conn.pragma_update(None, "key", &key)?;
        let _cipher_version: String =
            conn.pragma_query_value(None, "cipher_version", |row| row.get(0))?;
        let _count: i64 =
            conn.query_row("SELECT count(*) FROM sqlite_master", [], |row| row.get(0))?;

        let db = Self {
            path,
            conn: Mutex::new(conn),
        };
        db.run_migrations()?;
        Ok(db)
    }

    /// Creates an unencrypted in-memory database for unit tests.
    #[cfg(test)]
    pub fn open_in_memory_for_test() -> anyhow::Result<Self> {
        let conn = Connection::open_in_memory()?;
        let db = Self {
            path: PathBuf::from(":memory:"),
            conn: Mutex::new(conn),
        };
        db.run_migrations()?;
        Ok(db)
    }

    pub fn path(&self) -> &Path {
        &self.path
    }

    pub fn with_conn<T, F>(&self, f: F) -> anyhow::Result<T>
    where
        F: FnOnce(&Connection) -> anyhow::Result<T>,
    {
        let conn = self
            .conn
            .lock()
            .map_err(|_| anyhow::anyhow!("hub.db mutex poisoned"))?;
        f(&conn)
    }

    /// Forward-only transactional migrations (AGENTS.md §Hard rules).
    fn run_migrations(&self) -> anyhow::Result<()> {
        let mut conn = self
            .conn
            .lock()
            .map_err(|_| anyhow::anyhow!("hub.db mutex poisoned"))?;

        conn.execute_batch(
            "CREATE TABLE IF NOT EXISTS schema_migrations (
                version    INTEGER PRIMARY KEY,
                applied_at TEXT NOT NULL
            );",
        )?;

        let current_version: i64 = conn.query_row(
            "SELECT COALESCE(MAX(version), 0) FROM schema_migrations",
            [],
            |row| row.get(0),
        )?;

        for (version, sql) in MIGRATIONS {
            if *version <= current_version {
                continue;
            }
            // Snapshot on disk before migrating an existing file-backed DB.
            if current_version > 0 && self.path.exists() {
                let backup = self
                    .path
                    .with_extension(format!("db.pre-v{version}.bak"));
                let _ = std::fs::copy(&self.path, backup);
            }
            let tx = conn.transaction()?;
            tx.execute_batch(sql)?;
            tx.execute(
                "INSERT INTO schema_migrations (version, applied_at) VALUES (?1, ?2)",
                params![version, crate::time_util::utc_now_rfc3339()],
            )?;
            tx.commit()?;
        }

        Ok(())
    }

    pub fn get_setting(&self, key: &str) -> anyhow::Result<Option<String>> {
        self.with_conn(|conn| {
            let mut stmt = conn.prepare("SELECT value FROM settings WHERE key = ?1")?;
            let mut rows = stmt.query(params![key])?;
            if let Some(row) = rows.next()? {
                Ok(Some(row.get::<_, String>(0)?))
            } else {
                Ok(None)
            }
        })
    }

    pub fn set_setting(&self, key: &str, value: &str) -> anyhow::Result<()> {
        self.with_conn(|conn| {
            conn.execute(
                "INSERT INTO settings (key, value) VALUES (?1, ?2)
                 ON CONFLICT(key) DO UPDATE SET value = excluded.value",
                params![key, value],
            )?;
            Ok(())
        })
    }
}

fn get_or_create_hub_key() -> anyhow::Result<String> {
    if let Ok(existing) = Vault::retrieve(HUB_DB_KEY_ID) {
        return Ok(existing);
    }
    let generated = format!("{}{}", Uuid::new_v4().simple(), Uuid::new_v4().simple());
    Vault::store(HUB_DB_KEY_ID, &generated)?;
    Ok(generated)
}

#[cfg(test)]
mod tests {
    use super::HubDb;

    #[test]
    fn migrations_create_core_tables_and_defaults() {
        let db = HubDb::open_in_memory_for_test().unwrap();
        assert_eq!(
            db.get_setting("store_sent_payloads").unwrap().as_deref(),
            Some("true")
        );
        assert_eq!(
            db.get_setting("global_monthly_cap_inr_paise")
                .unwrap()
                .as_deref(),
            Some("50000")
        );
        db.set_setting("store_sent_payloads", "false").unwrap();
        assert_eq!(
            db.get_setting("store_sent_payloads").unwrap().as_deref(),
            Some("false")
        );
    }
}
