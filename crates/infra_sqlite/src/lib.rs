use argon2::password_hash::phc::PasswordHash;
use argon2::password_hash::{PasswordHasher, PasswordVerifier};
use argon2::Argon2;
use core_domain::auth::EnterpriseRole;
use core_domain::costing::{CostingRule, CostingScope, PricingModel};
use core_domain::models::{
    AnomalyFlag, ApprovalRequest, AuditLogRecord, AuditPort, EnterpriseUser, FinanceReadOnlySnapshot,
    FinanceReadPort, HeldSaleRecord, NewAuditRecord, OwnerPort, ProductPriceTarget, SalesPort,
    ShiftReconciliation, StockPort,
};
use core_domain::{DomainError, DomainResult};
use jiff::{Timestamp, ZonedDateTime};

fn local_now_iso() -> String {
    ZonedDateTime::now()
        .strftime("%Y-%m-%dT%H:%M:%S%:z")
        .to_string()
}
use r2d2::{CustomizeConnection, Pool};
use r2d2_sqlite::SqliteConnectionManager;
use rusqlite::{Connection, TransactionBehavior, params};
use shared_audit::hash_chain::{GENESIS_HASH, compute_audit_row_hash};
use std::path::Path;
use ulid::Ulid;

const MIGRATIONS: &[(&str, &str)] = &[
    (
        "0001_init_core_schema",
        include_str!("../../../migrations/0001_init_core_schema.sql"),
    ),
    (
        "0002_fts5_search_indexes",
        include_str!("../../../migrations/0002_fts5_search_indexes.sql"),
    ),
    (
        "0003_sync_outbox_and_dlq",
        include_str!("../../../migrations/0003_sync_outbox_and_dlq.sql"),
    ),
    (
        "0004_enterprise_antifraud_rbac",
        include_str!("../../../migrations/0004_enterprise_antifraud_rbac.sql"),
    ),
    (
        "0005_tax_assistant_and_enhancements",
        include_str!("../../../migrations/0005_tax_assistant_and_enhancements.sql"),
    ),
    (
        "0006_product_sku_code_and_expense_meta",
        include_str!("../../../migrations/0006_product_sku_code_and_expense_meta.sql"),
    ),
    (
        "0007_production_hardening",
        include_str!("../../../migrations/0007_production_hardening.sql"),
    ),
    (
        "0008_operational_logic_fixes",
        include_str!("../../../migrations/0008_operational_logic_fixes.sql"),
    ),
    (
        "0009_log_center_diagnostics",
        include_str!("../../../migrations/0009_log_center_diagnostics.sql"),
    ),
];

#[derive(Debug)]
struct PragmaCustomizer {
    read_only: bool,
    sqlcipher_key: Option<String>,
}

impl CustomizeConnection<Connection, rusqlite::Error> for PragmaCustomizer {
    fn on_acquire(&self, conn: &mut Connection) -> Result<(), rusqlite::Error> {
        if let Some(key) = &self.sqlcipher_key {
            let escaped = key.replace('\'', "''");
            conn.execute_batch(&format!(
                "PRAGMA key = '{escaped}'; PRAGMA cipher_page_size = 4096;"
            ))?;
        }
        conn.execute_batch(
            "PRAGMA journal_mode = WAL;
             PRAGMA synchronous = NORMAL;
             PRAGMA foreign_keys = ON;
             PRAGMA busy_timeout = 5000;",
        )?;
        if self.read_only {
            conn.execute_batch("PRAGMA query_only = ON;")?;
        }
        Ok(())
    }
}

/// Enterprise SQLite Infrastructure Adapter:
/// - `rw_pool`: Read-Write WAL pool (optionally encrypted via SQLCipher)
/// - `ro_pool`: Physically Read-Only pool (`PRAGMA query_only = ON`) dedicated to `module_finance`
#[derive(Clone)]
pub struct EnterpriseSqliteAdapter {
    rw_pool: Pool<SqliteConnectionManager>,
    ro_pool: Pool<SqliteConnectionManager>,
    device_id: String,
}

impl EnterpriseSqliteAdapter {
    pub fn open_file(path: impl AsRef<Path>, sqlcipher_key: Option<String>) -> DomainResult<Self> {
        let p = path.as_ref();
        if let Some(parent) = p.parent() {
            std::fs::create_dir_all(parent)
                .map_err(|e| DomainError::Database(format!("Create dir failed: {e}")))?;
        }

        let rw_pool = Pool::builder()
            .max_size(8)
            .connection_customizer(Box::new(PragmaCustomizer {
                read_only: false,
                sqlcipher_key: sqlcipher_key.clone(),
            }))
            .build(SqliteConnectionManager::file(p))
            .map_err(|e| DomainError::Database(e.to_string()))?;

        let ro_pool = Pool::builder()
            .max_size(4)
            .connection_customizer(Box::new(PragmaCustomizer {
                read_only: true,
                sqlcipher_key,
            }))
            .build(SqliteConnectionManager::file(p))
            .map_err(|e| DomainError::Database(e.to_string()))?;

        let adapter = Self {
            rw_pool,
            ro_pool,
            device_id: format!("ENT-{}", &Ulid::generate().to_string()[18..]),
        };
        adapter.run_migrations()?;
        adapter.seed_enterprise_defaults()?;
        Ok(adapter)
    }

    pub fn open_in_memory() -> DomainResult<Self> {
        let tmp = std::env::temp_dir().join(format!("kasmini_ent_{}.db", Ulid::generate()));
        Self::open_file(tmp, None)
    }

    pub fn device_id(&self) -> &str {
        &self.device_id
    }

    pub fn rw_conn(&self) -> DomainResult<r2d2::PooledConnection<SqliteConnectionManager>> {
        self.rw_pool
            .get()
            .map_err(|e| DomainError::Database(e.to_string()))
    }

    /// Exposed exclusively for read-only finance queries (`PRAGMA query_only = ON`).
    pub fn ro_conn(&self) -> DomainResult<r2d2::PooledConnection<SqliteConnectionManager>> {
        self.ro_pool
            .get()
            .map_err(|e| DomainError::Database(e.to_string()))
    }

    fn run_migrations(&self) -> DomainResult<()> {
        let conn = self.rw_conn()?;
        conn.execute_batch(
            "CREATE TABLE IF NOT EXISTS schema_migrations (version TEXT PRIMARY KEY, applied_at TEXT NOT NULL);",
        )
        .map_err(map_err)?;

        for (ver, sql) in MIGRATIONS {
            let applied: i64 = conn
                .query_row(
                    "SELECT COUNT(1) FROM schema_migrations WHERE version = ?1",
                    params![ver],
                    |r| r.get(0),
                )
                .map_err(map_err)?;
            if applied == 0 {
                conn.execute_batch(sql)
                    .map_err(|e| DomainError::Database(format!("Migration {ver} failed: {e}")))?;
                conn.execute(
                    "INSERT INTO schema_migrations(version, applied_at) VALUES (?1, ?2)",
                    params![ver, Timestamp::now().to_string()],
                )
                .map_err(map_err)?;
            }
        }
        Ok(())
    }

