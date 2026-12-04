-- ============================================================================
-- MIGRATION 0005: STORE TAX REPORTING ASSISTANT (PP 55/2022 & PMK 131/2024)
-- & EXPENSE CATEGORIZATION FOR FISCAL REPORTING
-- ============================================================================

CREATE TABLE IF NOT EXISTS tax_profiles (
    store_id            TEXT PRIMARY KEY REFERENCES stores(id),
    tax_scheme          TEXT NOT NULL DEFAULT 'UMKM_OP'
                        CHECK (tax_scheme IN ('UMKM_OP','UMKM_BADAN','PKP_UMUM')),
    npwp                TEXT NOT NULL DEFAULT '',
    nitku               TEXT NOT NULL DEFAULT '',
    taxpayer_name       TEXT NOT NULL DEFAULT '',
    is_pkp              INTEGER NOT NULL DEFAULT 0,
    umkm_start_year     INTEGER NOT NULL DEFAULT 2024,
    use_pmk131_dpp      INTEGER NOT NULL DEFAULT 1,
    updated_at          TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS tax_monthly_payments (
    id                  TEXT PRIMARY KEY,
    store_id            TEXT NOT NULL REFERENCES stores(id),
    fiscal_year         INTEGER NOT NULL,
    fiscal_month        INTEGER NOT NULL CHECK (fiscal_month BETWEEN 1 AND 12),
    tax_kind            TEXT NOT NULL CHECK (tax_kind IN ('PPH_FINAL_UMKM','PPN_MASA')),
    kap_code            TEXT NOT NULL DEFAULT '411128',
    kjs_code            TEXT NOT NULL DEFAULT '420',
    billing_code        TEXT NOT NULL DEFAULT '',
    ntpn                TEXT NOT NULL DEFAULT '',
    paid_amount         INTEGER NOT NULL DEFAULT 0,
    paid_at             TEXT,
    status              TEXT NOT NULL DEFAULT 'UNPAID' CHECK (status IN ('UNPAID','PAID','EXEMPT')),
    notes               TEXT NOT NULL DEFAULT '',
    updated_at          TEXT NOT NULL DEFAULT (datetime('now')),
    UNIQUE(store_id, fiscal_year, fiscal_month, tax_kind)
);

CREATE TABLE IF NOT EXISTS tax_input_vat (
    id                  TEXT PRIMARY KEY,
    store_id            TEXT NOT NULL REFERENCES stores(id),
    invoice_no          TEXT NOT NULL,
    supplier_name       TEXT NOT NULL,
    supplier_npwp       TEXT NOT NULL DEFAULT '',
    invoice_date        TEXT NOT NULL,
    dpp_amount          INTEGER NOT NULL DEFAULT 0,
    vat_amount          INTEGER NOT NULL DEFAULT 0,
    is_creditable       INTEGER NOT NULL DEFAULT 1,
    notes               TEXT NOT NULL DEFAULT '',
    created_at          TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_tax_payments_period ON tax_monthly_payments(store_id, fiscal_year, fiscal_month);
CREATE INDEX IF NOT EXISTS idx_tax_input_vat_date ON tax_input_vat(store_id, invoice_date);
