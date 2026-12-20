//! Privacy gateway — the single egress choke point (Technical Spec §7.3).
//!
//! Pipeline stages, in strict order:
//!   1. Assemble  — combine agent brief, skill instructions, retrieved data, user message
//!   2. Redact    — classify/redact (pass-through stub in Sprint 2; Sprint 3 implements PII detectors)
//!   3. Budget    — check module cap + global cap (80% warning, 100% hard stop)
//!   4. Preview   — return exact payload, tier label, tokens, cost estimate, and approval id
//!   5. Send      — invoke the selected ProviderAdapter with the exact previewed request
//!   6. Log       — write to audit_log and cost_ledger (even for ₹0 local calls)
//!   7. Rehydrate — reverse session tokens locally (pass-through stub in Sprint 2)
//!
//! Only this module executes provider completions for app/agent traffic.

use crate::audit::{record_audit, AuditWriteEntry};
use crate::cost::{check_budget, get_usd_to_inr_rate_paise, record_cost, BudgetStatus, CostEntry};
use crate::providers::adapter::{
    ChatMessage, CompletionRequest, PrivacyTier, ProviderAdapter,
};
use crate::providers::local::{LocalProviderAdapter, LocalProviderConfig};
use crate::providers::mock::MockCloudAdapter;
use crate::storage::hub_db::HubDb;
use crate::vault::Vault;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use uuid::Uuid;

#[derive(Debug, Clone, Deserialize)]
pub struct GatewayAssembleInput {
    pub module: String,
    pub agent: String,
    pub provider: String, // "local" | "mock"
    pub model: String,
    #[serde(default)]
    pub base_url: Option<String>,
    #[serde(default)]
    pub key_id: Option<String>,
    #[serde(default)]
    pub system_prompt: Option<String>,
    #[serde(default)]
    pub skill_instructions: Option<String>,
    #[serde(default)]
    pub retrieved_context: Option<String>,
    pub user_message: String,
    #[serde(default)]
    pub max_tokens: Option<u32>,
    #[serde(default)]
    pub redact: bool,
}

#[derive(Debug, Clone)]
struct PendingRequest {
    input: GatewayAssembleInput,
    request: CompletionRequest,
    tier: PrivacyTier,
    redacted: bool,
    serialized_payload: String,
    usd_to_inr_rate_paise: i64,
}

