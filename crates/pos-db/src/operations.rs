use crate::{AuthContext, Database, map_db_err, outbox};
use pos_core::hlc::{new_ulid, next_hlc, now_iso};
use pos_core::models::{
    CashierPerformanceReport, CategoryDistributionReport, Customer, DailySalesPoint,
    DashboardSummary, Expense, FullReportsBundle, PaymentMethod, PaymentMethodSummary,
    ShippingLabel, Store, TopProductReport,
};
use pos_core::rbac::{Permission, has_permission, require_permission};
use pos_core::{DomainError, DomainResult};
use rusqlite::params;
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct UpsertCustomerInput {
    pub id: Option<String>,
    pub customer_code: Option<String>,
    pub name: String,
    pub phone: String,
    pub address: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct UpsertExpenseInput {
    pub id: Option<String>,
    pub name: String,
    #[serde(default)]
    pub category: Option<String>,
    #[serde(default)]
    pub is_tax_deductible: Option<bool>,
    pub amount: i64,
    pub expense_date: String,
    pub note: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CreateShippingLabelInput {
    pub transaction_id: Option<String>,
    pub courier_name: String,
    pub awb_number: String,
    pub recipient_name: String,
    pub notes: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct UpdateStoreInput {
    pub name: String,
    pub address: String,
    pub phone: String,
    pub receipt_header: String,
    pub receipt_footer: String,
    pub tax_rate_bps: i64,
    pub allow_neg_stock: bool,
}

impl Database {
    // ── STORE & DASHBOARD ───────────────────────────────────────────────────
    pub fn get_store(&self, store_id: &str) -> DomainResult<Store> {
        let conn = self.conn()?;
        conn.query_row(
            "SELECT id, name, address, phone, logo_path, receipt_header, receipt_footer, tax_rate_bps, allow_neg_stock, updated_hlc, created_at, updated_at
             FROM stores WHERE id = ?1",
            params![store_id],
            |r| {
                Ok(Store {
                    id: r.get(0)?,
                    name: r.get(1)?,
                    address: r.get(2)?,
                    phone: r.get(3)?,
                    logo_path: r.get(4)?,
                    receipt_header: r.get(5)?,
                    receipt_footer: r.get(6)?,
                    tax_rate_bps: r.get(7)?,
                    allow_neg_stock: r.get::<_, i64>(8)? != 0,
                    updated_hlc: r.get(9)?,
                    created_at: r.get(10)?,
                    updated_at: r.get(11)?,
                })
            },
        )
        .map_err(map_db_err)
    }

    pub fn update_store(&self, ctx: &AuthContext, input: UpdateStoreInput) -> DomainResult<Store> {
        require_permission(ctx.role, Some(&ctx.permissions), Permission::ManageSettings)?;
        let mut conn = self.conn()?;
        let tx = conn.transaction().map_err(map_db_err)?;
        let now = now_iso();
        let hlc = next_hlc(&ctx.device_id);
        tx.execute(
            "UPDATE stores SET name = ?1, address = ?2, phone = ?3, receipt_header = ?4, receipt_footer = ?5, tax_rate_bps = ?6, allow_neg_stock = ?7, updated_hlc = ?8, updated_at = ?9 WHERE id = ?10",
            params![
                input.name.trim(),
                input.address.trim(),
                input.phone.trim(),
                input.receipt_header,
                input.receipt_footer,
                input.tax_rate_bps,
                input.allow_neg_stock as i64,
                hlc,
                now,
                ctx.store_id
            ],
        )
        .map_err(map_db_err)?;
        tx.commit().map_err(map_db_err)?;
        self.get_store(&ctx.store_id)
    }

    pub fn get_dashboard_summary(&self, ctx: &AuthContext) -> DomainResult<DashboardSummary> {
        let store = self.get_store(&ctx.store_id)?;
        let can_view_profit = has_permission(ctx.role, Some(&ctx.permissions), Permission::ViewProfit);
        let view_all = has_permission(ctx.role, Some(&ctx.permissions), Permission::ViewDashboardAll);
        let conn = self.conn()?;
        let today: String = now_iso().chars().take(10).collect();

        let (sales, profit, tx_count): (i64, i64, i64) = if view_all {
            conn.query_row(
                "SELECT COALESCE(SUM(total_amount), 0),
                        COALESCE(SUM(subtotal - discount_amount - total_cost), 0),
                        COUNT(1)
                 FROM transactions
                 WHERE store_id = ?1 AND status != 'CANCELLED' AND deleted_at IS NULL AND substr(transacted_at, 1, 10) = ?2",
                params![ctx.store_id, today],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
            )
            .unwrap_or((0, 0, 0))
        } else {
            conn.query_row(
                "SELECT COALESCE(SUM(total_amount), 0), 0, COUNT(1)
                 FROM transactions
                 WHERE store_id = ?1 AND cashier_id = ?2 AND status != 'CANCELLED' AND deleted_at IS NULL AND substr(transacted_at, 1, 10) = ?3",
                params![ctx.store_id, ctx.user_id, today],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
            )
            .unwrap_or((0, 0, 0))
        };

        let negative_stock_alerts: i64 = conn
            .query_row(
                "SELECT COUNT(DISTINCT p.id) FROM products p
                 LEFT JOIN product_variants v ON v.product_id = p.id AND v.deleted_at IS NULL
                 WHERE p.store_id = ?1 AND p.track_stock = 1 AND p.deleted_at IS NULL
                   AND (p.stock_qty < 0 OR COALESCE(v.stock_qty, 0) < 0)",
                params![ctx.store_id],
                |r| r.get(0),
            )
            .unwrap_or(0);

        drop(conn);
        let pending_sync_count = self.count_pending_outbox()?;
        let active_shift = self.get_active_shift(ctx)?;

        Ok(DashboardSummary {
            store,
            today_sales: sales,
            today_profit: if can_view_profit { Some(profit) } else { None },
            today_transactions: tx_count,
            pending_sync_count,
            negative_stock_alerts,
            active_shift,
        })
    }

    // ── CUSTOMERS ───────────────────────────────────────────────────────────
    pub fn list_customers(&self, ctx: &AuthContext, search: Option<&str>) -> DomainResult<Vec<Customer>> {
        let conn = self.conn()?;
        let like = format!("%{}%", search.unwrap_or("").trim());
        let mut stmt = conn
            .prepare(
                "SELECT c.id, c.store_id, c.customer_code, c.name, c.phone, c.address, c.photo_path,
                        COALESCE((SELECT COUNT(1) FROM transactions t WHERE t.customer_id = c.id AND t.status != 'CANCELLED' AND t.deleted_at IS NULL), 0),
                        COALESCE((SELECT SUM(t.total_amount) FROM transactions t WHERE t.customer_id = c.id AND t.status != 'CANCELLED' AND t.deleted_at IS NULL), 0)
                 FROM customers c
                 WHERE c.store_id = ?1 AND c.deleted_at IS NULL
                   AND (c.name LIKE ?2 OR c.phone LIKE ?2 OR c.customer_code LIKE ?2)
                 ORDER BY LOWER(c.name) ASC",
            )
            .map_err(map_db_err)?;

        let list = stmt
            .query_map(params![ctx.store_id, like], |r| {
                Ok(Customer {
                    id: r.get(0)?,
                    store_id: r.get(1)?,
                    customer_code: r.get(2)?,
                    name: r.get(3)?,
                    phone: r.get(4)?,
                    address: r.get(5)?,
                    photo_path: r.get(6)?,
                    total_transactions: r.get(7)?,
                    total_spent: r.get(8)?,
                })
            })
            .map_err(map_db_err)?
            .filter_map(Result::ok)
            .collect();
        Ok(list)
    }

    pub fn upsert_customer(&self, ctx: &AuthContext, input: UpsertCustomerInput) -> DomainResult<Customer> {
        require_permission(ctx.role, Some(&ctx.permissions), Permission::ManageCustomers)?;
        if input.name.trim().is_empty() {
            return Err(DomainError::Validation("Nama pelanggan wajib diisi".into()));
        }
        let mut conn = self.conn()?;
        let tx = conn.transaction().map_err(map_db_err)?;
        let now = now_iso();
        let hlc = next_hlc(&ctx.device_id);
        let id = input.id.unwrap_or_else(new_ulid);

        let next_num: i64 = tx
            .query_row(
                "SELECT COUNT(1) + 1 FROM customers WHERE store_id = ?1",
                params![ctx.store_id],
                |r| r.get(0),
            )
            .unwrap_or(1);
        let code = input
            .customer_code
            .filter(|c| !c.trim().is_empty())
            .unwrap_or_else(|| format!("{next_num:02}"));

        let cust_address = input.address.unwrap_or_default();
        tx.execute(
            "INSERT INTO customers (id, store_id, customer_code, name, phone, address, updated_hlc, created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?8)
             ON CONFLICT(id) DO UPDATE SET
               customer_code = excluded.customer_code,
               name = excluded.name,
               phone = excluded.phone,
               address = excluded.address,
               updated_hlc = excluded.updated_hlc,
               updated_at = excluded.updated_at",
            params![
                id,
                ctx.store_id,
                code,
                input.name.trim(),
                input.phone.trim(),
                cust_address,
                hlc,
                now
            ],
        )
        .map_err(map_db_err)?;

        let cust = Customer {
            id: id.clone(),
            store_id: ctx.store_id.clone(),
            customer_code: code,
            name: input.name.trim().to_string(),
            phone: input.phone.trim().to_string(),
            address: cust_address,
            photo_path: None,
            total_transactions: 0,
            total_spent: 0,
        };
        outbox::enqueue_event(&tx, &ctx.device_id, "CUSTOMER", &id, "CUSTOMER_UPSERTED", &cust)?;
        tx.commit().map_err(map_db_err)?;
        Ok(cust)
    }

    pub fn delete_customer(&self, ctx: &AuthContext, customer_id: &str) -> DomainResult<()> {
        require_permission(ctx.role, Some(&ctx.permissions), Permission::DeleteCustomers)?;
        let mut conn = self.conn()?;
        let tx = conn.transaction().map_err(map_db_err)?;
        let now = now_iso();
        let hlc = next_hlc(&ctx.device_id);
        tx.execute(
            "UPDATE customers SET deleted_at = ?1, updated_hlc = ?2, updated_at = ?1 WHERE id = ?3 AND store_id = ?4",
            params![now, hlc, customer_id, ctx.store_id],
        )
        .map_err(map_db_err)?;
        tx.commit().map_err(map_db_err)?;
        Ok(())
    }

    // ── EXPENSES ────────────────────────────────────────────────────────────
    pub fn list_expenses(&self, ctx: &AuthContext, search: Option<&str>) -> DomainResult<Vec<Expense>> {
        let allowed = has_permission(ctx.role, Some(&ctx.permissions), Permission::ManageExpenses)
            || has_permission(ctx.role, Some(&ctx.permissions), Permission::ViewReports);
        if !allowed {
            return Err(DomainError::Forbidden("list_expenses".into()));
        }
        let conn = self.conn()?;
        let like = format!("%{}%", search.unwrap_or("").trim());
        let mut stmt = conn
            .prepare(
                "SELECT e.id, e.store_id, e.user_id, u.full_name, e.name, e.category, e.is_tax_deductible, e.amount, e.expense_date, e.note, e.created_at
                 FROM expenses e
                 LEFT JOIN users u ON u.id = e.user_id
                 WHERE e.store_id = ?1 AND e.deleted_at IS NULL
                   AND (e.name LIKE ?2 OR e.note LIKE ?2 OR COALESCE(e.category, '') LIKE ?2)
                 ORDER BY e.expense_date DESC, e.created_at DESC",
            )
            .map_err(map_db_err)?;

        let list = stmt
            .query_map(params![ctx.store_id, like], |r| {
                Ok(Expense {
                    id: r.get(0)?,
                    store_id: r.get(1)?,
                    user_id: r.get(2)?,
                    user_name: r.get(3)?,
                    name: r.get(4)?,
                    category: r.get(5)?,
                    is_tax_deductible: r.get::<_, Option<i64>>(6)?.map(|v| v != 0),
                    amount: r.get(7)?,
                    expense_date: r.get(8)?,
                    note: r.get(9)?,
                    created_at: r.get(10)?,
                })
            })
            .map_err(map_db_err)?
            .filter_map(Result::ok)
            .collect();
        Ok(list)
    }

    pub fn upsert_expense(&self, ctx: &AuthContext, input: UpsertExpenseInput) -> DomainResult<Expense> {
        require_permission(ctx.role, Some(&ctx.permissions), Permission::ManageExpenses)?;
        if input.name.trim().is_empty() || input.amount <= 0 {
            return Err(DomainError::Validation("Nama & nominal pengeluaran wajib valid".into()));
        }
        let mut conn = self.conn()?;
        let tx = conn.transaction().map_err(map_db_err)?;
        let now = now_iso();
        let hlc = next_hlc(&ctx.device_id);
        let id = input.id.unwrap_or_else(new_ulid);
        let note = input.note.unwrap_or_default();
        let category = input
            .category
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or("Operasional Toko")
            .to_string();
        let is_tax_deductible = input.is_tax_deductible.unwrap_or(true);

        tx.execute(
            "INSERT INTO expenses (id, store_id, user_id, name, category, is_tax_deductible, amount, expense_date, note, updated_hlc, created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?11)
             ON CONFLICT(id) DO UPDATE SET
               name = excluded.name,
               category = excluded.category,
               is_tax_deductible = excluded.is_tax_deductible,
               amount = excluded.amount,
               expense_date = excluded.expense_date,
               note = excluded.note,
               updated_hlc = excluded.updated_hlc,
               updated_at = excluded.updated_at",
            params![
                id,
                ctx.store_id,
                ctx.user_id,
                input.name.trim(),
                category,
                is_tax_deductible as i64,
                input.amount,
                input.expense_date,
                note,
                hlc,
                now
            ],
        )
        .map_err(map_db_err)?;

        let exp = Expense {
            id: id.clone(),
            store_id: ctx.store_id.clone(),
            user_id: ctx.user_id.clone(),
            user_name: Some(ctx.full_name.clone()),
            name: input.name.trim().to_string(),
            category: Some(category),
            is_tax_deductible: Some(is_tax_deductible),
            amount: input.amount,
            expense_date: input.expense_date,
            note,
            created_at: now,
        };
        outbox::enqueue_event(&tx, &ctx.device_id, "EXPENSE", &id, "EXPENSE_UPSERTED", &exp)?;
        tx.commit().map_err(map_db_err)?;
        Ok(exp)
    }

    pub fn delete_expense(&self, ctx: &AuthContext, expense_id: &str) -> DomainResult<()> {
        require_permission(ctx.role, Some(&ctx.permissions), Permission::ManageExpenses)?;
        let mut conn = self.conn()?;
        let tx = conn.transaction().map_err(map_db_err)?;
        let now = now_iso();
        tx.execute(
            "UPDATE expenses SET deleted_at = ?1, updated_hlc = ?2, updated_at = ?1 WHERE id = ?3 AND store_id = ?4",
            params![now, next_hlc(&ctx.device_id), expense_id, ctx.store_id],
        )
        .map_err(map_db_err)?;
        tx.commit().map_err(map_db_err)?;
        Ok(())
    }

    // ── PAYMENT METHODS & SHIPPING LABELS (CETAK RESI) ──────────────────────
    pub fn list_payment_methods(&self, ctx: &AuthContext) -> DomainResult<Vec<PaymentMethod>> {
        let conn = self.conn()?;
        let mut stmt = conn
            .prepare(
                "SELECT id, store_id, name, kind, is_active, sort_order
                 FROM payment_methods WHERE store_id = ?1 ORDER BY sort_order ASC, name ASC",
            )
            .map_err(map_db_err)?;
        let list = stmt
            .query_map(params![ctx.store_id], |r| {
                Ok(PaymentMethod {
                    id: r.get(0)?,
                    store_id: r.get(1)?,
                    name: r.get(2)?,
                    kind: r.get(3)?,
                    is_active: r.get::<_, i64>(4)? != 0,
                    sort_order: r.get(5)?,
                })
            })
            .map_err(map_db_err)?
            .filter_map(Result::ok)
            .collect();
        Ok(list)
    }

    pub fn upsert_payment_method(
        &self,
        ctx: &AuthContext,
        id: Option<String>,
        name: &str,
        kind: &str,
        is_active: bool,
    ) -> DomainResult<PaymentMethod> {
        require_permission(ctx.role, Some(&ctx.permissions), Permission::ManageSettings)?;
        let conn = self.conn()?;
        let pm_id = id.unwrap_or_else(new_ulid);
        conn.execute(
            "INSERT INTO payment_methods (id, store_id, name, kind, is_active, sort_order, updated_hlc)
             VALUES (?1, ?2, ?3, ?4, ?5, 10, ?6)
             ON CONFLICT(id) DO UPDATE SET name = excluded.name, kind = excluded.kind, is_active = excluded.is_active, updated_hlc = excluded.updated_hlc",
            params![pm_id, ctx.store_id, name.trim(), kind, is_active as i64, next_hlc(&ctx.device_id)],
        )
        .map_err(map_db_err)?;
        Ok(PaymentMethod {
            id: pm_id,
            store_id: ctx.store_id.clone(),
            name: name.trim().to_string(),
            kind: kind.to_string(),
            is_active,
            sort_order: 10,
        })
    }

    pub fn create_shipping_label(
        &self,
        ctx: &AuthContext,
        input: CreateShippingLabelInput,
    ) -> DomainResult<ShippingLabel> {
        require_permission(ctx.role, Some(&ctx.permissions), Permission::PrintShippingLabel)?;
        if input.courier_name.trim().is_empty() || input.awb_number.trim().is_empty() || input.recipient_name.trim().is_empty() {
            return Err(DomainError::Validation("Ekspedisi, Nomor Resi, dan Nama Penerima wajib diisi".into()));
        }
        let conn = self.conn()?;
        let id = new_ulid();
        let now = now_iso();
        let notes = input.notes.unwrap_or_default();
        conn.execute(
            "INSERT INTO shipping_labels (id, store_id, transaction_id, courier_name, awb_number, recipient_name, notes, printed_by, created_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)",
            params![
                id,
                ctx.store_id,
                input.transaction_id,
                input.courier_name.trim(),
                input.awb_number.trim(),
                input.recipient_name.trim(),
                notes,
                ctx.user_id,
                now
            ],
        )
        .map_err(map_db_err)?;

        Ok(ShippingLabel {
            id,
            store_id: ctx.store_id.clone(),
            transaction_id: input.transaction_id,
            courier_name: input.courier_name.trim().to_string(),
            awb_number: input.awb_number.trim().to_string(),
            recipient_name: input.recipient_name.trim().to_string(),
            notes,
            printed_by: ctx.user_id.clone(),
            created_at: now,
        })
    }

    pub fn list_shipping_labels(&self, ctx: &AuthContext) -> DomainResult<Vec<ShippingLabel>> {
        let conn = self.conn()?;
        let mut stmt = conn
            .prepare(
                "SELECT id, store_id, transaction_id, courier_name, awb_number, recipient_name, notes, printed_by, created_at
                 FROM shipping_labels WHERE store_id = ?1 ORDER BY created_at DESC LIMIT 100",
            )
            .map_err(map_db_err)?;
        let list = stmt
            .query_map(params![ctx.store_id], |r| {
                Ok(ShippingLabel {
                    id: r.get(0)?,
                    store_id: r.get(1)?,
                    transaction_id: r.get(2)?,
                    courier_name: r.get(3)?,
                    awb_number: r.get(4)?,
                    recipient_name: r.get(5)?,
                    notes: r.get(6)?,
                    printed_by: r.get(7)?,
                    created_at: r.get(8)?,
                })
            })
            .map_err(map_db_err)?
            .filter_map(Result::ok)
            .collect();
        Ok(list)
    }

    // ── FULL 9-MODULE REPORTS BUNDLE ────────────────────────────────────────
    pub fn get_reports_bundle(
        &self,
        ctx: &AuthContext,
        date_from: &str,
        date_to: &str,
    ) -> DomainResult<FullReportsBundle> {
        require_permission(ctx.role, Some(&ctx.permissions), Permission::ViewReports)?;
        let can_view_profit = has_permission(ctx.role, Some(&ctx.permissions), Permission::ViewProfit);
        let conn = self.conn()?;

        // 1. Daily Sales & Profit Series (Laporan Grafik)
        let mut s_daily = conn
            .prepare(
                "SELECT substr(transacted_at, 1, 10) AS d,
                        COALESCE(SUM(total_amount), 0),
                        COALESCE(SUM(subtotal - discount_amount - total_cost), 0),
                        COUNT(1)
                 FROM transactions
                 WHERE store_id = ?1 AND status != 'CANCELLED' AND deleted_at IS NULL
                   AND substr(transacted_at, 1, 10) BETWEEN ?2 AND ?3
                 GROUP BY d ORDER BY d ASC",
            )
            .map_err(map_db_err)?;
        let daily_series: Vec<DailySalesPoint> = s_daily
            .query_map(params![ctx.store_id, date_from, date_to], |r| {
                let raw_profit: i64 = r.get(2)?;
                Ok(DailySalesPoint {
                    date: r.get(0)?,
                    sales: r.get(1)?,
                    profit: if can_view_profit { Some(raw_profit) } else { None },
                    transactions: r.get(3)?,
                })
            })
            .map_err(map_db_err)?
            .filter_map(Result::ok)
            .collect();

        // 2. Top Products Sold (Laporan Produk Terjual, prorating order-level discount)
        let mut s_top = conn
            .prepare(
                "SELECT ti.product_id, ti.product_name, ti.unit,
                        SUM(ti.qty),
                        SUM(CASE WHEN t.subtotal > 0 AND t.discount_amount > 0
                            THEN ti.subtotal - CAST(ROUND(t.discount_amount * (CAST(ti.subtotal AS REAL) / t.subtotal)) AS INTEGER)
                            ELSE ti.subtotal END),
                        SUM((CASE WHEN t.subtotal > 0 AND t.discount_amount > 0
                            THEN ti.subtotal - CAST(ROUND(t.discount_amount * (CAST(ti.subtotal AS REAL) / t.subtotal)) AS INTEGER)
                            ELSE ti.subtotal END) - CAST(ROUND(ti.cost_price * ti.qty) AS INTEGER))
                 FROM transaction_items ti
                 JOIN transactions t ON t.id = ti.transaction_id
                 WHERE t.store_id = ?1 AND t.status != 'CANCELLED' AND t.deleted_at IS NULL
                   AND substr(t.transacted_at, 1, 10) BETWEEN ?2 AND ?3
                 GROUP BY ti.product_id, ti.product_name, ti.unit
                 ORDER BY SUM(ti.subtotal) DESC
                 LIMIT 30",
            )
            .map_err(map_db_err)?;
        let top_products: Vec<TopProductReport> = s_top
            .query_map(params![ctx.store_id, date_from, date_to], |r| {
                let raw_p: i64 = r.get(5)?;
                Ok(TopProductReport {
                    product_id: r.get(0)?,
                    product_name: r.get(1)?,
                    unit: r.get(2)?,
                    total_qty: r.get(3)?,
                    total_revenue: r.get(4)?,
                    total_profit: if can_view_profit { Some(raw_p) } else { None },
                })
            })
            .map_err(map_db_err)?
            .filter_map(Result::ok)
            .collect();

        // 3. Cashier Performance (Laporan Kinerja Kasir)
        let mut s_cashier = conn
            .prepare(
                "SELECT u.id, u.full_name, u.role,
                        (SELECT COUNT(1) FROM shifts s WHERE s.user_id = u.id AND substr(s.opened_at, 1, 10) BETWEEN ?2 AND ?3),
                        COUNT(t.id),
                        COALESCE(SUM(t.total_amount), 0)
                 FROM users u
                 LEFT JOIN transactions t ON t.cashier_id = u.id
                   AND t.status != 'CANCELLED' AND t.deleted_at IS NULL
                   AND substr(t.transacted_at, 1, 10) BETWEEN ?2 AND ?3
                 WHERE u.store_id = ?1
                 GROUP BY u.id, u.full_name, u.role
                 ORDER BY COALESCE(SUM(t.total_amount), 0) DESC",
            )
            .map_err(map_db_err)?;
        let cashier_performance: Vec<CashierPerformanceReport> = s_cashier
            .query_map(params![ctx.store_id, date_from, date_to], |r| {
                Ok(CashierPerformanceReport {
                    user_id: r.get(0)?,
                    full_name: r.get(1)?,
                    role: r.get(2)?,
                    shift_count: r.get(3)?,
                    tx_count: r.get(4)?,
                    total_sales: r.get(5)?,
                })
            })
            .map_err(map_db_err)?
            .filter_map(Result::ok)
            .collect();

        // 4. Payment Methods Summary (net collected by payment date, subtracting customer change on cash legs)
        let mut s_pm = conn
            .prepare(
                "SELECT pm.name, COUNT(DISTINCT tp.transaction_id),
                        COALESCE(SUM(
                          MAX(0, tp.amount - CASE
                            WHEN pm.kind = 'CASH' AND t.change_amount > 0 AND tp.id = (
                              SELECT MAX(tp2.id)
                              FROM transaction_payments tp2
                              JOIN payment_methods pm2 ON pm2.id = tp2.payment_method_id
                              WHERE tp2.transaction_id = t.id AND pm2.kind = 'CASH'
                            ) THEN t.change_amount
                            ELSE 0
                          END)
                        ), 0) AS net_collected
                 FROM transaction_payments tp
                 JOIN transactions t ON t.id = tp.transaction_id
                 JOIN payment_methods pm ON pm.id = tp.payment_method_id
                 WHERE t.store_id = ?1 AND t.status != 'CANCELLED' AND t.deleted_at IS NULL
                   AND substr(tp.paid_at, 1, 10) BETWEEN ?2 AND ?3
                 GROUP BY pm.name
                 ORDER BY net_collected DESC",
            )
            .map_err(map_db_err)?;
        let payment_methods: Vec<PaymentMethodSummary> = s_pm
            .query_map(params![ctx.store_id, date_from, date_to], |r| {
                Ok(PaymentMethodSummary {
                    method_name: r.get(0)?,
                    tx_count: r.get(1)?,
                    total_amount: r.get(2)?,
                })
            })
            .map_err(map_db_err)?
            .filter_map(Result::ok)
            .collect();

        // 5. Category Distribution & Stock Valuation (includes variant-level cost*stock, clamping negative stock to 0)
        let mut s_cat = conn
            .prepare(
                "SELECT COALESCE(c.name, 'Tanpa Kategori'), COUNT(p.id),
                        COALESCE(SUM(CASE
                          WHEN p.track_stock = 1 AND p.has_variants = 1 THEN
                            COALESCE((SELECT SUM(CAST(ROUND(MAX(0, v.stock_qty) * v.cost_price) AS INTEGER)) FROM product_variants v WHERE v.product_id = p.id AND v.deleted_at IS NULL), 0)
                          WHEN p.track_stock = 1 THEN
                            CAST(ROUND(MAX(0, p.stock_qty) * p.cost_price) AS INTEGER)
                          ELSE 0
                        END), 0)
                 FROM products p
                 LEFT JOIN categories c ON c.id = p.category_id
                 WHERE p.store_id = ?1 AND p.deleted_at IS NULL
                 GROUP BY COALESCE(c.name, 'Tanpa Kategori')
                 ORDER BY COUNT(p.id) DESC",
            )
            .map_err(map_db_err)?;
        let category_distribution: Vec<CategoryDistributionReport> = s_cat
            .query_map(params![ctx.store_id], |r| {
                let val: i64 = r.get(2)?;
                Ok(CategoryDistributionReport {
                    category_name: r.get(0)?,
                    product_count: r.get(1)?,
                    total_stock_value: if can_view_profit { Some(val) } else { None },
                })
            })
            .map_err(map_db_err)?
            .filter_map(Result::ok)
            .collect();

        let (total_sales, raw_profit, total_transactions): (i64, i64, i64) = conn
            .query_row(
                "SELECT COALESCE(SUM(total_amount), 0),
                        COALESCE(SUM(subtotal - discount_amount - total_cost), 0),
                        COUNT(1)
                 FROM transactions
                 WHERE store_id = ?1 AND status != 'CANCELLED' AND deleted_at IS NULL
                   AND substr(transacted_at, 1, 10) BETWEEN ?2 AND ?3",
                params![ctx.store_id, date_from, date_to],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
            )
            .unwrap_or((0, 0, 0));

        let total_expenses: i64 = conn
            .query_row(
                "SELECT COALESCE(SUM(amount), 0) FROM expenses
                 WHERE store_id = ?1 AND deleted_at IS NULL AND expense_date BETWEEN ?2 AND ?3",
                params![ctx.store_id, date_from, date_to],
                |r| r.get(0),
            )
            .unwrap_or(0);

        let stock_val: i64 = conn
            .query_row(
                "SELECT COALESCE(SUM(CASE
                    WHEN p.has_variants = 1 THEN
                      COALESCE((SELECT SUM(CAST(ROUND(MAX(0, v.stock_qty) * v.cost_price) AS INTEGER)) FROM product_variants v WHERE v.product_id = p.id AND v.deleted_at IS NULL), 0)
                    ELSE CAST(ROUND(MAX(0, p.stock_qty) * p.cost_price) AS INTEGER)
                 END), 0)
                 FROM products p WHERE p.store_id = ?1 AND p.track_stock = 1 AND p.deleted_at IS NULL",
                params![ctx.store_id],
                |r| r.get(0),
            )
            .unwrap_or(0);

        Ok(FullReportsBundle {
            daily_series,
            top_products,
            cashier_performance,
            payment_methods,
            category_distribution,
            total_sales,
            total_expenses,
            total_profit: if can_view_profit { Some(raw_profit) } else { None },
            net_income: if can_view_profit { Some(raw_profit - total_expenses) } else { None },
            total_stock_valuation: if can_view_profit { Some(stock_val) } else { None },
            total_transactions,
        })
    }
}
