//! Local provider adapter: Ollama and the user's custom `freellmapi`
//! service, both OpenAI-compatible endpoints on localhost (Technical Spec
//! §4 "Local models: Ollama and LM Studio endpoints on localhost").
//!
//! This is the cheapest possible way to validate the ProviderAdapter
//! interface and the eventual gateway pipeline end-to-end, since it costs
//! nothing and needs no provider account — see the build plan's sprint 1/2
//! guidance to build and test this adapter before a real cloud adapter.
//!
//! Hard constraint: this adapter must ONLY ever contact loopback addresses.
//! It is not a general HTTP client — do not widen its scope to arbitrary
//! hosts without moving that capability behind the privacy gateway first.

pub mod commands;

use super::adapter::{
    estimate_tokens_from_messages, CompletionRequest, CompletionResponse, CostEstimate, KeyTier,
    ModelInfo, ProviderAdapter, ProviderCapabilities, ProviderError,
};
use async_trait::async_trait;
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone)]
pub struct LocalProviderConfig {
    /// e.g. "http://127.0.0.1:11434" for Ollama, or the freellmapi port.
    pub base_url: String,
    pub model: String,
    /// Optional API key sent as a Bearer token (e.g. for local `freellmapi`).
    pub api_key: Option<String>,
}

impl Default for LocalProviderConfig {
    fn default() -> Self {
        Self {
            base_url: "http://127.0.0.1:11434".to_string(),
            model: "llama3".to_string(),
            api_key: None,
        }
    }
}

pub struct LocalProviderAdapter {
    config: LocalProviderConfig,
}

impl LocalProviderAdapter {
    pub fn new(config: LocalProviderConfig) -> Self {
        Self { config }
    }
}

#[async_trait]
impl ProviderAdapter for LocalProviderAdapter {
    fn id(&self) -> &str {
        "local"
    }

    fn is_local(&self) -> bool {
        true
    }

    fn capabilities(&self) -> ProviderCapabilities {
        ProviderCapabilities {
            tools: false,
            json: true,
            vision: false,
            max_context: 8_192,
        }
    }

    async fn list_models(&self) -> Result<Vec<ModelInfo>, ProviderError> {
        Ok(vec![ModelInfo {
            id: self.config.model.clone(),
            label: format!("Local ({})", self.config.model),
            max_context: 8_192,
            supports_tools: false,
            supports_json: true,
            supports_vision: false,
        }])
    }

    async fn complete(&self, req: &CompletionRequest) -> Result<CompletionResponse, ProviderError> {
        let base = validate_loopback_url(&self.config.base_url)
            .map_err(|e| ProviderError::InvalidRequest(e.to_string()))?;
        let url = format!("{}/v1/chat/completions", base.as_str().trim_end_matches('/'));

        let body = ChatRequest {
            model: if req.model.is_empty() {
                self.config.model.clone()
            } else {
                req.model.clone()
            },
            messages: req
                .messages
                .iter()
                .map(|m| ChatMessage {
                    role: m.role.clone(),
                    content: m.content.clone(),
                })
                .collect(),
            stream: false,
        };

        let client = reqwest::Client::new();
        let mut builder = client.post(&url).json(&body);
        if let Some(key) = self.config.api_key.as_deref().filter(|k| !k.is_empty()) {
            builder = builder.bearer_auth(key);
        }

        let http_resp = builder
            .send()
            .await
            .map_err(|e| {
                if e.is_timeout() {
                    ProviderError::Timeout(e.to_string())
                } else {
                    ProviderError::Network(e.to_string())
                }
            })?;

        let status = http_resp.status();
        if !status.is_success() {
            let msg = format!("HTTP {status} from {url}");
            return Err(match status.as_u16() {
                401 | 403 => ProviderError::Auth(msg),
                429 => ProviderError::RateLimit(msg),
                402 => ProviderError::Quota(msg),
                _ => ProviderError::Network(msg),
            });
        }

        let parsed = http_resp
            .json::<ChatResponse>()
            .await
            .map_err(|e| ProviderError::Network(e.to_string()))?;

        let content = parsed
            .choices
            .into_iter()
            .next()
            .map(|c| c.message.content)
            .unwrap_or_default();

        let (tokens_in, tokens_out) = match parsed.usage {
            Some(u) => (u.prompt_tokens, u.completion_tokens),
            None => (
                estimate_tokens_from_messages(&req.messages),
                ((content.chars().count() as u64) + 3) / 4,
            ),
        };

        Ok(CompletionResponse {
            content,
            tokens_in,
            tokens_out,
        })
    }

