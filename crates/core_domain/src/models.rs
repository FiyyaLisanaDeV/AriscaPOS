use crate::auth::{EnterpriseModule, EnterpriseRole};
use crate::costing::CostingRule;
use crate::error::DomainResult;
use serde::{Deserialize, Serialize};

pub const STOCK_REASON_CODES: &[&str] = &[
    "SUPPLIER_IN",
    "OPNAME_SURPLUS",
    "OPNAME_MISSING",
    "DAMAGED",
    "EXPIRED",
    "RETURN_VENDOR",
    "SALE_USAGE",
    "VOID_RETURN",
];

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FraudPolicy {
    /// Maximum manual discount bps a Kasir can apply without Owner approval (default 500 = 5.00%)
    pub max_cashier_discount_bps: i64,
    /// Cash drawer tolerance in Rupiah before flagging CRITICAL shortage anomaly
    pub cash_shortage_tolerance_rp: i64,
    /// Void count threshold inside final 60 minutes of a shift to flag LATE_SHIFT_VOID_SPIKE
    pub late_shift_void_threshold: i64,
    /// Off-peak hours (24h local hour start..=end) for excessive discount detection
    pub off_peak_start_hour: u8,
    pub off_peak_end_hour: u8,
    pub off_peak_discount_alert_bps: i64,
}

