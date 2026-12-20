//! Audit log (Technical Spec §8.9).
//!
//! Records every outbound call (and local calls for dogfooding/verification)
//! with tier, redaction flag, token counts, cost, SHA-256 payload hash, and
//! optionally the full sent payload (`store_sent_payloads`, default ON per §7.3).

use crate::providers::adapter::PrivacyTier;
use crate::storage::hub_db::HubDb;
use rusqlite::params;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::sync::Arc;
use uuid::Uuid;

const STORE_PAYLOADS_SETTING: &str = "store_sent_payloads";
const RETENTION_DAYS_SETTING: &str = "audit_retention_days";

#[derive(Debug, Clone)]
pub struct AuditWriteEntry {
    pub module: String,
    pub agent: String,
    pub provider: String,
    pub model: String,
    pub tier: PrivacyTier,
    pub redacted: bool,
    pub tokens_in: u64,
    pub tokens_out: u64,
    pub cost_usd_micros: i64,
    pub sent_payload: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct AuditLogRow {
    pub id: String,
    pub ts: String,
    pub module: String,
    pub agent: String,
    pub provider: String,
    pub model: String,
    pub tier: String,
    pub tier_label: String,
    pub redacted: bool,
    pub tokens_in: i64,
    pub tokens_out: i64,
    pub cost_usd_micros: i64,
    pub payload_hash: String,
    pub payload_blob: Option<String>,
}

#[derive(Debug, Clone, Default, Deserialize)]
pub struct AuditFilter {
    pub module: Option<String>,
    pub provider: Option<String>,
    pub date_from: Option<String>,
    pub date_to: Option<String>,
    pub limit: Option<u32>,
}

pub fn hash_payload(payload: &str) -> String {
    let mut hasher = Sha256::new();
    hasher.update(payload.as_bytes());
    hex::encode(hasher.finalize())
}

pub fn should_store_payloads(db: &HubDb) -> bool {
    db.get_setting(STORE_PAYLOADS_SETTING)
        .ok()
        .flatten()
        .map(|v| v != "false")
        .unwrap_or(true)
}

pub fn record_audit(db: &HubDb, entry: &AuditWriteEntry) -> anyhow::Result<String> {
    let id = Uuid::new_v4().to_string();
    let ts = crate::time_util::utc_now_rfc3339();
    let payload_hash = hash_payload(&entry.sent_payload);
    let payload_blob = if should_store_payloads(db) {
        Some(entry.sent_payload.clone())
    } else {
        None
    };

    db.with_conn(|conn| {
        conn.execute(
            "INSERT INTO audit_log
             (id, ts, module, agent, provider, model, tier, redacted, tokens_in, tokens_out, cost_usd_micros, payload_hash, payload_blob)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13)",
            params![
                id,
                ts,
                entry.module,
                entry.agent,
                entry.provider,
                entry.model,
                entry.tier.as_db_str(),
                if entry.redacted { 1 } else { 0 },
                entry.tokens_in as i64,
                entry.tokens_out as i64,
                entry.cost_usd_micros,
                payload_hash,
                payload_blob,
            ],
        )?;
        Ok(())
    })?;
    Ok(id)
}

fn tier_label_from_str(tier: &str) -> &'static str {
    match tier {
        "local" => PrivacyTier::Local.ui_label(),
        "cloud_redacted" => PrivacyTier::CloudRedacted.ui_label(),
        _ => PrivacyTier::CloudFull.ui_label(),
    }
}

