use crate::guards::EnterpriseState;
use crate::state::AppState;
use crate::sync_worker::{SyncCycleReport, run_sync_cycle};
use base64::Engine as _;
use core_domain::auth::EnterpriseRole;
use pos_core::escpos::{build_queue_ticket_escpos, build_receipt_escpos, build_shipping_label_escpos, format_receipt_text};
use pos_core::hlc::{generate_awb_code, generate_ean13_from_seed, now_iso};
use pos_core::models::{
    BackendHealthReport, Category, Customer, DashboardSummary, DiagnosticLogInput,
    DiagnosticLogQuery, DiagnosticLogRecord, DiagnosticSummary, Expense, FullReportsBundle,
    PaymentMethod, Product, PublicUser, Shift, ShippingLabel, StockMovement, Store, Transaction,
    TransactionStatusCounts, WholesaleTier,
};
use pos_core::rbac::{Permission, Role, require_permission};
use pos_core::DomainError;
use pos_db::auth::{CreateUserInput, UpdateUserInput};
use pos_db::catalog::{ProductQuery, StockAdjustInput, UpsertProductInput, WholesaleTierInput};
use pos_db::operations::{
    CreateShippingLabelInput, UpdateStoreInput, UpsertCustomerInput, UpsertExpenseInput,
};
use pos_db::tax::{TaxInputVatRecord, TaxMonthlyPaymentRecord, TaxProfileRecord, TaxStoreSnapshot};
use pos_db::transactions::{CheckoutRequest, TransactionListQuery};
use std::time::{SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Manager, State};

fn map_to_enterprise_role(role: Role) -> EnterpriseRole {
    match role {
        Role::Owner => EnterpriseRole::Owner,
        Role::AdminStok => EnterpriseRole::AdminStok,
        Role::AdminKeuangan => EnterpriseRole::AdminKeuangan,
        Role::Kasir | Role::Manager => EnterpriseRole::Kasir,
        Role::Dev => EnterpriseRole::Dev,
    }
}

fn sync_enterprise_token(ent: &EnterpriseState, ctx: &pos_db::AuthContext, username: &str) {
    if let Ok((token, _)) = ent.jwt.issue_token(
        ctx.user_id.clone(),
        username.to_string(),
        ctx.full_name.clone(),
        ctx.store_id.clone(),
        map_to_enterprise_role(ctx.role),
        ctx.device_id.clone(),
        "127.0.0.1".into(),
    ) {
        let _ = ent.set_token(Some(token));
    }
}

type CmdResult<T> = Result<T, DomainError>;

async fn run_blocking<T, F>(f: F) -> CmdResult<T>
where
    T: Send + 'static,
    F: FnOnce() -> CmdResult<T> + Send + 'static,
{
    tokio::task::spawn_blocking(f)
        .await
        .map_err(|e| DomainError::Internal(format!("Task join error: {e}")))?
}

// ── AUTH & SHIFT COMMANDS ───────────────────────────────────────────────────
#[tauri::command]
pub async fn login_password(
    state: State<'_, AppState>,
    ent: State<'_, EnterpriseState>,
    username: String,
    password: String,
) -> CmdResult<PublicUser> {
    let db = state.db.clone();
    let (user, ctx) = run_blocking(move || db.login_with_password(&username, &password)).await?;
    sync_enterprise_token(&ent, &ctx, &user.username);
    state.set_session(Some(ctx))?;
    Ok(user)
}

#[tauri::command]
pub async fn login_pin(
    state: State<'_, AppState>,
    ent: State<'_, EnterpriseState>,
    pin: String,
) -> CmdResult<PublicUser> {
    let db = state.db.clone();
    let (user, ctx) = run_blocking(move || db.login_with_pin(&pin)).await?;
    sync_enterprise_token(&ent, &ctx, &user.username);
    state.set_session(Some(ctx))?;
    Ok(user)
}

#[tauri::command]
pub async fn logout(
    state: State<'_, AppState>,
    ent: State<'_, EnterpriseState>,
) -> CmdResult<()> {
    let _ = ent.set_token(None);
    state.set_session(None)
}

