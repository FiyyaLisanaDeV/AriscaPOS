use crate::rbac::Role;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Store {
    pub id: String,
    pub name: String,
    pub address: String,
    pub phone: String,
    pub logo_path: Option<String>,
    pub receipt_header: String,
    pub receipt_footer: String,
    pub tax_rate_bps: i64,
    pub allow_neg_stock: bool,
    pub updated_hlc: String,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PublicUser {
    pub id: String,
    pub store_id: String,
    pub username: String,
    pub full_name: String,
    pub role: Role,
    pub permissions: HashMap<String, bool>,
    pub is_active: bool,
    pub created_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Shift {
    pub id: String,
    pub store_id: String,
    pub user_id: String,
    pub user_name: String,
    pub device_id: String,
    pub opened_at: String,
    pub closed_at: Option<String>,
    pub opening_cash: i64,
    pub closing_cash: Option<i64>,
    pub expected_cash: Option<i64>,
    pub notes: String,
    pub status: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Category {
    pub id: String,
    pub store_id: String,
    pub name: String,
    pub initial_code: String,
    pub product_count: i64,
    pub updated_hlc: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ProductVariant {
    pub id: String,
    pub product_id: String,
    pub variant_name: String,
    pub barcode: Option<String>,
    pub unit: String,
    pub stock_qty: f64,
    pub cost_price: Option<i64>, // None when hidden from KASIR
    pub sell_price: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct WholesaleTier {
    pub id: String,
    pub product_id: String,
    pub variant_id: Option<String>,
    pub min_qty: f64,
    pub wholesale_price: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Product {
    pub id: String,
    pub store_id: String,
    pub category_id: Option<String>,
    pub category_name: Option<String>,
    pub name: String,
    #[serde(default)]
    pub sku_code: Option<String>,
    pub barcode: Option<String>,
    pub barcode_type: String,
    pub photo_path: Option<String>,
    pub unit: String,
    pub has_variants: bool,
    pub track_stock: bool,
    pub stock_qty: f64,
    pub min_stock_alert: f64,
    pub cost_price: Option<i64>, // Stripped for KASIR at Rust boundary!
    pub sell_price: i64,
    pub is_favorite: bool,
    pub variants: Vec<ProductVariant>,
    pub wholesale_tiers: Vec<WholesaleTier>,
    pub updated_hlc: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum StockMovementType {
    Usage,
    Restock,
    Revision,
    Waste,
    VoidReturn,
}

impl StockMovementType {
    pub fn as_str(&self) -> &'static str {
        match self {
            StockMovementType::Usage => "USAGE",
            StockMovementType::Restock => "RESTOCK",
            StockMovementType::Revision => "REVISION",
            StockMovementType::Waste => "WASTE",
            StockMovementType::VoidReturn => "VOID_RETURN",
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct StockMovement {
    pub id: String,
    pub store_id: String,
    pub product_id: String,
    pub product_name: Option<String>,
    pub variant_id: Option<String>,
    pub user_id: String,
    pub user_name: Option<String>,
    pub movement_type: StockMovementType,
    pub qty_delta: f64,
    pub stock_after: f64,
    pub reference_id: Option<String>,
    pub note: String,
    pub created_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Customer {
    pub id: String,
    pub store_id: String,
    pub customer_code: String,
    pub name: String,
    pub phone: String,
    pub address: String,
    pub photo_path: Option<String>,
    pub total_transactions: i64,
    pub total_spent: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PaymentMethod {
    pub id: String,
    pub store_id: String,
    pub name: String,
    pub kind: String,
    pub is_active: bool,
    pub sort_order: i64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum TransactionStatus {
    Completed,
    Partial,
    Unpaid,
    Cancelled,
}

impl TransactionStatus {
    pub fn as_str(&self) -> &'static str {
        match self {
            TransactionStatus::Completed => "COMPLETED",
            TransactionStatus::Partial => "PARTIAL",
            TransactionStatus::Unpaid => "UNPAID",
            TransactionStatus::Cancelled => "CANCELLED",
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TransactionItem {
    pub id: String,
    pub transaction_id: String,
    pub product_id: String,
    pub variant_id: Option<String>,
    pub product_name: String,
    pub unit: String,
    pub qty: f64,
    pub cost_price: Option<i64>,
    pub unit_price: i64,
    pub is_wholesale: bool,
    pub discount_amount: i64,
    pub subtotal: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TransactionPayment {
    pub id: String,
    pub transaction_id: String,
    pub payment_method_id: String,
    pub payment_method_name: String,
    pub amount: i64,
    pub reference_no: String,
    pub paid_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Transaction {
    pub id: String,
    pub store_id: String,
    pub receipt_no: String,
    pub queue_number: i64,
    pub device_id: String,
    pub shift_id: Option<String>,
    pub cashier_id: String,
    pub cashier_name: String,
    pub customer_id: Option<String>,
    pub customer_name: Option<String>,
    pub status: TransactionStatus,
    pub total_items: i64,
    pub subtotal: i64,
    pub discount_amount: i64,
    pub tax_amount: i64,
    pub total_amount: i64,
    pub total_cost: Option<i64>, // Owner-only
    pub profit: Option<i64>,     // Owner-only
    pub paid_amount: i64,
    pub change_amount: i64,
    pub primary_payment: String,
    pub cancel_reason: Option<String>,
    pub transacted_at: String,
    pub items: Vec<TransactionItem>,
    pub payments: Vec<TransactionPayment>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Expense {
    pub id: String,
    pub store_id: String,
    pub user_id: String,
    pub user_name: Option<String>,
    pub name: String,
    #[serde(default)]
    pub category: Option<String>,
    #[serde(default)]
    pub is_tax_deductible: Option<bool>,
    pub amount: i64,
    pub expense_date: String,
    pub note: String,
    pub created_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ShippingLabel {
    pub id: String,
    pub store_id: String,
    pub transaction_id: Option<String>,
    pub courier_name: String,
    pub awb_number: String,
    pub recipient_name: String,
    pub notes: String,
    pub printed_by: String,
    pub created_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DashboardSummary {
    pub store: Store,
    pub today_sales: i64,
    pub today_profit: Option<i64>, // None for KASIR
    pub today_transactions: i64,
    pub pending_sync_count: i64,
    pub negative_stock_alerts: i64,
    pub active_shift: Option<Shift>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct OutboxEvent {
    pub event_id: String,
    pub aggregate_type: String,
    pub aggregate_id: String,
    pub event_type: String,
    pub payload_json: String,
    pub hlc_ts: String,
    pub device_id: String,
    pub status: String,
    pub retry_count: i64,
    pub last_error: Option<String>,
    pub created_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SyncPushRequest {
    pub device_id: String,
    pub store_id: String,
    pub events: Vec<OutboxEvent>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RejectedEvent {
    pub event_id: String,
    pub error_code: String,
    pub error_message: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SyncPushResponse {
    pub acked_event_ids: Vec<String>,
    pub rejected_events: Vec<RejectedEvent>,
    pub server_seq: i64,
    pub negative_stock_warnings: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SyncDeltaEnvelope {
    pub server_seq: i64,
    pub event_id: String,
    pub aggregate_type: String,
    pub aggregate_id: String,
    pub event_type: String,
    pub payload_json: String,
    pub hlc_ts: String,
    pub device_id: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SyncPullResponse {
    pub latest_seq: i64,
    pub deltas: Vec<SyncDeltaEnvelope>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TransactionStatusCounts {
    pub completed: i64,
    pub partial: i64,
    pub unpaid: i64,
    pub cancelled: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DailySalesPoint {
    pub date: String,
    pub sales: i64,
    pub profit: Option<i64>,
    pub transactions: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TopProductReport {
    pub product_id: String,
    pub product_name: String,
    pub unit: String,
    pub total_qty: f64,
    pub total_revenue: i64,
    pub total_profit: Option<i64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CashierPerformanceReport {
    pub user_id: String,
    pub full_name: String,
    pub role: String,
    pub shift_count: i64,
    pub tx_count: i64,
    pub total_sales: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PaymentMethodSummary {
    pub method_name: String,
    pub tx_count: i64,
    pub total_amount: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CategoryDistributionReport {
    pub category_name: String,
    pub product_count: i64,
    pub total_stock_value: Option<i64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FullReportsBundle {
    pub daily_series: Vec<DailySalesPoint>,
    pub top_products: Vec<TopProductReport>,
    pub cashier_performance: Vec<CashierPerformanceReport>,
    pub payment_methods: Vec<PaymentMethodSummary>,
    pub category_distribution: Vec<CategoryDistributionReport>,
    pub total_sales: i64,
    pub total_expenses: i64,
    pub total_profit: Option<i64>,
    pub net_income: Option<i64>,
    pub total_stock_valuation: Option<i64>,
    pub total_transactions: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DiagnosticLogInput {
    pub id: Option<String>,
    pub trace_id: String,
    pub timestamp: Option<String>,
    pub level: String,
    pub layer: String,
    pub action_name: String,
    pub ui_route: String,
    pub user_id: Option<String>,
    pub user_role: Option<String>,
    pub duration_ms: i64,
    pub status_code: String,
    pub request_json: String,
    pub response_json: String,
    pub anomaly_detail: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DiagnosticLogRecord {
    pub id: String,
    pub store_id: String,
    pub trace_id: String,
    pub timestamp: String,
    pub level: String,
    pub layer: String,
    pub action_name: String,
    pub ui_route: String,
    pub user_id: Option<String>,
    pub user_role: Option<String>,
    pub duration_ms: i64,
    pub status_code: String,
    pub request_json: String,
    pub response_json: String,
    pub anomaly_detail: Option<String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct DiagnosticLogQuery {
    pub level: Option<String>,
    pub layer: Option<String>,
    pub status_code: Option<String>,
    pub user_role: Option<String>,
    pub only_anomalies: Option<bool>,
    pub only_slow: Option<bool>,
    pub search: Option<String>,
    pub limit: Option<i64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DiagnosticSummary {
    pub total_logs: i64,
    pub error_count: i64,
    pub mismatch_count: i64,
    pub fallback_count: i64,
    pub slow_op_count: i64,
    pub avg_duration_ms: i64,
    pub dead_letter_count: i64,
    pub pending_outbox_count: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct HealthCheckItem {
    pub code: String,
    pub title: String,
    pub passed: bool,
    pub severity: String,
    pub detail: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BackendHealthReport {
    pub checked_at: String,
    pub all_passed: bool,
    pub passed_count: i64,
    pub failed_count: i64,
    pub items: Vec<HealthCheckItem>,
}
