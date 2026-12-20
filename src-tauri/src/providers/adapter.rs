//! ProviderAdapter contract and shared types (Technical Spec §8.4).
//!
//! One interface, many backends — including local loopback adapters
//! (Ollama / LM Studio / `freellmapi`) and cloud adapters. Model IDs, pricing,
//! and limits are loaded from `packages/contract/data/models.json`, never
//! hard-coded inside adapters.
//!
//! Monetary values are integer minor units (`cost_usd_micros`, `cost_inr_paise`).

use async_trait::async_trait;
use serde::{Deserialize, Serialize};
use thiserror::Error;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum KeyTier {
    Free,
    Paid,
    Unknown,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum PrivacyTier {
    Local,
    CloudRedacted,
    CloudFull,
}

impl PrivacyTier {
    /// Exact UI labels mandated by Technical Spec §7.1.
    /// Never show a generic "private" badge.
    pub fn ui_label(self) -> &'static str {
        match self {
            PrivacyTier::Local => "Fully offline",
            PrivacyTier::CloudRedacted => "Minimized exposure",
            PrivacyTier::CloudFull => "Provider sees your data",
        }
    }

    pub fn as_db_str(self) -> &'static str {
        match self {
            PrivacyTier::Local => "local",
            PrivacyTier::CloudRedacted => "cloud_redacted",
            PrivacyTier::CloudFull => "cloud_full",
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ProviderCapabilities {
    pub tools: bool,
    pub json: bool,
    pub vision: bool,
    pub max_context: u32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ModelInfo {
    pub id: String,
    pub label: String,
    pub max_context: u32,
    pub supports_tools: bool,
    pub supports_json: bool,
    pub supports_vision: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ChatMessage {
    pub role: String, // "system" | "user" | "assistant"
    pub content: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CompletionRequest {
    pub model: String,
    pub messages: Vec<ChatMessage>,
    pub max_tokens: Option<u32>,
    pub temperature: Option<f32>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CompletionResponse {
    pub content: String,
    pub tokens_in: u64,
    pub tokens_out: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CostEstimate {
    pub tokens_in: u64,
    pub tokens_out_estimate: u64,
    /// USD in micro-dollars (1 USD = 1_000_000 micros).
    pub cost_usd_micros: i64,
    /// INR in paise (1 INR = 100 paise).
    pub cost_inr_paise: i64,
}

#[derive(Debug, Error)]
pub enum ProviderError {
    #[error("rate limited by provider: {0}")]
    RateLimit(String),
    #[error("authentication failed: {0}")]
    Auth(String),
    #[error("quota exceeded: {0}")]
    Quota(String),
    #[error("blocked by content filter: {0}")]
    ContentFilter(String),
    #[error("request timed out: {0}")]
    Timeout(String),
    #[error("network error: {0}")]
    Network(String),
    #[error("invalid request: {0}")]
    InvalidRequest(String),
}

impl ProviderError {
    /// Retry with backoff only on safe transient errors (§8.4).
    pub fn is_retryable(&self) -> bool {
        matches!(self, ProviderError::RateLimit(_) | ProviderError::Timeout(_))
    }
}

#[async_trait]
pub trait ProviderAdapter: Send + Sync {
    fn id(&self) -> &str;
    fn is_local(&self) -> bool;
    fn capabilities(&self) -> ProviderCapabilities;
    async fn list_models(&self) -> Result<Vec<ModelInfo>, ProviderError>;
    async fn complete(&self, req: &CompletionRequest) -> Result<CompletionResponse, ProviderError>;
    fn estimate_cost(&self, req: &CompletionRequest, usd_to_inr_rate_paise: i64) -> CostEstimate;
    fn classify_key(&self, key: &str) -> KeyTier;
}

/// Rough, deterministic token estimate (~4 chars/token) used when a provider
/// does not report exact counts or before sending a request.
pub fn estimate_tokens_from_messages(messages: &[ChatMessage]) -> u64 {
    let chars: usize = messages.iter().map(|m| m.content.chars().count() + 4).sum();
    ((chars as u64) + 3) / 4
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ModelCatalogFile {
    pub models: Vec<CatalogModelEntry>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CatalogModelEntry {
    pub provider: String,
    pub id: String,
    pub label: String,
    pub max_context: u32,
    pub input_usd_per_1m_tokens: f64,
    pub output_usd_per_1m_tokens: f64,
    pub supports_tools: bool,
    pub supports_json: bool,
    pub supports_vision: bool,
}

/// Loads the embedded model catalog data file (`packages/contract/data/models.json`).
pub fn load_model_catalog() -> Vec<CatalogModelEntry> {
    let raw = include_str!("../../../packages/contract/data/models.json");
    serde_json::from_str::<ModelCatalogFile>(raw)
        .map(|f| f.models)
        .unwrap_or_default()
}

/// Computes integer minor-unit cost estimates from token counts and catalog pricing.
pub fn compute_cost_estimate(
    tokens_in: u64,
    tokens_out: u64,
    input_usd_per_1m: f64,
    output_usd_per_1m: f64,
    usd_to_inr_rate_paise: i64,
) -> CostEstimate {
    // Convert USD/1M tokens directly into integer micro-dollars (1 USD = 1_000_000 micros).
    // Numerically, cost_usd_micros = tokens * usd_per_1m_tokens.
    let in_micros = (tokens_in as f64 * input_usd_per_1m).round() as i64;
    let out_micros = (tokens_out as f64 * output_usd_per_1m).round() as i64;
    let cost_usd_micros = in_micros.saturating_add(out_micros);

    // INR paise = (usd_micros * usd_to_inr_rate_paise) / 1_000_000 (rounded up if non-zero).
    let numerator = (cost_usd_micros as i128) * (usd_to_inr_rate_paise as i128);
    let cost_inr_paise = if numerator == 0 {
        0
    } else {
        ((numerator + 999_999) / 1_000_000) as i64
    };

    CostEstimate {
        tokens_in,
        tokens_out_estimate: tokens_out,
        cost_usd_micros,
        cost_inr_paise,
    }
}

#[cfg(test)]
mod tests {
    use super::{compute_cost_estimate, PrivacyTier};

    #[test]
    fn privacy_tier_labels_match_spec() {
        assert_eq!(PrivacyTier::Local.ui_label(), "Fully offline");
        assert_eq!(PrivacyTier::CloudRedacted.ui_label(), "Minimized exposure");
        assert_eq!(
            PrivacyTier::CloudFull.ui_label(),
            "Provider sees your data"
        );
    }

    #[test]
    fn cost_estimate_uses_integer_minor_units() {
        // 1000 in @ $2.50/1M = 2500 micros, 1000 out @ $10/1M = 10000 micros -> 12500 micros ($0.0125)
        // @ Rs 85.00 (8500 paise) -> 106.25 paise -> ceil 107 paise
        let est = compute_cost_estimate(1000, 1000, 2.5, 10.0, 8500);
        assert_eq!(est.cost_usd_micros, 12_500);
        assert_eq!(est.cost_inr_paise, 107);
    }
}