#[tauri::command]
pub async fn verify_owner_pin(state: State<'_, AppState>, pin: String) -> CmdResult<bool> {
    let ctx = state.current_ctx()?;
    let db = state.db.clone();
    run_blocking(move || db.verify_owner_pin_for_store(Some(&ctx.store_id), &pin)).await
}

#[tauri::command]
pub async fn is_default_owner_credentials(state: State<'_, AppState>) -> CmdResult<bool> {
    let ctx = state.current_ctx()?;
    let db = state.db.clone();
    run_blocking(move || db.is_using_default_owner_credentials(&ctx)).await
}

#[tauri::command]
pub async fn change_password(
    state: State<'_, AppState>,
    old_password: String,
    new_password: String,
) -> CmdResult<()> {
    let ctx = state.current_ctx()?;
    let db = state.db.clone();
    run_blocking(move || db.change_password(&ctx, &old_password, &new_password)).await
}

#[tauri::command]
pub async fn list_users(state: State<'_, AppState>) -> CmdResult<Vec<PublicUser>> {
    let ctx = state.current_ctx()?;
    let db = state.db.clone();
    run_blocking(move || db.list_users(&ctx)).await
}

#[tauri::command]
pub async fn create_user(state: State<'_, AppState>, input: CreateUserInput) -> CmdResult<PublicUser> {
    let ctx = state.current_ctx()?;
    let db = state.db.clone();
    run_blocking(move || db.create_user(&ctx, input)).await
}

#[tauri::command]
pub async fn update_user(
    state: State<'_, AppState>,
    user_id: String,
    patch: UpdateUserInput,
) -> CmdResult<PublicUser> {
    let ctx = state.current_ctx()?;
    let db = state.db.clone();
    run_blocking(move || db.update_user(&ctx, &user_id, patch)).await
}

#[tauri::command]
pub async fn open_shift(
    state: State<'_, AppState>,
    opening_cash: i64,
    notes: String,
) -> CmdResult<Shift> {
    let ctx = state.current_ctx()?;
    let db = state.db.clone();
    run_blocking(move || db.open_shift(&ctx, opening_cash, &notes)).await
}

#[tauri::command]
pub async fn close_shift(
    state: State<'_, AppState>,
    shift_id: String,
    closing_cash: i64,
    notes: String,
) -> CmdResult<Shift> {
    let ctx = state.current_ctx()?;
    let db = state.db.clone();
    run_blocking(move || db.close_shift(&ctx, &shift_id, closing_cash, &notes)).await
}

// ── DASHBOARD & STORE ───────────────────────────────────────────────────────
#[tauri::command]
pub async fn get_dashboard_summary(state: State<'_, AppState>) -> CmdResult<DashboardSummary> {
    let ctx = state.current_ctx()?;
    let db = state.db.clone();
    run_blocking(move || db.get_dashboard_summary(&ctx)).await
}

#[tauri::command]
pub async fn update_store(state: State<'_, AppState>, input: UpdateStoreInput) -> CmdResult<Store> {
    let ctx = state.current_ctx()?;
    let db = state.db.clone();
    run_blocking(move || db.update_store(&ctx, input)).await
}

// ── CATALOG, VARIANTS, WHOLESALE & STOCK ────────────────────────────────────
#[tauri::command]
pub async fn list_categories(
    state: State<'_, AppState>,
    search: Option<String>,
) -> CmdResult<Vec<Category>> {
    let ctx = state.current_ctx()?;
    let db = state.db.clone();
    run_blocking(move || db.list_categories(&ctx, search.as_deref())).await
}

#[tauri::command]
pub async fn create_category(state: State<'_, AppState>, name: String) -> CmdResult<Category> {
    let ctx = state.current_ctx()?;
    let db = state.db.clone();
    run_blocking(move || db.create_category(&ctx, &name)).await
}

#[tauri::command]
pub async fn rename_category(
    state: State<'_, AppState>,
    category_id: String,
    name: String,
) -> CmdResult<Category> {
    let ctx = state.current_ctx()?;
    let db = state.db.clone();
    run_blocking(move || db.rename_category(&ctx, &category_id, &name)).await
}

#[tauri::command]
pub async fn delete_category(state: State<'_, AppState>, category_id: String) -> CmdResult<()> {
    let ctx = state.current_ctx()?;
    let db = state.db.clone();
    run_blocking(move || db.delete_category(&ctx, &category_id)).await
}

