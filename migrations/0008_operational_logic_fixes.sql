-- ============================================================================
-- MIGRATION 0008: OPERATIONAL LOGIC HARDENING (SHIFT PAYMENT TRACKING)
-- ============================================================================
PRAGMA foreign_keys = ON;

ALTER TABLE transaction_payments ADD COLUMN shift_id TEXT REFERENCES shifts(id);
CREATE INDEX IF NOT EXISTS idx_tx_payments_shift ON transaction_payments(shift_id);
CREATE INDEX IF NOT EXISTS idx_tx_payments_paid_at ON transaction_payments(paid_at);
