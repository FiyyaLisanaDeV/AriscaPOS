-- ============================================================================
-- MIGRATION 0004: ENTERPRISE STRICT RBAC, DYNAMIC COSTING & ANTI-FRAUD SCHEMA
-- ============================================================================
PRAGMA foreign_keys = ON;

-- 1. MASTER ROLES (4 Peran Independen Ketat)
CREATE TABLE IF NOT EXISTS roles (
    code             TEXT PRIMARY KEY CHECK (code IN ('KASIR', 'ADMIN_STOK', 'ADMIN_KEUANGAN', 'OWNER')),
    display_name     TEXT NOT NULL,
    module_scope     TEXT NOT NULL,
    is_read_only     INTEGER NOT NULL DEFAULT 0,
    max_discount_bps INTEGER NOT NULL DEFAULT 0
);

INSERT OR IGNORE INTO roles (code, display_name, module_scope, is_read_only, max_discount_bps) VALUES
    ('KASIR',          'Kasir (Operasi Penjualan)',   'SALES',      0, 500),
    ('ADMIN_STOK',     'Admin Gudang / Stok',         'STOCK',      0, 0),
    ('ADMIN_KEUANGAN', 'Admin Keuangan (Read-Only)',  'FINANCE_RO', 1, 0),
    ('OWNER',          'Owner (Superuser)',           'ALL',        0, 10000);