#[derive(Debug, Clone, Serialize)]
pub struct GatewayPreview {
    pub approval_id: String,
    pub module: String,
    pub agent: String,
    pub provider: String,
    pub model: String,
    pub tier: String,
    pub tier_label: String,
    pub redacted: bool,
    pub payload_full: String,
    pub payload_redacted: String,
    pub tokens_in: u64,
    pub tokens_out_estimate: u64,
    pub cost_usd_micros: i64,
    pub cost_inr_paise: i64,
    pub budget_warning: Option<String>,
    pub free_tier_notice: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct GatewaySendResult {
    pub content: String,
    pub tier: String,
    pub tier_label: String,
    pub tokens_in: u64,
    pub tokens_out: u64,
    pub cost_usd_micros: i64,
    pub cost_inr_paise: i64,
    pub audit_id: String,
    pub cost_id: String,
}

#[derive(Default)]
pub struct GatewayState {
    pending: Mutex<HashMap<String, PendingRequest>>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct FreeTierNoticeFile {
    default_notice: Option<String>,
    #[serde(default)]
    providers: HashMap<String, String>,
}

fn free_tier_notice_for(provider: &str) -> Option<String> {
    let raw = include_str!("../../../packages/contract/data/free-tier-notices.json");
    let parsed: FreeTierNoticeFile = serde_json::from_str(raw).ok()?;
    parsed
        .providers
        .get(provider)
        .cloned()
        .or(parsed.default_notice)
}

/// Stage 1: Assemble the prompt messages cleanly.
fn stage_assemble(input: &GatewayAssembleInput) -> Vec<ChatMessage> {
    let mut messages = Vec::new();
    let mut system_parts = Vec::new();
    if let Some(sys) = input.system_prompt.as_deref().filter(|s| !s.trim().is_empty()) {
        system_parts.push(sys.trim());
    }
    if let Some(skill) = input
        .skill_instructions
        .as_deref()
        .filter(|s| !s.trim().is_empty())
    {
        system_parts.push(skill.trim());
    }
    if let Some(ctx) = input
        .retrieved_context
        .as_deref()
        .filter(|s| !s.trim().is_empty())
    {
        system_parts.push(ctx.trim());
    }
    if !system_parts.is_empty() {
        messages.push(ChatMessage {
            role: "system".to_string(),
            content: system_parts.join("\n\n"),
        });
    }
    messages.push(ChatMessage {
        role: "user".to_string(),
        content: input.user_message.clone(),
    });
    messages
}

/// Stage 2: Classify & redact (pass-through stub in Sprint 2; Sprint 3 wires
/// deterministic PAN/Aadhaar/card/UPI/IFSC detectors and tokenization).
fn stage_redact(messages: &[ChatMessage], _redact: bool) -> (Vec<ChatMessage>, bool) {
    (messages.to_vec(), false)
}

/// Stage 7: Re-hydrate session tokens locally (pass-through stub in Sprint 2).
fn stage_rehydrate(text: String) -> String {
    text
}

fn build_adapter(input: &GatewayAssembleInput) -> Result<Box<dyn ProviderAdapter>, String> {
    match input.provider.as_str() {
        "local" => {
            let api_key = input
                .key_id
                .as_deref()
                .filter(|k| !k.is_empty())
                .and_then(|k| Vault::retrieve(k).ok());
            Ok(Box::new(LocalProviderAdapter::new(LocalProviderConfig {
                base_url: input
                    .base_url
                    .clone()
                    .unwrap_or_else(|| "http://127.0.0.1:11434".to_string()),
                model: input.model.clone(),
                api_key,
            })))
        }
        "mock" => Ok(Box::new(MockCloudAdapter::new())),
        other => Err(format!("Unsupported provider '{other}' in Sprint 2 gateway.")),
    }
}

fn determine_tier(adapter: &dyn ProviderAdapter, redacted: bool) -> PrivacyTier {
    if adapter.is_local() {
        PrivacyTier::Local
    } else if redacted {
        PrivacyTier::CloudRedacted
    } else {
        PrivacyTier::CloudFull
    }
}

pub fn prepare_request(
    db: &HubDb,
    state: &GatewayState,
    input: GatewayAssembleInput,
) -> Result<GatewayPreview, String> {
    let adapter = build_adapter(&input)?;

    // Stage 1: Assemble
    let full_messages = stage_assemble(&input);
    let payload_full = serde_json::to_string_pretty(&full_messages).map_err(|e| e.to_string())?;

    // Stage 2: Redact (stub pass-through in Sprint 2)
    let (outgoing_messages, actually_redacted) = stage_redact(&full_messages, input.redact);
    let payload_redacted =
        serde_json::to_string_pretty(&outgoing_messages).map_err(|e| e.to_string())?;

    let req = CompletionRequest {
        model: input.model.clone(),
        messages: outgoing_messages,
        max_tokens: input.max_tokens.or(Some(256)),
        temperature: Some(0.2),
    };

    let rate_paise = get_usd_to_inr_rate_paise(db);
    let est = adapter.estimate_cost(&req, rate_paise);

    // Stage 3: Budget check
    let budget_warning = match check_budget(db, &input.module, est.cost_inr_paise)
        .map_err(|e| e.to_string())?
    {
        BudgetStatus::HardStop { message } => return Err(message),
        BudgetStatus::SoftWarning { message } => Some(message),
        BudgetStatus::Ok => None,
    };

    let tier = determine_tier(adapter.as_ref(), actually_redacted);
    let approval_id = Uuid::new_v4().to_string();

    let preview = GatewayPreview {
        approval_id: approval_id.clone(),
        module: input.module.clone(),
        agent: input.agent.clone(),
        provider: input.provider.clone(),
        model: input.model.clone(),
        tier: tier.as_db_str().to_string(),
        tier_label: tier.ui_label().to_string(),
        redacted: actually_redacted,
        payload_full,
        payload_redacted: payload_redacted.clone(),
        tokens_in: est.tokens_in,
        tokens_out_estimate: est.tokens_out_estimate,
        cost_usd_micros: est.cost_usd_micros,
        cost_inr_paise: est.cost_inr_paise,
        budget_warning,
        free_tier_notice: free_tier_notice_for(&input.provider),
    };

    // Stage 4: Stash exact previewed payload until user explicitly approves.
    state
        .pending
        .lock()
        .map_err(|_| "gateway state mutex poisoned".to_string())?
        .insert(
            approval_id,
            PendingRequest {
                input,
                request: req,
                tier,
                redacted: actually_redacted,
                serialized_payload: payload_redacted,
                usd_to_inr_rate_paise: rate_paise,
            },
        );

    Ok(preview)
}

pub async fn send_approved_request(
    db: &HubDb,
    state: &GatewayState,
    approval_id: &str,
) -> Result<GatewaySendResult, String> {
    let pending = state
        .pending
        .lock()
        .map_err(|_| "gateway state mutex poisoned".to_string())?
        .remove(approval_id)
        .ok_or_else(|| "Unknown or already-consumed approval id".to_string())?;

    let adapter = build_adapter(&pending.input)?;

    // Re-check budget right before egress in case another call spent the cap.
    let est = adapter.estimate_cost(&pending.request, pending.usd_to_inr_rate_paise);
    if let BudgetStatus::HardStop { message } =
        check_budget(db, &pending.input.module, est.cost_inr_paise).map_err(|e| e.to_string())?
    {
        return Err(message);
    }

    // Stage 5: Send
    let response = adapter
        .complete(&pending.request)
        .await
        .map_err(|e| e.to_string())?;

    let actual_cost = if adapter.is_local() {
        (0_i64, 0_i64)
    } else {
        let model_est = adapter.estimate_cost(
            &CompletionRequest {
                model: pending.request.model.clone(),
                messages: pending.request.messages.clone(),
                max_tokens: Some(response.tokens_out as u32),
                temperature: None,
            },
            pending.usd_to_inr_rate_paise,
        );
        (model_est.cost_usd_micros, model_est.cost_inr_paise)
    };

    // Stage 6: Log to audit_log AND cost_ledger (even for ₹0 local calls).
    let audit_id = record_audit(
        db,
        &AuditWriteEntry {
            module: pending.input.module.clone(),
            agent: pending.input.agent.clone(),
            provider: pending.input.provider.clone(),
            model: pending.input.model.clone(),
            tier: pending.tier,
            redacted: pending.redacted,
            tokens_in: response.tokens_in,
            tokens_out: response.tokens_out,
            cost_usd_micros: actual_cost.0,
            sent_payload: pending.serialized_payload,
        },
    )
    .map_err(|e| e.to_string())?;

    let cost_id = record_cost(
        db,
        &CostEntry {
            module: pending.input.module,
            agent: pending.input.agent,
            provider: pending.input.provider,
            model: pending.input.model,
            tokens_in: response.tokens_in,
            tokens_out: response.tokens_out,
            cost_usd_micros: actual_cost.0,
            cost_inr_paise: actual_cost.1,
        },
    )
    .map_err(|e| e.to_string())?;

    // Stage 7: Re-hydrate (stub pass-through in Sprint 2).
    let content = stage_rehydrate(response.content);

    Ok(GatewaySendResult {
        content,
        tier: pending.tier.as_db_str().to_string(),
        tier_label: pending.tier.ui_label().to_string(),
        tokens_in: response.tokens_in,
        tokens_out: response.tokens_out,
        cost_usd_micros: actual_cost.0,
        cost_inr_paise: actual_cost.1,
        audit_id,
        cost_id,
    })
}

#[tauri::command]
pub fn gateway_prepare(
    db: tauri::State<Arc<HubDb>>,
    state: tauri::State<Arc<GatewayState>>,
    input: GatewayAssembleInput,
) -> Result<GatewayPreview, String> {
    prepare_request(&db, &state, input)
}

#[tauri::command]
pub async fn gateway_send_approved(
    db: tauri::State<'_, Arc<HubDb>>,
    state: tauri::State<'_, Arc<GatewayState>>,
    approval_id: String,
) -> Result<GatewaySendResult, String> {
    send_approved_request(&db, &state, &approval_id).await
}

#[tauri::command]
pub fn gateway_cancel(
    state: tauri::State<Arc<GatewayState>>,
    approval_id: String,
) -> Result<(), String> {
    state
        .pending
        .lock()
        .map_err(|_| "gateway state mutex poisoned".to_string())?
        .remove(&approval_id);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::{prepare_request, send_approved_request, GatewayAssembleInput, GatewayState};
    use crate::audit::{list_audit_entries, AuditFilter};
    use crate::cost::monthly_spend_paise;
    use crate::storage::hub_db::HubDb;

    #[tokio::test]
    async fn full_pipeline_logs_audit_and_cost_for_mock_provider() {
        let db = HubDb::open_in_memory_for_test().unwrap();
        let state = GatewayState::default();

        let preview = prepare_request(
            &db,
            &state,
            GatewayAssembleInput {
                module: "finance".into(),
                agent: "spending-analyst".into(),
                provider: "mock".into(),
                model: "mock-small-v1".into(),
                base_url: None,
                key_id: None,
                system_prompt: Some("You are a spending analyst.".into()),
                skill_instructions: None,
                retrieved_context: None,
                user_message: "Summarize my spending.".into(),
                max_tokens: Some(64),
                redact: false,
            },
        )
        .unwrap();

        assert_eq!(preview.tier_label, "Provider sees your data");
        assert!(preview.tokens_in > 0);

        let result = send_approved_request(&db, &state, &preview.approval_id)
            .await
            .unwrap();
        assert!(result.content.contains("Gateway round-trip OK"));

        let audits = list_audit_entries(&db, &AuditFilter::default()).unwrap();
        assert_eq!(audits.len(), 1);
        assert_eq!(audits[0].id, result.audit_id);

        let spent = monthly_spend_paise(&db, &chrono::Utc::now().format("%Y-%m").to_string(), Some("finance")).unwrap();
        assert!(spent > 0);
    }

    #[test]
    fn budget_hard_stop_blocks_prepare_stage() {
        let db = HubDb::open_in_memory_for_test().unwrap();
        db.set_setting("global_monthly_cap_inr_paise", "0").unwrap();
        let state = GatewayState::default();

        let err = prepare_request(
            &db,
            &state,
            GatewayAssembleInput {
                module: "finance".into(),
                agent: "spending-analyst".into(),
                provider: "mock".into(),
                model: "mock-reason-v1".into(),
                base_url: None,
                key_id: None,
                system_prompt: None,
                skill_instructions: None,
                retrieved_context: None,
                user_message: "Hello".into(),
                max_tokens: Some(256),
                redact: false,
            },
        )
        .unwrap_err();
        assert!(err.contains("blocked"));
    }
}
