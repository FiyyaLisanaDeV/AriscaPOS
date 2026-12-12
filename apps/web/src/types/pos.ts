export type Role = 'OWNER' | 'MANAGER' | 'KASIR' | 'ADMIN_STOK' | 'ADMIN_KEUANGAN' | 'DEV';

export type PermissionKey =
  | 'view_dashboard_all'
  | 'view_profit'
  | 'view_cost_price'
  | 'checkout'
  | 'manage_products'
  | 'delete_products'
  | 'manage_stock'
  | 'manage_wholesale'
  | 'void_transaction'
  | 'delete_transaction'
  | 'manage_customers'
  | 'delete_customers'
  | 'manage_expenses'
  | 'view_reports'
  | 'export_excel'
  | 'print_shipping_label'
  | 'manage_users'
  | 'manage_settings'
  | 'backup_restore'
  | 'manage_costing'
  | 'manage_pricing'
  | 'view_audit_fraud'
  | 'finance_readonly'
  | 'view_diagnostics';

export type CostingScope = 'GLOBAL' | 'UNIT' | 'CATEGORY' | 'CATEGORY_UNIT' | 'PRODUCT' | 'VARIANT';
export type PricingModel = 'PERCENTAGE_MARKUP' | 'FIXED_MARGIN_RP' | 'TARGET_GROSS_MARGIN_PCT';

export type StockReasonCode =
  | 'SUPPLIER_IN'
  | 'OPNAME_SURPLUS'
  | 'OPNAME_MISSING'
  | 'DAMAGED'
  | 'EXPIRED'
  | 'RETURN_VENDOR';

export interface CostingRule {
  id: string;
  store_id: string;
  name: string;
  scope_type: CostingScope;
  category_id: string | null;
  unit_name: string | null;
  product_id: string | null;
  variant_name?: string | null;
  min_qty?: number;
  pricing_model: PricingModel;
  value_num: number;
  min_margin_floor_bps: number;
  rounding_step_rp: number;
  priority: number;
  is_active: boolean;
  created_by: string;
  created_at: string;
  updated_at: string;
}

export interface CostingEvaluation {
  min_qty?: number;
  cost_price: number;
  sell_price: number;
  margin_rp: number;
  margin_bps: number;
  floor_enforced: boolean;
  applied_rule_id: string | null;
  applied_rule_name: string | null;
}

export interface StockOpnameLine {
  key: string;
  product_id: string;
  variant_id: string | null;
  product_name: string;
  category_name: string | null;
  unit: string;
  system_qty: number;
  physical_qty: number | null;
  note: string;
}

export interface StockOpnameRecord {
  id: string;
  opname_code: string;
  performed_by: string;
  notes: string;
  adjusted_count: number;
  surplus_count: number;
  missing_count: number;
  created_at: string;
}

export interface ShiftReconciliation {
  id: string;
  store_id: string;
  cashier_id: string;
  cashier_name: string;
  device_id: string;
  opened_at: string;
  closed_at: string | null;
  opening_cash: number;
  actual_physical_cash: number | null;
  expected_system_cash: number | null;
  discrepancy_amount: number | null;
  discrepancy_status: 'OPEN' | 'BALANCED' | 'OVERAGE' | 'SHORTAGE';
  void_count: number;
  discount_total: number;
  no_sale_drawer_opens: number;
  closing_notes: string;
}

export interface ApprovalRequest {
  id: string;
  store_id: string;
  requester_id: string;
  requester_name: string;
  module: 'SALES' | 'STOCK';
  action_type: 'VOID_TRANSACTION' | 'DISCOUNT_OVERRIDE' | 'PRICE_OVERRIDE' | 'LARGE_STOCK_WASTE';
  reference_id: string;
  requested_payload: string;
  reason_code: string;
  reason_note: string;
  status: 'PENDING' | 'APPROVED' | 'REJECTED' | 'EXPIRED';
  approval_channel: 'LOCAL_PIN' | 'REMOTE_OWNER' | null;
  approver_id: string | null;
  decision_note: string | null;
  requested_at: string;
  resolved_at: string | null;
  expires_at: string;
}

export interface AuditLogRecord {
  seq_id: number;
  id: string;
  store_id: string;
  user_id: string;
  user_role: string;
  module: string;
  action: string;
  entity_type: string;
  entity_id: string;
  reason_code: string | null;
  old_value: string | null;
  new_value: string | null;
  ip_address: string;
  device_id: string;
  timestamp: string;
  prev_hash: string;
  row_hash: string;
}

