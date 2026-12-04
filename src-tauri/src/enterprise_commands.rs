use crate::guards::EnterpriseState;
use crate::state::AppState;
use core_domain::auth::{EnterpriseModule, EnterpriseRole};
use core_domain::costing::{CostingEvaluation, CostingRule};
use core_domain::models::{
    AnomalyFlag, ApprovalRequest, AuditLogRecord, AuditPort, ChainVerificationReport,
    EnterpriseUser, FinanceReadOnlySnapshot, NewAuditRecord, SalesPort, ShiftReconciliation,
};
use core_domain::{DomainError, DomainResult};
use module_finance::FinanceReadOnlyModule;
use module_owner::{BulkRepriceSummary, OwnerModule, UpsertCostingRuleCommand};
use module_sales::{SalesCheckoutCheckInput, SalesInterceptionDecision, SalesModule};
use module_stock::{ReasonedStockAdjustCommand, StockAdjustReceipt, StockModule};
use tauri::{AppHandle, Emitter, State};

type EntResult<T> = Result<T, DomainError>;

async fn run_ent<T, F>(f: F) -> EntResult<T>
where
    T: Send + 'static,
    F: FnOnce() -> DomainResult<T> + Send + 'static,
{
    tokio::task::spawn_blocking(f)
        .await
        .map_err(|e| DomainError::Internal(e.to_string()))?
}

// ── ENTERPRISE AUTH (JWT ISSUED & HELD IN RUST) ─────────────────────────────
#[tauri::command]
pub async fn enterprise_login_password(
    ent: State<'_, EnterpriseState>,
    username: String,
    password: String,
) -> EntResult<EnterpriseUser> {
    let adapter = ent.adapter.clone();
    let user = run_ent(move || adapter.authenticate_enterprise_user(&username, &password)).await?;
    let (token, _) = ent.jwt.issue_token(
        user.id.clone(),
        user.username.clone(),
        user.full_name.clone(),
        user.store_id.clone(),
        user.role,
        ent.adapter.device_id().to_string(),
        "127.0.0.1".into(),
    )?;
    ent.set_token(Some(token))?;
    let _ = ent.adapter.append_chained(NewAuditRecord {
        store_id: user.store_id.clone(),
        user_id: user.id.clone(),
        user_role: user.role.as_str().into(),
        module: EnterpriseModule::Auth,
        action: "LOGIN_PASSWORD".into(),
        entity_type: "USER".into(),
        entity_id: user.id.clone(),
        reason_code: None,
        old_value: None,
        new_value: Some(serde_json::json!({ "role": user.role.as_str() })),
        ip_address: "127.0.0.1".into(),
        device_id: ent.adapter.device_id().to_string(),
    });
    Ok(user)
}

#[tauri::command]
pub async fn enterprise_login_pin(
    ent: State<'_, EnterpriseState>,
    pin: String,
) -> EntResult<EnterpriseUser> {
    let adapter = ent.adapter.clone();
    let user = run_ent(move || adapter.authenticate_enterprise_pin(&pin)).await?;
    let (token, _) = ent.jwt.issue_token(
        user.id.clone(),
        user.username.clone(),
        user.full_name.clone(),
        user.store_id.clone(),
        user.role,
        ent.adapter.device_id().to_string(),
        "127.0.0.1".into(),
    )?;
    ent.set_token(Some(token))?;
    Ok(user)
}

#[tauri::command]
pub async fn enterprise_logout(
    state: State<'_, AppState>,
    ent: State<'_, EnterpriseState>,
) -> EntResult<()> {
    if let Ok(mut guard) = state.session.write() {
        *guard = None;
    }
    ent.set_token(None)
}

// ── MODULE 1: SALES (KASIR & OWNER) ─────────────────────────────────────────
#[tauri::command]
pub async fn sales_open_shift(
    state: State<'_, AppState>,
    ent: State<'_, EnterpriseState>,
    opening_cash: i64,
) -> EntResult<ShiftReconciliation> {
    let session = ent.guard_sales()?;
    let adapter = ent.adapter.clone();
    let policy = ent.policy();
    let rec = run_ent(move || SalesModule::new(&adapter, &adapter, policy).open_shift(&session, opening_cash))
        .await?;
    // Mirror into `shifts` table so `transactions.shift_id` FK always resolves cleanly!
    if let Ok(ctx) = state.current_ctx() {
        let _ = state
            .db
            .mirror_enterprise_shift_open(&ctx, &rec.id, rec.opening_cash, &rec.opened_at);
    }
    Ok(rec)
}

