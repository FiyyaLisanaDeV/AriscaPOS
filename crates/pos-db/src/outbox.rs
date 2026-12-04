use crate::{Database, map_db_err};
use pos_core::DomainResult;
use pos_core::hlc::{new_ulid, next_hlc, now_iso, observe_remote_hlc};
use pos_core::models::{OutboxEvent, RejectedEvent, SyncDeltaEnvelope};
use rusqlite::{Transaction, params};
use serde::Serialize;

/// Atomically enqueues a domain event inside the caller's SQLite transaction.
/// Ensures 100% consistency between local state mutation and offline sync queue.
pub fn enqueue_event<T: Serialize>(
    tx: &Transaction<'_>,
    device_id: &str,
    aggregate_type: &str,
    aggregate_id: &str,
    event_type: &str,
    payload: &T,
) -> DomainResult<String> {
    let event_id = new_ulid();
    let hlc_ts = next_hlc(device_id);
    let payload_json = serde_json::to_string(payload)
        .map_err(|e| pos_core::DomainError::Internal(e.to_string()))?;

    tx.execute(
        "INSERT INTO outbox_events (event_id, aggregate_type, aggregate_id, event_type, payload_json, hlc_ts, device_id, status, retry_count, created_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, 'PENDING', 0, ?8)",
        params![
            event_id,
            aggregate_type,
            aggregate_id,
            event_type,
            payload_json,
            hlc_ts,
            device_id,
            now_iso()
        ],
    )
    .map_err(map_db_err)?;

    Ok(event_id)
}

impl Database {
    pub fn fetch_pending_outbox(&self, limit: i64) -> DomainResult<Vec<OutboxEvent>> {
        let conn = self.conn()?;
        let mut stmt = conn
            .prepare(
                "SELECT event_id, aggregate_type, aggregate_id, event_type, payload_json, hlc_ts, device_id, status, retry_count, last_error, created_at
                 FROM outbox_events
                 WHERE status = 'PENDING'
                 ORDER BY event_id ASC
                 LIMIT ?1",
            )
            .map_err(map_db_err)?;

        let rows = stmt
            .query_map(params![limit], |r| {
                Ok(OutboxEvent {
                    event_id: r.get(0)?,
                    aggregate_type: r.get(1)?,
                    aggregate_id: r.get(2)?,
                    event_type: r.get(3)?,
                    payload_json: r.get(4)?,
                    hlc_ts: r.get(5)?,
                    device_id: r.get(6)?,
                    status: r.get(7)?,
                    retry_count: r.get(8)?,
                    last_error: r.get(9)?,
                    created_at: r.get(10)?,
                })
            })
            .map_err(map_db_err)?;

        let mut list = Vec::new();
        for row in rows {
            list.push(row.map_err(map_db_err)?);
        }
        Ok(list)
    }

    pub fn count_pending_outbox(&self) -> DomainResult<i64> {
        let conn = self.conn()?;
        conn.query_row(
            "SELECT COUNT(1) FROM outbox_events WHERE status = 'PENDING'",
            [],
            |r| r.get(0),
        )
        .map_err(map_db_err)
    }

    pub fn mark_outbox_results(
        &self,
        acked_ids: &[String],
        rejected: &[RejectedEvent],
    ) -> DomainResult<()> {
        let mut conn = self.conn()?;
        let tx = conn.transaction().map_err(map_db_err)?;
        let now = now_iso();

        for id in acked_ids {
            tx.execute(
                "UPDATE outbox_events SET status = 'SYNCED' WHERE event_id = ?1",
                params![id],
            )
            .map_err(map_db_err)?;
        }

        // Move poison pills to dead_letter_events so they never block subsequent sales
        for rej in rejected {
            let row: Option<(String, String, String)> = tx
                .query_row(
                    "SELECT aggregate_type, event_type, payload_json FROM outbox_events WHERE event_id = ?1",
                    params![rej.event_id],
                    |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
                )
                .ok();

            if let Some((agg_type, ev_type, payload)) = row {
                tx.execute(
                    "INSERT OR REPLACE INTO dead_letter_events (event_id, aggregate_type, event_type, payload_json, error_code, error_message, failed_at)
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
                    params![
                        rej.event_id,
                        agg_type,
                        ev_type,
                        payload,
                        rej.error_code,
                        rej.error_message,
                        now
                    ],
                )
                .map_err(map_db_err)?;

                tx.execute(
                    "DELETE FROM outbox_events WHERE event_id = ?1",
                    params![rej.event_id],
                )
                .map_err(map_db_err)?;
            }
        }

        tx.execute(
            "INSERT OR REPLACE INTO sync_state(key, value) VALUES ('last_synced_at', ?1)",
            params![now],
        )
        .map_err(map_db_err)?;

        tx.commit().map_err(map_db_err)?;
        Ok(())
    }