#[tauri::command]
pub async fn list_products(
    state: State<'_, AppState>,
    query: ProductQuery,
) -> CmdResult<Vec<Product>> {
    let ctx = state.current_ctx()?;
    let db = state.db.clone();
    run_blocking(move || db.list_products(&ctx, &query)).await
}

#[tauri::command]
pub async fn find_product_by_barcode(
    state: State<'_, AppState>,
    barcode: String,
) -> CmdResult<Option<Product>> {
    let ctx = state.current_ctx()?;
    let db = state.db.clone();
    run_blocking(move || db.find_product_by_barcode(&ctx, &barcode)).await
}

#[tauri::command]
pub async fn upsert_product(
    state: State<'_, AppState>,
    input: UpsertProductInput,
) -> CmdResult<Product> {
    let ctx = state.current_ctx()?;
    let db = state.db.clone();
    run_blocking(move || db.upsert_product(&ctx, input)).await
}

#[tauri::command]
pub async fn duplicate_product(
    state: State<'_, AppState>,
    product_id: String,
) -> CmdResult<Product> {
    let ctx = state.current_ctx()?;
    let db = state.db.clone();
    run_blocking(move || db.duplicate_product(&ctx, &product_id)).await
}

#[tauri::command]
pub async fn toggle_favorite(
    state: State<'_, AppState>,
    product_id: String,
    is_favorite: bool,
) -> CmdResult<()> {
    let ctx = state.current_ctx()?;
    let db = state.db.clone();
    run_blocking(move || db.toggle_favorite(&ctx, &product_id, is_favorite)).await
}

#[tauri::command]
pub async fn delete_product(state: State<'_, AppState>, product_id: String) -> CmdResult<()> {
    let ctx = state.current_ctx()?;
    let db = state.db.clone();
    run_blocking(move || db.delete_product(&ctx, &product_id)).await
}

#[tauri::command]
pub async fn set_wholesale_tiers(
    state: State<'_, AppState>,
    product_id: String,
    variant_id: Option<String>,
    tiers: Vec<WholesaleTierInput>,
) -> CmdResult<Vec<WholesaleTier>> {
    let ctx = state.current_ctx()?;
    let db = state.db.clone();
    run_blocking(move || db.set_wholesale_tiers(&ctx, &product_id, variant_id.as_deref(), &tiers))
        .await
}

#[tauri::command]
pub async fn adjust_stock(
    state: State<'_, AppState>,
    input: StockAdjustInput,
) -> CmdResult<StockMovement> {
    let ctx = state.current_ctx()?;
    let db = state.db.clone();
    run_blocking(move || db.adjust_stock(&ctx, input)).await
}

#[tauri::command]
pub async fn list_stock_movements(
    state: State<'_, AppState>,
    product_id: Option<String>,
    movement_type: Option<String>,
    date_from: Option<String>,
    date_to: Option<String>,
) -> CmdResult<Vec<StockMovement>> {
    let ctx = state.current_ctx()?;
    let db = state.db.clone();
    run_blocking(move || {
        db.list_stock_movements(
            &ctx,
            product_id.as_deref(),
            movement_type.as_deref(),
            date_from.as_deref(),
            date_to.as_deref(),
        )
    })
    .await
}

#[tauri::command]
pub fn generate_barcode() -> String {
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_nanos() as u64)
        .unwrap_or(123456789);
    generate_ean13_from_seed(nanos)
}

#[tauri::command]
pub fn generate_awb(courier: String) -> String {
    generate_awb_code(&courier)
}

// ── TRANSACTIONS & RECEIPTS ─────────────────────────────────────────────────
#[tauri::command]
pub async fn create_transaction(
    state: State<'_, AppState>,
    request: CheckoutRequest,
) -> CmdResult<Transaction> {
    let ctx = state.current_ctx()?;
    let db = state.db.clone();
    run_blocking(move || db.create_transaction(&ctx, request)).await
}

#[tauri::command]
pub async fn add_partial_payment(
    state: State<'_, AppState>,
    transaction_id: String,
    payment_method_id: String,
    amount: i64,
    reference_no: String,
) -> CmdResult<Transaction> {
    let ctx = state.current_ctx()?;
    let db = state.db.clone();
    run_blocking(move || {
        db.add_partial_payment(&ctx, &transaction_id, &payment_method_id, amount, &reference_no)
    })
    .await
}