export interface ChainVerificationReport {
  is_valid: boolean;
  total_records: number;
  broken_at_seq_id: number | null;
  message: string;
}

export interface AnomalyFlag {
  id: string;
  store_id: string;
  rule_code:
    | 'LATE_SHIFT_VOID_SPIKE'
    | 'OFF_PEAK_DISCOUNT_ABUSE'
    | 'CASH_DRAWER_SHORTAGE'
    | 'SWEETHEARTING_CART_ABORT'
    | 'UNAUTHORIZED_IPC_PROBE';
  severity: 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL';
  suspect_user_id: string | null;
  suspect_name: string | null;
  reference_id: string | null;
  summary: string;
  evidence_json: string;
  status: 'OPEN' | 'INVESTIGATING' | 'DISMISSED' | 'CONFIRMED_FRAUD';
  detected_at: string;
  resolved_by: string | null;
  resolved_at: string | null;
}

export interface Store {
  id: string;
  name: string;
  address: string;
  phone: string;
  logo_path: string | null;
  receipt_header: string;
  receipt_footer: string;
  tax_rate_bps: number;
  allow_neg_stock: boolean;
  updated_hlc: string;
  created_at: string;
  updated_at: string;
}

export interface PublicUser {
  id: string;
  store_id: string;
  username: string;
  full_name: string;
  role: Role;
  permissions: Record<string, boolean>;
  is_active: boolean;
  created_at: string;
}

export interface Shift {
  id: string;
  store_id: string;
  user_id: string;
  user_name: string;
  device_id: string;
  opened_at: string;
  closed_at: string | null;
  opening_cash: number;
  closing_cash: number | null;
  expected_cash: number | null;
  notes: string;
  status: 'OPEN' | 'CLOSED';
}

export interface Category {
  id: string;
  store_id: string;
  name: string;
  initial_code: string;
  product_count: number;
  updated_hlc: string;
}

export interface ProductVariant {
  id: string;
  product_id: string;
  variant_name: string;
  barcode: string | null;
  unit: string;
  stock_qty: number;
  cost_price: number | null;
  sell_price: number;
}

export interface WholesaleTier {
  id: string;
  product_id: string;
  variant_id: string | null;
  min_qty: number;
  wholesale_price: number;
}

export interface Product {
  id: string;
  store_id: string;
  category_id: string | null;
  category_name: string | null;
  sku_code?: string | null;
  name: string;
  barcode: string | null;
  barcode_type: string;
  photo_path: string | null;
  unit: string;
  has_variants: boolean;
  track_stock: boolean;
  stock_qty: number;
  min_stock_alert: number;
  cost_price: number | null;
  sell_price: number;
  is_favorite: boolean;
  variants: ProductVariant[];
  wholesale_tiers: WholesaleTier[];
  updated_hlc: string;
}

export type StockMovementType = 'USAGE' | 'RESTOCK' | 'REVISION' | 'WASTE' | 'VOID_RETURN';

export interface StockMovement {
  id: string;
  store_id: string;
  product_id: string;
  product_name: string | null;
  variant_id: string | null;
  user_id: string;
  user_name: string | null;
  movement_type: StockMovementType;
  qty_delta: number;
  stock_after: number;
  reference_id: string | null;
  note: string;
  created_at: string;
}

export interface Customer {
  id: string;
  store_id: string;
  customer_code: string;
  name: string;
  phone: string;
  address: string;
  photo_path: string | null;
  total_transactions: number;
  total_spent: number;
}

export interface PaymentMethod {
  id: string;
  store_id: string;
  name: string;
  kind: 'CASH' | 'QRIS' | 'TRANSFER' | 'EWALLET' | 'CREDIT';
  is_active: boolean;
  sort_order: number;
}

export type TransactionStatus = 'COMPLETED' | 'PARTIAL' | 'UNPAID' | 'CANCELLED';

export interface TransactionItem {
  id: string;
  transaction_id: string;
  product_id: string;
  variant_id: string | null;
  product_name: string;
  unit: string;
  qty: number;
  cost_price: number | null;
  unit_price: number;
  is_wholesale: boolean;
  discount_amount: number;
  subtotal: number;
}

