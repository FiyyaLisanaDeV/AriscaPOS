-- ============================================================================
-- MIGRATION 0009: DEV ROLE & SYSTEM DIAGNOSTICS LOG CENTER
-- ============================================================================

PRAGMA foreign_keys = OFF;

-- 1. Expand roles.code CHECK constraint to support DEV
CREATE TABLE roles_v9 (
    code             TEXT PRIMARY KEY CHECK (code IN ('KASIR', 'ADMIN_STOK', 'ADMIN_KEUANGAN', 'OWNER', 'DEV')),
    display_name     TEXT NOT NULL,
    module_scope     TEXT NOT NULL,
    is_read_only     INTEGER NOT NULL DEFAULT 0,
    max_discount_bps INTEGER NOT NULL DEFAULT 0
);

INSERT INTO roles_v9 (code, display_name, module_scope, is_read_only, max_discount_bps)
SELECT code, display_name, module_scope, is_read_only, max_discount_bps
FROM roles;

DROP TABLE roles;
ALTER TABLE roles_v9 RENAME TO roles;

INSERT OR IGNORE INTO roles (code, display_name, module_scope, is_read_only, max_discount_bps)
VALUES ('DEV', 'Developer (System Diagnostics)', 'ALL', 0, 10000);

-- 2. Expand users.role CHECK constraint to support DEV
CREATE TABLE users_v9 (
    id               TEXT PRIMARY KEY,
    store_id         TEXT NOT NULL REFERENCES stores(id),
    username         TEXT NOT NULL UNIQUE,
    full_name        TEXT NOT NULL,
    role             TEXT NOT NULL CHECK (role IN ('OWNER', 'MANAGER', 'KASIR', 'ADMIN_STOK', 'ADMIN_KEUANGAN', 'DEV')),
    password_hash    TEXT NOT NULL,
    pin_hash         TEXT,
    permissions_json TEXT NOT NULL DEFAULT '{}',
    is_active        INTEGER NOT NULL DEFAULT 1,
    updated_hlc      TEXT NOT NULL,
    created_at       TEXT NOT NULL,
    updated_at       TEXT NOT NULL
);

INSERT INTO users_v9 (id, store_id, username, full_name, role, password_hash, pin_hash, permissions_json, is_active, updated_hlc, created_at, updated_at)
SELECT id, store_id, username, full_name, role, password_hash, pin_hash, permissions_json, is_active, updated_hlc, created_at, updated_at
FROM users;

DROP TABLE users;
ALTER TABLE users_v9 RENAME TO users;

PRAGMA foreign_keys = ON;

-- 3. System Diagnostic Logs Table
CREATE TABLE IF NOT EXISTS system_diagnostic_logs (
    id              TEXT PRIMARY KEY,
    store_id        TEXT NOT NULL,
    trace_id        TEXT NOT NULL,
    timestamp       TEXT NOT NULL,
    level           TEXT NOT NULL CHECK (level IN ('INFO', 'WARN', 'ERROR', 'MISMATCH')),
    layer           TEXT NOT NULL CHECK (layer IN ('IPC_CORE', 'IPC_ENTERPRISE', 'IPC_TAX', 'WEB_OFFLINE', 'HARDWARE', 'ANDROID_BRIDGE', 'SYNC_WORKER', 'UI_RUNTIME', 'HEALTH_CHECK')),
    action_name     TEXT NOT NULL,
    ui_route        TEXT NOT NULL DEFAULT '',
    user_id         TEXT,
    user_role       TEXT,
    duration_ms     INTEGER NOT NULL DEFAULT 0,
    status_code     TEXT NOT NULL,
    request_json    TEXT NOT NULL DEFAULT '{}',
    response_json   TEXT NOT NULL DEFAULT '{}',
    anomaly_detail  TEXT
);
CREATE INDEX IF NOT EXISTS idx_diag_logs_ts ON system_diagnostic_logs(store_id, timestamp DESC);
CREATE INDEX IF NOT EXISTS idx_diag_logs_level ON system_diagnostic_logs(store_id, level, timestamp DESC);
CREATE INDEX IF NOT EXISTS idx_diag_logs_status ON system_diagnostic_logs(store_id, status_code, timestamp DESC);