    fn seed_enterprise_defaults(&self) -> DomainResult<()> {
        let conn = self.rw_conn()?;
        let now = Timestamp::now().to_string();
        let store_id = "01JPOSSTOREARISCAPLASTIK01";

        let store_exists: i64 = conn
            .query_row("SELECT COUNT(1) FROM stores WHERE id = ?1", params![store_id], |r| r.get(0))
            .unwrap_or(0);
        if store_exists == 0 {
            conn.execute(
                "INSERT INTO stores (id, name, address, phone, receipt_header, receipt_footer, tax_rate_bps, allow_neg_stock, updated_hlc, created_at, updated_at)
                 VALUES (?1, 'ARISCA PLASTIK', 'Jl. Bunggasi, Anduonohu Kendari', '0812-4567-8900', 'Grosir & Eceran Kemasan Plastik', 'Terima kasih!', 0, 1, '0', ?2, ?2)",
                params![store_id, now],
            )
            .map_err(map_err)?;
        }

        let user_count: i64 = conn
            .query_row("SELECT COUNT(1) FROM enterprise_users", [], |r| r.get(0))
            .unwrap_or(0);

        if user_count == 0 {
            let accounts = [
                ("01JPOSUSEROWNER00000000001", "owner", "Owner (Superuser)", "OWNER", "owner123", "123456"),
                ("01JPOSUSERKASIR00000000002", "kasir", "Kasir 1 (Anduonohu)", "KASIR", "kasir123", "111111"),
                ("01JPOSUSERSTOK000000000003", "stok", "Admin Gudang & Stok", "ADMIN_STOK", "stok123", "222222"),
                ("01JPOSUSERFINANCE000000004", "keuangan", "Admin Keuangan (RO)", "ADMIN_KEUANGAN", "keuangan123", "333333"),
            ];
            for (id, uname, fname, role, pw, pin) in accounts {
                conn.execute(
                    "INSERT OR IGNORE INTO enterprise_users (id, store_id, username, full_name, role_code, password_hash, pin_hash, is_active, created_at, updated_at)
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, 1, ?8, ?8)",
                    params![id, store_id, uname, fname, role, hash_secret(pw)?, hash_secret(pin)?, now],
                )
                .map_err(map_err)?;
            }
        }

        let dev_user_count: i64 = conn
            .query_row("SELECT COUNT(1) FROM users WHERE username = 'dev'", [], |r| r.get(0))
            .unwrap_or(0);
        let dev_ent_count: i64 = conn
            .query_row("SELECT COUNT(1) FROM enterprise_users WHERE username = 'dev'", [], |r| r.get(0))
            .unwrap_or(0);
        if dev_user_count == 0 || dev_ent_count == 0 {
            let dev_pw = hash_secret("dev12345")?;
            let dev_pin = hash_secret("999999")?;
            conn.execute(
                "INSERT OR IGNORE INTO users (id, store_id, username, full_name, role, password_hash, pin_hash, permissions_json, is_active, updated_hlc, created_at, updated_at)
                 VALUES ('01JPOSUSERDEV0000000000005', ?1, 'dev', 'System Developer', 'DEV', ?2, ?3, '{}', 1, '0', ?4, ?4)",
                params![store_id, dev_pw, dev_pin, now],
            )
            .map_err(map_err)?;
            conn.execute(
                "INSERT OR IGNORE INTO enterprise_users (id, store_id, username, full_name, role_code, password_hash, pin_hash, is_active, created_at, updated_at)
                 VALUES ('01JPOSUSERDEV0000000000005', ?1, 'dev', 'System Developer', 'DEV', ?2, ?3, 1, ?4, ?4)",
                params![store_id, dev_pw, dev_pin, now],
            )
            .map_err(map_err)?;
        }

        let rule_count: i64 = conn
            .query_row("SELECT COUNT(1) FROM costing_rules", [], |r| r.get(0))
            .unwrap_or(0);

        if rule_count == 0 {
            conn.execute(
                "INSERT INTO costing_rules (id, store_id, name, scope_type, pricing_model, value_num, min_margin_floor_bps, rounding_step_rp, priority, is_active, created_by, created_at, updated_at)
                 VALUES
                 ('01JCOSTINGGLOBAL0000000001', ?1, 'Default Global Markup 15%', 'GLOBAL', 'PERCENTAGE_MARKUP', 1500, 500, 100, 10, 1, '01JPOSUSEROWNER00000000001', ?2, ?2),
                 ('01JCOSTINGUNITBKS000000002', ?1, 'Margin Tetap Satuan Bks (+Rp 2,000)', 'UNIT', 'FIXED_MARGIN_RP', 2000, 500, 100, 50, 1, '01JPOSUSEROWNER00000000001', ?2, ?2),
                 ('01JCOSTINGUNITKRG000000003', ?1, 'Grosir Karung (Target Gross Margin 9%)', 'UNIT', 'TARGET_GROSS_MARGIN_PCT', 900, 500, 500, 60, 1, '01JPOSUSEROWNER00000000001', ?2, ?2)",
                params![store_id, now],
            )
            .map_err(map_err)?;
            conn.execute(
                "UPDATE costing_rules SET unit_name = 'bks' WHERE id = '01JCOSTINGUNITBKS000000002'",
                [],
            )
            .map_err(map_err)?;
            conn.execute(
                "UPDATE costing_rules SET unit_name = 'krg' WHERE id = '01JCOSTINGUNITKRG000000003'",
                [],
            )
            .map_err(map_err)?;
        }

        Ok(())
    }

    pub fn authenticate_enterprise_user(
        &self,
        username: &str,
        password: &str,
    ) -> DomainResult<EnterpriseUser> {
        let conn = self.rw_conn()?;
        let row = conn
            .query_row(
                "SELECT id, store_id, username, full_name, role_code, password_hash, is_active, created_at
                 FROM enterprise_users WHERE username = ?1",
                params![username.trim().to_lowercase()],
                |r| {
                    Ok((
                        r.get::<_, String>(0)?,
                        r.get::<_, String>(1)?,
                        r.get::<_, String>(2)?,
                        r.get::<_, String>(3)?,
                        r.get::<_, String>(4)?,
                        r.get::<_, String>(5)?,
                        r.get::<_, i64>(6)?,
                        r.get::<_, String>(7)?,
                    ))
                },
            )
            .map_err(|_| DomainError::Unauthorized("Username atau password salah".into()))?;

        if row.6 == 0 || !verify_secret(password, &row.5) {
            return Err(DomainError::Unauthorized("Username atau password salah".into()));
        }

        Ok(EnterpriseUser {
            id: row.0,
            store_id: row.1,
            username: row.2,
            full_name: row.3,
            role: EnterpriseRole::from_code(&row.4)?,
            is_active: true,
            created_at: row.7,
        })
    }

    pub fn authenticate_enterprise_pin(&self, pin: &str) -> DomainResult<EnterpriseUser> {
        let conn = self.rw_conn()?;
        let mut stmt = conn
            .prepare(
                "SELECT id, store_id, username, full_name, role_code, pin_hash, created_at
                 FROM enterprise_users WHERE is_active = 1 AND pin_hash IS NOT NULL",
            )
            .map_err(map_err)?;
        let rows = stmt
            .query_map([], |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, String>(2)?,
                    r.get::<_, String>(3)?,
                    r.get::<_, String>(4)?,
                    r.get::<_, String>(5)?,
                    r.get::<_, String>(6)?,
                ))
            })
            .map_err(map_err)?;

        for r in rows {
            let row = r.map_err(map_err)?;
            if verify_secret(pin.trim(), &row.5) {
                return Ok(EnterpriseUser {
                    id: row.0,
                    store_id: row.1,
                    username: row.2,
                    full_name: row.3,
                    role: EnterpriseRole::from_code(&row.4)?,
                    is_active: true,
                    created_at: row.6,
                });
            }
        }
        Err(DomainError::Unauthorized("PIN tidak valid".into()))
    }
}