export interface TransactionPayment {
  id: string;
  transaction_id: string;
  payment_method_id: string;
  payment_method_name: string;
  amount: number;
  reference_no: string;
  paid_at: string;
}

export interface Transaction {
  id: string;
  store_id: string;
  receipt_no: string;
  queue_number: number;
  device_id: string;
  shift_id: string | null;
  cashier_id: string;
  cashier_name: string;
  customer_id: string | null;
  customer_name: string | null;
  status: TransactionStatus;
  total_items: number;
  subtotal: number;
  discount_amount: number;
  tax_amount: number;
  total_amount: number;
  total_cost: number | null;
  profit: number | null;
  paid_amount: number;
  change_amount: number;
  primary_payment: string;
  cancel_reason: string | null;
  transacted_at: string;
  items: TransactionItem[];
  payments: TransactionPayment[];
}

export interface TransactionStatusCounts {
  completed: number;
  partial: number;
  unpaid: number;
  cancelled: number;
}

export type ExpenseCategory =
  | 'Operasional Toko'
  | 'Listrik, Air & Sewa'
  | 'Gaji & Tunjangan'
  | 'Ekspedisi & Ongkir'
  | 'Pembelian Bahan/Kemasan'
  | 'Pajak & Retribusi'
  | 'Lainnya';

export interface Expense {
  id: string;
  store_id: string;
  user_id: string;
  user_name: string | null;
  name: string;
  category?: ExpenseCategory;
  is_tax_deductible?: boolean;
  amount: number;
  expense_date: string;
  note: string;
  created_at: string;
}

export type TaxScheme = 'UMKM_OP' | 'UMKM_BADAN' | 'PKP_UMUM';

export interface TaxProfile {
  store_id: string;
  tax_scheme: TaxScheme;
  npwp: string;
  nitku: string;
  taxpayer_name: string;
  is_pkp: boolean;
  umkm_start_year: number;
  use_pmk131_dpp: boolean;
  updated_at: string;
}

export interface TaxMonthlyPayment {
  id: string;
  fiscal_year: number;
  fiscal_month: number; // 1..12
  tax_kind: 'PPH_FINAL_UMKM' | 'PPN_MASA';
  kap_code: string;
  kjs_code: string;
  billing_code: string;
  ntpn: string;
  paid_amount: number;
  paid_at: string | null;
  status: 'UNPAID' | 'PAID' | 'EXEMPT';
  notes: string;
}

export interface TaxInputVat {
  id: string;
  invoice_no: string;
  supplier_name: string;
  supplier_npwp: string;
  invoice_date: string;
  dpp_amount: number;
  vat_amount: number;
  is_creditable: boolean;
  notes: string;
}

export interface MonthlyTaxRow {
  month: number;
  month_label: string;
  tx_count: number;
  gross_turnover: number;
  cumulative_turnover: number;
  exempt_portion: number;
  taxable_turnover: number;
  pph_final_due: number;
  vat_dpp_nilai_lain: number;
  vat_output: number;
  vat_input: number;
  vat_net_payable: number;
  due_date_pph: string;
  due_date_ppn: string;
  payment: TaxMonthlyPayment | null;
}

export interface ParkedCart {
  id: string;
  label: string;
  customer_id: string | null;
  order_discount: number;
  items: Array<{
    key: string;
    product_id: string;
    variant_id: string | null;
    product_name: string;
    unit: string;
    qty: number;
    base_price: number;
    unit_price: number;
    is_wholesale: boolean;
    line_discount: number;
    wholesale_tiers: WholesaleTier[];
  }>;
  parked_at: string;
}

export interface ShippingLabel {
  id: string;
  store_id: string;
  transaction_id: string | null;
  courier_name: string;
  awb_number: string;
  recipient_name: string;
  notes: string;
  printed_by: string;
  created_at: string;
}

export interface DashboardSummary {
  store: Store;
  today_sales: number;
  today_profit: number | null;
  today_transactions: number;
  pending_sync_count: number;
  negative_stock_alerts: number;
  active_shift: Shift | null;
}

export interface SyncCycleReport {
  online: boolean;
  pushed_count: number;
  rejected_count: number;
  pulled_count: number;
  pending_remaining: number;
  negative_stock_warnings: string[];
  error: string | null;
}

