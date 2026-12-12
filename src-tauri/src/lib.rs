pub mod commands;
pub mod enterprise_commands;
pub mod guards;
pub mod state;
pub mod sync_worker;

use guards::EnterpriseState;
use infra_sqlite::EnterpriseSqliteAdapter;
use pos_db::Database;
use state::AppState;
use tauri::{Emitter, Manager};

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_os::init())
        .plugin(tauri_plugin_fs::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_thermal_printer::init())
        .setup(|app| {
            #[cfg(mobile)]
            app.handle().plugin(tauri_plugin_barcode_scanner::init())?;

            let data_dir = app
                .path()
                .app_data_dir()
                .expect("Gagal menemukan direktori data aplikasi");
            let db_path = data_dir.join("kasmini_pos.db");

            let db = Database::open_file(&db_path).expect("Gagal membuka SQLite WAL database");
            // Keep EnterpriseSqliteAdapter aligned with pos-db's plain SQLite WAL file
            // so setting KASMINI_DB_KEY never mismatches PRAGMA key on the same DB file.
            let ent_adapter = EnterpriseSqliteAdapter::open_file(&db_path, None)
                .expect("Gagal membuka Enterprise SQLite adapter");

            let jwt_secret = match std::env::var("KASMINI_JWT_SECRET") {
                Ok(s) if !s.trim().is_empty() => s.into_bytes(),
                _ => {
                    let secret_path = data_dir.join("jwt.secret");
                    if let Ok(existing) = std::fs::read(&secret_path) {
                        if existing.len() >= 32 {
                            existing
                        } else {
                            let generated = format!("{}{}", pos_core::hlc::new_ulid(), pos_core::hlc::new_ulid()).into_bytes();
                            let _ = std::fs::write(&secret_path, &generated);
                            generated
                        }
                    } else {
                        let generated = format!("{}{}", pos_core::hlc::new_ulid(), pos_core::hlc::new_ulid()).into_bytes();
                        let _ = std::fs::write(&secret_path, &generated);
                        generated
                    }
                }
            };

            let ent_state = EnterpriseState::new(ent_adapter, jwt_secret);
            let sync_url = db
                .get_sync_state("sync_url")
                .filter(|s| !s.trim().is_empty())
                .or_else(|| std::env::var("KASMINI_SYNC_URL").ok())
                .unwrap_or_else(|| "http://127.0.0.1:8787".to_string());

            let app_state = AppState::new(db, sync_url);
            app.manage(app_state.clone());
            app.manage(ent_state.clone());

            // Background Worker 1: Offline-to-Online Sync Worker (every 30s)
            let app_handle = app.handle().clone();
            tauri::async_runtime::spawn(async move {
                let mut interval = tokio::time::interval(std::time::Duration::from_secs(30));
                loop {
                    interval.tick().await;
                    if let Ok(ctx) = app_state.current_ctx() {
                        let report = sync_worker::run_sync_cycle(&app_state, &ctx.store_id).await;
                        let _ = app_handle.emit("sync:status", &report);
                    }
                }
            });

            // Background Worker 2: Enterprise Fraud Anomaly Detector (every 5 minutes)
            let app_handle_fraud = app.handle().clone();
            tauri::async_runtime::spawn(async move {
                let mut interval = tokio::time::interval(std::time::Duration::from_secs(300));
                loop {
                    interval.tick().await;
                    let adapter = ent_state.adapter.clone();
                    let policy = ent_state.policy();
                    let store_id = "01JPOSSTOREARISCAPLASTIK01".to_string();
                    if let Ok(Ok(flags)) = tokio::task::spawn_blocking(move || {
                        use core_domain::models::{AuditPort, SalesPort};
                        let shifts = adapter.list_recent_shifts(&store_id, 50)?;
                        let logs = adapter.list_audit_logs(&store_id, None, 200)?;
                        let detected =
                            shared_audit::anomaly::scan_for_anomalies(&store_id, &policy, &shifts, &logs);
                        for f in &detected {
                            let _ = adapter.insert_anomaly(f);
                        }
                        Ok::<_, core_domain::DomainError>(detected)
                    })
                    .await
                    {
                        if !flags.is_empty() {
                            let _ = app_handle_fraud.emit("fraud:anomalies_detected", &flags);
                        }
                    }
                }
            });

            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            // Legacy/Operational POS Commands
            commands::login_password,
            commands::login_pin,
            commands::logout,
            commands::verify_owner_pin,
            commands::is_default_owner_credentials,
            commands::change_password,
            commands::list_users,
            commands::create_user,
            commands::update_user,
            commands::open_shift,
            commands::close_shift,
            commands::get_dashboard_summary,
            commands::update_store,
            commands::list_categories,
            commands::create_category,
            commands::rename_category,
            commands::delete_category,
            commands::list_products,
            commands::find_product_by_barcode,
            commands::upsert_product,
            commands::duplicate_product,
            commands::toggle_favorite,
            commands::delete_product,
            commands::set_wholesale_tiers,
            commands::adjust_stock,
            commands::list_stock_movements,
            commands::generate_barcode,
            commands::generate_awb,
            commands::create_transaction,
            commands::add_partial_payment,
            commands::get_transaction_counts,
            commands::list_transactions,
            commands::get_transaction,
            commands::cancel_transaction,
            commands::delete_transaction,
            commands::get_receipt_payload,
            commands::list_customers,
            commands::upsert_customer,
            commands::delete_customer,
            commands::list_expenses,
            commands::upsert_expense,
            commands::delete_expense,
            commands::list_payment_methods,
            commands::upsert_payment_method,
            commands::create_shipping_label,
            commands::list_shipping_labels,
            commands::get_reports_bundle,
            commands::export_transactions_xlsx,
            commands::export_stock_movements_xlsx,
            commands::backup_database,
            commands::backup_database_base64,
            commands::restore_database,
            commands::restore_database_base64,
            commands::reset_demo_data,
            commands::trigger_sync,
            commands::get_sync_url,
            commands::configure_sync_url,
            commands::list_dead_letters,
            commands::get_tax_snapshot,
            commands::upsert_tax_profile,
            commands::upsert_tax_payment,
            commands::add_tax_input_vat,
            commands::delete_tax_input_vat,
            commands::get_app_kv,
            commands::set_app_kv,
            commands::append_diagnostic_logs,
            commands::list_diagnostic_logs,
            commands::get_diagnostic_summary,
            commands::clear_diagnostic_logs,
            commands::run_backend_health_check,
            // Enterprise 4-Module Zero-Trust JWT & Anti-Fraud Commands
            enterprise_commands::enterprise_login_password,
            enterprise_commands::enterprise_login_pin,
            enterprise_commands::enterprise_logout,
            enterprise_commands::sales_open_shift,
            enterprise_commands::sales_get_open_shift,
            enterprise_commands::sales_blind_close_shift,
            enterprise_commands::sales_check_interception,
            enterprise_commands::sales_request_void,
            enterprise_commands::sales_log_no_sale,
            enterprise_commands::stock_adjust_reasoned,
            enterprise_commands::stock_apply_costing,
            enterprise_commands::finance_readonly_snapshot,
            enterprise_commands::finance_list_reconciliations,
            enterprise_commands::owner_list_costing_rules,
            enterprise_commands::owner_upsert_costing_rule,
            enterprise_commands::owner_delete_costing_rule,
            enterprise_commands::owner_simulate_costing,
            enterprise_commands::owner_bulk_reprice,
            enterprise_commands::owner_list_approvals,
            enterprise_commands::owner_resolve_approval_remote,
            enterprise_commands::approve_with_owner_pin,
            enterprise_commands::owner_list_audit_logs,
            enterprise_commands::owner_verify_audit_chain,
            enterprise_commands::owner_list_anomalies,
            enterprise_commands::owner_run_anomaly_scan,
            enterprise_commands::owner_resolve_anomaly,
            enterprise_commands::owner_list_enterprise_users,
            enterprise_commands::owner_create_enterprise_user,
        ])
        .run(tauri::generate_context!())
        .expect("Gagal menjalankan KASMINI STOK POS");
}