// ============================================================================
// PORT 1: AUDIT PORT (Atomic BEGIN IMMEDIATE SHA-256 Hash Chaining)
// ============================================================================
impl AuditPort for EnterpriseSqliteAdapter {
    fn append_chained(&self, entry: NewAuditRecord) -> DomainResult<AuditLogRecord> {
        let mut conn = self.rw_conn()?;
        let tx = conn
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(map_err)?;

        let prev_hash: String = tx
            .query_row(
                "SELECT row_hash FROM audit_logs WHERE store_id = ?1 ORDER BY seq_id DESC LIMIT 1",
                params![entry.store_id],
                |r| r.get(0),
            )
            .unwrap_or_else(|_| GENESIS_HASH.to_string());

        let id = Ulid::generate().to_string();
        let timestamp = Timestamp::now().to_string();
        let old_str = entry.old_value.as_ref().map(|v| v.to_string());
        let new_str = entry.new_value.as_ref().map(|v| v.to_string());
        let module_str = entry.module.as_str().to_string();

        let row_hash = compute_audit_row_hash(
            &prev_hash,
            &id,
            &timestamp,
            &entry.user_id,
            &entry.user_role,
            &module_str,
            &entry.action,
            &entry.entity_type,
            &entry.entity_id,
            entry.reason_code.as_deref(),
            old_str.as_deref(),
            new_str.as_deref(),
            &entry.ip_address,
            &entry.device_id,
        );

        tx.execute(
            "INSERT INTO audit_logs (id, store_id, user_id, user_role, module, action, entity_type, entity_id, reason_code, old_value, new_value, ip_address, device_id, timestamp, prev_hash, row_hash)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16)",
            params![
                id,
                entry.store_id,
                entry.user_id,
                entry.user_role,
                module_str,
                entry.action,
                entry.entity_type,
                entry.entity_id,
                entry.reason_code,
                old_str,
                new_str,
                entry.ip_address,
                entry.device_id,
                timestamp,
                prev_hash,
                row_hash
            ],
        )
        .map_err(map_err)?;

        let seq_id = tx.last_insert_rowid();
        tx.commit().map_err(map_err)?;

        Ok(AuditLogRecord {
            seq_id,
            id,
            store_id: entry.store_id,
            user_id: entry.user_id,
            user_role: entry.user_role,
            module: module_str,
            action: entry.action,
            entity_type: entry.entity_type,
            entity_id: entry.entity_id,
            reason_code: entry.reason_code,
            old_value: old_str,
            new_value: new_str,
            ip_address: entry.ip_address,
            device_id: entry.device_id,
            timestamp,
            prev_hash,
            row_hash,
        })
    }

    fn list_audit_logs(&self, store_id: &str, module: Option<&str>, limit: i64) -> DomainResult<Vec<AuditLogRecord>> {
        let conn = self.rw_conn()?;
        let mut stmt = conn
            .prepare(
                "SELECT seq_id, id, store_id, user_id, user_role, module, action, entity_type, entity_id,
                        reason_code, old_value, new_value, ip_address, device_id, timestamp, prev_hash, row_hash
                 FROM audit_logs
                 WHERE store_id = ?1 AND (?2 IS NULL OR module = ?2)
                 ORDER BY seq_id DESC
                 LIMIT ?3",
            )
            .map_err(map_err)?;

        let list = stmt
            .query_map(params![store_id, module, limit.clamp(1, 500)], map_audit_row)
            .map_err(map_err)?
            .filter_map(Result::ok)
            .collect();
        Ok(list)
    }

    fn fetch_all_audit_logs_asc(&self, store_id: &str) -> DomainResult<Vec<AuditLogRecord>> {
        let conn = self.rw_conn()?;
        let mut stmt = conn
            .prepare(
                "SELECT seq_id, id, store_id, user_id, user_role, module, action, entity_type, entity_id,
                        reason_code, old_value, new_value, ip_address, device_id, timestamp, prev_hash, row_hash
                 FROM audit_logs WHERE store_id = ?1 ORDER BY seq_id ASC",
            )
            .map_err(map_err)?;
        let list = stmt
            .query_map(params![store_id], map_audit_row)
            .map_err(map_err)?
            .filter_map(Result::ok)
            .collect();
        Ok(list)
    }

    fn insert_anomaly(&self, flag: &AnomalyFlag) -> DomainResult<()> {
        let conn = self.rw_conn()?;
        // Avoid duplicate open flags for same (rule_code, reference_id)
        let dup: i64 = conn
            .query_row(
                "SELECT COUNT(1) FROM anomaly_flags WHERE store_id = ?1 AND rule_code = ?2 AND COALESCE(reference_id, '') = COALESCE(?3, '') AND status = 'OPEN'",
                params![flag.store_id, flag.rule_code, flag.reference_id],
                |r| r.get(0),
            )
            .unwrap_or(0);
        if dup > 0 {
            return Ok(());
        }
        conn.execute(
            "INSERT INTO anomaly_flags (id, store_id, rule_code, severity, suspect_user_id, suspect_name, reference_id, summary, evidence_json, status, detected_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)",
            params![
                flag.id,
                flag.store_id,
                flag.rule_code,
                flag.severity,
                flag.suspect_user_id,
                flag.suspect_name,
                flag.reference_id,
                flag.summary,
                flag.evidence_json,
                flag.status,
                flag.detected_at
            ],
        )
        .map_err(map_err)?;
        Ok(())
    }