#[tauri::command]
pub async fn sales_get_open_shift(
    ent: State<'_, EnterpriseState>,
) -> EntResult<Option<ShiftReconciliation>> {
    let session = ent.guard_sales()?;
    let adapter = ent.adapter.clone();
    run_ent(move || adapter.get_open_shift(&session.0.sub)).await
}

#[tauri::command]
pub async fn sales_blind_close_shift(
    state: State<'_, AppState>,
    ent: State<'_, EnterpriseState>,
    shift_id: String,
    actual_physical_cash: i64,
    notes: String,
) -> EntResult<ShiftReconciliation> {
    let session = ent.guard_sales()?;
    let adapter = ent.adapter.clone();
    let policy = ent.policy();
    let notes_copy = notes.clone();
    let rec = run_ent(move || {
        SalesModule::new(&adapter, &adapter, policy)
            .blind_close_shift(&session, &shift_id, actual_physical_cash, &notes)
    })
    .await?;
    let closed_at = rec.closed_at.clone().unwrap_or_else(pos_core::hlc::now_iso);
    let _ = state.db.mirror_enterprise_shift_close(
        &rec.id,
        actual_physical_cash,
        rec.expected_system_cash.unwrap_or(rec.opening_cash),
        &notes_copy,
        &closed_at,
    );
    Ok(rec)
}

#[tauri::command]
pub async fn sales_check_interception(
    app: AppHandle,
    ent: State<'_, EnterpriseState>,
    input: SalesCheckoutCheckInput,
) -> EntResult<SalesInterceptionDecision> {
    let session = ent.guard_sales()?;
    let adapter = ent.adapter.clone();
    let policy = ent.policy();
    let decision = run_ent(move || {
        SalesModule::new(&adapter, &adapter, policy).evaluate_checkout_interception(&session, input)
    })
    .await?;
    if let SalesInterceptionDecision::HeldForApproval { ref approval_request, .. } = decision {
        let _ = app.emit("approval:requested", approval_request);
    }
    Ok(decision)
}

#[tauri::command]
pub async fn sales_request_void(
    app: AppHandle,
    ent: State<'_, EnterpriseState>,
    transaction_id: String,
    reason_code: String,
    reason_note: String,
) -> EntResult<ApprovalRequest> {
    let session = ent.guard_sales()?;
    let adapter = ent.adapter.clone();
    let policy = ent.policy();
    let req = run_ent(move || {
        SalesModule::new(&adapter, &adapter, policy)
            .request_void_approval(&session, &transaction_id, &reason_code, &reason_note)
    })
    .await?;
    let _ = app.emit("approval:requested", &req);
    Ok(req)
}

#[tauri::command]
pub async fn sales_log_no_sale(ent: State<'_, EnterpriseState>, reason: String) -> EntResult<i64> {
    let session = ent.guard_sales()?;
    let adapter = ent.adapter.clone();
    let policy = ent.policy();
    run_ent(move || SalesModule::new(&adapter, &adapter, policy).log_no_sale_drawer_open(&session, &reason)).await
}

// ── MODULE 2: STOCK (ADMIN_STOK & OWNER) ────────────────────────────────────
#[tauri::command]
pub async fn stock_adjust_reasoned(
    ent: State<'_, EnterpriseState>,
    cmd: ReasonedStockAdjustCommand,
) -> EntResult<StockAdjustReceipt> {
    let session = ent.guard_stock()?;
    let adapter = ent.adapter.clone();
    run_ent(move || StockModule::new(&adapter, &adapter).adjust_stock_with_reason(&session, cmd))
        .await
}

