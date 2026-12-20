//! Module loader (Technical Spec §6).
//!
//! Discovers modules under `modules/`, validates each `module.json` against
//! the JSON Schema contract, and exposes the validated manifests to the UI.
//! This is the ONLY component allowed to decide what a module may do —
//! the UI re-validates defensively (see ui/module-host/loader.ts) but the
//! Rust side is authoritative.

use crate::storage::ModuleDb;
use crate::vault::Vault;
use jsonschema::JSONSchema;
use serde::Serialize;
use serde_json::Value;
use std::fs;
use std::path::{Component, Path, PathBuf};
use std::sync::Mutex;
use uuid::Uuid;

pub struct ModuleLoader {
    app_data_dir: PathBuf,
    modules_root: PathBuf,
    schema: JSONSchema,
    cache: Mutex<Option<Vec<Value>>>,
}

impl ModuleLoader {
    pub fn new(app_data_dir: PathBuf, resource_dir: Option<&Path>) -> Self {
        let schema_str = include_str!("../../../packages/contract/src/manifest.schema.json");
        let schema_json: Value =
            serde_json::from_str(schema_str).expect("manifest.schema.json must be valid JSON");
        let schema = JSONSchema::compile(&schema_json).expect("manifest schema must compile");

        Self {
            app_data_dir,
            modules_root: resolve_modules_root(resource_dir),
            schema,
            cache: Mutex::new(None),
        }
    }

    /// Scans `modules/*/module.json`, validates each one, and returns the
    /// manifests that pass. A module that fails validation is skipped and
    /// logged — it must never be allowed to mount silently in a broken state.
    pub fn discover(&self) -> Vec<Value> {
        let mut found = Vec::new();
        let entries = match fs::read_dir(&self.modules_root) {
            Ok(e) => e,
            Err(_) => return found,
        };

        for entry in entries.flatten() {
            let path = entry.path();
            if !path.is_dir() {
                continue;
            }
            let manifest_path = path.join("module.json");
            if !manifest_path.exists() {
                continue;
            }
            match self.load_and_validate(&manifest_path) {
                Ok(manifest) => found.push(manifest),
                Err(e) => {
                    eprintln!(
                        "Skipping module at {:?}: manifest invalid: {}",
                        manifest_path, e
                    );
                }
            }
        }
        found
    }

    fn load_and_validate(&self, manifest_path: &Path) -> anyhow::Result<Value> {
        let raw = fs::read_to_string(manifest_path)?;
        let manifest: Value = serde_json::from_str(&raw)?;

        let validation = self.schema.validate(&manifest);
        if let Err(errors) = validation {
            let msgs: Vec<String> = errors.map(|e| e.to_string()).collect();
            anyhow::bail!("schema validation failed: {}", msgs.join("; "));
        }

        // Hard rule, beyond the schema's maxItems:0 on `network` — belt and
        // suspenders. A first-party module must never declare any network
        // permission at all.
        if let Some(network) = manifest["permissions"]["network"].as_array() {
            if !network.is_empty() {
                anyhow::bail!("module declares non-empty network permission, which is forbidden");
            }
        }

        Ok(manifest)
    }

    fn cached_or_discover(&self) -> Vec<Value> {
        let mut cache = self.cache.lock().unwrap();
        if let Some(cached) = cache.as_ref() {
            return cached.clone();
        }
        let discovered = self.discover();
        *cache = Some(discovered.clone());
        discovered
    }
}

fn resolve_modules_root(resource_dir: Option<&Path>) -> PathBuf {
    let mut candidates = vec![PathBuf::from("modules"), PathBuf::from("../modules")];
    if let Some(res) = resource_dir {
        candidates.push(res.join("modules"));
    }
    candidates
        .into_iter()
        .find(|p| p.is_dir())
        .unwrap_or_else(|| PathBuf::from("modules"))
}

fn safe_single_segment(name: &str) -> bool {
    let mut components = Path::new(name).components();
    matches!(components.next(), Some(Component::Normal(_))) && components.next().is_none()
}

fn get_or_create_module_db_key(module_id: &str) -> anyhow::Result<String> {
    let key_id = format!("module-db-key:{module_id}");
    if let Ok(existing) = Vault::retrieve(&key_id) {
        return Ok(existing);
    }
    let generated = format!("{}{}", Uuid::new_v4().simple(), Uuid::new_v4().simple());
    Vault::store(&key_id, &generated)?;
    Ok(generated)
}

#[derive(Serialize)]
pub struct MountModuleResult {
    pub module_id: String,
    pub db_path: String,
    pub encrypted: bool,
}

#[tauri::command]
pub fn list_modules(loader: tauri::State<ModuleLoader>) -> Vec<Value> {
    loader.cached_or_discover()
}

/// Ensures the module's manifest is valid and its per-module SQLCipher database
/// exists and can be opened with its keychain-stored key.
#[tauri::command]
pub fn mount_module(
    loader: tauri::State<ModuleLoader>,
    module_id: String,
) -> Result<MountModuleResult, String> {
    if !safe_single_segment(&module_id) {
        return Err(format!("Invalid module id: {module_id}"));
    }

    let manifest = loader
        .cached_or_discover()
        .into_iter()
        .find(|m| m["id"].as_str() == Some(module_id.as_str()))
        .ok_or_else(|| format!("Module '{module_id}' not found or failed validation"))?;

    let db_filename = manifest["data"]["db"]
        .as_str()
        .ok_or_else(|| format!("Module '{module_id}' missing data.db"))?;
    if !safe_single_segment(db_filename) {
        return Err(format!("Invalid db filename in manifest: {db_filename}"));
    }

    let key = get_or_create_module_db_key(&module_id).map_err(|e| e.to_string())?;
    let _db = ModuleDb::open(&loader.app_data_dir, &module_id, db_filename, &key)
        .map_err(|e| e.to_string())?;

    let db_path = loader
        .app_data_dir
        .join("modules")
        .join(&module_id)
        .join(db_filename);

    Ok(MountModuleResult {
        module_id,
        db_path: db_path.to_string_lossy().to_string(),
        encrypted: true,
    })
}

#[cfg(test)]
mod tests {
    use super::safe_single_segment;

    #[test]
    fn rejects_path_traversal_segments() {
        assert!(safe_single_segment("finance.db"));
        assert!(!safe_single_segment("../finance.db"));
        assert!(!safe_single_segment("a/b.db"));
        assert!(!safe_single_segment(""));
    }
}