    fn list_anomalies(&self, store_id: &str, status: Option<&str>) -> DomainResult<Vec<AnomalyFlag>> {
        let conn = self.rw_conn()?;
        let mut stmt = conn
            .prepare(
                "SELECT id, store_id, rule_code, severity, suspect_user_id, suspect_name, reference_id, summary, evidence_json, status, detected_at, resolved_by, resolved_at
                 FROM anomaly_flags
                 WHERE store_id = ?1 AND (?2 IS NULL OR status = ?2)
                 ORDER BY detected_at DESC
                 LIMIT 200",
            )
            .map_err(map_err)?;
        let list = stmt
            .query_map(params![store_id, status], |r| {
                Ok(AnomalyFlag {
                    id: r.get(0)?,
                    store_id: r.get(1)?,
                    rule_code: r.get(2)?,
                    severity: r.get(3)?,
                    suspect_user_id: r.get(4)?,
                    suspect_name: r.get(5)?,
                    reference_id: r.get(6)?,
                    summary: r.get(7)?,
                    evidence_json: r.get(8)?,
                    status: r.get(9)?,
                    detected_at: r.get(10)?,
                    resolved_by: r.get(11)?,
                    resolved_at: r.get(12)?,
                })
            })
            .map_err(map_err)?
            .filter_map(Result::ok)
            .collect();
        Ok(list)
    }

    fn resolve_anomaly(&self, id: &str, status: &str, resolver_id: &str) -> DomainResult<()> {
        let conn = self.rw_conn()?;
        conn.execute(
            "UPDATE anomaly_flags SET status = ?1, resolved_by = ?2, resolved_at = ?3 WHERE id = ?4",
            params![status, resolver_id, Timestamp::now().to_string(), id],
        )
        .map_err(map_err)?;
        Ok(())
    }
}

// ============================================================================
// PORT 2: SALES PORT (Blind Shift Closing + Approval Hold)
// ============================================================================
impl SalesPort for EnterpriseSqliteAdapter {
    fn open_shift(
        &self,
        store_id: &str,
        cashier_id: &str,
        cashier_name: &str,
        device_id: &str,
        opening_cash: i64,
    ) -> DomainResult<ShiftReconciliation> {
        let conn = self.rw_conn()?;
        let id = Ulid::generate().to_string();
        let now = local_now_iso();
        conn.execute(
            "INSERT INTO shift_reconciliations (id, store_id, cashier_id, cashier_name, device_id, opened_at, opening_cash, discrepancy_status)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, 'OPEN')",
            params![id, store_id, cashier_id, cashier_name, device_id, now, opening_cash],
        )
        .map_err(map_err)?;

        Ok(ShiftReconciliation {
            id,
            store_id: store_id.to_string(),
            cashier_id: cashier_id.to_string(),
            cashier_name: cashier_name.to_string(),
            device_id: device_id.to_string(),
            opened_at: now,
            closed_at: None,
            opening_cash,
            actual_physical_cash: None,
            expected_system_cash: None,
            discrepancy_amount: None,
            discrepancy_status: "OPEN".into(),
            void_count: 0,
            discount_total: 0,
            no_sale_drawer_opens: 0,
            closing_notes: String::new(),
        })
    }

    fn get_open_shift(&self, cashier_id: &str) -> DomainResult<Option<ShiftReconciliation>> {
        let conn = self.rw_conn()?;
        let row = conn
            .query_row(
                "SELECT id, store_id, cashier_id, cashier_name, device_id, opened_at, closed_at,
                        opening_cash, actual_physical_cash, expected_system_cash, discrepancy_amount,
                        discrepancy_status, void_count, discount_total, no_sale_drawer_opens, closing_notes
                 FROM shift_reconciliations
                 WHERE cashier_id = ?1 AND discrepancy_status = 'OPEN'
                 ORDER BY opened_at DESC LIMIT 1",
                params![cashier_id],
                map_shift_row,
            )
            .ok();
        Ok(row)
    }