impl Default for FraudPolicy {
    fn default() -> Self {
        Self {
            max_cashier_discount_bps: 500,
            cash_shortage_tolerance_rp: 5_000,
            late_shift_void_threshold: 2,
            off_peak_start_hour: 20,
            off_peak_end_hour: 23,
            off_peak_discount_alert_bps: 2_500, // 25%
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct EnterpriseUser {
    pub id: String,
    pub store_id: String,
    pub username: String,
    pub full_name: String,
    pub role: EnterpriseRole,
    pub is_active: bool,
    pub created_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AuditLogRecord {
    pub seq_id: i64,
    pub id: String,
    pub store_id: String,
    pub user_id: String,
    pub user_role: String,
    pub module: String,
    pub action: String,
    pub entity_type: String,
    pub entity_id: String,
    pub reason_code: Option<String>,
    pub old_value: Option<String>,
    pub new_value: Option<String>,
    pub ip_address: String,
    pub device_id: String,
    pub timestamp: String,
    pub prev_hash: String,
    pub row_hash: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct NewAuditRecord {
    pub store_id: String,
    pub user_id: String,
    pub user_role: String,
    pub module: EnterpriseModule,
    pub action: String,
    pub entity_type: String,
    pub entity_id: String,
    pub reason_code: Option<String>,
    pub old_value: Option<serde_json::Value>,
    pub new_value: Option<serde_json::Value>,
    pub ip_address: String,
    pub device_id: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ShiftReconciliation {
    pub id: String,
    pub store_id: String,
    pub cashier_id: String,
    pub cashier_name: String,
    pub device_id: String,
    pub opened_at: String,
    pub closed_at: Option<String>,
    pub opening_cash: i64,
    pub actual_physical_cash: Option<i64>,
    pub expected_system_cash: Option<i64>,
    pub discrepancy_amount: Option<i64>,
    pub discrepancy_status: String,
    pub void_count: i64,
    pub discount_total: i64,
    pub no_sale_drawer_opens: i64,
    pub closing_notes: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ApprovalRequest {
    pub id: String,
    pub store_id: String,
    pub requester_id: String,
    pub requester_name: String,
    pub module: String,
    pub action_type: String,
    pub reference_id: String,
    pub requested_payload: String,
    pub reason_code: String,
    pub reason_note: String,
    pub status: String,
    pub approval_channel: Option<String>,
    pub approver_id: Option<String>,
    pub decision_note: Option<String>,
    pub requested_at: String,
    pub resolved_at: Option<String>,
    pub expires_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AnomalyFlag {
    pub id: String,
    pub store_id: String,
    pub rule_code: String,
    pub severity: String,
    pub suspect_user_id: Option<String>,
    pub suspect_name: Option<String>,
    pub reference_id: Option<String>,
    pub summary: String,
    pub evidence_json: String,
    pub status: String,
    pub detected_at: String,
    pub resolved_by: Option<String>,
    pub resolved_at: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ChainVerificationReport {
    pub is_valid: bool,
    pub total_records: usize,
    pub broken_at_seq_id: Option<i64>,
    pub message: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FinanceReadOnlySnapshot {
    pub total_sales: i64,
    pub total_expenses: i64,
    pub total_transactions: i64,
    pub total_shortage_shifts: i64,
    pub total_shortage_rp: i64,
    pub recent_reconciliations: Vec<ShiftReconciliation>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct HeldSaleRecord {
    pub id: String,
    pub store_id: String,
    pub shift_id: Option<String>,
    pub cashier_id: String,
    pub cashier_name: String,
    pub approval_id: String,
    pub payload_json: String,
    pub subtotal: i64,
    pub discount_amount: i64,
    pub discount_bps: i64,
    pub total_amount: i64,
    pub status: String,
    pub created_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ProductPriceTarget {
    pub id: String,
    pub category_id: Option<String>,
    pub unit: String,
    pub cost_price: i64,
    pub current_sell_price: i64,
}

// ============================================================================
// HEXAGONAL PORTS (Enforced per-module trait boundaries)
// ============================================================================

pub trait AuditPort: Send + Sync {
    fn append_chained(&self, entry: NewAuditRecord) -> DomainResult<AuditLogRecord>;
    fn list_audit_logs(&self, store_id: &str, module: Option<&str>, limit: i64) -> DomainResult<Vec<AuditLogRecord>>;
    fn fetch_all_audit_logs_asc(&self, store_id: &str) -> DomainResult<Vec<AuditLogRecord>>;
    fn insert_anomaly(&self, flag: &AnomalyFlag) -> DomainResult<()>;
    fn list_anomalies(&self, store_id: &str, status: Option<&str>) -> DomainResult<Vec<AnomalyFlag>>;
    fn resolve_anomaly(&self, id: &str, status: &str, resolver_id: &str) -> DomainResult<()>;
}

pub trait SalesPort: Send + Sync {
    fn open_shift(&self, store_id: &str, cashier_id: &str, cashier_name: &str, device_id: &str, opening_cash: i64) -> DomainResult<ShiftReconciliation>;
    fn get_open_shift(&self, cashier_id: &str) -> DomainResult<Option<ShiftReconciliation>>;
    fn blind_close_shift(&self, shift_id: &str, actual_physical_cash: i64, notes: &str) -> DomainResult<ShiftReconciliation>;
    fn create_held_sale_and_approval(
        &self,
        store_id: &str,
        shift_id: Option<&str>,
        cashier_id: &str,
        cashier_name: &str,
        action_type: &str,
        reference_id: &str,
        payload_json: &str,
        subtotal: i64,
        discount_amount: i64,
        discount_bps: i64,
        reason_code: &str,
        reason_note: &str,
    ) -> DomainResult<(HeldSaleRecord, ApprovalRequest)>;
    fn create_void_approval_request(
        &self,
        store_id: &str,
        requester_id: &str,
        requester_name: &str,
        transaction_id: &str,
        reason_code: &str,
        reason_note: &str,
    ) -> DomainResult<ApprovalRequest>;
    fn increment_shift_no_sale(&self, shift_id: &str) -> DomainResult<i64>;
    fn list_recent_shifts(&self, store_id: &str, limit: i64) -> DomainResult<Vec<ShiftReconciliation>>;
}

pub trait StockPort: Send + Sync {
    fn list_active_costing_rules(&self, store_id: &str) -> DomainResult<Vec<CostingRule>>;
    fn record_reasoned_stock_adjustment(
        &self,
        store_id: &str,
        user_id: &str,
        product_id: &str,
        movement_type: &str,
        quantity: f64,
        reason_code: &str,
        note: &str,
    ) -> DomainResult<(String, f64, f64)>; // (movement_id, old_stock, new_stock)
    fn update_product_prices_from_costing(&self, product_id: &str, cost_price: i64, sell_price: i64) -> DomainResult<()>;
}

/// Strictly Read-Only Port for Module Finance — backed by SQLite `PRAGMA query_only = ON`!
pub trait FinanceReadPort: Send + Sync {
    fn get_readonly_snapshot(&self, store_id: &str, date_from: &str, date_to: &str) -> DomainResult<FinanceReadOnlySnapshot>;
    fn list_shift_reconciliations_readonly(&self, store_id: &str, limit: i64) -> DomainResult<Vec<ShiftReconciliation>>;
}

pub trait OwnerPort: Send + Sync {
    fn list_costing_rules(&self, store_id: &str) -> DomainResult<Vec<CostingRule>>;
    fn upsert_costing_rule(&self, rule: &CostingRule) -> DomainResult<CostingRule>;
    fn delete_costing_rule(&self, store_id: &str, rule_id: &str) -> DomainResult<()>;
    fn list_products_for_reprice(&self, store_id: &str) -> DomainResult<Vec<ProductPriceTarget>>;
    fn apply_product_reprice(&self, product_id: &str, new_sell_price: i64) -> DomainResult<()>;
    fn list_approval_requests(&self, store_id: &str, status: Option<&str>) -> DomainResult<Vec<ApprovalRequest>>;
    fn resolve_approval_request(
        &self,
        approval_id: &str,
        approved: bool,
        channel: &str,
        approver_id: &str,
        decision_note: &str,
    ) -> DomainResult<ApprovalRequest>;
    fn verify_owner_pin(&self, pin: &str) -> DomainResult<Option<EnterpriseUser>>;
    fn list_enterprise_users(&self, store_id: &str) -> DomainResult<Vec<EnterpriseUser>>;
    fn create_enterprise_user(
        &self,
        store_id: &str,
        username: &str,
        full_name: &str,
        role: EnterpriseRole,
        password: &str,
        pin: Option<&str>,
    ) -> DomainResult<EnterpriseUser>;
}