#[tauri::command]
pub async fn get_transaction_counts(
    state: State<'_, AppState>,
) -> CmdResult<TransactionStatusCounts> {
    let ctx = state.current_ctx()?;
    let db = state.db.clone();
    run_blocking(move || db.get_transaction_counts(&ctx)).await
}

#[tauri::command]
pub async fn list_transactions(
    state: State<'_, AppState>,
    query: TransactionListQuery,
) -> CmdResult<Vec<Transaction>> {
    let ctx = state.current_ctx()?;
    let db = state.db.clone();
    run_blocking(move || db.list_transactions(&ctx, &query)).await
}

#[tauri::command]
pub async fn get_transaction(
    state: State<'_, AppState>,
    transaction_id: String,
) -> CmdResult<Transaction> {
    let ctx = state.current_ctx()?;
    let db = state.db.clone();
    run_blocking(move || db.get_transaction(&ctx, &transaction_id)).await
}

#[tauri::command]
pub async fn cancel_transaction(
    state: State<'_, AppState>,
    transaction_id: String,
    reason: String,
    owner_pin_override: Option<String>,
) -> CmdResult<Transaction> {
    let ctx = state.current_ctx()?;
    let db = state.db.clone();
    run_blocking(move || {
        db.cancel_transaction(&ctx, &transaction_id, &reason, owner_pin_override.as_deref())
    })
    .await
}

#[tauri::command]
pub async fn delete_transaction(
    state: State<'_, AppState>,
    transaction_id: String,
) -> CmdResult<()> {
    let ctx = state.current_ctx()?;
    let db = state.db.clone();
    run_blocking(move || db.delete_transaction(&ctx, &transaction_id)).await
}

#[tauri::command]
pub async fn get_receipt_payload(
    state: State<'_, AppState>,
    transaction_id: String,
    paper_width: usize,
) -> CmdResult<serde_json::Value> {
    let ctx = state.current_ctx()?;
    let db = state.db.clone();
    run_blocking(move || {
        let store = db.get_store(&ctx.store_id)?;
        let tx = db.get_transaction(&ctx, &transaction_id)?;
        let cols = if paper_width >= 80 { 48 } else { 32 };
        let text = format_receipt_text(&store, &tx, cols);
        let escpos = build_receipt_escpos(&store, &tx, cols);
        let queue_escpos = build_queue_ticket_escpos(&store, &tx);
        Ok(serde_json::json!({
            "text": text,
            "escpos_bytes": escpos,
            "queue_escpos_bytes": queue_escpos,
        }))
    })
    .await
}

// ── CUSTOMERS, EXPENSES, PAYMENT METHODS, SHIPPING ──────────────────────────
#[tauri::command]
pub async fn list_customers(
    state: State<'_, AppState>,
    search: Option<String>,
) -> CmdResult<Vec<Customer>> {
    let ctx = state.current_ctx()?;
    let db = state.db.clone();
    run_blocking(move || db.list_customers(&ctx, search.as_deref())).await
}

#[tauri::command]
pub async fn upsert_customer(
    state: State<'_, AppState>,
    input: UpsertCustomerInput,
) -> CmdResult<Customer> {
    let ctx = state.current_ctx()?;
    let db = state.db.clone();
    run_blocking(move || db.upsert_customer(&ctx, input)).await
}

#[tauri::command]
pub async fn delete_customer(state: State<'_, AppState>, customer_id: String) -> CmdResult<()> {
    let ctx = state.current_ctx()?;
    let db = state.db.clone();
    run_blocking(move || db.delete_customer(&ctx, &customer_id)).await
}

#[tauri::command]
pub async fn list_expenses(
    state: State<'_, AppState>,
    search: Option<String>,
) -> CmdResult<Vec<Expense>> {
    let ctx = state.current_ctx()?;
    let db = state.db.clone();
    run_blocking(move || db.list_expenses(&ctx, search.as_deref())).await
}