    fn blind_close_shift(
        &self,
        shift_id: &str,
        actual_physical_cash: i64,
        notes: &str,
    ) -> DomainResult<ShiftReconciliation> {
        let conn = self.rw_conn()?;
        let now = local_now_iso();

        let (opening_cash, opened_at, cashier_id, current_status): (i64, String, String, String) = conn
            .query_row(
                "SELECT opening_cash, opened_at, cashier_id, discrepancy_status FROM shift_reconciliations WHERE id = ?1",
                params![shift_id],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
            )
            .map_err(|_| DomainError::NotFound(format!("Shift {shift_id}")))?;

        if current_status != "OPEN" {
            return Err(DomainError::Validation("Shift ini sudah ditutup sebelumnya".into()));
        }

        let cash_sales: i64 = conn
            .query_row(
                "SELECT COALESCE(SUM(
                    MAX(0, tp.amount - CASE
                      WHEN t.change_amount > 0 AND tp.id = (
                        SELECT MAX(tp2.id)
                        FROM transaction_payments tp2
                        JOIN payment_methods pm2 ON pm2.id = tp2.payment_method_id
                        WHERE tp2.transaction_id = t.id AND pm2.kind = 'CASH'
                      ) THEN t.change_amount
                      ELSE 0
                    END)
                 ), 0)
                 FROM transaction_payments tp
                 JOIN transactions t ON t.id = tp.transaction_id
                 JOIN payment_methods pm ON pm.id = tp.payment_method_id
                 WHERE t.status != 'CANCELLED'
                   AND t.deleted_at IS NULL
                   AND pm.kind = 'CASH'
                   AND (tp.shift_id = ?1 OR (tp.shift_id IS NULL AND (t.shift_id = ?1 OR (t.cashier_id = ?2 AND t.transacted_at >= ?3))))",
                params![shift_id, cashier_id, opened_at],
                |r| r.get(0),
            )
            .unwrap_or(0);

        let void_count: i64 = conn
            .query_row(
                "SELECT COUNT(1) FROM transactions
                 WHERE status = 'CANCELLED' AND deleted_at IS NULL
                   AND (shift_id = ?1 OR (shift_id IS NULL AND cashier_id = ?2 AND transacted_at >= ?3))",
                params![shift_id, cashier_id, opened_at],
                |r| r.get(0),
            )
            .unwrap_or(0);

        let discount_total: i64 = conn
            .query_row(
                "SELECT COALESCE(SUM(t.discount_amount), 0) + COALESCE((
                    SELECT SUM(ti.discount_amount)
                    FROM transaction_items ti
                    JOIN transactions t2 ON t2.id = ti.transaction_id
                    WHERE t2.status != 'CANCELLED' AND t2.deleted_at IS NULL
                      AND (t2.shift_id = ?1 OR (t2.shift_id IS NULL AND t2.cashier_id = ?2 AND t2.transacted_at >= ?3))
                 ), 0)
                 FROM transactions t
                 WHERE t.status != 'CANCELLED' AND t.deleted_at IS NULL
                   AND (t.shift_id = ?1 OR (t.shift_id IS NULL AND t.cashier_id = ?2 AND t.transacted_at >= ?3))",
                params![shift_id, cashier_id, opened_at],
                |r| r.get(0),
            )
            .unwrap_or(0);

        let expected_system_cash = opening_cash + cash_sales;
        let discrepancy = actual_physical_cash - expected_system_cash;
        let status = if discrepancy < 0 {
            "SHORTAGE"
        } else if discrepancy > 0 {
            "OVERAGE"
        } else {
            "BALANCED"
        };

        conn.execute(
            "UPDATE shift_reconciliations
             SET closed_at = ?1, actual_physical_cash = ?2, expected_system_cash = ?3,
                 discrepancy_amount = ?4, discrepancy_status = ?5, void_count = ?6,
                 discount_total = ?7, closing_notes = ?8
             WHERE id = ?9",
            params![
                now,
                actual_physical_cash,
                expected_system_cash,
                discrepancy,
                status,
                void_count,
                discount_total,
                notes,
                shift_id
            ],
        )
        .map_err(map_err)?;

        conn.query_row(
            "SELECT id, store_id, cashier_id, cashier_name, device_id, opened_at, closed_at,
                    opening_cash, actual_physical_cash, expected_system_cash, discrepancy_amount,
                    discrepancy_status, void_count, discount_total, no_sale_drawer_opens, closing_notes
             FROM shift_reconciliations WHERE id = ?1",
            params![shift_id],
            map_shift_row,
        )
        .map_err(map_err)
    }

    fn create_held_sale_and_approval(
        &self,
        store_id: &str,
        shift_id: Option<&str>,
        cashier_id: &str,
        cashier_name: &str,
        action_type: &str,
        reference_id: &str,
        payload_json: &str,
        subtotal: i64,
        discount_amount: i64,
        discount_bps: i64,
        reason_code: &str,
        reason_note: &str,
    ) -> DomainResult<(HeldSaleRecord, ApprovalRequest)> {
        let mut conn = self.rw_conn()?;
        let tx = conn.transaction().map_err(map_err)?;
        let now = Timestamp::now();
        let now_str = now.to_string();
        let expires_str = Timestamp::from_second(now.as_second() + 1800)
            .unwrap_or(now)
            .to_string();
        let approval_id = Ulid::generate().to_string();
        let held_id = reference_id.to_string();
        let total_amount = (subtotal - discount_amount).max(0);

        tx.execute(
            "INSERT INTO approval_requests (id, store_id, requester_id, requester_name, module, action_type, reference_id, requested_payload, reason_code, reason_note, status, requested_at, expires_at)
             VALUES (?1, ?2, ?3, ?4, 'SALES', ?5, ?6, ?7, ?8, ?9, 'PENDING', ?10, ?11)",
            params![
                approval_id,
                store_id,
                cashier_id,
                cashier_name,
                action_type,
                held_id,
                payload_json,
                reason_code,
                reason_note,
                now_str,
                expires_str
            ],
        )
        .map_err(map_err)?;

        tx.execute(
            "INSERT INTO held_sales (id, store_id, shift_id, cashier_id, cashier_name, approval_id, payload_json, subtotal, discount_amount, discount_bps, total_amount, status, created_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, 'ON_HOLD_APPROVAL', ?12)",
            params![
                held_id,
                store_id,
                shift_id,
                cashier_id,
                cashier_name,
                approval_id,
                payload_json,
                subtotal,
                discount_amount,
                discount_bps,
                total_amount,
                now_str
            ],
        )
        .map_err(map_err)?;

        tx.commit().map_err(map_err)?;

        Ok((
            HeldSaleRecord {
                id: held_id.clone(),
                store_id: store_id.to_string(),
                shift_id: shift_id.map(str::to_string),
                cashier_id: cashier_id.to_string(),
                cashier_name: cashier_name.to_string(),
                approval_id: approval_id.clone(),
                payload_json: payload_json.to_string(),
                subtotal,
                discount_amount,
                discount_bps,
                total_amount,
                status: "ON_HOLD_APPROVAL".into(),
                created_at: now_str.clone(),
            },
            ApprovalRequest {
                id: approval_id,
                store_id: store_id.to_string(),
                requester_id: cashier_id.to_string(),
                requester_name: cashier_name.to_string(),
                module: "SALES".into(),
                action_type: action_type.to_string(),
                reference_id: held_id,
                requested_payload: payload_json.to_string(),
                reason_code: reason_code.to_string(),
                reason_note: reason_note.to_string(),
                status: "PENDING".into(),
                approval_channel: None,
                approver_id: None,
                decision_note: None,
                requested_at: now_str,
                resolved_at: None,
                expires_at: expires_str,
            },
        ))
    }

    fn create_void_approval_request(
        &self,
        store_id: &str,
        requester_id: &str,
        requester_name: &str,
        transaction_id: &str,
        reason_code: &str,
        reason_note: &str,
    ) -> DomainResult<ApprovalRequest> {
        let conn = self.rw_conn()?;
        let now = Timestamp::now();
        let now_str = now.to_string();
        let expires_str = Timestamp::from_second(now.as_second() + 1800)
            .unwrap_or(now)
            .to_string();
        let id = Ulid::generate().to_string();
        let payload = serde_json::json!({
            "transaction_id": transaction_id,
            "reason_code": reason_code,
            "reason_note": reason_note
        })
        .to_string();

        conn.execute(
            "INSERT INTO approval_requests (id, store_id, requester_id, requester_name, module, action_type, reference_id, requested_payload, reason_code, reason_note, status, requested_at, expires_at)
             VALUES (?1, ?2, ?3, ?4, 'SALES', 'VOID_TRANSACTION', ?5, ?6, ?7, ?8, 'PENDING', ?9, ?10)",
            params![
                id,
                store_id,
                requester_id,
                requester_name,
                transaction_id,
                payload,
                reason_code,
                reason_note,
                now_str,
                expires_str
            ],
        )
        .map_err(map_err)?;

        Ok(ApprovalRequest {
            id,
            store_id: store_id.to_string(),
            requester_id: requester_id.to_string(),
            requester_name: requester_name.to_string(),
            module: "SALES".into(),
            action_type: "VOID_TRANSACTION".into(),
            reference_id: transaction_id.to_string(),
            requested_payload: payload,
            reason_code: reason_code.to_string(),
            reason_note: reason_note.to_string(),
            status: "PENDING".into(),
            approval_channel: None,
            approver_id: None,
            decision_note: None,
            requested_at: now_str,
            resolved_at: None,
            expires_at: expires_str,
        })
    }

    fn increment_shift_no_sale(&self, shift_id: &str) -> DomainResult<i64> {
        let conn = self.rw_conn()?;
        conn.execute(
            "UPDATE shift_reconciliations SET no_sale_drawer_opens = no_sale_drawer_opens + 1 WHERE id = ?1",
            params![shift_id],
        )
        .map_err(map_err)?;
        conn.query_row(
            "SELECT no_sale_drawer_opens FROM shift_reconciliations WHERE id = ?1",
            params![shift_id],
            |r| r.get(0),
        )
        .map_err(map_err)
    }

    fn list_recent_shifts(&self, store_id: &str, limit: i64) -> DomainResult<Vec<ShiftReconciliation>> {
        let conn = self.rw_conn()?;
        let mut stmt = conn
            .prepare(
                "SELECT id, store_id, cashier_id, cashier_name, device_id, opened_at, closed_at,
                        opening_cash, actual_physical_cash, expected_system_cash, discrepancy_amount,
                        discrepancy_status, void_count, discount_total, no_sale_drawer_opens, closing_notes
                 FROM shift_reconciliations WHERE store_id = ?1 ORDER BY opened_at DESC LIMIT ?2",
            )
            .map_err(map_err)?;
        let list = stmt
            .query_map(params![store_id, limit], map_shift_row)
            .map_err(map_err)?
            .filter_map(Result::ok)
            .collect();
        Ok(list)
    }
}

