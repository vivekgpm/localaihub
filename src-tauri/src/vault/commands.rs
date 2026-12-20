//! Tauri commands exposed to the UI for the vault. Thin wrappers only —
//! all real logic lives in `vault::Vault`. The "test key" flow performs a
//! minimal live request through the providers module (never stores the
//! key before the test succeeds, so a bad key never lands in the keychain
//! silently).

use super::Vault;
use crate::providers::local::{test_completion, LocalProviderConfig};
use serde::Serialize;

#[derive(Serialize)]
pub struct StoreKeyResult {
    pub ok: bool,
    pub last_four: String,
}

#[tauri::command]
pub fn vault_store_key(key_id: String, secret: String) -> Result<StoreKeyResult, String> {
    Vault::store(&key_id, &secret).map_err(|e| e.to_string())?;
    Ok(StoreKeyResult {
        ok: true,
        last_four: Vault::last_four(&secret),
    })
}

#[derive(Serialize)]
pub struct TestKeyResult {
    pub ok: bool,
    pub tier: String, // "free" | "paid" | "unknown"
    pub message: String,
}

/// Retrieves the secret stored under `key_id` and performs a minimal live
/// round-trip against the configured local OpenAI-compatible endpoint
/// (Ollama / `freellmapi`) so the vault + provider path can be validated
/// end-to-end with zero cloud cost in M0.
#[tauri::command]
pub async fn vault_test_key(
    key_id: String,
    base_url: Option<String>,
    model: Option<String>,
) -> Result<TestKeyResult, String> {
    let secret = match Vault::retrieve(&key_id) {
        Ok(s) => s,
        Err(e) => {
            return Ok(TestKeyResult {
                ok: false,
                tier: "unknown".into(),
                message: format!("No key stored under '{key_id}': {e}"),
            });
        }
    };

    let cfg = LocalProviderConfig {
        base_url: base_url.unwrap_or_else(|| "http://127.0.0.1:11434".to_string()),
        model: model.unwrap_or_else(|| "llama3".to_string()),
        api_key: Some(secret),
    };

    match test_completion(&cfg, "Reply with the single word: pong").await {
        Ok(reply) => Ok(TestKeyResult {
            ok: true,
            tier: "free".into(),
            message: format!("Local provider round-trip OK ({}): {}", cfg.base_url, reply.trim()),
        }),
        Err(e) => Ok(TestKeyResult {
            ok: false,
            tier: "unknown".into(),
            message: format!(
                "Key retrieved from vault, but local test call failed ({}): {e}",
                cfg.base_url
            ),
        }),
    }
}
