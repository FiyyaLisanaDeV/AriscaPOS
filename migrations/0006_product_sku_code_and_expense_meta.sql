-- ============================================================================
-- MIGRATION 0006: EXTENDED STRICT ROLES, PRODUCT SKU CODE & EXPENSE METADATA
-- Brings native SQLite schema to 100% parity with KASMINI STOK v2.4.0 Web/Android.
-- ============================================================================

-- 1. Expand users.role CHECK constraint to support ADMIN_STOK & ADMIN_KEUANGAN
PRAGMA foreign_keys = OFF;

CREATE TABLE users_v6 (
    id               TEXT PRIMARY KEY,
    store_id         TEXT NOT NULL REFERENCES stores(id),
    username         TEXT NOT NULL UNIQUE,
    full_name        TEXT NOT NULL,
    role             TEXT NOT NULL CHECK (role IN ('OWNER', 'MANAGER', 'KASIR', 'ADMIN_STOK', 'ADMIN_KEUANGAN')),
    password_hash    TEXT NOT NULL,
    pin_hash         TEXT,
    permissions_json TEXT NOT NULL DEFAULT '{}',
    is_active        INTEGER NOT NULL DEFAULT 1,
    updated_hlc      TEXT NOT NULL,
    created_at       TEXT NOT NULL,
    updated_at       TEXT NOT NULL
);

INSERT INTO users_v6 (id, store_id, username, full_name, role, password_hash, pin_hash, permissions_json, is_active, updated_hlc, created_at, updated_at)
SELECT id, store_id, username, full_name, role, password_hash, pin_hash, permissions_json, is_active, updated_hlc, created_at, updated_at
FROM users;

DROP TABLE users;
ALTER TABLE users_v6 RENAME TO users;

PRAGMA foreign_keys = ON;

-- 2. Add internal product SKU code (e.g., BRG-001) for instant cashier lookup
ALTER TABLE products ADD COLUMN sku_code TEXT;

UPDATE products
SET sku_code = (
    SELECT 'BRG-' || printf('%03d', rn)
    FROM (
        SELECT id AS pid, ROW_NUMBER() OVER (PARTITION BY store_id ORDER BY created_at ASC, id ASC) AS rn
        FROM products
    ) numbered
    WHERE numbered.pid = products.id
)
WHERE sku_code IS NULL OR TRIM(sku_code) = '';

CREATE INDEX IF NOT EXISTS idx_products_sku_code
    ON products(store_id, sku_code)
    WHERE sku_code IS NOT NULL AND deleted_at IS NULL;

-- 3. Add expense category & fiscal tax-deductibility metadata
ALTER TABLE expenses ADD COLUMN category TEXT NOT NULL DEFAULT 'Operasional Toko';
ALTER TABLE expenses ADD COLUMN is_tax_deductible INTEGER NOT NULL DEFAULT 1;