// ============================================================================
// PORT 3: STOCK PORT (Mandatory Reason Code + Costing Integration)
// ============================================================================
impl StockPort for EnterpriseSqliteAdapter {
    fn list_active_costing_rules(&self, store_id: &str) -> DomainResult<Vec<CostingRule>> {
        self.list_costing_rules(store_id)
    }

    fn record_reasoned_stock_adjustment(
        &self,
        store_id: &str,
        user_id: &str,
        product_id: &str,
        movement_type: &str,
        quantity: f64,
        reason_code: &str,
        note: &str,
    ) -> DomainResult<(String, f64, f64)> {
        let mut conn = self.rw_conn()?;
        let tx = conn.transaction().map_err(map_err)?;
        let now = Timestamp::now().to_string();

        let old_stock: f64 = tx
            .query_row(
                "SELECT stock_qty FROM products WHERE id = ?1 AND store_id = ?2",
                params![product_id, store_id],
                |r| r.get(0),
            )
            .map_err(|_| DomainError::NotFound(format!("Produk {product_id}")))?;

        let mt = movement_type.to_uppercase();
        let (delta, new_stock) = match mt.as_str() {
            "RESTOCK" => (quantity.abs(), old_stock + quantity.abs()),
            "WASTE" => (-quantity.abs(), old_stock - quantity.abs()),
            "REVISION" => (quantity.max(0.0) - old_stock, quantity.max(0.0)),
            _ => return Err(DomainError::Validation("Tipe mutasi stok harus RESTOCK, REVISION, atau WASTE".into())),
        };

        tx.execute(
            "UPDATE products SET track_stock = 1, stock_qty = ?1, updated_at = ?2 WHERE id = ?3",
            params![new_stock, now, product_id],
        )
        .map_err(map_err)?;

        // Ensure referenced user_id exists in legacy users table or use owner fallback for FK safety
        let fk_user: String = tx
            .query_row("SELECT id FROM users WHERE id = ?1", params![user_id], |r| r.get(0))
            .unwrap_or_else(|_| {
                tx.query_row("SELECT id FROM users LIMIT 1", [], |r| r.get(0))
                    .unwrap_or_else(|_| user_id.to_string())
            });

        let mov_id = Ulid::generate().to_string();
        tx.execute(
            "INSERT INTO stock_movements (id, store_id, product_id, user_id, movement_type, qty_delta, stock_after, note, created_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)",
            params![mov_id, store_id, product_id, fk_user, mt, delta, new_stock, format!("[{reason_code}] {note}"), now],
        )
        .map_err(map_err)?;

        tx.execute(
            "INSERT INTO stock_adjustment_reasons (movement_id, reason_code, created_at) VALUES (?1, ?2, ?3)",
            params![mov_id, reason_code, now],
        )
        .map_err(map_err)?;

        tx.commit().map_err(map_err)?;
        Ok((mov_id, old_stock, new_stock))
    }

    fn update_product_prices_from_costing(
        &self,
        product_id: &str,
        cost_price: i64,
        sell_price: i64,
    ) -> DomainResult<()> {
        let conn = self.rw_conn()?;
        conn.execute(
            "UPDATE products SET cost_price = ?1, sell_price = ?2, updated_at = ?3 WHERE id = ?4",
            params![cost_price, sell_price, Timestamp::now().to_string(), product_id],
        )
        .map_err(map_err)?;
        Ok(())
    }
}

