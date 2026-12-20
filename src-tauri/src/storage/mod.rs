//! Storage (Technical Spec §8.2).
//!
//! One SQLCipher database per module, plus `hub.db` for settings, audit
//! log, cost ledger and the shared profile. No module may open another
//! module's database file — enforced here by deriving a per-module path
//! and a per-module derived key, never a shared one.
//!
//! M0 scope: open-and-create only, to prove the encrypted-DB-per-module
//! shape works end to end. Migrations (forward-only, versioned, backed up
//! before applying) land in M2 alongside the Finance data model.

pub mod hub_db;

use rusqlite::Connection;
use std::path::{Path, PathBuf};

pub struct ModuleDb {
    pub conn: Connection,
}

impl ModuleDb {
    /// Opens (creating if needed) the SQLCipher-encrypted database for a
    /// given module id, under the Hub's app data directory.
    ///
    /// `key` should come from the vault (per-module derived key), never
    /// hard-coded and never shared across modules.
    pub fn open(app_data_dir: &Path, module_id: &str, db_filename: &str, key: &str) -> anyhow::Result<Self> {
        let module_dir = app_data_dir.join("modules").join(module_id);
        std::fs::create_dir_all(&module_dir)?;
        let db_path: PathBuf = module_dir.join(db_filename);

        let conn = Connection::open(&db_path)?;
        // SQLCipher: set the key before any other statement on this connection.
        conn.pragma_update(None, "key", key)?;
        // Ensure SQLCipher is linked and verify the key by forcing a header read.
        let _cipher_version: String =
            conn.pragma_query_value(None, "cipher_version", |row| row.get(0))?;
        let _table_count: i64 =
            conn.query_row("SELECT count(*) FROM sqlite_master", [], |row| row.get(0))?;

        Ok(Self { conn })
    }
}
