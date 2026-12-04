use crate::auth::verify_secret;
use crate::{AuthContext, Database, map_db_err};
use pos_core::hlc::now_iso;
use pos_core::rbac::{Permission, Role, require_permission};
use pos_core::{DomainError, DomainResult};
use rusqlite::backup::Backup;
use rusqlite::{Connection, TransactionBehavior, params};
use std::path::Path;
use std::time::Duration;

impl Database {
    /// Safely backs up an active WAL-mode SQLite database using SQLite's Online Backup API.
    pub fn backup_to_file(&self, ctx: &AuthContext, dest_path: impl AsRef<Path>) -> DomainResult<()> {
        require_permission(ctx.role, Some(&ctx.permissions), Permission::BackupRestore)?;
        let dest = dest_path.as_ref();
        if let Some(parent) = dest.parent() {
            if !parent.as_os_str().is_empty() {
                std::fs::create_dir_all(parent)
                    .map_err(|e| DomainError::Database(format!("Gagal membuat folder backup: {e}")))?;
            }
        }
        let src = self.conn()?;
        let mut dst = Connection::open(dest).map_err(map_db_err)?;
        let backup = Backup::new(&src, &mut dst).map_err(map_db_err)?;
        backup
            .run_to_completion(100, Duration::from_millis(10), None)
            .map_err(map_db_err)?;
        Ok(())
    }

    /// Validates integrity and schema of a backup file, then atomically restores it into
    /// the active SQLite database and re-runs idempotent migrations.
    pub fn restore_from_file(&self, ctx: &AuthContext, src_path: impl AsRef<Path>) -> DomainResult<()> {
        require_permission(ctx.role, Some(&ctx.permissions), Permission::BackupRestore)?;
        let path = src_path.as_ref();
        if !path.exists() {
            return Err(DomainError::NotFound("File backup tidak ditemukan".into()));
        }

        let src = Connection::open(path)
            .map_err(|_| DomainError::Validation("File backup bukan database SQLite yang valid".into()))?;

        // 1. Verify SQLite integrity before touching live database
        let integrity: String = src
            .query_row("PRAGMA quick_check", [], |r| r.get(0))
            .unwrap_or_else(|_| "failed".into());
        if integrity.to_lowercase() != "ok" {
            return Err(DomainError::Validation(format!(
                "File backup rusak (integrity check: {integrity})"
            )));
        }

        // 2. Verify required core tables exist in the backup file
        for required_table in ["stores", "users", "products", "transactions"] {
            let exists: i64 = src
                .query_row(
                    "SELECT COUNT(1) FROM sqlite_master WHERE type = 'table' AND name = ?1",
                    params![required_table],
                    |r| r.get(0),
                )
                .unwrap_or(0);
            if exists == 0 {
                return Err(DomainError::Validation(format!(
                    "File backup tidak lengkap (tabel '{required_table}' tidak ditemukan)"
                )));
            }
        }

        // 3. Preserve local device_id across restore so multi-device sync never clones another terminal's ID
        let local_device_id = self.device_id().to_string();
        {
            let mut dst = self.conn()?;
            {
                let backup = Backup::new(&src, &mut dst).map_err(map_db_err)?;
                backup
                    .run_to_completion(100, Duration::from_millis(10), None)
                    .map_err(map_db_err)?;
            }
            if !local_device_id.is_empty() && local_device_id != "test-device" {
                let _ = dst.execute(
                    "INSERT INTO sync_state (key, value) VALUES ('device_id', ?1)
                     ON CONFLICT(key) DO UPDATE SET value = excluded.value",
                    params![local_device_id],
                );
            }
        }

        // 4. Re-apply any newer migrations safely
        self.run_migrations()?;
        Ok(())
    }