// ============================================================================
// PORT 4: FINANCE READ-ONLY PORT (Uses `ro_pool` with `PRAGMA query_only = ON`!)
// ============================================================================
impl FinanceReadPort for EnterpriseSqliteAdapter {
    fn get_readonly_snapshot(
        &self,
        store_id: &str,
        date_from: &str,
        date_to: &str,
    ) -> DomainResult<FinanceReadOnlySnapshot> {
        let conn = self.ro_conn()?;
        let (total_sales, total_transactions): (i64, i64) = conn
            .query_row(
                "SELECT COALESCE(SUM(total_amount), 0), COUNT(1)
                 FROM transactions
                 WHERE store_id = ?1 AND status != 'CANCELLED' AND deleted_at IS NULL
                   AND substr(transacted_at, 1, 10) BETWEEN ?2 AND ?3",
                params![store_id, date_from, date_to],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .unwrap_or((0, 0));

        let total_expenses: i64 = conn
            .query_row(
                "SELECT COALESCE(SUM(amount), 0) FROM expenses
                 WHERE store_id = ?1 AND deleted_at IS NULL AND expense_date BETWEEN ?2 AND ?3",
                params![store_id, date_from, date_to],
                |r| r.get(0),
            )
            .unwrap_or(0);

        let (shortage_cnt, shortage_rp): (i64, i64) = conn
            .query_row(
                "SELECT COUNT(1), COALESCE(SUM(ABS(discrepancy_amount)), 0)
                 FROM shift_reconciliations
                 WHERE store_id = ?1 AND discrepancy_status = 'SHORTAGE'",
                params![store_id],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .unwrap_or((0, 0));

        drop(conn);
        let recent_reconciliations = self.list_shift_reconciliations_readonly(store_id, 20)?;

        Ok(FinanceReadOnlySnapshot {
            total_sales,
            total_expenses,
            total_transactions,
            total_shortage_shifts: shortage_cnt,
            total_shortage_rp: shortage_rp,
            recent_reconciliations,
        })
    }

    fn list_shift_reconciliations_readonly(
        &self,
        store_id: &str,
        limit: i64,
    ) -> DomainResult<Vec<ShiftReconciliation>> {
        let conn = self.ro_conn()?;
        let mut stmt = conn
            .prepare(
                "SELECT id, store_id, cashier_id, cashier_name, device_id, opened_at, closed_at,
                        opening_cash, actual_physical_cash, expected_system_cash, discrepancy_amount,
                        discrepancy_status, void_count, discount_total, no_sale_drawer_opens, closing_notes
                 FROM shift_reconciliations WHERE store_id = ?1 ORDER BY opened_at DESC LIMIT ?2",
            )
            .map_err(map_err)?;
        let list = stmt
            .query_map(params![store_id, limit], map_shift_row)
            .map_err(map_err)?
            .filter_map(Result::ok)
            .collect();
        Ok(list)
    }
}

// ============================================================================
// PORT 5: OWNER PORT (Dynamic Costing Rules, Approvals, Enterprise Users)
// ============================================================================
impl OwnerPort for EnterpriseSqliteAdapter {
    fn list_costing_rules(&self, store_id: &str) -> DomainResult<Vec<CostingRule>> {
        let conn = self.rw_conn()?;
        let mut stmt = conn
            .prepare(
                "SELECT id, store_id, name, scope_type, category_id, unit_name, product_id,
                        pricing_model, value_num, min_margin_floor_bps, rounding_step_rp,
                        priority, is_active, created_by, created_at, updated_at,
                        variant_name, min_qty
                 FROM costing_rules WHERE store_id = ?1 ORDER BY priority DESC, name ASC",
            )
            .map_err(map_err)?;
        let list = stmt
            .query_map(params![store_id], |r| {
                let scope_s: String = r.get(3)?;
                let model_s: String = r.get(7)?;
                Ok(CostingRule {
                    id: r.get(0)?,
                    store_id: r.get(1)?,
                    name: r.get(2)?,
                    scope_type: CostingScope::from_str_lossy(&scope_s),
                    category_id: r.get(4)?,
                    unit_name: r.get(5)?,
                    product_id: r.get(6)?,
                    variant_name: r.get(16).ok().flatten(),
                    min_qty: r.get::<_, f64>(17).unwrap_or(1.0),
                    pricing_model: PricingModel::from_str_lossy(&model_s),
                    value_num: r.get(8)?,
                    min_margin_floor_bps: r.get(9)?,
                    rounding_step_rp: r.get(10)?,
                    priority: r.get(11)?,
                    is_active: r.get::<_, i64>(12)? != 0,
                    created_by: r.get(13)?,
                    created_at: r.get(14)?,
                    updated_at: r.get(15)?,
                })
            })
            .map_err(map_err)?
            .filter_map(Result::ok)
            .collect();
        Ok(list)
    }

    fn upsert_costing_rule(&self, rule: &CostingRule) -> DomainResult<CostingRule> {
        let conn = self.rw_conn()?;
        conn.execute(
            "INSERT INTO costing_rules (id, store_id, name, scope_type, category_id, unit_name, product_id, variant_name, min_qty, pricing_model, value_num, min_margin_floor_bps, rounding_step_rp, priority, is_active, created_by, created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18)
             ON CONFLICT(id) DO UPDATE SET
               name = excluded.name,
               scope_type = excluded.scope_type,
               category_id = excluded.category_id,
               unit_name = excluded.unit_name,
               product_id = excluded.product_id,
               variant_name = excluded.variant_name,
               min_qty = excluded.min_qty,
               pricing_model = excluded.pricing_model,
               value_num = excluded.value_num,
               min_margin_floor_bps = excluded.min_margin_floor_bps,
               rounding_step_rp = excluded.rounding_step_rp,
               priority = excluded.priority,
               is_active = excluded.is_active,
               updated_at = excluded.updated_at",
            params![
                rule.id,
                rule.store_id,
                rule.name,
                rule.scope_type.as_str(),
                rule.category_id,
                rule.unit_name,
                rule.product_id,
                rule.variant_name,
                rule.min_qty.max(1.0),
                rule.pricing_model.as_str(),
                rule.value_num,
                rule.min_margin_floor_bps,
                rule.rounding_step_rp,
                rule.priority,
                rule.is_active as i64,
                rule.created_by,
                rule.created_at,
                rule.updated_at
            ],
        )
        .map_err(map_err)?;
        Ok(rule.clone())
    }

    fn delete_costing_rule(&self, store_id: &str, rule_id: &str) -> DomainResult<()> {
        let conn = self.rw_conn()?;
        conn.execute(
            "DELETE FROM costing_rules WHERE id = ?1 AND store_id = ?2",
            params![rule_id, store_id],
        )
        .map_err(map_err)?;
        Ok(())
    }

    fn list_products_for_reprice(&self, store_id: &str) -> DomainResult<Vec<ProductPriceTarget>> {
        let conn = self.rw_conn()?;
        let mut stmt = conn
            .prepare(
                "SELECT id, category_id, unit, cost_price, sell_price FROM products WHERE store_id = ?1 AND deleted_at IS NULL",
            )
            .map_err(map_err)?;
        let list = stmt
            .query_map(params![store_id], |r| {
                Ok(ProductPriceTarget {
                    id: r.get(0)?,
                    category_id: r.get(1)?,
                    unit: r.get(2)?,
                    cost_price: r.get(3)?,
                    current_sell_price: r.get(4)?,
                })
            })
            .map_err(map_err)?
            .filter_map(Result::ok)
            .collect();
        Ok(list)
    }

    fn apply_product_reprice(&self, product_id: &str, new_sell_price: i64) -> DomainResult<()> {
        let conn = self.rw_conn()?;
        conn.execute(
            "UPDATE products SET sell_price = ?1, updated_at = ?2 WHERE id = ?3",
            params![new_sell_price, Timestamp::now().to_string(), product_id],
        )
        .map_err(map_err)?;
        Ok(())
    }

    fn list_approval_requests(
        &self,
        store_id: &str,
        status: Option<&str>,
    ) -> DomainResult<Vec<ApprovalRequest>> {
        let conn = self.rw_conn()?;
        let mut stmt = conn
            .prepare(
                "SELECT id, store_id, requester_id, requester_name, module, action_type, reference_id,
                        requested_payload, reason_code, reason_note, status, approval_channel,
                        approver_id, decision_note, requested_at, resolved_at, expires_at
                 FROM approval_requests
                 WHERE store_id = ?1 AND (?2 IS NULL OR status = ?2)
                 ORDER BY requested_at DESC LIMIT 100",
            )
            .map_err(map_err)?;
        let list = stmt
            .query_map(params![store_id, status], map_approval_row)
            .map_err(map_err)?
            .filter_map(Result::ok)
            .collect();
        Ok(list)
    }

    fn resolve_approval_request(
        &self,
        approval_id: &str,
        approved: bool,
        channel: &str,
        approver_id: &str,
        decision_note: &str,
    ) -> DomainResult<ApprovalRequest> {
        let conn = self.rw_conn()?;
        let now = Timestamp::now().to_string();
        let next_status = if approved { "APPROVED" } else { "REJECTED" };
        let updated = conn
            .execute(
                "UPDATE approval_requests
                 SET status = ?1, approval_channel = ?2, approver_id = ?3, decision_note = ?4, resolved_at = ?5
                 WHERE id = ?6 AND status = 'PENDING'",
                params![next_status, channel, approver_id, decision_note, now, approval_id],
            )
            .map_err(map_err)?;
        if updated == 0 {
            return Err(DomainError::NotFound(format!(
                "Approval request {approval_id} tidak ditemukan atau sudah diproses"
            )));
        }

        let held_status = if approved { "COMPLETED" } else { "REJECTED" };
        let _ = conn.execute(
            "UPDATE held_sales SET status = ?1, resolved_at = ?2 WHERE approval_id = ?3",
            params![held_status, now, approval_id],
        );

        conn.query_row(
            "SELECT id, store_id, requester_id, requester_name, module, action_type, reference_id,
                    requested_payload, reason_code, reason_note, status, approval_channel,
                    approver_id, decision_note, requested_at, resolved_at, expires_at
             FROM approval_requests WHERE id = ?1",
            params![approval_id],
            map_approval_row,
        )
        .map_err(map_err)
    }

    fn verify_owner_pin(&self, pin: &str) -> DomainResult<Option<EnterpriseUser>> {
        let conn = self.rw_conn()?;
        let mut stmt = conn
            .prepare(
                "SELECT id, store_id, username, full_name, role, pin_hash, created_at
                 FROM users WHERE role = 'OWNER' AND is_active = 1 AND pin_hash IS NOT NULL
                 UNION ALL
                 SELECT id, store_id, username, full_name, role_code, pin_hash, created_at
                 FROM enterprise_users WHERE role_code = 'OWNER' AND is_active = 1 AND pin_hash IS NOT NULL
                   AND username NOT IN (SELECT username FROM users WHERE role = 'OWNER')",
            )
            .map_err(map_err)?;
        let rows = stmt
            .query_map([], |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, String>(2)?,
                    r.get::<_, String>(3)?,
                    r.get::<_, String>(4)?,
                    r.get::<_, String>(5)?,
                    r.get::<_, String>(6)?,
                ))
            })
            .map_err(map_err)?;