#[tauri::command]
pub async fn stock_apply_costing(
    ent: State<'_, EnterpriseState>,
    product_id: String,
    category_id: Option<String>,
    unit: String,
    cost_price: i64,
) -> EntResult<Option<CostingEvaluation>> {
    // Strictly guarded to Owner — Admin Gudang cannot set cost_price or sell_price!
    let _owner = ent.guard_owner()?;
    let session = ent.guard_stock()?;
    let adapter = ent.adapter.clone();
    run_ent(move || {
        StockModule::new(&adapter, &adapter).apply_dynamic_costing_for_product(
            &session,
            &product_id,
            category_id.as_deref(),
            &unit,
            cost_price,
        )
    })
    .await
}

// ── MODULE 3: FINANCE (STRICTLY READ-ONLY FOR ADMIN_KEUANGAN & OWNER) ───────
#[tauri::command]
pub async fn finance_readonly_snapshot(
    ent: State<'_, EnterpriseState>,
    date_from: String,
    date_to: String,
) -> EntResult<FinanceReadOnlySnapshot> {
    let session = ent.guard_finance_readonly()?;
    let adapter = ent.adapter.clone();
    run_ent(move || {
        FinanceReadOnlyModule::new(&adapter, &adapter)
            .get_financial_snapshot(&session, &date_from, &date_to)
    })
    .await
}

#[tauri::command]
pub async fn finance_list_reconciliations(
    ent: State<'_, EnterpriseState>,
    limit: Option<i64>,
) -> EntResult<Vec<ShiftReconciliation>> {
    let session = ent.guard_finance_readonly()?;
    let adapter = ent.adapter.clone();
    run_ent(move || {
        FinanceReadOnlyModule::new(&adapter, &adapter)
            .list_shift_reconciliations(&session, limit.unwrap_or(50))
    })
    .await
}

// ── MODULE 4: OWNER (SUPERUSER EXCLUSIVE + INSTANT PIN OVERRIDE) ────────────
#[tauri::command]
pub async fn owner_list_costing_rules(
    ent: State<'_, EnterpriseState>,
) -> EntResult<Vec<CostingRule>> {
    let session = ent.guard_owner()?;
    let adapter = ent.adapter.clone();
    run_ent(move || OwnerModule::new(&adapter, &adapter).list_costing_rules(&session)).await
}

#[tauri::command]
pub async fn owner_upsert_costing_rule(
    ent: State<'_, EnterpriseState>,
    cmd: UpsertCostingRuleCommand,
) -> EntResult<CostingRule> {
    let session = ent.guard_owner()?;
    let adapter = ent.adapter.clone();
    run_ent(move || OwnerModule::new(&adapter, &adapter).upsert_costing_rule(&session, cmd)).await
}

#[tauri::command]
pub async fn owner_delete_costing_rule(
    ent: State<'_, EnterpriseState>,
    rule_id: String,
) -> EntResult<()> {
    let session = ent.guard_owner()?;
    let adapter = ent.adapter.clone();
    run_ent(move || OwnerModule::new(&adapter, &adapter).delete_costing_rule(&session, &rule_id))
        .await
}

#[tauri::command]
pub async fn owner_simulate_costing(
    ent: State<'_, EnterpriseState>,
    category_id: Option<String>,
    unit: String,
    cost_price: i64,
) -> EntResult<Option<CostingEvaluation>> {
    let session = ent.guard_owner()?;
    let adapter = ent.adapter.clone();
    run_ent(move || {
        OwnerModule::new(&adapter, &adapter).simulate_costing(
            &session,
            category_id.as_deref(),
            &unit,
            cost_price,
        )
    })
    .await
}

#[tauri::command]
pub async fn owner_bulk_reprice(ent: State<'_, EnterpriseState>) -> EntResult<BulkRepriceSummary> {
    let session = ent.guard_owner()?;
    let adapter = ent.adapter.clone();
    run_ent(move || OwnerModule::new(&adapter, &adapter).bulk_reprice_catalog(&session)).await
}

#[tauri::command]
pub async fn owner_list_approvals(
    ent: State<'_, EnterpriseState>,
    status: Option<String>,
) -> EntResult<Vec<ApprovalRequest>> {
    let session = ent.guard_owner()?;
    let adapter = ent.adapter.clone();
    run_ent(move || OwnerModule::new(&adapter, &adapter).list_approvals(&session, status.as_deref()))
        .await
}