    pub fn get_last_pull_seq(&self) -> DomainResult<i64> {
        let conn = self.conn()?;
        let val: String = conn
            .query_row(
                "SELECT value FROM sync_state WHERE key = 'last_pull_seq'",
                [],
                |r| r.get(0),
            )
            .unwrap_or_else(|_| "0".to_string());
        Ok(val.parse().unwrap_or(0))
    }

    /// Applies downstream deltas pulled from Head Office using deterministic HLC Last-Write-Wins.
    pub fn apply_pull_deltas(&self, latest_seq: i64, deltas: &[SyncDeltaEnvelope]) -> DomainResult<usize> {
        let mut conn = self.conn()?;
        let tx = conn.transaction().map_err(map_db_err)?;
        let mut applied = 0usize;
        let now = now_iso();

        for d in deltas {
            if d.device_id == self.device_id {
                continue;
            }
            observe_remote_hlc(&d.hlc_ts);
            let Ok(v) = serde_json::from_str::<serde_json::Value>(&d.payload_json) else {
                continue;
            };

            match (d.aggregate_type.as_str(), d.event_type.as_str()) {
                ("PRODUCT", "PRODUCT_UPSERTED") => {
                    let id = v["id"].as_str().unwrap_or_default();
                    if id.is_empty() {
                        continue;
                    }
                    let current_hlc: Option<String> = tx
                        .query_row("SELECT updated_hlc FROM products WHERE id = ?1", params![id], |r| r.get(0))
                        .ok();
                    if current_hlc.as_deref().map_or(true, |local| d.hlc_ts.as_str() > local) {
                        tx.execute(
                            "INSERT INTO products (id, store_id, category_id, name, sku_code, barcode, unit, has_variants, track_stock, stock_qty, min_stock_alert, cost_price, sell_price, is_favorite, updated_hlc, created_at, updated_at)
                             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?16)
                             ON CONFLICT(id) DO UPDATE SET
                                category_id = excluded.category_id,
                                name = excluded.name,
                                sku_code = COALESCE(excluded.sku_code, products.sku_code),
                                barcode = excluded.barcode,
                                unit = excluded.unit,
                                track_stock = excluded.track_stock,
                                stock_qty = excluded.stock_qty,
                                min_stock_alert = excluded.min_stock_alert,
                                sell_price = excluded.sell_price,
                                cost_price = excluded.cost_price,
                                is_favorite = excluded.is_favorite,
                                deleted_at = NULL,
                                updated_hlc = excluded.updated_hlc,
                                updated_at = excluded.updated_at",
                            params![
                                id,
                                v["store_id"].as_str().unwrap_or("01JPOSSTOREARISCAPLASTIK01"),
                                v["category_id"].as_str(),
                                v["name"].as_str().unwrap_or("Unnamed"),
                                v["sku_code"].as_str(),
                                v["barcode"].as_str(),
                                v["unit"].as_str().unwrap_or("pcs"),
                                v["has_variants"].as_bool().unwrap_or(false) as i64,
                                v["track_stock"].as_bool().unwrap_or(false) as i64,
                                v["stock_qty"].as_f64().unwrap_or(0.0),
                                v["min_stock_alert"].as_f64().unwrap_or(5.0),
                                v["cost_price"].as_i64().unwrap_or(0),
                                v["sell_price"].as_i64().unwrap_or(0),
                                v["is_favorite"].as_bool().unwrap_or(false) as i64,
                                d.hlc_ts,
                                now,
                            ],
                        )
                        .map_err(map_db_err)?;
                        applied += 1;
                    }
                }
                ("PRODUCT", "PRODUCT_DELETED") => {
                    let id = v["id"].as_str().unwrap_or(d.aggregate_id.as_str());
                    let _ = tx.execute(
                        "UPDATE products SET deleted_at = ?1, updated_hlc = ?2, updated_at = ?1 WHERE id = ?3",
                        params![now, d.hlc_ts, id],
                    );
                    applied += 1;
                }
                ("PRODUCT", "PRODUCT_FAVORITE_TOGGLED") => {
                    let id = v["id"].as_str().unwrap_or(d.aggregate_id.as_str());
                    let fav = v["is_favorite"].as_bool().unwrap_or(false) as i64;
                    let _ = tx.execute(
                        "UPDATE products SET is_favorite = ?1, updated_hlc = ?2, updated_at = ?3 WHERE id = ?4",
                        params![fav, d.hlc_ts, now, id],
                    );
                    applied += 1;
                }
                ("CATEGORY", "CATEGORY_CREATED" | "CATEGORY_RENAMED" | "CATEGORY_UPDATED") => {
                    let id = v["id"].as_str().unwrap_or(d.aggregate_id.as_str());
                    if let Some(name) = v["name"].as_str() {
                        let initial = v["initial_code"].as_str().unwrap_or("KT");
                        let store_id = v["store_id"].as_str().unwrap_or("01JPOSSTOREARISCAPLASTIK01");
                        let _ = tx.execute(
                            "INSERT INTO categories (id, store_id, name, initial_code, updated_hlc, created_at, updated_at)
                             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?6)
                             ON CONFLICT(id) DO UPDATE SET name = excluded.name, initial_code = excluded.initial_code, deleted_at = NULL, updated_hlc = excluded.updated_hlc, updated_at = excluded.updated_at",
                            params![id, store_id, name, initial, d.hlc_ts, now],
                        );
                        applied += 1;
                    }
                }
                ("CATEGORY", "CATEGORY_DELETED") => {
                    let id = v["id"].as_str().unwrap_or(d.aggregate_id.as_str());
                    let _ = tx.execute(
                        "UPDATE categories SET deleted_at = ?1, updated_hlc = ?2, updated_at = ?1 WHERE id = ?3",
                        params![now, d.hlc_ts, id],
                    );
                    applied += 1;
                }
                ("CUSTOMER", "CUSTOMER_UPSERTED") => {
                    let id = v["id"].as_str().unwrap_or(d.aggregate_id.as_str());
                    if let Some(name) = v["name"].as_str() {
                        let store_id = v["store_id"].as_str().unwrap_or("01JPOSSTOREARISCAPLASTIK01");
                        let code = v["customer_code"].as_str().unwrap_or("00");
                        let phone = v["phone"].as_str().unwrap_or("");
                        let addr = v["address"].as_str().unwrap_or("");
                        let _ = tx.execute(
                            "INSERT INTO customers (id, store_id, customer_code, name, phone, address, updated_hlc, created_at, updated_at)
                             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?8)
                             ON CONFLICT(id) DO UPDATE SET name = excluded.name, phone = excluded.phone, address = excluded.address, deleted_at = NULL, updated_hlc = excluded.updated_hlc, updated_at = excluded.updated_at",
                            params![id, store_id, code, name, phone, addr, d.hlc_ts, now],
                        );
                        applied += 1;
                    }
                }
                ("STOCK_MOVEMENT", "STOCK_ADJUSTED") => {
                    if let (Some(prod_id), Some(delta)) = (v["product_id"].as_str(), v["qty_delta"].as_f64()) {
                        if let Some(vid) = v["variant_id"].as_str().filter(|s| !s.is_empty()) {
                            let _ = tx.execute(
                                "UPDATE product_variants SET stock_qty = stock_qty + ?1, updated_hlc = ?2, updated_at = ?3 WHERE id = ?4",
                                params![delta, d.hlc_ts, now, vid],
                            );
                            let _ = tx.execute(
                                "UPDATE products SET stock_qty = COALESCE((SELECT SUM(stock_qty) FROM product_variants WHERE product_id = ?1 AND deleted_at IS NULL), 0), updated_hlc = ?2, updated_at = ?3 WHERE id = ?1",
                                params![prod_id, d.hlc_ts, now],
                            );
                        } else {
                            let _ = tx.execute(
                                "UPDATE products SET stock_qty = stock_qty + ?1, updated_hlc = ?2, updated_at = ?3 WHERE id = ?4",
                                params![delta, d.hlc_ts, now, prod_id],
                            );
                        }
                        applied += 1;
                    }
                }
                ("TRANSACTION", "TX_CREATED") => {
                    if let Some(items) = v["items"].as_array() {
                        for it in items {
                            if let (Some(prod_id), Some(qty)) = (it["product_id"].as_str(), it["qty"].as_f64()) {
                                let track_stock: i64 = tx
                                    .query_row("SELECT track_stock FROM products WHERE id = ?1", params![prod_id], |r| r.get(0))
                                    .unwrap_or(0);
                                if track_stock != 0 {
                                    if let Some(vid) = it["variant_id"].as_str().filter(|s| !s.is_empty()) {
                                        let _ = tx.execute(
                                            "UPDATE product_variants SET stock_qty = stock_qty - ?1, updated_hlc = ?2, updated_at = ?3 WHERE id = ?4",
                                            params![qty, d.hlc_ts, now, vid],
                                        );
                                        let _ = tx.execute(
                                            "UPDATE products SET stock_qty = COALESCE((SELECT SUM(stock_qty) FROM product_variants WHERE product_id = ?1 AND deleted_at IS NULL), 0), updated_hlc = ?2, updated_at = ?3 WHERE id = ?1",
                                            params![prod_id, d.hlc_ts, now],
                                        );
                                    } else {
                                        let _ = tx.execute(
                                            "UPDATE products SET stock_qty = stock_qty - ?1, updated_hlc = ?2, updated_at = ?3 WHERE id = ?4",
                                            params![qty, d.hlc_ts, now, prod_id],
                                        );
                                    }
                                }
                            }
                        }
                        applied += 1;
                    }
                }
                ("TRANSACTION", "TX_CANCELLED") => {
                    if let Some(items) = v["items"].as_array() {
                        for it in items {
                            if let (Some(prod_id), Some(qty)) = (it["product_id"].as_str(), it["qty"].as_f64()) {
                                let track_stock: i64 = tx
                                    .query_row("SELECT track_stock FROM products WHERE id = ?1", params![prod_id], |r| r.get(0))
                                    .unwrap_or(0);
                                if track_stock != 0 {
                                    if let Some(vid) = it["variant_id"].as_str().filter(|s| !s.is_empty()) {
                                        let _ = tx.execute(
                                            "UPDATE product_variants SET stock_qty = stock_qty + ?1, updated_hlc = ?2, updated_at = ?3 WHERE id = ?4",
                                            params![qty, d.hlc_ts, now, vid],
                                        );
                                        let _ = tx.execute(
                                            "UPDATE products SET stock_qty = COALESCE((SELECT SUM(stock_qty) FROM product_variants WHERE product_id = ?1 AND deleted_at IS NULL), 0), updated_hlc = ?2, updated_at = ?3 WHERE id = ?1",
                                            params![prod_id, d.hlc_ts, now],
                                        );
                                    } else {
                                        let _ = tx.execute(
                                            "UPDATE products SET stock_qty = stock_qty + ?1, updated_hlc = ?2, updated_at = ?3 WHERE id = ?4",
                                            params![qty, d.hlc_ts, now, prod_id],
                                        );
                                    }
                                }
                            }
                        }
                        applied += 1;
                    }
                }
                ("EXPENSE", "EXPENSE_UPSERTED") => {
                    let id = v["id"].as_str().unwrap_or(d.aggregate_id.as_str());
                    if let Some(name) = v["name"].as_str() {
                        let store_id = v["store_id"].as_str().unwrap_or("01JPOSSTOREARISCAPLASTIK01");
                        let user_id = v["user_id"].as_str().unwrap_or("01JPOSUSEROWNER00000000001");
                        let amount = v["amount"].as_i64().unwrap_or(0);
                        let date = v["expense_date"].as_str().unwrap_or(&now[..10]);
                        let note = v["note"].as_str().unwrap_or("");
                        let _ = tx.execute(
                            "INSERT INTO expenses (id, store_id, user_id, name, amount, expense_date, note, updated_hlc, created_at, updated_at)
                             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?9)
                             ON CONFLICT(id) DO UPDATE SET name = excluded.name, amount = excluded.amount, expense_date = excluded.expense_date, note = excluded.note, deleted_at = NULL, updated_hlc = excluded.updated_hlc, updated_at = excluded.updated_at",
                            params![id, store_id, user_id, name, amount, date, note, d.hlc_ts, now],
                        );
                        applied += 1;
                    }
                }
                _ => {}
            }
        }

        tx.execute(
            "INSERT OR REPLACE INTO sync_state(key, value) VALUES ('last_pull_seq', ?1)",
            params![latest_seq.to_string()],
        )
        .map_err(map_db_err)?;
        tx.commit().map_err(map_db_err)?;
        Ok(applied)
    }

    pub fn list_dead_letters(&self) -> DomainResult<Vec<serde_json::Value>> {
        let conn = self.conn()?;
        let mut stmt = conn
            .prepare(
                "SELECT event_id, aggregate_type, event_type, error_code, error_message, failed_at
                 FROM dead_letter_events
                 WHERE resolved_at IS NULL
                 ORDER BY failed_at DESC",
            )
            .map_err(map_db_err)?;

        let rows = stmt
            .query_map([], |r| {
                Ok(serde_json::json!({
                    "event_id": r.get::<_, String>(0)?,
                    "aggregate_type": r.get::<_, String>(1)?,
                    "event_type": r.get::<_, String>(2)?,
                    "error_code": r.get::<_, String>(3)?,
                    "error_message": r.get::<_, String>(4)?,
                    "failed_at": r.get::<_, String>(5)?,
                }))
            })
            .map_err(map_db_err)?;

        let mut out = Vec::new();
        for r in rows {
            out.push(r.map_err(map_db_err)?);
        }
        Ok(out)
    }
}