    fn estimate_cost(&self, req: &CompletionRequest, _usd_to_inr_rate_paise: i64) -> CostEstimate {
        // Local loopback calls have zero API cost, but we still track token counts.
        CostEstimate {
            tokens_in: estimate_tokens_from_messages(&req.messages),
            tokens_out_estimate: u64::from(req.max_tokens.unwrap_or(256)),
            cost_usd_micros: 0,
            cost_inr_paise: 0,
        }
    }

    fn classify_key(&self, _key: &str) -> KeyTier {
        KeyTier::Free
    }
}

/// Validates that `base_url` uses http/https and points strictly to a loopback
/// host (`127.0.0.1`, `localhost`, or `::1`).
pub fn validate_loopback_url(base_url: &str) -> anyhow::Result<reqwest::Url> {
    let url = reqwest::Url::parse(base_url)
        .map_err(|e| anyhow::anyhow!("invalid local provider base_url '{base_url}': {e}"))?;

    match url.scheme() {
        "http" | "https" => {}
        other => {
            anyhow::bail!("local provider adapter refuses unsupported scheme '{other}' in {base_url}");
        }
    }

    let is_loopback = matches!(
        url.host_str(),
        Some("127.0.0.1") | Some("localhost") | Some("::1") | Some("[::1]")
    );
    if !is_loopback {
        anyhow::bail!("local provider adapter refuses non-loopback base_url: {base_url}");
    }

    Ok(url)
}

#[derive(Debug, Serialize, Deserialize)]
struct ChatMessage {
    role: String,
    content: String,
}

#[derive(Debug, Serialize)]
struct ChatRequest {
    model: String,
    messages: Vec<ChatMessage>,
    stream: bool,
}

#[derive(Debug, Deserialize)]
struct ChatResponseChoice {
    message: ChatMessage,
}

#[derive(Debug, Deserialize)]
struct ChatUsage {
    #[serde(default)]
    prompt_tokens: u64,
    #[serde(default)]
    completion_tokens: u64,
}

#[derive(Debug, Deserialize)]
struct ChatResponse {
    choices: Vec<ChatResponseChoice>,
    #[serde(default)]
    usage: Option<ChatUsage>,
}

/// Performs one non-streaming completion call against a local
/// OpenAI-compatible endpoint. Used only for the "test key"/"test
/// connection" flow — real agent traffic goes through the privacy gateway.
pub async fn test_completion(cfg: &LocalProviderConfig, prompt: &str) -> anyhow::Result<String> {
    let adapter = LocalProviderAdapter::new(cfg.clone());
    let req = CompletionRequest {
        model: cfg.model.clone(),
        messages: vec![super::adapter::ChatMessage {
            role: "user".to_string(),
            content: prompt.to_string(),
        }],
        max_tokens: Some(64),
        temperature: Some(0.0),
    };
    let resp = adapter.complete(&req).await?;
    Ok(resp.content)
}

#[cfg(test)]
mod tests {
    use super::validate_loopback_url;

    #[test]
    fn allows_loopback_urls() {
        assert!(validate_loopback_url("http://127.0.0.1:11434").is_ok());
        assert!(validate_loopback_url("http://localhost:8000").is_ok());
        assert!(validate_loopback_url("http://[::1]:11434").is_ok());
    }

    #[test]
    fn rejects_non_loopback_and_spoofed_urls() {
        assert!(validate_loopback_url("https://evil.com/?localhost").is_err());
        assert!(validate_loopback_url("https://127.0.0.1.evil.com").is_err());
        assert!(validate_loopback_url("https://api.openai.com").is_err());
        assert!(validate_loopback_url("file:///etc/passwd").is_err());
    }
}
