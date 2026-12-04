use crate::{AuthContext, Database, map_db_err, outbox};
use pos_core::hlc::{new_ulid, next_hlc, now_iso, today_local_date};
use pos_core::models::{
    StockMovementType, Transaction, TransactionItem, TransactionPayment, TransactionStatus,
    TransactionStatusCounts, WholesaleTier,
};
use pos_core::pricing::{CartItemInput, calculate_cart};
use pos_core::rbac::{Permission, Role, has_permission, require_permission};
use pos_core::{DomainError, DomainResult};
use rusqlite::{TransactionBehavior, params};
use serde::{Deserialize, Serialize};

/// Max autonomous cashier discount ceiling in basis points (500 bps = 5.00%).
const MAX_CASHIER_DISCOUNT_BPS: i64 = 500;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CheckoutItemRequest {
    pub product_id: String,
    pub variant_id: Option<String>,
    pub qty: f64,
    pub line_discount: Option<i64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CheckoutPaymentLeg {
    pub payment_method_id: String,
    pub amount: i64,
    pub reference_no: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CheckoutRequest {
    pub customer_id: Option<String>,
    pub shift_id: Option<String>,
    pub items: Vec<CheckoutItemRequest>,
    pub order_discount: Option<i64>,
    pub payment_method_id: String,
    pub paid_amount: i64,
    pub payment_reference: Option<String>,
    /// Optional atomic split-payment legs (overrides single payment_method_id/paid_amount when non-empty).
    #[serde(default)]
    pub payments: Option<Vec<CheckoutPaymentLeg>>,
    /// Optional Owner PIN override when a Cashier applies >5% total discount.
    #[serde(default)]
    pub discount_override_pin: Option<String>,
    /// Optional approved remote/local approval request ID for >5% discount.
    #[serde(default)]
    pub discount_approval_id: Option<String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct TransactionListQuery {
    pub status: Option<String>, // COMPLETED | PARTIAL | UNPAID | CANCELLED
    pub search: Option<String>,
    pub sort_asc: Option<bool>,
    pub limit: Option<i64>,
    pub date_from: Option<String>,
    pub date_to: Option<String>,
}

impl Database {
    /// Atomic offline-first POS checkout (ACID `IMMEDIATE` transaction):
    /// 1. Validates finite positive quantities, clamps line discounts, enforces 5% Kasir discount ceiling in Rust
    /// 2. Resolves live prices, variant + product-wide wholesale tiers, cost_price & tax in Rust (`pos-core`)
    /// 3. Deducts stock cumulatively (safe for duplicate line items), enforces `allow_neg_stock`, syncs variant parent stock
    /// 4. Records single or split payment legs atomically inside `transaction_payments`
    /// 5. Enqueues immutable `TX_CREATED` event in `outbox_events` in the SAME ACID commit
    pub fn create_transaction(&self, ctx: &AuthContext, req: CheckoutRequest) -> DomainResult<Transaction> {
        require_permission(ctx.role, Some(&ctx.permissions), Permission::Checkout)?;
        if req.items.is_empty() {
            return Err(DomainError::Validation("Keranjang belanja masih kosong".into()));
        }

        // Normalize payment legs (atomic split payment or legacy single payment)
        let payment_legs: Vec<CheckoutPaymentLeg> = match &req.payments {
            Some(legs) if !legs.is_empty() => {
                for leg in legs {
                    if leg.amount < 0 {
                        return Err(DomainError::Validation("Nominal pembayaran tidak boleh negatif".into()));
                    }
                }
                legs.iter().filter(|l| l.amount > 0).cloned().collect()
            }
            _ => {
                if req.paid_amount < 0 {
                    return Err(DomainError::Validation("Nominal bayar tidak boleh negatif".into()));
                }
                if req.paid_amount > 0 {
                    vec![CheckoutPaymentLeg {
                        payment_method_id: req.payment_method_id.clone(),
                        amount: req.paid_amount,
                        reference_no: req.payment_reference.clone(),
                    }]
                } else {
                    Vec::new()
                }
            }
        };
        let total_paid_input: i64 = payment_legs.iter().map(|l| l.amount).sum();
        let primary_pm_id = payment_legs
            .first()
            .map(|l| l.payment_method_id.clone())
            .unwrap_or_else(|| req.payment_method_id.clone());

        let mut conn = self.conn()?;
        let tx = conn
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(map_db_err)?;
        let now = now_iso();
        let today = today_local_date();
        let hlc = next_hlc(&ctx.device_id);

        let (tax_rate_bps, allow_neg_stock): (i64, bool) = tx
            .query_row(
                "SELECT tax_rate_bps, allow_neg_stock FROM stores WHERE id = ?1",
                params![ctx.store_id],
                |r| Ok((r.get(0)?, r.get::<_, i64>(1)? != 0)),
            )
            .unwrap_or((0, true));

        // Guard shift_id FK: only attach OPEN shift_id belonging to this store
        // (and if it exists only in `shift_reconciliations`, mirror it into `shifts` atomically!)
        let validated_shift_id: Option<String> = match req.shift_id.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
            Some(sid) => {
                let open_in_shifts: i64 = tx
                    .query_row(
                        "SELECT COUNT(1) FROM shifts WHERE id = ?1 AND store_id = ?2 AND status = 'OPEN'",
                        params![sid, ctx.store_id],
                        |r| r.get(0),
                    )
                    .unwrap_or(0);
                if open_in_shifts > 0 {
                    Some(sid.to_string())
                } else {
                    let rec: Option<(i64, String)> = tx
                        .query_row(
                            "SELECT opening_cash, opened_at FROM shift_reconciliations WHERE id = ?1 AND store_id = ?2 AND discrepancy_status = 'OPEN'",
                            params![sid, ctx.store_id],
                            |r| Ok((r.get(0)?, r.get(1)?)),
                        )
                        .ok();
                    if let Some((opening_cash, opened_at)) = rec {
                        let _ = tx.execute(
                            "INSERT OR IGNORE INTO shifts (id, store_id, user_id, device_id, opened_at, opening_cash, notes, status)
                             VALUES (?1, ?2, ?3, ?4, ?5, ?6, '', 'OPEN')",
                            params![sid, ctx.store_id, ctx.user_id, ctx.device_id, opened_at, opening_cash],
                        );
                        Some(sid.to_string())
                    } else {
                        None
                    }
                }
            }
            None => None,
        };

        let pm_name: String = tx
            .query_row(
                "SELECT name FROM payment_methods WHERE id = ?1",
                params![primary_pm_id],
                |r| r.get(0),
            )
            .unwrap_or_else(|_| "Cash".into());

        // Build pricing inputs from authoritative local SQLite catalog
        let mut cart_inputs = Vec::with_capacity(req.items.len());
        let mut track_flags: Vec<bool> = Vec::with_capacity(req.items.len());

        for item in &req.items {
            if !item.qty.is_finite() || item.qty <= 0.0 {
                return Err(DomainError::Validation("Qty barang harus lebih dari 0".into()));
            }
            let (p_name, p_unit, track_stock, has_variants, p_cost, p_sell): (String, String, bool, bool, i64, i64) = tx
                .query_row(
                    "SELECT name, unit, track_stock, has_variants, cost_price, sell_price FROM products WHERE id = ?1 AND store_id = ?2 AND deleted_at IS NULL",
                    params![item.product_id, ctx.store_id],
                    |r| Ok((r.get(0)?, r.get(1)?, r.get::<_, i64>(2)? != 0, r.get::<_, i64>(3)? != 0, r.get(4)?, r.get(5)?)),
                )
                .map_err(|_| DomainError::NotFound(format!("Produk {}", item.product_id)))?;

            if has_variants && item.variant_id.as_deref().map(str::trim).unwrap_or("").is_empty() {
                return Err(DomainError::Validation(format!("Produk '{}' memiliki varian — pilih varian terlebih dahulu", p_name)));
            }

            let (final_name, final_unit, final_cost, final_sell) = if let Some(vid) = &item.variant_id {
                let (v_name, v_unit, v_cost, v_sell): (String, String, i64, i64) = tx
                    .query_row(
                        "SELECT variant_name, unit, cost_price, sell_price FROM product_variants WHERE id = ?1 AND product_id = ?2 AND deleted_at IS NULL",
                        params![vid, item.product_id],
                        |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
                    )
                    .map_err(|_| DomainError::NotFound(format!("Varian {vid}")))?;
                (format!("{p_name} - {v_name}"), v_unit, v_cost, v_sell)
            } else {
                (p_name, p_unit, p_cost, p_sell)
            };

            // Resolve BOTH variant-specific and product-wide wholesale tiers (matching frontend pricing!)
            let mut tier_stmt = tx
                .prepare(
                    "SELECT id, product_id, variant_id, min_qty, wholesale_price
                     FROM wholesale_prices
                     WHERE product_id = ?1
                       AND (variant_id IS NULL OR variant_id = ?2)
                       AND deleted_at IS NULL
                     ORDER BY min_qty DESC, (CASE WHEN variant_id IS NOT NULL THEN 0 ELSE 1 END) ASC",
                )
                .map_err(map_db_err)?;
            let tiers: Vec<WholesaleTier> = tier_stmt
                .query_map(params![item.product_id, item.variant_id], |r| {
                    Ok(WholesaleTier {
                        id: r.get(0)?,
                        product_id: r.get(1)?,
                        variant_id: r.get(2)?,
                        min_qty: r.get(3)?,
                        wholesale_price: r.get(4)?,
                    })
                })
                .map_err(map_db_err)?
                .filter_map(Result::ok)
                .collect();

            cart_inputs.push(CartItemInput {
                product_id: item.product_id.clone(),
                variant_id: item.variant_id.clone(),
                product_name: final_name,
                unit: final_unit,
                qty: item.qty,
                base_sell_price: final_sell,
                cost_price: final_cost,
                line_discount: item.line_discount.unwrap_or(0).max(0),
                wholesale_tiers: tiers,
            });
            track_flags.push(track_stock);
        }

        let order_discount = req.order_discount.unwrap_or(0).max(0);
        let calc = calculate_cart(&cart_inputs, order_discount, tax_rate_bps, total_paid_input);

        // Enforce 5% Cashier discount ceiling inside Rust (server-side anti-fraud)
        if ctx.role == Role::Kasir {
            let gross_before_discounts: i64 = calc
                .items
                .iter()
                .map(|i| (i.unit_price as f64 * i.qty).round() as i64)
                .sum();
            let total_line_discounts: i64 = calc.items.iter().map(|i| i.line_discount).sum();
            let combined_discount = total_line_discounts + calc.discount_amount;
            let max_allowed = (gross_before_discounts * MAX_CASHIER_DISCOUNT_BPS) / 10_000;
            if combined_discount > max_allowed {
                let mut authorized = false;
                if let Some(pin) = req.discount_override_pin.as_deref() {
                    if Self::verify_owner_pin_conn(&tx, Some(&ctx.store_id), pin).unwrap_or(false) {
                        authorized = true;
                    }
                }
                if !authorized {
                    if let Some(app_id) = req.discount_approval_id.as_deref() {
                        let approved_cnt: i64 = tx
                            .query_row(
                                "SELECT COUNT(1) FROM approval_requests
                                 WHERE id = ?1 AND store_id = ?2 AND status = 'APPROVED'
                                   AND action_type = 'DISCOUNT_OVERRIDE'
                                   AND (expires_at IS NULL OR expires_at >= ?3)",
                                params![app_id, ctx.store_id, now],
                                |r| r.get(0),
                            )
                            .unwrap_or(0);
                        if approved_cnt > 0 {
                            authorized = true;
                            let _ = tx.execute(
                                "UPDATE approval_requests SET status = 'EXPIRED', decision_note = COALESCE(decision_note, '') || ' [CONSUMED]' WHERE id = ?1",
                                params![app_id],
                            );
                        }
                    }
                }
                if !authorized {
                    return Err(DomainError::Forbidden(
                        "Diskon melebihi batas Kasir 5% — diperlukan PIN / persetujuan Pemilik Toko".into(),
                    ));
                }
            }
        }

        let tx_id = new_ulid();
        let queue_number: i64 = tx
            .query_row(
                "SELECT COALESCE(MAX(queue_number), 0) + 1 FROM transactions WHERE store_id = ?1 AND substr(transacted_at, 1, 10) = ?2",
                params![ctx.store_id, today],
                |r| r.get(0),
            )
            .unwrap_or(1);

        let existing_tx_count: i64 = tx
            .query_row(
                "SELECT COUNT(1) FROM transactions WHERE store_id = ?1",
                params![ctx.store_id],
                |r| r.get(0),
            )
            .unwrap_or(0);
        let stored_seq: i64 = tx
            .query_row(
                "SELECT CAST(value AS INTEGER) FROM sync_state WHERE key = 'receipt_seq_counter'",
                [],
                |r| r.get(0),
            )
            .unwrap_or(0);
        let next_seq = stored_seq.max(existing_tx_count) + 1;
        let _ = tx.execute(
            "INSERT INTO sync_state (key, value) VALUES ('receipt_seq_counter', ?1)
             ON CONFLICT(key) DO UPDATE SET value = excluded.value",
            params![next_seq.to_string()],
        );
        let prefix: String = tx
            .query_row("SELECT value FROM sync_state WHERE key = 'terminal_prefix'", [], |r| r.get(0))
            .unwrap_or_else(|_| "T1".into());
        let receipt_no = format!("#{prefix}-{}", 2187 + next_seq);

        tx.execute(
            "INSERT INTO transactions (id, store_id, receipt_no, queue_number, device_id, shift_id, cashier_id, customer_id, status, total_items, subtotal, discount_amount, tax_amount, total_amount, total_cost, paid_amount, change_amount, primary_payment, transacted_at, created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18, ?19, ?19, ?19)",
            params![
                tx_id,
                ctx.store_id,
                receipt_no,
                queue_number,
                ctx.device_id,
                validated_shift_id,
                ctx.user_id,
                req.customer_id,
                calc.status.as_str(),
                calc.total_items,
                calc.subtotal,
                calc.discount_amount,
                calc.tax_amount,
                calc.total_amount,
                calc.total_cost,
                calc.paid_amount,
                calc.change_amount,
                pm_name,
                now
            ],
        )
        .map_err(map_db_err)?;

        for (priced, track_stock) in calc.items.iter().zip(track_flags.iter()) {
            let item_id = new_ulid();
            tx.execute(
                "INSERT INTO transaction_items (id, transaction_id, product_id, variant_id, product_name, unit, qty, cost_price, unit_price, is_wholesale, discount_amount, subtotal)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12)",
                params![
                    item_id,
                    tx_id,
                    priced.product_id,
                    priced.variant_id,
                    priced.product_name,
                    priced.unit,
                    priced.qty,
                    priced.cost_price,
                    priced.unit_price,
                    priced.is_wholesale as i64,
                    priced.line_discount,
                    priced.subtotal
                ],
            )
            .map_err(map_db_err)?;

            // Cumulative live stock deduction (handles duplicate items cleanly) + allow_neg_stock guard
            if *track_stock {
                let new_stock = if let Some(vid) = &priced.variant_id {
                    let cur: f64 = tx
                        .query_row("SELECT stock_qty FROM product_variants WHERE id = ?1", params![vid], |r| r.get(0))
                        .map_err(map_db_err)?;
                    let updated = cur - priced.qty;
                    if !allow_neg_stock && updated < 0.0 {
                        return Err(DomainError::Validation(format!(
                            "Stok '{}' tidak mencukupi (tersedia {cur}, diminta {})",
                            priced.product_name, priced.qty
                        )));
                    }
                    tx.execute(
                        "UPDATE product_variants SET stock_qty = ?1, updated_hlc = ?2, updated_at = ?3 WHERE id = ?4",
                        params![updated, hlc, now, vid],
                    )
                    .map_err(map_db_err)?;
                    tx.execute(
                        "UPDATE products SET stock_qty = COALESCE((SELECT SUM(stock_qty) FROM product_variants WHERE product_id = ?1 AND deleted_at IS NULL), 0), updated_hlc = ?2, updated_at = ?3 WHERE id = ?1",
                        params![priced.product_id, hlc, now],
                    )
                    .map_err(map_db_err)?;
                    updated
                } else {
                    let cur: f64 = tx
                        .query_row("SELECT stock_qty FROM products WHERE id = ?1", params![priced.product_id], |r| r.get(0))
                        .map_err(map_db_err)?;
                    let updated = cur - priced.qty;
                    if !allow_neg_stock && updated < 0.0 {
                        return Err(DomainError::Validation(format!(
                            "Stok '{}' tidak mencukupi (tersedia {cur}, diminta {})",
                            priced.product_name, priced.qty
                        )));
                    }
                    tx.execute(
                        "UPDATE products SET stock_qty = ?1, updated_hlc = ?2, updated_at = ?3 WHERE id = ?4",
                        params![updated, hlc, now, priced.product_id],
                    )
                    .map_err(map_db_err)?;
                    updated
                };

                let mov_id = new_ulid();
                tx.execute(
                    "INSERT INTO stock_movements (id, store_id, product_id, variant_id, user_id, movement_type, qty_delta, stock_after, reference_id, note, created_at)
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)",
                    params![
                        mov_id,
                        ctx.store_id,
                        priced.product_id,
                        priced.variant_id,
                        ctx.user_id,
                        StockMovementType::Usage.as_str(),
                        -priced.qty,
                        new_stock,
                        tx_id,
                        format!("Penjualan {receipt_no}"),
                        now
                    ],
                )
                .map_err(map_db_err)?;
            }
        }

        // Record all payment legs atomically inside the SAME SQLite transaction
        for leg in &payment_legs {
            let pay_id = new_ulid();
            tx.execute(
                "INSERT INTO transaction_payments (id, transaction_id, payment_method_id, amount, reference_no, paid_at, shift_id)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
                params![
                    pay_id,
                    tx_id,
                    leg.payment_method_id,
                    leg.amount,
                    leg.reference_no.clone().unwrap_or_default(),
                    now,
                    validated_shift_id
                ],
            )
            .map_err(map_db_err)?;
        }

        let full_tx = load_transaction_by_id(&tx, &tx_id, true)?;
        outbox::enqueue_event(&tx, &ctx.device_id, "TRANSACTION", &tx_id, "TX_CREATED", &full_tx)?;
        tx.commit().map_err(map_db_err)?;

        let can_view_profit = has_permission(ctx.role, Some(&ctx.permissions), Permission::ViewProfit);
        Ok(strip_tx_for_rbac(full_tx, can_view_profit))
    }

    pub fn add_partial_payment(
        &self,
        ctx: &AuthContext,
        transaction_id: &str,
        payment_method_id: &str,
        amount: i64,
        reference_no: &str,
    ) -> DomainResult<Transaction> {
        require_permission(ctx.role, Some(&ctx.permissions), Permission::Checkout)?;
        if amount <= 0 {
            return Err(DomainError::Validation("Nominal pembayaran harus lebih dari 0".into()));
        }
        let mut conn = self.conn()?;
        let tx = conn
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(map_db_err)?;
        let now = now_iso();

        let (total_amount, paid_before, status): (i64, i64, String) = tx
            .query_row(
                "SELECT total_amount, paid_amount, status FROM transactions WHERE id = ?1 AND store_id = ?2 AND deleted_at IS NULL",
                params![transaction_id, ctx.store_id],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
            )
            .map_err(|_| DomainError::NotFound(format!("Transaksi {transaction_id}")))?;

        if status == "CANCELLED" {
            return Err(DomainError::Conflict(
                "Transaksi yang sudah dibatalkan tidak dapat menerima pembayaran".into(),
            ));
        }
        if status == "COMPLETED" {
            return Err(DomainError::Conflict(
                "Transaksi ini sudah lunas (COMPLETED)".into(),
            ));
        }

        let new_paid = paid_before + amount;
        let (new_status, new_change) = if new_paid >= total_amount {
            ("COMPLETED", new_paid - total_amount)
        } else {
            ("PARTIAL", 0)
        };

        let open_shift_id: Option<String> = tx
            .query_row(
                "SELECT id FROM shifts WHERE store_id = ?1 AND user_id = ?2 AND status = 'OPEN' ORDER BY opened_at DESC LIMIT 1",
                params![ctx.store_id, ctx.user_id],
                |r| r.get(0),
            )
            .ok();

        let pm_name: String = tx
            .query_row(
                "SELECT name FROM payment_methods WHERE id = ?1",
                params![payment_method_id],
                |r| r.get(0),
            )
            .unwrap_or_else(|_| "Cash".into());

        tx.execute(
            "INSERT INTO transaction_payments (id, transaction_id, payment_method_id, amount, reference_no, paid_at, shift_id)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
            params![new_ulid(), transaction_id, payment_method_id, amount, reference_no, now, open_shift_id],
        )
        .map_err(map_db_err)?;

        if status == "UNPAID" {
            tx.execute(
                "UPDATE transactions SET paid_amount = ?1, change_amount = ?2, status = ?3, primary_payment = ?4, updated_at = ?5 WHERE id = ?6 AND store_id = ?7",
                params![new_paid, new_change, new_status, pm_name, now, transaction_id, ctx.store_id],
            )
            .map_err(map_db_err)?;
        } else {
            tx.execute(
                "UPDATE transactions SET paid_amount = ?1, change_amount = ?2, status = ?3, updated_at = ?4 WHERE id = ?5 AND store_id = ?6",
                params![new_paid, new_change, new_status, now, transaction_id, ctx.store_id],
            )
            .map_err(map_db_err)?;
        }

        let updated = load_transaction_by_id(&tx, transaction_id, true)?;
        outbox::enqueue_event(&tx, &ctx.device_id, "TRANSACTION", transaction_id, "TX_PAYMENT_ADDED", &updated)?;
        tx.commit().map_err(map_db_err)?;

        let can_view_profit = has_permission(ctx.role, Some(&ctx.permissions), Permission::ViewProfit);
        Ok(strip_tx_for_rbac(updated, can_view_profit))
    }

    pub fn get_transaction_counts(&self, ctx: &AuthContext) -> DomainResult<TransactionStatusCounts> {
        let allowed = has_permission(ctx.role, Some(&ctx.permissions), Permission::Checkout)
            || has_permission(ctx.role, Some(&ctx.permissions), Permission::ViewReports);
        if !allowed {
            return Err(DomainError::Forbidden("view_transactions".into()));
        }
        let conn = self.conn()?;
        let count_for = |st: &str| -> i64 {
            conn.query_row(
                "SELECT COUNT(1) FROM transactions WHERE store_id = ?1 AND status = ?2 AND deleted_at IS NULL",
                params![ctx.store_id, st],
                |r| r.get(0),
            )
            .unwrap_or(0)
        };
        Ok(TransactionStatusCounts {
            completed: count_for("COMPLETED"),
            partial: count_for("PARTIAL"),
            unpaid: count_for("UNPAID"),
            cancelled: count_for("CANCELLED"),
        })
    }

    pub fn list_transactions(&self, ctx: &AuthContext, q: &TransactionListQuery) -> DomainResult<Vec<Transaction>> {
        let allowed = has_permission(ctx.role, Some(&ctx.permissions), Permission::Checkout)
            || has_permission(ctx.role, Some(&ctx.permissions), Permission::ViewReports);
        if !allowed {
            return Err(DomainError::Forbidden("list_transactions".into()));
        }
        let can_view_profit = has_permission(ctx.role, Some(&ctx.permissions), Permission::ViewProfit);
        let conn = self.conn()?;
        let order = if q.sort_asc.unwrap_or(false) { "ASC" } else { "DESC" };
        let like = format!("%{}%", q.search.as_deref().unwrap_or("").trim());
        let limit = q.limit.unwrap_or(500).clamp(1, 50_000);

        let sql = format!(
            "SELECT t.id
             FROM transactions t
             LEFT JOIN customers c ON c.id = t.customer_id
             WHERE t.store_id = ?1
               AND t.deleted_at IS NULL
               AND (?2 IS NULL OR t.status = ?2)
               AND (?3 IS NULL OR substr(t.transacted_at, 1, 10) >= ?3)
               AND (?4 IS NULL OR substr(t.transacted_at, 1, 10) <= ?4)
               AND (t.receipt_no LIKE ?5 OR COALESCE(c.name, '') LIKE ?5 OR t.primary_payment LIKE ?5)
             ORDER BY t.transacted_at {order}, t.id {order}
             LIMIT ?6"
        );

        let mut stmt = conn.prepare(&sql).map_err(map_db_err)?;
        let ids: Vec<String> = stmt
            .query_map(
                params![ctx.store_id, q.status, q.date_from, q.date_to, like, limit],
                |r| r.get(0),
            )
            .map_err(map_db_err)?
            .filter_map(Result::ok)
            .collect();

        let mut out = Vec::with_capacity(ids.len());
        for id in ids {
            out.push(load_transaction_by_id(&conn, &id, can_view_profit)?);
        }
        Ok(out)
    }

    pub fn get_transaction(&self, ctx: &AuthContext, transaction_id: &str) -> DomainResult<Transaction> {
        let allowed = has_permission(ctx.role, Some(&ctx.permissions), Permission::Checkout)
            || has_permission(ctx.role, Some(&ctx.permissions), Permission::ViewReports);
        if !allowed {
            return Err(DomainError::Forbidden("get_transaction".into()));
        }
        let can_view_profit = has_permission(ctx.role, Some(&ctx.permissions), Permission::ViewProfit);
        let conn = self.conn()?;
        let tx = load_transaction_by_id(&conn, transaction_id, can_view_profit)?;
        if tx.store_id != ctx.store_id {
            return Err(DomainError::NotFound(format!("Transaksi {transaction_id}")));
        }
        Ok(tx)
    }

    pub fn cancel_transaction(
        &self,
        ctx: &AuthContext,
        transaction_id: &str,
        reason: &str,
        owner_pin_override: Option<&str>,
    ) -> DomainResult<Transaction> {
        let allowed = has_permission(ctx.role, Some(&ctx.permissions), Permission::VoidTransaction)
            || owner_pin_override
                .map(|pin| self.verify_owner_pin_for_store(Some(&ctx.store_id), pin).unwrap_or(false))
                .unwrap_or(false);

        if !allowed {
            return Err(DomainError::Forbidden(
                "void_transaction (diperlukan PIN Override Owner)".into(),
            ));
        }

        let mut conn = self.conn()?;
        let tx = conn
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(map_db_err)?;
        let now = now_iso();
        let hlc = next_hlc(&ctx.device_id);

        let current_tx = load_transaction_by_id(&tx, transaction_id, true)?;
        if current_tx.store_id != ctx.store_id {
            return Err(DomainError::NotFound(format!("Transaksi {transaction_id}")));
        }
        if current_tx.status == TransactionStatus::Cancelled {
            return Err(DomainError::Conflict("Transaksi sudah dibatalkan".into()));
        }

        tx.execute(
            "UPDATE transactions SET status = 'CANCELLED', cancel_reason = ?1, updated_at = ?2 WHERE id = ?3 AND store_id = ?4",
            params![reason, now, transaction_id, ctx.store_id],
        )
        .map_err(map_db_err)?;

        // Restore stock accurately by reversing actual recorded USAGE movements for this transaction
        let usage_rows: Vec<(String, Option<String>, f64)> = {
            let mut stmt = tx
                .prepare(
                    "SELECT product_id, variant_id, ABS(qty_delta)
                     FROM stock_movements
                     WHERE reference_id = ?1 AND store_id = ?2 AND movement_type = 'USAGE'",
                )
                .map_err(map_db_err)?;
            let rows = stmt
                .query_map(params![transaction_id, ctx.store_id], |r| {
                    Ok((r.get(0)?, r.get(1)?, r.get(2)?))
                })
                .map_err(map_db_err)?
                .filter_map(Result::ok)
                .collect();
            rows
        };

        for (prod_id, variant_id, restore_qty) in usage_rows {
            let new_stock = if let Some(vid) = &variant_id {
                let cur: f64 = tx
                    .query_row("SELECT stock_qty FROM product_variants WHERE id = ?1", params![vid], |r| r.get(0))
                    .unwrap_or(0.0);
                let updated = cur + restore_qty;
                tx.execute(
                    "UPDATE product_variants SET stock_qty = ?1, updated_hlc = ?2, updated_at = ?3 WHERE id = ?4",
                    params![updated, hlc, now, vid],
                )
                .map_err(map_db_err)?;
                tx.execute(
                    "UPDATE products SET stock_qty = COALESCE((SELECT SUM(stock_qty) FROM product_variants WHERE product_id = ?1 AND deleted_at IS NULL), 0), updated_hlc = ?2, updated_at = ?3 WHERE id = ?1",
                    params![prod_id, hlc, now],
                )
                .map_err(map_db_err)?;
                updated
            } else {
                let cur: f64 = tx
                    .query_row("SELECT stock_qty FROM products WHERE id = ?1", params![prod_id], |r| r.get(0))
                    .unwrap_or(0.0);
                let updated = cur + restore_qty;
                tx.execute(
                    "UPDATE products SET stock_qty = ?1, updated_hlc = ?2, updated_at = ?3 WHERE id = ?4",
                    params![updated, hlc, now, prod_id],
                )
                .map_err(map_db_err)?;
                updated
            };

            tx.execute(
                "INSERT INTO stock_movements (id, store_id, product_id, variant_id, user_id, movement_type, qty_delta, stock_after, reference_id, note, created_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, 'VOID_RETURN', ?6, ?7, ?8, ?9, ?10)",
                params![
                    new_ulid(),
                    ctx.store_id,
                    prod_id,
                    variant_id,
                    ctx.user_id,
                    restore_qty,
                    new_stock,
                    transaction_id,
                    format!("Batal {}: {reason}", current_tx.receipt_no),
                    now
                ],
            )
            .map_err(map_db_err)?;
        }

        let cancelled = load_transaction_by_id(&tx, transaction_id, true)?;
        outbox::enqueue_event(&tx, &ctx.device_id, "TRANSACTION", transaction_id, "TX_CANCELLED", &cancelled)?;
        tx.commit().map_err(map_db_err)?;

        let can_view_profit = has_permission(ctx.role, Some(&ctx.permissions), Permission::ViewProfit);
        Ok(strip_tx_for_rbac(cancelled, can_view_profit))
    }

    pub fn delete_transaction(&self, ctx: &AuthContext, transaction_id: &str) -> DomainResult<()> {
        require_permission(ctx.role, Some(&ctx.permissions), Permission::DeleteTransaction)?;
        let mut conn = self.conn()?;
        let tx = conn
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(map_db_err)?;
        let now = now_iso();

        let status: String = tx
            .query_row(
                "SELECT status FROM transactions WHERE id = ?1 AND store_id = ?2 AND deleted_at IS NULL",
                params![transaction_id, ctx.store_id],
                |r| r.get(0),
            )
            .map_err(|_| DomainError::NotFound(format!("Transaksi {transaction_id}")))?;

        if status != "CANCELLED" {
            return Err(DomainError::Validation(
                "Batalkan (Void) transaksi terlebih dahulu sebelum menghapus permanen agar stok dikembalikan".into(),
            ));
        }

        let affected = tx
            .execute(
                "UPDATE transactions SET deleted_at = ?1, updated_at = ?1 WHERE id = ?2 AND store_id = ?3 AND deleted_at IS NULL",
                params![now, transaction_id, ctx.store_id],
            )
            .map_err(map_db_err)?;
        if affected > 0 {
            outbox::enqueue_event(
                &tx,
                &ctx.device_id,
                "TRANSACTION",
                transaction_id,
                "TX_DELETED",
                &serde_json::json!({ "id": transaction_id }),
            )?;
        }
        tx.commit().map_err(map_db_err)?;
        Ok(())
    }
}

fn load_transaction_by_id(
    conn: &rusqlite::Connection,
    tx_id: &str,
    include_profit: bool,
) -> DomainResult<Transaction> {
    let mut tx = conn
        .query_row(
            "SELECT t.id, t.store_id, t.receipt_no, t.queue_number, t.device_id, t.shift_id,
                    t.cashier_id, COALESCE(u.full_name, 'Kasir'), t.customer_id, c.name,
                    t.status, t.total_items, t.subtotal, t.discount_amount, t.tax_amount,
                    t.total_amount, t.total_cost, t.paid_amount, t.change_amount,
                    t.primary_payment, t.cancel_reason, t.transacted_at
             FROM transactions t
             LEFT JOIN users u ON u.id = t.cashier_id
             LEFT JOIN customers c ON c.id = t.customer_id
             WHERE t.id = ?1 AND t.deleted_at IS NULL",
            params![tx_id],
            |r| {
                let st_str: String = r.get(10)?;
                let status = match st_str.as_str() {
                    "PARTIAL" => TransactionStatus::Partial,
                    "UNPAID" => TransactionStatus::Unpaid,
                    "CANCELLED" => TransactionStatus::Cancelled,
                    _ => TransactionStatus::Completed,
                };
                let subtotal: i64 = r.get(12)?;
                let discount: i64 = r.get(13)?;
                let total_cost: i64 = r.get(16)?;
                let profit = (subtotal - discount) - total_cost;
                Ok(Transaction {
                    id: r.get(0)?,
                    store_id: r.get(1)?,
                    receipt_no: r.get(2)?,
                    queue_number: r.get(3)?,
                    device_id: r.get(4)?,
                    shift_id: r.get(5)?,
                    cashier_id: r.get(6)?,
                    cashier_name: r.get(7)?,
                    customer_id: r.get(8)?,
                    customer_name: r.get(9)?,
                    status,
                    total_items: r.get(11)?,
                    subtotal,
                    discount_amount: discount,
                    tax_amount: r.get(14)?,
                    total_amount: r.get(15)?,
                    total_cost: if include_profit { Some(total_cost) } else { None },
                    profit: if include_profit { Some(profit) } else { None },
                    paid_amount: r.get(17)?,
                    change_amount: r.get(18)?,
                    primary_payment: r.get(19)?,
                    cancel_reason: r.get(20)?,
                    transacted_at: r.get(21)?,
                    items: Vec::new(),
                    payments: Vec::new(),
                })
            },
        )
        .map_err(|_| DomainError::NotFound(format!("Transaksi {tx_id}")))?;

    let mut item_stmt = conn
        .prepare(
            "SELECT id, transaction_id, product_id, variant_id, product_name, unit, qty, cost_price, unit_price, is_wholesale, discount_amount, subtotal
             FROM transaction_items WHERE transaction_id = ?1",
        )
        .map_err(map_db_err)?;
    tx.items = item_stmt
        .query_map(params![tx_id], |r| {
            let raw_cost: i64 = r.get(7)?;
            Ok(TransactionItem {
                id: r.get(0)?,
                transaction_id: r.get(1)?,
                product_id: r.get(2)?,
                variant_id: r.get(3)?,
                product_name: r.get(4)?,
                unit: r.get(5)?,
                qty: r.get(6)?,
                cost_price: if include_profit { Some(raw_cost) } else { None },
                unit_price: r.get(8)?,
                is_wholesale: r.get::<_, i64>(9)? != 0,
                discount_amount: r.get(10)?,
                subtotal: r.get(11)?,
            })
        })
        .map_err(map_db_err)?
        .filter_map(Result::ok)
        .collect();

    let mut pay_stmt = conn
        .prepare(
            "SELECT tp.id, tp.transaction_id, tp.payment_method_id, COALESCE(pm.name, 'Cash'), tp.amount, tp.reference_no, tp.paid_at
             FROM transaction_payments tp
             LEFT JOIN payment_methods pm ON pm.id = tp.payment_method_id
             WHERE tp.transaction_id = ?1
             ORDER BY tp.paid_at ASC",
        )
        .map_err(map_db_err)?;
    tx.payments = pay_stmt
        .query_map(params![tx_id], |r| {
            Ok(TransactionPayment {
                id: r.get(0)?,
                transaction_id: r.get(1)?,
                payment_method_id: r.get(2)?,
                payment_method_name: r.get(3)?,
                amount: r.get(4)?,
                reference_no: r.get(5)?,
                paid_at: r.get(6)?,
            })
        })
        .map_err(map_db_err)?
        .filter_map(Result::ok)
        .collect();

    Ok(tx)
}

fn strip_tx_for_rbac(mut tx: Transaction, can_view_profit: bool) -> Transaction {
    if !can_view_profit {
        tx.total_cost = None;
        tx.profit = None;
        for i in &mut tx.items {
            i.cost_price = None;
        }
    }
    tx
}