-- 2. DYNAMIC COSTING / PRICING RULES (Eksklusif Owner)
CREATE TABLE IF NOT EXISTS costing_rules (
    id                   TEXT PRIMARY KEY,
    store_id             TEXT NOT NULL REFERENCES stores(id),
    name                 TEXT NOT NULL,
    scope_type           TEXT NOT NULL CHECK (scope_type IN ('GLOBAL', 'CATEGORY', 'UNIT', 'CATEGORY_UNIT', 'PRODUCT', 'VARIANT')),
    category_id          TEXT REFERENCES categories(id) ON DELETE CASCADE,
    unit_name            TEXT,
    product_id           TEXT REFERENCES products(id) ON DELETE CASCADE,
    variant_name         TEXT,
    min_qty              REAL NOT NULL DEFAULT 1.0,
    pricing_model        TEXT NOT NULL CHECK (pricing_model IN ('PERCENTAGE_MARKUP', 'FIXED_MARGIN_RP', 'TARGET_GROSS_MARGIN_PCT')),
    value_num            INTEGER NOT NULL,
    min_margin_floor_bps INTEGER NOT NULL DEFAULT 500,
    rounding_step_rp     INTEGER NOT NULL DEFAULT 100,
    priority             INTEGER NOT NULL DEFAULT 100,
    is_active            INTEGER NOT NULL DEFAULT 1,
    created_by           TEXT NOT NULL,
    created_at           TEXT NOT NULL,
    updated_at           TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_costing_rules_lookup
    ON costing_rules(store_id, is_active, scope_type, category_id, unit_name);

-- 3. IMMUTABLE AUDIT LOGS (Append-Only + SHA-256 Hash Chaining)
CREATE TABLE IF NOT EXISTS audit_logs (
    seq_id       INTEGER PRIMARY KEY AUTOINCREMENT,
    id           TEXT NOT NULL UNIQUE,
    store_id     TEXT NOT NULL,
    user_id      TEXT NOT NULL,
    user_role    TEXT NOT NULL,
    module       TEXT NOT NULL CHECK (module IN ('AUTH', 'SALES', 'STOCK', 'FINANCE', 'OWNER', 'SYSTEM')),
    action       TEXT NOT NULL,
    entity_type  TEXT NOT NULL,
    entity_id    TEXT NOT NULL,
    reason_code  TEXT,
    old_value    TEXT,
    new_value    TEXT,
    ip_address   TEXT NOT NULL DEFAULT '127.0.0.1',
    device_id    TEXT NOT NULL,
    timestamp    TEXT NOT NULL,
    prev_hash    TEXT NOT NULL,
    row_hash     TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_audit_module_ts ON audit_logs(module, timestamp DESC);
CREATE INDEX IF NOT EXISTS idx_audit_user_ts   ON audit_logs(user_id, timestamp DESC);

-- Database-level immutability: block UPDATE and DELETE unconditionally on audit_logs
CREATE TRIGGER IF NOT EXISTS trg_audit_logs_immutable_update
BEFORE UPDATE ON audit_logs
BEGIN
    SELECT RAISE(ABORT, 'SECURITY VIOLATION: audit_logs bersifat immutable (append-only) dan tidak boleh diubah.');
END;

CREATE TRIGGER IF NOT EXISTS trg_audit_logs_immutable_delete
BEFORE DELETE ON audit_logs
BEGIN
    SELECT RAISE(ABORT, 'SECURITY VIOLATION: audit_logs bersifat immutable (append-only) dan tidak boleh dihapus.');
END;

-- Anti-Fraud Stock Immutability: block UPDATE and DELETE on stock_movements
CREATE TRIGGER IF NOT EXISTS trg_stock_movements_no_update
BEFORE UPDATE ON stock_movements
BEGIN
    SELECT RAISE(ABORT, 'SECURITY VIOLATION: riwayat stock_movements tidak boleh dimodifikasi.');
END;

CREATE TRIGGER IF NOT EXISTS trg_stock_movements_no_delete
BEFORE DELETE ON stock_movements
BEGIN
    SELECT RAISE(ABORT, 'SECURITY VIOLATION: riwayat stock_movements tidak boleh dihapus.');
END;

-- 4. SHIFT RECONCILIATIONS (Blind Shift Closing & Discrepancy Tracking)
CREATE TABLE IF NOT EXISTS shift_reconciliations (
    id                   TEXT PRIMARY KEY,
    store_id             TEXT NOT NULL REFERENCES stores(id),
    cashier_id           TEXT NOT NULL,
    cashier_name         TEXT NOT NULL,
    device_id            TEXT NOT NULL,
    opened_at            TEXT NOT NULL,
    closed_at            TEXT,
    opening_cash         INTEGER NOT NULL,
    actual_physical_cash INTEGER,
    expected_system_cash INTEGER,
    discrepancy_amount   INTEGER,
    discrepancy_status   TEXT NOT NULL CHECK (discrepancy_status IN ('OPEN', 'BALANCED', 'OVERAGE', 'SHORTAGE')) DEFAULT 'OPEN',
    void_count           INTEGER NOT NULL DEFAULT 0,
    discount_total       INTEGER NOT NULL DEFAULT 0,
    no_sale_drawer_opens INTEGER NOT NULL DEFAULT 0,
    closing_notes        TEXT NOT NULL DEFAULT '',
    reviewed_by_owner    TEXT,
    reviewed_at          TEXT
);
CREATE INDEX IF NOT EXISTS idx_shift_recon_cashier ON shift_reconciliations(cashier_id, opened_at DESC);

-- 5. APPROVAL REQUESTS (Interception & Owner Authorization Workflow)
CREATE TABLE IF NOT EXISTS approval_requests (
    id                TEXT PRIMARY KEY,
    store_id          TEXT NOT NULL REFERENCES stores(id),
    requester_id      TEXT NOT NULL,
    requester_name    TEXT NOT NULL,
    module            TEXT NOT NULL CHECK (module IN ('SALES', 'STOCK')),
    action_type       TEXT NOT NULL CHECK (action_type IN ('VOID_TRANSACTION', 'DISCOUNT_OVERRIDE', 'PRICE_OVERRIDE', 'LARGE_STOCK_WASTE')),
    reference_id      TEXT NOT NULL,
    requested_payload TEXT NOT NULL,
    reason_code       TEXT NOT NULL,
    reason_note       TEXT NOT NULL DEFAULT '',
    status            TEXT NOT NULL CHECK (status IN ('PENDING', 'APPROVED', 'REJECTED', 'EXPIRED')) DEFAULT 'PENDING',
    approval_channel  TEXT CHECK (approval_channel IN ('LOCAL_PIN', 'REMOTE_OWNER')),
    approver_id       TEXT,
    decision_note     TEXT,
    requested_at      TEXT NOT NULL,
    resolved_at       TEXT,
    expires_at        TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_approvals_pending ON approval_requests(store_id, status, requested_at DESC);

-- 6. ANOMALY FLAGS (Background Fraud Detection Output)
CREATE TABLE IF NOT EXISTS anomaly_flags (
    id              TEXT PRIMARY KEY,
    store_id        TEXT NOT NULL REFERENCES stores(id),
    rule_code       TEXT NOT NULL CHECK (rule_code IN (
                        'LATE_SHIFT_VOID_SPIKE',
                        'OFF_PEAK_DISCOUNT_ABUSE',
                        'CASH_DRAWER_SHORTAGE',
                        'SWEETHEARTING_CART_ABORT',
                        'UNAUTHORIZED_IPC_PROBE'
                    )),
    severity        TEXT NOT NULL CHECK (severity IN ('LOW', 'MEDIUM', 'HIGH', 'CRITICAL')),
    suspect_user_id TEXT,
    suspect_name    TEXT,
    reference_id    TEXT,
    summary         TEXT NOT NULL,
    evidence_json   TEXT NOT NULL,
    status          TEXT NOT NULL CHECK (status IN ('OPEN', 'INVESTIGATING', 'DISMISSED', 'CONFIRMED_FRAUD')) DEFAULT 'OPEN',
    detected_at     TEXT NOT NULL,
    resolved_by     TEXT,
    resolved_at     TEXT
);
CREATE INDEX IF NOT EXISTS idx_anomalies_status ON anomaly_flags(store_id, status, severity, detected_at DESC);

-- 7. ENTERPRISE USERS VIEW/EXTENSION TABLE (Supports 4 strict roles cleanly alongside legacy users)
CREATE TABLE IF NOT EXISTS enterprise_users (
    id               TEXT PRIMARY KEY,
    store_id         TEXT NOT NULL REFERENCES stores(id),
    username         TEXT NOT NULL UNIQUE,
    full_name        TEXT NOT NULL,
    role_code        TEXT NOT NULL REFERENCES roles(code),
    password_hash    TEXT NOT NULL,
    pin_hash         TEXT,
    is_active        INTEGER NOT NULL DEFAULT 1,
    created_at       TEXT NOT NULL,
    updated_at       TEXT NOT NULL
);

-- 8. ENTERPRISE SALES HOLD TABLE (Stores transactions intercepted for Owner approval)
CREATE TABLE IF NOT EXISTS held_sales (
    id               TEXT PRIMARY KEY,
    store_id         TEXT NOT NULL REFERENCES stores(id),
    shift_id         TEXT REFERENCES shift_reconciliations(id),
    cashier_id       TEXT NOT NULL,
    cashier_name     TEXT NOT NULL,
    approval_id      TEXT NOT NULL REFERENCES approval_requests(id),
    payload_json     TEXT NOT NULL,
    subtotal         INTEGER NOT NULL,
    discount_amount  INTEGER NOT NULL,
    discount_bps     INTEGER NOT NULL,
    total_amount     INTEGER NOT NULL,
    status           TEXT NOT NULL CHECK (status IN ('ON_HOLD_APPROVAL', 'COMPLETED', 'REJECTED')) DEFAULT 'ON_HOLD_APPROVAL',
    created_at       TEXT NOT NULL,
    resolved_at      TEXT
);

-- 9. STOCK ADJUSTMENT REASON LOGS (Links stock_movements to mandatory reason_code)
CREATE TABLE IF NOT EXISTS stock_adjustment_reasons (
    movement_id      TEXT PRIMARY KEY REFERENCES stock_movements(id),
    reason_code      TEXT NOT NULL CHECK (reason_code IN (
                        'SUPPLIER_IN',
                        'OPNAME_SURPLUS',
                        'OPNAME_MISSING',
                        'DAMAGED',
                        'EXPIRED',
                        'RETURN_VENDOR',
                        'SALE_USAGE',
                        'VOID_RETURN'
                    )),
    approved_by      TEXT,
    created_at       TEXT NOT NULL
);