#[tauri::command]
pub async fn upsert_expense(
    state: State<'_, AppState>,
    input: UpsertExpenseInput,
) -> CmdResult<Expense> {
    let ctx = state.current_ctx()?;
    let db = state.db.clone();
    run_blocking(move || db.upsert_expense(&ctx, input)).await
}

#[tauri::command]
pub async fn delete_expense(state: State<'_, AppState>, expense_id: String) -> CmdResult<()> {
    let ctx = state.current_ctx()?;
    let db = state.db.clone();
    run_blocking(move || db.delete_expense(&ctx, &expense_id)).await
}

#[tauri::command]
pub async fn list_payment_methods(state: State<'_, AppState>) -> CmdResult<Vec<PaymentMethod>> {
    let ctx = state.current_ctx()?;
    let db = state.db.clone();
    run_blocking(move || db.list_payment_methods(&ctx)).await
}

#[tauri::command]
pub async fn upsert_payment_method(
    state: State<'_, AppState>,
    id: Option<String>,
    name: String,
    kind: String,
    is_active: bool,
) -> CmdResult<PaymentMethod> {
    let ctx = state.current_ctx()?;
    let db = state.db.clone();
    run_blocking(move || db.upsert_payment_method(&ctx, id, &name, &kind, is_active)).await
}

#[tauri::command]
pub async fn create_shipping_label(
    state: State<'_, AppState>,
    input: CreateShippingLabelInput,
) -> CmdResult<serde_json::Value> {
    let ctx = state.current_ctx()?;
    let db = state.db.clone();
    run_blocking(move || {
        let store = db.get_store(&ctx.store_id)?;
        let label = db.create_shipping_label(&ctx, input)?;
        let escpos = build_shipping_label_escpos(&store, &label);
        Ok(serde_json::json!({ "label": label, "escpos_bytes": escpos }))
    })
    .await
}

#[tauri::command]
pub async fn list_shipping_labels(state: State<'_, AppState>) -> CmdResult<Vec<ShippingLabel>> {
    let ctx = state.current_ctx()?;
    let db = state.db.clone();
    run_blocking(move || db.list_shipping_labels(&ctx)).await
}

// ── REPORTS, EXCEL EXPORT, BACKUP & SYNC ────────────────────────────────────
#[tauri::command]
pub async fn get_reports_bundle(
    state: State<'_, AppState>,
    date_from: String,
    date_to: String,
) -> CmdResult<FullReportsBundle> {
    let ctx = state.current_ctx()?;
    let db = state.db.clone();
    run_blocking(move || db.get_reports_bundle(&ctx, &date_from, &date_to)).await
}

#[tauri::command]
pub async fn export_transactions_xlsx(
    state: State<'_, AppState>,
    dest_path: String,
) -> CmdResult<usize> {
    let ctx = state.current_ctx()?;
    let db = state.db.clone();
    run_blocking(move || db.export_transactions_xlsx(&ctx, &dest_path)).await
}

#[tauri::command]
pub async fn export_stock_movements_xlsx(
    state: State<'_, AppState>,
    product_id: Option<String>,
    dest_path: String,
) -> CmdResult<usize> {
    let ctx = state.current_ctx()?;
    let db = state.db.clone();
    run_blocking(move || db.export_stock_movements_xlsx(&ctx, product_id.as_deref(), &dest_path))
        .await
}

#[tauri::command]
pub async fn backup_database(state: State<'_, AppState>, dest_path: String) -> CmdResult<()> {
    let ctx = state.current_ctx()?;
    let db = state.db.clone();
    run_blocking(move || db.backup_to_file(&ctx, &dest_path)).await
}

#[tauri::command]
pub async fn backup_database_base64(app: AppHandle, state: State<'_, AppState>) -> CmdResult<serde_json::Value> {
    let ctx = state.current_ctx()?;
    let db = state.db.clone();
    let backup_dir = app
        .path()
        .app_data_dir()
        .map_err(|e| DomainError::Database(e.to_string()))?
        .join("backups");
    let ts = now_iso().replace([':', '+'], "-");
    let stamp = ts.get(..19).unwrap_or(&ts);
    let filename = format!("Arisca-POS-Backup-{stamp}.db");
    let dest = backup_dir.join(&filename);
    let dest_clone = dest.clone();
    run_blocking(move || db.backup_to_file(&ctx, &dest_clone)).await?;
    let bytes = std::fs::read(&dest)
        .map_err(|e| DomainError::Database(format!("Gagal membaca file backup: {e}")))?;
    let b64 = base64::engine::general_purpose::STANDARD.encode(bytes);
    Ok(serde_json::json!({
        "filename": filename,
        "base64": b64,
        "path": dest.to_string_lossy().to_string()
    }))
}

