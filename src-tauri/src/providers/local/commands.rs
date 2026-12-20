//! Tauri command exposing the local provider test-completion flow to the
//! UI, so the Finance placeholder (or a future "test connection" button
//! in Settings) can prove Ollama/freellmapi actually responds.

use super::{test_completion, LocalProviderConfig};
use serde::Serialize;

#[derive(Serialize)]
pub struct LocalProviderTestResult {
    pub ok: bool,
    pub response: String,
}

#[tauri::command]
pub async fn local_provider_test(
    base_url: Option<String>,
    model: Option<String>,
    prompt: Option<String>,
) -> Result<LocalProviderTestResult, String> {
    let cfg = LocalProviderConfig {
        base_url: base_url.unwrap_or_else(|| "http://127.0.0.1:11434".to_string()),
        model: model.unwrap_or_else(|| "llama3".to_string()),
        api_key: None,
    };
    let prompt = prompt.unwrap_or_else(|| "Reply with the single word: pong".to_string());

    match test_completion(&cfg, &prompt).await {
        Ok(response) => Ok(LocalProviderTestResult { ok: true, response }),
        Err(e) => Err(format!(
            "Local provider test failed (is Ollama/freellmapi running on {}?): {e}",
            cfg.base_url
        )),
    }
}