export interface FullReportsBundle {
  daily_series: Array<{ date: string; sales: number; profit: number | null; transactions: number }>;
  top_products: Array<{
    product_id: string;
    product_name: string;
    unit: string;
    total_qty: number;
    total_revenue: number;
    total_profit: number | null;
  }>;
  cashier_performance: Array<{
    user_id: string;
    full_name: string;
    role: string;
    shift_count: number;
    tx_count: number;
    total_sales: number;
  }>;
  payment_methods: Array<{ method_name: string; tx_count: number; total_amount: number }>;
  category_distribution: Array<{
    category_name: string;
    product_count: number;
    total_stock_value: number | null;
  }>;
  total_sales: number;
  total_expenses: number;
  total_profit: number | null;
  net_income: number | null;
  total_stock_valuation: number | null;
  total_transactions: number;
}

export interface ProductQuery {
  search?: string;
  category_id?: string | null;
  favorites_only?: boolean;
  tracked_stock_only?: boolean;
  wholesale_filter?: 'all' | 'has_tiers' | 'no_tiers';
  sort_by?: 'name_asc' | 'name_desc' | 'stock_asc' | 'stock_desc';
}

export interface UpsertProductInput {
  id?: string | null;
  category_id?: string | null;
  sku_code?: string | null;
  name: string;
  barcode?: string | null;
  barcode_type?: string;
  photo_path?: string | null;
  unit: string;
  has_variants: boolean;
  track_stock: boolean;
  stock_qty: number;
  min_stock_alert?: number;
  cost_price: number;
  sell_price: number;
  is_favorite?: boolean;
  variants?: Array<{
    id?: string | null;
    variant_name: string;
    barcode?: string | null;
    unit: string;
    stock_qty: number;
    cost_price: number;
    sell_price: number;
  }>;
}

export interface CheckoutPaymentLeg {
  payment_method_id: string;
  amount: number;
  reference_no?: string;
}

export interface CheckoutRequest {
  customer_id?: string | null;
  shift_id?: string | null;
  items: Array<{
    product_id: string;
    variant_id?: string | null;
    qty: number;
    line_discount?: number;
  }>;
  order_discount?: number;
  payment_method_id: string;
  paid_amount: number;
  payment_reference?: string;
  payments?: CheckoutPaymentLeg[];
  discount_override_pin?: string;
  discount_approval_id?: string;
}

export type DiagnosticLevel = 'INFO' | 'WARN' | 'ERROR' | 'MISMATCH';

export type DiagnosticLayer =
  | 'TRANSPORT'
  | 'IPC_ENTERPRISE'
  | 'IPC_TAX'
  | 'HARDWARE'
  | 'UI_RUNTIME'
  | 'HEALTH_CHECK';

export interface DiagnosticLogInput {
  id?: string;
  trace_id: string;
  timestamp?: string;
  layer: DiagnosticLayer;
  action: string;
  level: DiagnosticLevel;
  status_code: string;
  duration_ms?: number | null;
  ui_route?: string | null;
  user_id?: string | null;
  user_role?: string | null;
  request_json?: string | null;
  response_json?: string | null;
  error_message?: string | null;
  visual_expected?: string | null;
  backend_actual?: string | null;
}

export interface DiagnosticLogRecord {
  id: string;
  trace_id: string;
  timestamp: string;
  layer: DiagnosticLayer;
  action: string;
  level: DiagnosticLevel;
  status_code: string;
  duration_ms: number | null;
  ui_route: string | null;
  user_id: string | null;
  user_role: string | null;
  request_json: string | null;
  response_json: string | null;
  error_message: string | null;
  visual_expected: string | null;
  backend_actual: string | null;
}

export interface DiagnosticLogQuery {
  level?: string | null;
  layer?: string | null;
  user_role?: string | null;
  status_code?: string | null;
  min_duration_ms?: number | null;
  search?: string | null;
  limit?: number | null;
}

export interface DiagnosticSummary {
  total_count: number;
  mismatch_count: number;
  error_count: number;
  warn_count: number;
  slow_count: number;
  avg_duration_ms: number;
  outbox_pending: number;
  dead_letter_count: number;
}

export interface HealthCheckItem {
  name: string;
  status: 'PASS' | 'WARN' | 'FAIL';
  duration_ms: number;
  detail: string;
}

export interface BackendHealthReport {
  overall_status: 'PASS' | 'WARN' | 'FAIL';
  checked_at: string;
  checks: HealthCheckItem[];
}