#[tauri::command]
pub async fn restore_database(
    state: State<'_, AppState>,
    ent: State<'_, crate::guards::EnterpriseState>,
    src_path: String,
) -> CmdResult<()> {
    let ctx = state.current_ctx()?;
    let db = state.db.clone();
    run_blocking(move || db.restore_from_file(&ctx, &src_path)).await?;
    if let Ok(mut guard) = state.session.write() {
        *guard = None;
    }
    let _ = ent.set_token(None);
    Ok(())
}

#[tauri::command]
pub async fn restore_database_base64(
    app: AppHandle,
    state: State<'_, AppState>,
    ent: State<'_, crate::guards::EnterpriseState>,
    base64_db: String,
) -> CmdResult<()> {
    let ctx = state.current_ctx()?;
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(base64_db.trim())
        .map_err(|_| DomainError::Validation("File backup tidak valid (bukan format .db)".into()))?;
    let backup_dir = app
        .path()
        .app_data_dir()
        .map_err(|e| DomainError::Database(e.to_string()))?
        .join("backups");
    std::fs::create_dir_all(&backup_dir)
        .map_err(|e| DomainError::Database(format!("Gagal menyiapkan folder restore: {e}")))?;
    let tmp_path = backup_dir.join(format!("restore_staging_{}.db", pos_core::hlc::new_ulid()));
    std::fs::write(&tmp_path, bytes)
        .map_err(|e| DomainError::Database(format!("Gagal menulis file restore sementara: {e}")))?;
    let db = state.db.clone();
    let tmp_clone = tmp_path.clone();
    let res = run_blocking(move || db.restore_from_file(&ctx, &tmp_clone)).await;
    let _ = std::fs::remove_file(&tmp_path);
    res?;
    if let Ok(mut guard) = state.session.write() {
        *guard = None;
    }
    let _ = ent.set_token(None);
    Ok(())
}

#[tauri::command]
pub async fn reset_demo_data(state: State<'_, AppState>, owner_password: String) -> CmdResult<()> {
    let ctx = state.current_ctx()?;
    let db = state.db.clone();
    run_blocking(move || db.reset_demo_data(&ctx, &owner_password)).await
}

#[tauri::command]
pub async fn trigger_sync(state: State<'_, AppState>) -> CmdResult<SyncCycleReport> {
    let ctx = state.current_ctx()?;
    Ok(run_sync_cycle(&state, &ctx.store_id).await)
}

#[tauri::command]
pub async fn get_sync_url(state: State<'_, AppState>) -> CmdResult<String> {
    let _ = state.current_ctx()?;
    Ok(state.get_sync_url())
}

#[tauri::command]
pub async fn configure_sync_url(
    state: State<'_, AppState>,
    url: String,
    api_token: Option<String>,
) -> CmdResult<()> {
    let ctx = state.current_ctx()?;
    require_permission(ctx.role, Some(&ctx.permissions), Permission::ManageSettings)?;
    let trimmed = url.trim().to_string();
    if !(trimmed.starts_with("http://") || trimmed.starts_with("https://")) {
        return Err(DomainError::Validation(
            "URL Sync Server harus diawali http:// atau https://".into(),
        ));
    }
    state.db.set_sync_state("sync_url", &trimmed)?;
    if let Some(tok) = api_token {
        state.db.set_sync_state("sync_api_token", tok.trim())?;
    }
    state.set_sync_url(trimmed);
    Ok(())
}

#[tauri::command]
pub async fn list_dead_letters(state: State<'_, AppState>) -> CmdResult<Vec<serde_json::Value>> {
    let ctx = state.current_ctx()?;
    require_permission(ctx.role, Some(&ctx.permissions), Permission::ManageSettings)?;
    let db = state.db.clone();
    run_blocking(move || db.list_dead_letters()).await
}