        for r in rows {
            let row = r.map_err(map_err)?;
            if verify_secret(pin.trim(), &row.5) {
                return Ok(Some(EnterpriseUser {
                    id: row.0,
                    store_id: row.1,
                    username: row.2,
                    full_name: row.3,
                    role: EnterpriseRole::Owner,
                    is_active: true,
                    created_at: row.6,
                }));
            }
        }
        Ok(None)
    }

    fn list_enterprise_users(&self, store_id: &str) -> DomainResult<Vec<EnterpriseUser>> {
        let conn = self.rw_conn()?;
        let mut stmt = conn
            .prepare(
                "SELECT id, store_id, username, full_name, role_code, is_active, created_at
                 FROM enterprise_users WHERE store_id = ?1 ORDER BY role_code DESC, full_name ASC",
            )
            .map_err(map_err)?;
        let list = stmt
            .query_map(params![store_id], |r| {
                let role_s: String = r.get(4)?;
                Ok(EnterpriseUser {
                    id: r.get(0)?,
                    store_id: r.get(1)?,
                    username: r.get(2)?,
                    full_name: r.get(3)?,
                    role: EnterpriseRole::from_code(&role_s).unwrap_or(EnterpriseRole::Kasir),
                    is_active: r.get::<_, i64>(5)? != 0,
                    created_at: r.get(6)?,
                })
            })
            .map_err(map_err)?
            .filter_map(Result::ok)
            .collect();
        Ok(list)
    }

    fn create_enterprise_user(
        &self,
        store_id: &str,
        username: &str,
        full_name: &str,
        role: EnterpriseRole,
        password: &str,
        pin: Option<&str>,
    ) -> DomainResult<EnterpriseUser> {
        let conn = self.rw_conn()?;
        let id = Ulid::generate().to_string();
        let now = Timestamp::now().to_string();
        let pw_hash = hash_secret(password)?;
        let pin_hash = match pin {
            Some(p) if !p.trim().is_empty() => Some(hash_secret(p.trim())?),
            _ => None,
        };
        conn.execute(
            "INSERT INTO enterprise_users (id, store_id, username, full_name, role_code, password_hash, pin_hash, is_active, created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, 1, ?8, ?8)",
            params![
                id,
                store_id,
                username.trim().to_lowercase(),
                full_name.trim(),
                role.as_str(),
                pw_hash,
                pin_hash,
                now
            ],
        )
        .map_err(map_err)?;
        Ok(EnterpriseUser {
            id,
            store_id: store_id.to_string(),
            username: username.trim().to_lowercase(),
            full_name: full_name.trim().to_string(),
            role,
            is_active: true,
            created_at: now,
        })
    }
}

fn hash_secret(secret: &str) -> DomainResult<String> {
    Argon2::default()
        .hash_password(secret.as_bytes())
        .map(|h| h.to_string())
        .map_err(|e| DomainError::Internal(format!("Hash error: {e}")))
}

fn verify_secret(secret: &str, hash: &str) -> bool {
    let Ok(parsed) = PasswordHash::new(hash) else {
        return false;
    };
    Argon2::default()
        .verify_password(secret.as_bytes(), &parsed)
        .is_ok()
}

fn map_err(e: rusqlite::Error) -> DomainError {
    let msg = e.to_string();
    if msg.contains("SECURITY VIOLATION") || msg.contains("readonly database") {
        DomainError::SecurityViolation(msg)
    } else {
        DomainError::Database(msg)
    }
}

fn map_audit_row(r: &rusqlite::Row<'_>) -> rusqlite::Result<AuditLogRecord> {
    Ok(AuditLogRecord {
        seq_id: r.get(0)?,
        id: r.get(1)?,
        store_id: r.get(2)?,
        user_id: r.get(3)?,
        user_role: r.get(4)?,
        module: r.get(5)?,
        action: r.get(6)?,
        entity_type: r.get(7)?,
        entity_id: r.get(8)?,
        reason_code: r.get(9)?,
        old_value: r.get(10)?,
        new_value: r.get(11)?,
        ip_address: r.get(12)?,
        device_id: r.get(13)?,
        timestamp: r.get(14)?,
        prev_hash: r.get(15)?,
        row_hash: r.get(16)?,
    })
}

fn map_shift_row(r: &rusqlite::Row<'_>) -> rusqlite::Result<ShiftReconciliation> {
    Ok(ShiftReconciliation {
        id: r.get(0)?,
        store_id: r.get(1)?,
        cashier_id: r.get(2)?,
        cashier_name: r.get(3)?,
        device_id: r.get(4)?,
        opened_at: r.get(5)?,
        closed_at: r.get(6)?,
        opening_cash: r.get(7)?,
        actual_physical_cash: r.get(8)?,
        expected_system_cash: r.get(9)?,
        discrepancy_amount: r.get(10)?,
        discrepancy_status: r.get(11)?,
        void_count: r.get(12)?,
        discount_total: r.get(13)?,
        no_sale_drawer_opens: r.get(14)?,
        closing_notes: r.get(15)?,
    })
}

fn map_approval_row(r: &rusqlite::Row<'_>) -> rusqlite::Result<ApprovalRequest> {
    Ok(ApprovalRequest {
        id: r.get(0)?,
        store_id: r.get(1)?,
        requester_id: r.get(2)?,
        requester_name: r.get(3)?,
        module: r.get(4)?,
        action_type: r.get(5)?,
        reference_id: r.get(6)?,
        requested_payload: r.get(7)?,
        reason_code: r.get(8)?,
        reason_note: r.get(9)?,
        status: r.get(10)?,
        approval_channel: r.get(11)?,
        approver_id: r.get(12)?,
        decision_note: r.get(13)?,
        requested_at: r.get(14)?,
        resolved_at: r.get(15)?,
        expires_at: r.get(16)?,
    })
}
