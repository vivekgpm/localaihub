//! Mock cloud provider adapter (Technical Spec §16 item 4 — "fake provider first").
//!
//! Lets us exercise the full privacy gateway pipeline, budget cap checks,
//! cost ledger, and audit log for a non-local tier without any API key or
//! real network call.

use super::adapter::{
    compute_cost_estimate, estimate_tokens_from_messages, load_model_catalog, CompletionRequest,
    CompletionResponse, CostEstimate, KeyTier, ModelInfo, ProviderAdapter, ProviderCapabilities,
    ProviderError,
};
use async_trait::async_trait;

pub struct MockCloudAdapter;

impl MockCloudAdapter {
    pub fn new() -> Self {
        Self
    }
}

impl Default for MockCloudAdapter {
    fn default() -> Self {
        Self::new()
    }
}

#[async_trait]
impl ProviderAdapter for MockCloudAdapter {
    fn id(&self) -> &str {
        "mock"
    }

    fn is_local(&self) -> bool {
        false
    }

    fn capabilities(&self) -> ProviderCapabilities {
        ProviderCapabilities {
            tools: true,
            json: true,
            vision: true,
            max_context: 128_000,
        }
    }

    async fn list_models(&self) -> Result<Vec<ModelInfo>, ProviderError> {
        let models = load_model_catalog()
            .into_iter()
            .filter(|m| m.provider == "mock")
            .map(|m| ModelInfo {
                id: m.id,
                label: m.label,
                max_context: m.max_context,
                supports_tools: m.supports_tools,
                supports_json: m.supports_json,
                supports_vision: m.supports_vision,
            })
            .collect();
        Ok(models)
    }

    async fn complete(&self, req: &CompletionRequest) -> Result<CompletionResponse, ProviderError> {
        let tokens_in = estimate_tokens_from_messages(&req.messages);
        let last_user = req
            .messages
            .iter()
            .rev()
            .find(|m| m.role == "user")
            .map(|m| m.content.as_str())
            .unwrap_or("");
        let reply = format!(
            "[mock:{}] Received {} chars. Gateway round-trip OK.",
            req.model,
            last_user.chars().count()
        );
        let tokens_out = ((reply.chars().count() as u64) + 3) / 4;
        Ok(CompletionResponse {
            content: reply,
            tokens_in,
            tokens_out,
        })
    }

    fn estimate_cost(&self, req: &CompletionRequest, usd_to_inr_rate_paise: i64) -> CostEstimate {
        let tokens_in = estimate_tokens_from_messages(&req.messages);
        let tokens_out_est = u64::from(req.max_tokens.unwrap_or(256));
        let (in_price, out_price) = load_model_catalog()
            .into_iter()
            .find(|m| m.provider == "mock" && m.id == req.model)
            .map(|m| (m.input_usd_per_1m_tokens, m.output_usd_per_1m_tokens))
            .unwrap_or((2.5, 10.0));
        compute_cost_estimate(
            tokens_in,
            tokens_out_est,
            in_price,
            out_price,
            usd_to_inr_rate_paise,
        )
    }

    fn classify_key(&self, key: &str) -> KeyTier {
        if key.starts_with("mock-paid-") {
            KeyTier::Paid
        } else if key.starts_with("mock-free-") {
            KeyTier::Free
        } else {
            KeyTier::Unknown
        }
    }
}