    /// Owner-only Go-Live Clean Slate ("Mulai Toko Bersih"):
    /// Purges seeded demo catalog, transactions, customers, expenses, opname, and shifts
    /// while preserving Store profile, Users/Staff accounts, Payment Methods, and Categories.
    pub fn reset_demo_data(&self, ctx: &AuthContext, owner_password: &str) -> DomainResult<()> {
        if ctx.role != Role::Owner {
            return Err(DomainError::Forbidden(
                "Hanya Pemilik Toko (Owner) yang dapat membersihkan data contoh".into(),
            ));
        }

        let mut conn = self.conn()?;
        let current_hash: String = conn
            .query_row(
                "SELECT password_hash FROM users WHERE id = ?1 AND role = 'OWNER' AND is_active = 1",
                params![ctx.user_id],
                |r| r.get(0),
            )
            .map_err(|_| DomainError::Unauthorized("Akun Pemilik Toko tidak ditemukan".into()))?;

        if !verify_secret(owner_password, &current_hash) {
            return Err(DomainError::Unauthorized(
                "Password Pemilik Toko salah — pembersihan dibatalkan".into(),
            ));
        }

        let tx = conn
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(map_db_err)?;

        // Temporarily lift the stock_movements delete guard ONLY inside this
        // Owner-password-authenticated atomic transaction, then restore it
        // unconditionally before commit (rollback preserves it on any error).
        tx.execute("DROP TRIGGER IF EXISTS trg_stock_movements_no_delete", [])
            .map_err(map_db_err)?;

        let purge_sql = [
            "DELETE FROM shipping_labels WHERE store_id = ?1",
            "DELETE FROM transaction_payments",
            "DELETE FROM transaction_items",
            "DELETE FROM held_sales WHERE store_id = ?1",
            "DELETE FROM stock_adjustment_reasons",
            "DELETE FROM stock_movements WHERE store_id = ?1",
            "DELETE FROM transactions WHERE store_id = ?1",
            "DELETE FROM wholesale_prices",
            "DELETE FROM product_variants",
            "UPDATE costing_rules SET product_id = NULL WHERE store_id = ?1 AND product_id IS NOT NULL",
            "DELETE FROM products WHERE store_id = ?1",
            "DELETE FROM customers WHERE store_id = ?1",
            "DELETE FROM expenses WHERE store_id = ?1",
            "DELETE FROM shifts WHERE store_id = ?1",
            "DELETE FROM shift_reconciliations WHERE store_id = ?1",
            "DELETE FROM approval_requests WHERE store_id = ?1",
            "DELETE FROM anomaly_flags WHERE store_id = ?1",
            "DELETE FROM tax_monthly_payments WHERE store_id = ?1",
            "DELETE FROM tax_input_vat WHERE store_id = ?1",
            "DELETE FROM app_kv_state WHERE store_id = ?1",
            "DELETE FROM outbox_events",
            "DELETE FROM dead_letter_events",
        ];

        for stmt in purge_sql {
            let res = if stmt.contains("?1") {
                tx.execute(stmt, params![ctx.store_id])
            } else {
                tx.execute(stmt, [])
            };
            if let Err(err) = res {
                let msg = err.to_string();
                if !msg.contains("no such table") {
                    return Err(DomainError::Database(format!("{stmt} => {msg}")));
                }
            }
        }

        // Restore anti-fraud stock immutability trigger atomically before commit.
        tx.execute(
            "CREATE TRIGGER IF NOT EXISTS trg_stock_movements_no_delete
             BEFORE DELETE ON stock_movements
             BEGIN
                 SELECT RAISE(ABORT, 'SECURITY VIOLATION: riwayat stock_movements tidak boleh dihapus.');
             END",
            [],
        )
        .map_err(map_db_err)?;

        let _ = tx.execute(
            "INSERT INTO sync_state (key, value) VALUES ('demo_cleared_at', ?1)
             ON CONFLICT(key) DO UPDATE SET value = excluded.value",
            params![now_iso()],
        );
        let _ = tx.execute(
            "INSERT INTO sync_state (key, value) VALUES ('receipt_seq_counter', '0')
             ON CONFLICT(key) DO UPDATE SET value = excluded.value",
            [],
        );

        tx.commit().map_err(map_db_err)?;
        Ok(())
    }
}