pub fn list_audit_entries(db: &HubDb, filter: &AuditFilter) -> anyhow::Result<Vec<AuditLogRow>> {
    let limit = filter.limit.unwrap_or(100).min(500) as i64;
    let module_filter = filter.module.as_deref().filter(|s| !s.is_empty());
    let provider_filter = filter.provider.as_deref().filter(|s| !s.is_empty());
    let date_from = filter.date_from.as_deref().filter(|s| !s.is_empty());
    let date_to = filter.date_to.as_deref().filter(|s| !s.is_empty());

    db.with_conn(|conn| {
        let mut stmt = conn.prepare(
            "SELECT id, ts, module, agent, provider, model, tier, redacted,
                    tokens_in, tokens_out, cost_usd_micros, payload_hash, payload_blob
             FROM audit_log
             WHERE (?1 IS NULL OR module = ?1)
               AND (?2 IS NULL OR provider = ?2)
               AND (?3 IS NULL OR substr(ts, 1, 10) >= ?3)
               AND (?4 IS NULL OR substr(ts, 1, 10) <= ?4)
             ORDER BY ts DESC
             LIMIT ?5",
        )?;
        let rows = stmt
            .query_map(
                params![module_filter, provider_filter, date_from, date_to, limit],
                |row| {
                    let tier: String = row.get(6)?;
                    Ok(AuditLogRow {
                        id: row.get(0)?,
                        ts: row.get(1)?,
                        module: row.get(2)?,
                        agent: row.get(3)?,
                        provider: row.get(4)?,
                        model: row.get(5)?,
                        tier_label: tier_label_from_str(&tier).to_string(),
                        tier,
                        redacted: row.get::<_, i64>(7)? != 0,
                        tokens_in: row.get(8)?,
                        tokens_out: row.get(9)?,
                        cost_usd_micros: row.get(10)?,
                        payload_hash: row.get(11)?,
                        payload_blob: row.get(12)?,
                    })
                },
            )?
            .collect::<Result<Vec<_>, _>>()?;
        Ok(rows)
    })
}

#[tauri::command]
pub fn audit_list(
    db: tauri::State<Arc<HubDb>>,
    filter: Option<AuditFilter>,
) -> Result<Vec<AuditLogRow>, String> {
    list_audit_entries(&db, &filter.unwrap_or_default()).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn audit_delete_all(db: tauri::State<Arc<HubDb>>) -> Result<u64, String> {
    db.with_conn(|conn| {
        let deleted = conn.execute("DELETE FROM audit_log", [])?;
        Ok(deleted as u64)
    })
    .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn audit_set_retention(
    db: tauri::State<Arc<HubDb>>,
    store_sent_payloads: bool,
    retention_days: u32,
) -> Result<(), String> {
    db.set_setting(
        STORE_PAYLOADS_SETTING,
        if store_sent_payloads { "true" } else { "false" },
    )
    .map_err(|e| e.to_string())?;
    db.set_setting(RETENTION_DAYS_SETTING, &retention_days.to_string())
        .map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::{list_audit_entries, record_audit, AuditFilter, AuditWriteEntry};
    use crate::providers::adapter::PrivacyTier;
    use crate::storage::hub_db::HubDb;

    #[test]
    fn records_filters_and_respects_payload_storage_setting() {
        let db = HubDb::open_in_memory_for_test().unwrap();
        record_audit(
            &db,
            &AuditWriteEntry {
                module: "finance".into(),
                agent: "spending-analyst".into(),
                provider: "local".into(),
                model: "llama3".into(),
                tier: PrivacyTier::Local,
                redacted: false,
                tokens_in: 12,
                tokens_out: 4,
                cost_usd_micros: 0,
                sent_payload: "hello local".into(),
            },
        )
        .unwrap();

        let rows = list_audit_entries(
            &db,
            &AuditFilter {
                module: Some("finance".into()),
                provider: Some("local".into()),
                ..Default::default()
            },
        )
        .unwrap();
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0].tier_label, "Fully offline");
        assert_eq!(rows[0].payload_blob.as_deref(), Some("hello local"));

        let empty = list_audit_entries(
            &db,
            &AuditFilter {
                provider: Some("mock".into()),
                ..Default::default()
            },
        )
        .unwrap();
        assert!(empty.is_empty());
    }
}
