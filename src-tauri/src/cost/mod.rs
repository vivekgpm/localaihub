//! Cost meter ledger (Technical Spec §8.5).
//!
//! Records every provider call — including ₹0 local model calls — with token
//! counts and integer minor-unit cost (`cost_usd_micros`, `cost_inr_paise`).
//! Enforces monthly caps per module and globally:
//!   - 80% threshold: soft warning
//!   - 100% threshold: hard stop

use crate::storage::hub_db::HubDb;
use rusqlite::params;
use serde::Serialize;
use std::sync::Arc;
use uuid::Uuid;

const GLOBAL_CAP_SETTING: &str = "global_monthly_cap_inr_paise";
const RATE_SETTING: &str = "usd_to_inr_rate_paise";
const DEFAULT_GLOBAL_CAP_PAISE: i64 = 50_000; // Rs 500.00
const DEFAULT_RATE_PAISE: i64 = 8_500; // Rs 85.00 per USD

fn module_cap_key(module_id: &str) -> String {
    format!("module_cap_inr_paise:{module_id}")
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum BudgetStatus {
    Ok,
    SoftWarning { message: String },
    HardStop { message: String },
}

#[derive(Debug, Clone, Serialize)]
pub struct CostEntry {
    pub module: String,
    pub agent: String,
    pub provider: String,
    pub model: String,
    pub tokens_in: u64,
    pub tokens_out: u64,
    pub cost_usd_micros: i64,
    pub cost_inr_paise: i64,
}

#[derive(Debug, Clone, Serialize)]
pub struct ModuleSpendRow {
    pub module: String,
    pub tokens_in: i64,
    pub tokens_out: i64,
    pub cost_usd_micros: i64,
    pub cost_inr_paise: i64,
    pub cap_inr_paise: Option<i64>,
    pub percent_of_cap: Option<u32>,
}

#[derive(Debug, Clone, Serialize)]
pub struct CostSummary {
    pub month: String,
    pub usd_to_inr_rate_paise: i64,
    pub global_spend_inr_paise: i64,
    pub global_cap_inr_paise: i64,
    pub global_percent_of_cap: u32,
    pub global_status: String, // "ok" | "soft_warning" | "hard_stop"
    pub by_module: Vec<ModuleSpendRow>,
}

pub fn current_month_prefix() -> String {
    chrono::Utc::now().format("%Y-%m").to_string()
}

pub fn get_usd_to_inr_rate_paise(db: &HubDb) -> i64 {
    db.get_setting(RATE_SETTING)
        .ok()
        .flatten()
        .and_then(|v| v.parse::<i64>().ok())
        .filter(|v| *v > 0)
        .unwrap_or(DEFAULT_RATE_PAISE)
}

pub fn get_global_cap_paise(db: &HubDb) -> i64 {
    db.get_setting(GLOBAL_CAP_SETTING)
        .ok()
        .flatten()
        .and_then(|v| v.parse::<i64>().ok())
        .filter(|v| *v >= 0)
        .unwrap_or(DEFAULT_GLOBAL_CAP_PAISE)
}

pub fn get_module_cap_paise(db: &HubDb, module_id: &str) -> Option<i64> {
    db.get_setting(&module_cap_key(module_id))
        .ok()
        .flatten()
        .and_then(|v| v.parse::<i64>().ok())
        .filter(|v| *v >= 0)
}

pub fn record_cost(db: &HubDb, entry: &CostEntry) -> anyhow::Result<String> {
    let id = Uuid::new_v4().to_string();
    let ts = chrono::Utc::now().to_rfc3339();
    db.with_conn(|conn| {
        conn.execute(
            "INSERT INTO cost_ledger
             (id, ts, module, agent, provider, model, tokens_in, tokens_out, cost_usd_micros, cost_inr_paise)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)",
            params![
                id,
                ts,
                entry.module,
                entry.agent,
                entry.provider,
                entry.model,
                entry.tokens_in as i64,
                entry.tokens_out as i64,
                entry.cost_usd_micros,
                entry.cost_inr_paise,
            ],
        )?;
        Ok(())
    })?;
    Ok(id)
}

