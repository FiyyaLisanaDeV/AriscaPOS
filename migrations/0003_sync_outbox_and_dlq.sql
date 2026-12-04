-- Offline-First Synchronization Engine: Transactional Outbox, Sync Cursor & Dead-Letter Queue

CREATE TABLE IF NOT EXISTS outbox_events (
    event_id        TEXT PRIMARY KEY,
    aggregate_type  TEXT NOT NULL,
    aggregate_id    TEXT NOT NULL,
    event_type      TEXT NOT NULL,
    payload_json    TEXT NOT NULL,
    hlc_ts          TEXT NOT NULL,
    device_id       TEXT NOT NULL,
    status          TEXT NOT NULL CHECK (status IN ('PENDING', 'SYNCING', 'SYNCED')) DEFAULT 'PENDING',
    retry_count     INTEGER NOT NULL DEFAULT 0,
    last_error      TEXT,
    created_at      TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_outbox_pending ON outbox_events(status, event_id ASC);

CREATE TABLE IF NOT EXISTS sync_state (
    key             TEXT PRIMARY KEY,
    value           TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS dead_letter_events (
    event_id        TEXT PRIMARY KEY,
    aggregate_type  TEXT NOT NULL,
    event_type      TEXT NOT NULL,
    payload_json    TEXT NOT NULL,
    error_code      TEXT NOT NULL,
    error_message   TEXT NOT NULL,
    failed_at       TEXT NOT NULL,
    resolved_at     TEXT
);

CREATE TABLE IF NOT EXISTS schema_migrations (
    version         TEXT PRIMARY KEY,
    applied_at      TEXT NOT NULL
);
