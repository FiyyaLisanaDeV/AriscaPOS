-- Kasmini POS Offline-First Core Schema (v1)
-- Monetary values are stored as INTEGER (full Rupiah, zero floating-point drift).
-- Entity IDs use ULID (time-sortable, collision-free offline IDs).

PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS stores (
    id              TEXT PRIMARY KEY,
    name            TEXT NOT NULL,
    address         TEXT NOT NULL DEFAULT '',
    phone           TEXT NOT NULL DEFAULT '',
    logo_path       TEXT,
    receipt_header  TEXT NOT NULL DEFAULT '',
    receipt_footer  TEXT NOT NULL DEFAULT 'Terima kasih telah berbelanja!',
    tax_rate_bps    INTEGER NOT NULL DEFAULT 0,
    allow_neg_stock INTEGER NOT NULL DEFAULT 1,
    updated_hlc     TEXT NOT NULL,
    created_at      TEXT NOT NULL,
    updated_at      TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS users (
    id               TEXT PRIMARY KEY,
    store_id         TEXT NOT NULL REFERENCES stores(id),
    username         TEXT NOT NULL UNIQUE,
    full_name        TEXT NOT NULL,
    role             TEXT NOT NULL CHECK (role IN ('OWNER', 'MANAGER', 'KASIR')),
    password_hash    TEXT NOT NULL,
    pin_hash         TEXT,
    permissions_json TEXT NOT NULL DEFAULT '{}',
    is_active        INTEGER NOT NULL DEFAULT 1,
    updated_hlc      TEXT NOT NULL,
    created_at       TEXT NOT NULL,
    updated_at       TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS shifts (
    id              TEXT PRIMARY KEY,
    store_id        TEXT NOT NULL REFERENCES stores(id),
    user_id         TEXT NOT NULL REFERENCES users(id),
    device_id       TEXT NOT NULL,
    opened_at       TEXT NOT NULL,
    closed_at       TEXT,
    opening_cash    INTEGER NOT NULL DEFAULT 0,
    closing_cash    INTEGER,
    expected_cash   INTEGER,
    notes           TEXT NOT NULL DEFAULT '',
    status          TEXT NOT NULL CHECK (status IN ('OPEN', 'CLOSED')) DEFAULT 'OPEN'
);

CREATE TABLE IF NOT EXISTS categories (
    id              TEXT PRIMARY KEY,
    store_id        TEXT NOT NULL REFERENCES stores(id),
    name            TEXT NOT NULL,
    initial_code    TEXT NOT NULL,
    deleted_at      TEXT,
    updated_hlc     TEXT NOT NULL,
    created_at      TEXT NOT NULL,
    updated_at      TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_categories_store ON categories(store_id) WHERE deleted_at IS NULL;

CREATE TABLE IF NOT EXISTS products (
    id              TEXT PRIMARY KEY,
    store_id        TEXT NOT NULL REFERENCES stores(id),
    category_id     TEXT REFERENCES categories(id) ON DELETE SET NULL,
    name            TEXT NOT NULL,
    barcode         TEXT,
    barcode_type    TEXT NOT NULL DEFAULT 'CODE128',
    photo_path      TEXT,
    unit            TEXT NOT NULL DEFAULT 'pcs',
    has_variants    INTEGER NOT NULL DEFAULT 0,
    track_stock     INTEGER NOT NULL DEFAULT 0,
    stock_qty       REAL NOT NULL DEFAULT 0,
    min_stock_alert REAL NOT NULL DEFAULT 0,
    cost_price      INTEGER NOT NULL DEFAULT 0,
    sell_price      INTEGER NOT NULL DEFAULT 0,
    is_favorite     INTEGER NOT NULL DEFAULT 0,
    deleted_at      TEXT,
    updated_hlc     TEXT NOT NULL,
    created_at      TEXT NOT NULL,
    updated_at      TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_products_barcode ON products(barcode) WHERE barcode IS NOT NULL AND deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_products_category ON products(category_id) WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_products_favorite ON products(is_favorite) WHERE is_favorite = 1 AND deleted_at IS NULL;

CREATE TABLE IF NOT EXISTS product_variants (
    id              TEXT PRIMARY KEY,
    product_id      TEXT NOT NULL REFERENCES products(id) ON DELETE CASCADE,
    variant_name    TEXT NOT NULL,
    barcode         TEXT,
    unit            TEXT NOT NULL DEFAULT 'pcs',
    stock_qty       REAL NOT NULL DEFAULT 0,
    cost_price      INTEGER NOT NULL DEFAULT 0,
    sell_price      INTEGER NOT NULL DEFAULT 0,
    deleted_at      TEXT,
    updated_hlc     TEXT NOT NULL,
    created_at      TEXT NOT NULL,
    updated_at      TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_variants_product ON product_variants(product_id) WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_variants_barcode ON product_variants(barcode) WHERE barcode IS NOT NULL AND deleted_at IS NULL;

CREATE TABLE IF NOT EXISTS wholesale_prices (
    id              TEXT PRIMARY KEY,
    product_id      TEXT NOT NULL REFERENCES products(id) ON DELETE CASCADE,
    variant_id      TEXT REFERENCES product_variants(id) ON DELETE CASCADE,
    min_qty         REAL NOT NULL,
    wholesale_price INTEGER NOT NULL,
    deleted_at      TEXT,
    updated_hlc     TEXT NOT NULL,
    created_at      TEXT NOT NULL,
    updated_at      TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_wholesale_lookup ON wholesale_prices(product_id, variant_id, min_qty) WHERE deleted_at IS NULL;

CREATE TABLE IF NOT EXISTS stock_movements (
    id              TEXT PRIMARY KEY,
    store_id        TEXT NOT NULL REFERENCES stores(id),
    product_id      TEXT NOT NULL REFERENCES products(id),
    variant_id      TEXT REFERENCES product_variants(id),
    user_id         TEXT NOT NULL REFERENCES users(id),
    movement_type   TEXT NOT NULL CHECK (movement_type IN ('USAGE', 'RESTOCK', 'REVISION', 'WASTE', 'VOID_RETURN')),
    qty_delta       REAL NOT NULL,
    stock_after     REAL NOT NULL,
    reference_id    TEXT,
    note            TEXT NOT NULL DEFAULT '',
    created_at      TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_stock_mov_prod_date ON stock_movements(product_id, created_at DESC);

CREATE TABLE IF NOT EXISTS customers (
    id              TEXT PRIMARY KEY,
    store_id        TEXT NOT NULL REFERENCES stores(id),
    customer_code   TEXT NOT NULL,
    name            TEXT NOT NULL,
    phone           TEXT NOT NULL DEFAULT '',
    address         TEXT NOT NULL DEFAULT '',
    photo_path      TEXT,
    deleted_at      TEXT,
    updated_hlc     TEXT NOT NULL,
    created_at      TEXT NOT NULL,
    updated_at      TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_customers_store ON customers(store_id) WHERE deleted_at IS NULL;

CREATE TABLE IF NOT EXISTS payment_methods (
    id              TEXT PRIMARY KEY,
    store_id        TEXT NOT NULL REFERENCES stores(id),
    name            TEXT NOT NULL,
    kind            TEXT NOT NULL CHECK (kind IN ('CASH', 'QRIS', 'TRANSFER', 'EWALLET', 'CREDIT')),
    is_active       INTEGER NOT NULL DEFAULT 1,
    sort_order      INTEGER NOT NULL DEFAULT 0,
    updated_hlc     TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS transactions (
    id              TEXT PRIMARY KEY,
    store_id        TEXT NOT NULL REFERENCES stores(id),
    receipt_no      TEXT NOT NULL UNIQUE,
    queue_number    INTEGER NOT NULL,
    device_id       TEXT NOT NULL,
    shift_id        TEXT REFERENCES shifts(id),
    cashier_id      TEXT NOT NULL REFERENCES users(id),
    customer_id     TEXT REFERENCES customers(id),
    status          TEXT NOT NULL CHECK (status IN ('COMPLETED', 'PARTIAL', 'UNPAID', 'CANCELLED')),
    total_items     INTEGER NOT NULL,
    subtotal        INTEGER NOT NULL,
    discount_amount INTEGER NOT NULL DEFAULT 0,
    tax_amount      INTEGER NOT NULL DEFAULT 0,
    total_amount    INTEGER NOT NULL,
    total_cost      INTEGER NOT NULL DEFAULT 0,
    paid_amount     INTEGER NOT NULL DEFAULT 0,
    change_amount   INTEGER NOT NULL DEFAULT 0,
    primary_payment TEXT NOT NULL DEFAULT 'Cash',
    cancel_reason   TEXT,
    deleted_at      TEXT,
    transacted_at   TEXT NOT NULL,
    created_at      TEXT NOT NULL,
    updated_at      TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_tx_status_date ON transactions(status, transacted_at DESC) WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_tx_cashier ON transactions(cashier_id, transacted_at DESC);
CREATE INDEX IF NOT EXISTS idx_tx_customer ON transactions(customer_id) WHERE customer_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS transaction_items (
    id              TEXT PRIMARY KEY,
    transaction_id  TEXT NOT NULL REFERENCES transactions(id) ON DELETE CASCADE,
    product_id      TEXT NOT NULL REFERENCES products(id),
    variant_id      TEXT REFERENCES product_variants(id),
    product_name    TEXT NOT NULL,
    unit            TEXT NOT NULL,
    qty             REAL NOT NULL,
    cost_price      INTEGER NOT NULL,
    unit_price      INTEGER NOT NULL,
    is_wholesale    INTEGER NOT NULL DEFAULT 0,
    discount_amount INTEGER NOT NULL DEFAULT 0,
    subtotal        INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_tx_items_tx ON transaction_items(transaction_id);

CREATE TABLE IF NOT EXISTS transaction_payments (
    id                TEXT PRIMARY KEY,
    transaction_id    TEXT NOT NULL REFERENCES transactions(id) ON DELETE CASCADE,
    payment_method_id TEXT NOT NULL REFERENCES payment_methods(id),
    amount            INTEGER NOT NULL,
    reference_no      TEXT NOT NULL DEFAULT '',
    paid_at           TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS expenses (
    id              TEXT PRIMARY KEY,
    store_id        TEXT NOT NULL REFERENCES stores(id),
    user_id         TEXT NOT NULL REFERENCES users(id),
    name            TEXT NOT NULL,
    amount          INTEGER NOT NULL,
    expense_date    TEXT NOT NULL,
    note            TEXT NOT NULL DEFAULT '',
    deleted_at      TEXT,
    updated_hlc     TEXT NOT NULL,
    created_at      TEXT NOT NULL,
    updated_at      TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_expenses_date ON expenses(expense_date DESC) WHERE deleted_at IS NULL;

CREATE TABLE IF NOT EXISTS shipping_labels (
    id              TEXT PRIMARY KEY,
    store_id        TEXT NOT NULL REFERENCES stores(id),
    transaction_id  TEXT REFERENCES transactions(id),
    courier_name    TEXT NOT NULL,
    awb_number      TEXT NOT NULL,
    recipient_name  TEXT NOT NULL,
    notes           TEXT NOT NULL DEFAULT '',
    printed_by      TEXT NOT NULL REFERENCES users(id),
    created_at      TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS app_settings (
    key             TEXT PRIMARY KEY,
    value_json      TEXT NOT NULL,
    updated_at      TEXT NOT NULL
);