pub fn monthly_spend_paise(db: &HubDb, month: &str, module_id: Option<&str>) -> anyhow::Result<i64> {
    let like_pattern = format!("{month}%");
    db.with_conn(|conn| {
        let total: i64 = match module_id {
            Some(m) => conn.query_row(
                "SELECT COALESCE(SUM(cost_inr_paise), 0) FROM cost_ledger
                 WHERE ts LIKE ?1 AND module = ?2",
                params![like_pattern, m],
                |row| row.get(0),
            )?,
            None => conn.query_row(
                "SELECT COALESCE(SUM(cost_inr_paise), 0) FROM cost_ledger
                 WHERE ts LIKE ?1",
                params![like_pattern],
                |row| row.get(0),
            )?,
        };
        Ok(total)
    })
}

fn evaluate_threshold(label: &str, projected_paise: i64, cap_paise: i64) -> BudgetStatus {
    if cap_paise == 0 {
        if projected_paise > 0 {
            return BudgetStatus::HardStop {
                message: format!("{label} monthly cap is ₹0.00; paid request blocked."),
            };
        }
        return BudgetStatus::Ok;
    }

    let pct = ((projected_paise as i128) * 100) / (cap_paise as i128);
    if projected_paise > cap_paise {
        BudgetStatus::HardStop {
            message: format!(
                "{label} monthly cap reached ({pct}% of ₹{:.2}). Request blocked.",
                (cap_paise as f64) / 100.0
            ),
        }
    } else if pct >= 80 {
        BudgetStatus::SoftWarning {
            message: format!(
                "{label} monthly spend is at {pct}% of ₹{:.2} cap.",
                (cap_paise as f64) / 100.0
            ),
        }
    } else {
        BudgetStatus::Ok
    }
}

/// Checks both the module cap (if configured) and global cap before sending.
/// Free/local requests (estimated_inr_paise == 0) are never blocked by spend caps.
pub fn check_budget(
    db: &HubDb,
    module_id: &str,
    estimated_inr_paise: i64,
) -> anyhow::Result<BudgetStatus> {
    if estimated_inr_paise == 0 {
        return Ok(BudgetStatus::Ok);
    }

    let month = current_month_prefix();
    let global_spent = monthly_spend_paise(db, &month, None)?;
    let global_cap = get_global_cap_paise(db);
    let global_status = evaluate_threshold("Global", global_spent + estimated_inr_paise, global_cap);
    if matches!(global_status, BudgetStatus::HardStop { .. }) {
        return Ok(global_status);
    }

    let mut warning = if matches!(global_status, BudgetStatus::SoftWarning { .. }) {
        Some(global_status)
    } else {
        None
    };

    if let Some(mod_cap) = get_module_cap_paise(db, module_id) {
        let mod_spent = monthly_spend_paise(db, &month, Some(module_id))?;
        let mod_status = evaluate_threshold(
            &format!("Module '{module_id}'"),
            mod_spent + estimated_inr_paise,
            mod_cap,
        );
        if matches!(mod_status, BudgetStatus::HardStop { .. }) {
            return Ok(mod_status);
        }
        if matches!(mod_status, BudgetStatus::SoftWarning { .. }) && warning.is_none() {
            warning = Some(mod_status);
        }
    }

    Ok(warning.unwrap_or(BudgetStatus::Ok))
}