#[tauri::command]
pub async fn owner_resolve_approval_remote(
    ent: State<'_, EnterpriseState>,
    approval_id: String,
    approved: bool,
    decision_note: String,
) -> EntResult<ApprovalRequest> {
    let session = ent.guard_owner()?;
    let adapter = ent.adapter.clone();
    run_ent(move || {
        OwnerModule::new(&adapter, &adapter).resolve_approval_remote(
            &session,
            &approval_id,
            approved,
            &decision_note,
        )
    })
    .await
}

/// Callable from Kasir terminal when Owner physically enters PIN to approve a held action offline.
#[tauri::command]
pub async fn approve_with_owner_pin(
    ent: State<'_, EnterpriseState>,
    approval_id: String,
    owner_pin: String,
    decision_note: String,
) -> EntResult<ApprovalRequest> {
    let sales_session = ent.guard_sales()?;
    let adapter = ent.adapter.clone();
    run_ent(move || {
        OwnerModule::new(&adapter, &adapter).approve_with_owner_pin(
            &sales_session.0.store_id,
            &sales_session.0.device_id,
            &sales_session.0.ip_address,
            &approval_id,
            &owner_pin,
            &decision_note,
        )
    })
    .await
}

#[tauri::command]
pub async fn owner_list_audit_logs(
    ent: State<'_, EnterpriseState>,
    module: Option<String>,
    limit: Option<i64>,
) -> EntResult<Vec<AuditLogRecord>> {
    let session = ent.guard_owner()?;
    let adapter = ent.adapter.clone();
    run_ent(move || {
        OwnerModule::new(&adapter, &adapter).list_audit_logs(
            &session,
            module.as_deref(),
            limit.unwrap_or(100),
        )
    })
    .await
}

#[tauri::command]
pub async fn owner_verify_audit_chain(
    ent: State<'_, EnterpriseState>,
) -> EntResult<ChainVerificationReport> {
    let session = ent.guard_owner()?;
    let adapter = ent.adapter.clone();
    run_ent(move || OwnerModule::new(&adapter, &adapter).verify_audit_integrity(&session)).await
}

#[tauri::command]
pub async fn owner_list_anomalies(
    ent: State<'_, EnterpriseState>,
    status: Option<String>,
) -> EntResult<Vec<AnomalyFlag>> {
    let session = ent.guard_owner()?;
    let adapter = ent.adapter.clone();
    run_ent(move || OwnerModule::new(&adapter, &adapter).list_anomalies(&session, status.as_deref()))
        .await
}

#[tauri::command]
pub async fn owner_run_anomaly_scan(ent: State<'_, EnterpriseState>) -> EntResult<Vec<AnomalyFlag>> {
    let session = ent.guard_owner()?;
    let adapter = ent.adapter.clone();
    let policy = ent.policy();
    run_ent(move || OwnerModule::new(&adapter, &adapter).run_anomaly_scan(&session, &adapter, &policy))
        .await
}

#[tauri::command]
pub async fn owner_resolve_anomaly(
    ent: State<'_, EnterpriseState>,
    anomaly_id: String,
    status: String,
) -> EntResult<()> {
    let session = ent.guard_owner()?;
    let adapter = ent.adapter.clone();
    run_ent(move || OwnerModule::new(&adapter, &adapter).resolve_anomaly(&session, &anomaly_id, &status))
        .await
}

#[tauri::command]
pub async fn owner_list_enterprise_users(
    ent: State<'_, EnterpriseState>,
) -> EntResult<Vec<EnterpriseUser>> {
    let session = ent.guard_owner()?;
    let adapter = ent.adapter.clone();
    run_ent(move || OwnerModule::new(&adapter, &adapter).list_users(&session)).await
}

#[tauri::command]
pub async fn owner_create_enterprise_user(
    ent: State<'_, EnterpriseState>,
    username: String,
    full_name: String,
    role: EnterpriseRole,
    password: String,
    pin: Option<String>,
) -> EntResult<EnterpriseUser> {
    let session = ent.guard_owner()?;
    let adapter = ent.adapter.clone();
    run_ent(move || {
        OwnerModule::new(&adapter, &adapter).create_user(
            &session,
            &username,
            &full_name,
            role,
            &password,
            pin.as_deref(),
        )
    })
    .await
}