// ── TAX & APP KV PERSISTENCE (SQLITE) ───────────────────────────────────────
#[tauri::command]
pub async fn get_tax_snapshot(state: State<'_, AppState>) -> CmdResult<TaxStoreSnapshot> {
    let ctx = state.current_ctx()?;
    let db = state.db.clone();
    run_blocking(move || db.get_tax_snapshot(&ctx)).await
}

#[tauri::command]
pub async fn upsert_tax_profile(
    state: State<'_, AppState>,
    profile: TaxProfileRecord,
) -> CmdResult<TaxProfileRecord> {
    let ctx = state.current_ctx()?;
    let db = state.db.clone();
    run_blocking(move || db.upsert_tax_profile(&ctx, profile)).await
}

#[tauri::command]
pub async fn upsert_tax_payment(
    state: State<'_, AppState>,
    payment: TaxMonthlyPaymentRecord,
) -> CmdResult<TaxMonthlyPaymentRecord> {
    let ctx = state.current_ctx()?;
    let db = state.db.clone();
    run_blocking(move || db.upsert_tax_payment(&ctx, payment)).await
}

#[tauri::command]
pub async fn add_tax_input_vat(
    state: State<'_, AppState>,
    input: TaxInputVatRecord,
) -> CmdResult<TaxInputVatRecord> {
    let ctx = state.current_ctx()?;
    let db = state.db.clone();
    run_blocking(move || db.add_tax_input_vat(&ctx, input)).await
}

#[tauri::command]
pub async fn delete_tax_input_vat(state: State<'_, AppState>, id: String) -> CmdResult<()> {
    let ctx = state.current_ctx()?;
    let db = state.db.clone();
    run_blocking(move || db.delete_tax_input_vat(&ctx, &id)).await
}

#[tauri::command]
pub async fn get_app_kv(state: State<'_, AppState>, key: String) -> CmdResult<Option<String>> {
    let ctx = state.current_ctx()?;
    let db = state.db.clone();
    run_blocking(move || db.get_app_kv(&ctx, &key)).await
}

#[tauri::command]
pub async fn set_app_kv(state: State<'_, AppState>, key: String, value_json: String) -> CmdResult<()> {
    let ctx = state.current_ctx()?;
    let db = state.db.clone();
    run_blocking(move || db.set_app_kv(&ctx, &key, &value_json)).await
}

// ── SYSTEM DIAGNOSTICS & LOG CENTER (DEV ROLE) ──────────────────────────────
#[tauri::command]
pub async fn append_diagnostic_logs(
    state: State<'_, AppState>,
    entries: Vec<DiagnosticLogInput>,
) -> CmdResult<usize> {
    let store_id = state
        .current_ctx()
        .map(|c| c.store_id)
        .unwrap_or_else(|_| "01JPOSSTOREARISCAPLASTIK01".to_string());
    let db = state.db.clone();
    run_blocking(move || db.append_diagnostic_logs(&store_id, &entries)).await
}

#[tauri::command]
pub async fn list_diagnostic_logs(
    state: State<'_, AppState>,
    query: Option<DiagnosticLogQuery>,
) -> CmdResult<Vec<DiagnosticLogRecord>> {
    let ctx = state.current_ctx()?;
    let db = state.db.clone();
    let q = query.unwrap_or_default();
    run_blocking(move || db.list_diagnostic_logs(&ctx, q)).await
}

#[tauri::command]
pub async fn get_diagnostic_summary(state: State<'_, AppState>) -> CmdResult<DiagnosticSummary> {
    let ctx = state.current_ctx()?;
    let db = state.db.clone();
    run_blocking(move || db.get_diagnostic_summary(&ctx)).await
}

#[tauri::command]
pub async fn clear_diagnostic_logs(state: State<'_, AppState>) -> CmdResult<()> {
    let ctx = state.current_ctx()?;
    let db = state.db.clone();
    run_blocking(move || db.clear_diagnostic_logs(&ctx)).await
}

#[tauri::command]
pub async fn run_backend_health_check(
    state: State<'_, AppState>,
) -> CmdResult<BackendHealthReport> {
    let ctx = state.current_ctx()?;
    let db = state.db.clone();
    run_blocking(move || db.run_backend_health_check(&ctx)).await
}
