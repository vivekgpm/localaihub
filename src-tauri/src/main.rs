// Local-First AI Hub — core entry point (M0 walking skeleton).
//
// Wires: module loader, vault (OS keychain), storage (SQLCipher), and the
// providers stub (Ollama / freellmapi local adapter). The privacy gateway,
// full ingest pipeline, agent runtime and scheduler are NOT part of M0 —
// they land in M1+ per the milestone plan. See AGENTS.md before adding
// anything here that opens a network socket outside providers/.

mod audit;
mod cost;
mod modules;
mod privacy;
mod providers;
mod storage;
mod time_util;
mod vault;

use modules::loader::ModuleLoader;
use privacy::GatewayState;
use std::sync::Arc;
use storage::hub_db::HubDb;
use tauri::Manager;

fn main() {
    tauri::Builder::default()
        .setup(|app| {
            let app_data_dir = app
                .path()
                .app_data_dir()
                .map_err(|e| std::io::Error::new(std::io::ErrorKind::NotFound, e.to_string()))?;
            let resource_dir = app.path().resource_dir().ok();
            let hub_db = Arc::new(
                HubDb::open_encrypted(&app_data_dir)
                    .map_err(|e| std::io::Error::other(e.to_string()))?,
            );
            let gateway_state = Arc::new(GatewayState::default());
            let loader = ModuleLoader::new(app_data_dir, resource_dir.as_deref());
            app.manage(hub_db);
            app.manage(gateway_state);
            app.manage(loader);
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            modules::loader::list_modules,
            modules::loader::mount_module,
            vault::commands::vault_test_key,
            vault::commands::vault_store_key,
            providers::local::commands::local_provider_test,
            privacy::gateway_prepare,
            privacy::gateway_send_approved,
            privacy::gateway_cancel,
            cost::cost_summary,
            cost::cost_set_caps,
            audit::audit_list,
            audit::audit_delete_all,
            audit::audit_set_retention,
        ])
        .run(tauri::generate_context!())
        .expect("error while running Local-First AI Hub");
}
