-- ============================================================================
-- MIGRATION 0007: PRODUCTION HARDENING — KV STATE & SYNC CONFIG PERSISTENCE
-- ============================================================================

CREATE TABLE IF NOT EXISTS app_kv_state (
    store_id            TEXT NOT NULL REFERENCES stores(id),
    key                 TEXT NOT NULL,
    value_json          TEXT NOT NULL,
    updated_at          TEXT NOT NULL DEFAULT (datetime('now')),
    PRIMARY KEY (store_id, key)
);