#[tauri::command]
pub fn cost_summary(
    db: tauri::State<Arc<HubDb>>,
    month: Option<String>,
) -> Result<CostSummary, String> {
    let target_month = month.unwrap_or_else(current_month_prefix);
    let like_pattern = format!("{target_month}%");
    let usd_to_inr_rate_paise = get_usd_to_inr_rate_paise(&db);
    let global_cap_inr_paise = get_global_cap_paise(&db);
    let global_spend_inr_paise =
        monthly_spend_paise(&db, &target_month, None).map_err(|e| e.to_string())?;

    let by_module = db
        .with_conn(|conn| {
            let mut stmt = conn.prepare(
                "SELECT module,
                        COALESCE(SUM(tokens_in), 0),
                        COALESCE(SUM(tokens_out), 0),
                        COALESCE(SUM(cost_usd_micros), 0),
                        COALESCE(SUM(cost_inr_paise), 0)
                 FROM cost_ledger
                 WHERE ts LIKE ?1
                 GROUP BY module
                 ORDER BY module ASC",
            )?;
            let rows = stmt
                .query_map(params![like_pattern], |row| {
                    let module: String = row.get(0)?;
                    let tokens_in: i64 = row.get(1)?;
                    let tokens_out: i64 = row.get(2)?;
                    let cost_usd_micros: i64 = row.get(3)?;
                    let cost_inr_paise: i64 = row.get(4)?;
                    Ok((module, tokens_in, tokens_out, cost_usd_micros, cost_inr_paise))
                })?
                .collect::<Result<Vec<_>, _>>()?;
            Ok(rows)
        })
        .map_err(|e| e.to_string())?
        .into_iter()
        .map(
            |(module, tokens_in, tokens_out, cost_usd_micros, cost_inr_paise)| {
                let cap_inr_paise = get_module_cap_paise(&db, &module);
                let percent_of_cap = cap_inr_paise.and_then(|c| {
                    if c > 0 {
                        Some((((cost_inr_paise as i128) * 100) / (c as i128)) as u32)
                    } else {
                        None
                    }
                });
                ModuleSpendRow {
                    module,
                    tokens_in,
                    tokens_out,
                    cost_usd_micros,
                    cost_inr_paise,
                    cap_inr_paise,
                    percent_of_cap,
                }
            },
        )
        .collect();

    let global_percent_of_cap = if global_cap_inr_paise > 0 {
        (((global_spend_inr_paise as i128) * 100) / (global_cap_inr_paise as i128)) as u32
    } else {
        0
    };
    let global_status = match evaluate_threshold("Global", global_spend_inr_paise, global_cap_inr_paise) {
        BudgetStatus::Ok => "ok",
        BudgetStatus::SoftWarning { .. } => "soft_warning",
        BudgetStatus::HardStop { .. } => "hard_stop",
    }
    .to_string();

    Ok(CostSummary {
        month: target_month,
        usd_to_inr_rate_paise,
        global_spend_inr_paise,
        global_cap_inr_paise,
        global_percent_of_cap,
        global_status,
        by_module,
    })
}

#[tauri::command]
pub fn cost_set_caps(
    db: tauri::State<Arc<HubDb>>,
    global_cap_inr_paise: i64,
    usd_to_inr_rate_paise: Option<i64>,
    module_id: Option<String>,
    module_cap_inr_paise: Option<i64>,
) -> Result<(), String> {
    if global_cap_inr_paise < 0 {
        return Err("Cap cannot be negative".into());
    }
    db.set_setting(GLOBAL_CAP_SETTING, &global_cap_inr_paise.to_string())
        .map_err(|e| e.to_string())?;
    if let Some(rate) = usd_to_inr_rate_paise {
        if rate <= 0 {
            return Err("Exchange rate must be positive".into());
        }
        db.set_setting(RATE_SETTING, &rate.to_string())
            .map_err(|e| e.to_string())?;
    }
    if let (Some(mod_id), Some(cap)) = (module_id, module_cap_inr_paise) {
        if cap < 0 {
            return Err("Module cap cannot be negative".into());
        }
        db.set_setting(&module_cap_key(&mod_id), &cap.to_string())
            .map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::{check_budget, record_cost, BudgetStatus, CostEntry};
    use crate::storage::hub_db::HubDb;

    #[test]
    fn enforces_80_percent_warning_and_100_percent_hard_stop() {
        let db = HubDb::open_in_memory_for_test().unwrap();
        db.set_setting("global_monthly_cap_inr_paise", "1000").unwrap(); // Rs 10.00

        // 80% projected -> soft warning
        assert!(matches!(
            check_budget(&db, "finance", 800).unwrap(),
            BudgetStatus::SoftWarning { .. }
        ));

        record_cost(
            &db,
            &CostEntry {
                module: "finance".into(),
                agent: "test".into(),
                provider: "mock".into(),
                model: "mock-small-v1".into(),
                tokens_in: 100,
                tokens_out: 50,
                cost_usd_micros: 1000,
                cost_inr_paise: 900,
            },
        )
        .unwrap();

        // 900 + 200 = 1100 > 1000 -> hard stop
        assert!(matches!(
            check_budget(&db, "finance", 200).unwrap(),
            BudgetStatus::HardStop { .. }
        ));

        // Local ₹0 call is still allowed even at cap
        assert_eq!(
            check_budget(&db, "finance", 0).unwrap(),
            BudgetStatus::Ok
        );
    }
}
