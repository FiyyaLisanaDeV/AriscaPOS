pub mod auth;
pub mod backup;
pub mod catalog;
pub mod diagnostics;
pub mod excel;
pub mod operations;
pub mod outbox;
pub mod tax;
pub mod transactions;

use pos_core::hlc::{new_ulid, next_hlc, now_iso};
use pos_core::rbac::Role;
use pos_core::{DomainError, DomainResult};
use r2d2::{CustomizeConnection, Pool};
use r2d2_sqlite::SqliteConnectionManager;
use rusqlite::{Connection, params};
use std::collections::HashMap;
use std::path::{Path, PathBuf};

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

#[derive(Debug, Clone)]
pub struct AuthContext {
    pub user_id: String,
    pub full_name: String,
    pub store_id: String,
    pub role: Role,
    pub permissions: HashMap<String, bool>,
    pub device_id: String,
}

#[derive(Debug)]
struct SqlitePragmaCustomizer;

impl CustomizeConnection<Connection, rusqlite::Error> for SqlitePragmaCustomizer {
    fn on_acquire(&self, conn: &mut Connection) -> Result<(), rusqlite::Error> {
        conn.execute_batch(
            "PRAGMA journal_mode = WAL;
             PRAGMA synchronous = NORMAL;
             PRAGMA foreign_keys = ON;
             PRAGMA busy_timeout = 5000;",
        )
    }
}

#[derive(Clone)]
pub struct Database {
    pool: Pool<SqliteConnectionManager>,
    db_path: Option<PathBuf>,
    device_id: String,
}

impl Database {
    pub fn open_file(path: impl AsRef<Path>) -> DomainResult<Self> {
        let path_buf = path.as_ref().to_path_buf();
        if let Some(parent) = path_buf.parent() {
            std::fs::create_dir_all(parent)
                .map_err(|e| DomainError::Database(format!("Gagal membuat folder DB: {e}")))?;
        }
        let manager = SqliteConnectionManager::file(&path_buf);
        let pool = Pool::builder()
            .max_size(8)
            .connection_customizer(Box::new(SqlitePragmaCustomizer))
            .build(manager)
            .map_err(|e| DomainError::Database(e.to_string()))?;

        let mut db = Self {
            pool,
            db_path: Some(path_buf),
            device_id: String::new(),
        };
        db.run_migrations()?;
        db.device_id = db.ensure_device_id()?;
        db.seed_initial_data_if_empty()?;
        db.ensure_dev_account()?;
        Ok(db)
    }

    pub fn open_in_memory() -> DomainResult<Self> {
        let manager = SqliteConnectionManager::memory();
        let pool = Pool::builder()
            .max_size(1)
            .connection_customizer(Box::new(SqlitePragmaCustomizer))
            .build(manager)
            .map_err(|e| DomainError::Database(e.to_string()))?;

        let mut db = Self {
            pool,
            db_path: None,
            device_id: "test-device".to_string(),
        };
        db.run_migrations()?;
        db.device_id = db.ensure_device_id()?;
        db.seed_initial_data_if_empty()?;
        db.ensure_dev_account()?;
        Ok(db)
    }

    pub fn conn(&self) -> DomainResult<r2d2::PooledConnection<SqliteConnectionManager>> {
        self.pool
            .get()
            .map_err(|e| DomainError::Database(format!("Pool error: {e}")))
    }

    pub fn device_id(&self) -> &str {
        &self.device_id
    }

    pub fn db_path(&self) -> Option<&Path> {
        self.db_path.as_deref()
    }

    fn run_migrations(&self) -> DomainResult<()> {
        let conn = self.conn()?;
        conn.execute_batch(
            "CREATE TABLE IF NOT EXISTS schema_migrations (
                version TEXT PRIMARY KEY,
                applied_at TEXT NOT NULL
            );",
        )
        .map_err(map_db_err)?;

        for (version, sql) in MIGRATIONS {
            let applied: i64 = conn
                .query_row(
                    "SELECT COUNT(1) FROM schema_migrations WHERE version = ?1",
                    params![version],
                    |r| r.get(0),
                )
                .map_err(map_db_err)?;

            if applied == 0 {
                let res = conn.execute_batch(sql);
                let _ = conn.execute_batch("PRAGMA foreign_keys = ON;");
                res.map_err(|e| DomainError::Database(format!("Migration {version} failed: {e}")))?;
                conn.execute(
                    "INSERT INTO schema_migrations(version, applied_at) VALUES (?1, ?2)",
                    params![version, now_iso()],
                )
                .map_err(map_db_err)?;
            }
        }
        Ok(())
    }

    pub fn get_sync_state(&self, key: &str) -> Option<String> {
        let conn = self.conn().ok()?;
        conn.query_row(
            "SELECT value FROM sync_state WHERE key = ?1",
            params![key],
            |r| r.get(0),
        )
        .ok()
    }

    pub fn set_sync_state(&self, key: &str, value: &str) -> DomainResult<()> {
        let conn = self.conn()?;
        conn.execute(
            "INSERT INTO sync_state (key, value) VALUES (?1, ?2)
             ON CONFLICT(key) DO UPDATE SET value = excluded.value",
            params![key, value],
        )
        .map_err(map_db_err)?;
        Ok(())
    }

    fn ensure_device_id(&self) -> DomainResult<String> {
        let conn = self.conn()?;
        let existing: Option<String> = conn
            .query_row(
                "SELECT value FROM sync_state WHERE key = 'device_id'",
                [],
                |r| r.get(0),
            )
            .ok();

        if let Some(id) = existing {
            return Ok(id);
        }

        let new_id = format!("DEV-{}", &new_ulid()[18..]);
        conn.execute(
            "INSERT OR REPLACE INTO sync_state(key, value) VALUES ('device_id', ?1)",
            params![new_id],
        )
        .map_err(map_db_err)?;
        conn.execute(
            "INSERT OR IGNORE INTO sync_state(key, value) VALUES ('terminal_prefix', 'T1')",
            [],
        )
        .map_err(map_db_err)?;
        conn.execute(
            "INSERT OR IGNORE INTO sync_state(key, value) VALUES ('last_pull_seq', '0')",
            [],
        )
        .map_err(map_db_err)?;
        Ok(new_id)
    }

    /// Seeds realistic store, users (Owner & Kasir), categories, products, customers,
    /// payment methods, sample transactions & expense matching the reference screenshots.
    fn seed_initial_data_if_empty(&self) -> DomainResult<()> {
        let mut conn = self.conn()?;
        let store_count: i64 = conn
            .query_row("SELECT COUNT(1) FROM stores", [], |r| r.get(0))
            .map_err(map_db_err)?;
        if store_count > 0 {
            return Ok(());
        }

        let tx = conn.transaction().map_err(map_db_err)?;
        let now = now_iso();
        let hlc = next_hlc(&self.device_id);
        let store_id = "01JPOSSTOREARISCAPLASTIK01".to_string();

        tx.execute(
            "INSERT INTO stores (id, name, address, phone, receipt_header, receipt_footer, tax_rate_bps, allow_neg_stock, updated_hlc, created_at, updated_at)
             VALUES (?1, 'ARISCA PLASTIK', 'Jl. Bunggasi, Anduonohu Kendari', '0812-4567-8900', 'Grosir & Eceran Kemasan Plastik', 'Terima kasih telah berbelanja di ARISCA PLASTIK!', 0, 1, ?2, ?3, ?3)",
            params![store_id, hlc, now],
        )
        .map_err(map_db_err)?;

        // Default Owner, Kasir, Admin Stok & Admin Keuangan accounts
        let owner_id = "01JPOSUSEROWNER00000000001";
        let kasir_id = "01JPOSUSERKASIR00000000002";
        let stok_id = "01JPOSUSERSTOK000000000003";
        let keuangan_id = "01JPOSUSERKEUANGAN00000004";
        let owner_pw = auth::hash_secret("owner123")?;
        let owner_pin = auth::hash_secret("123456")?;
        let kasir_pw = auth::hash_secret("kasir123")?;
        let kasir_pin = auth::hash_secret("111111")?;
        let stok_pw = auth::hash_secret("stok123")?;
        let stok_pin = auth::hash_secret("222222")?;
        let keuangan_pw = auth::hash_secret("keuangan123")?;
        let keuangan_pin = auth::hash_secret("333333")?;

        tx.execute(
            "INSERT INTO users (id, store_id, username, full_name, role, password_hash, pin_hash, permissions_json, is_active, updated_hlc, created_at, updated_at)
             VALUES (?1, ?2, 'owner', 'Owner', 'OWNER', ?3, ?4, '{}', 1, ?5, ?6, ?6)",
            params![owner_id, store_id, owner_pw, owner_pin, hlc, now],
        )
        .map_err(map_db_err)?;

        tx.execute(
            "INSERT INTO users (id, store_id, username, full_name, role, password_hash, pin_hash, permissions_json, is_active, updated_hlc, created_at, updated_at)
             VALUES (?1, ?2, 'kasir', 'Kasir 1 (Anduonohu)', 'KASIR', ?3, ?4, '{}', 1, ?5, ?6, ?6)",
            params![kasir_id, store_id, kasir_pw, kasir_pin, hlc, now],
        )
        .map_err(map_db_err)?;

        tx.execute(
            "INSERT INTO users (id, store_id, username, full_name, role, password_hash, pin_hash, permissions_json, is_active, updated_hlc, created_at, updated_at)
             VALUES (?1, ?2, 'stok', 'Admin Stok Gudang', 'ADMIN_STOK', ?3, ?4, '{}', 1, ?5, ?6, ?6)",
            params![stok_id, store_id, stok_pw, stok_pin, hlc, now],
        )
        .map_err(map_db_err)?;

        tx.execute(
            "INSERT INTO users (id, store_id, username, full_name, role, password_hash, pin_hash, permissions_json, is_active, updated_hlc, created_at, updated_at)
             VALUES (?1, ?2, 'keuangan', 'Admin Keuangan', 'ADMIN_KEUANGAN', ?3, ?4, '{}', 1, ?5, ?6, ?6)",
            params![keuangan_id, store_id, keuangan_pw, keuangan_pin, hlc, now],
        )
        .map_err(map_db_err)?;

        // Payment Methods
        let pm_cash = "01JPOSPMETHODCASH000000001";
        let methods = [
            (pm_cash, "Cash", "CASH", 1),
            ("01JPOSPMETHODQRIS000000002", "QRIS", "QRIS", 2),
            ("01JPOSPMETHODTRNS000000003", "Transfer Bank", "TRANSFER", 3),
            ("01JPOSPMETHODEWLT000000004", "E-Wallet", "EWALLET", 4),
        ];
        for (id, name, kind, order) in methods {
            tx.execute(
                "INSERT INTO payment_methods (id, store_id, name, kind, is_active, sort_order, updated_hlc)
                 VALUES (?1, ?2, ?3, ?4, 1, ?5, ?6)",
                params![id, store_id, name, kind, order, hlc],
            )
            .map_err(map_db_err)?;
        }

        // Categories matching screenshot 1000018816.jpg
        let cat_benang = "01JPOSCATBENANG00000000001";
        let cat_dos = "01JPOSCATDOSSNK00000000002";
        let cat_gelas = "01JPOSCATGELASP00000000003";
        let cat_kantong = "01JPOSCATKANTON00000000004";
        let cat_kertas = "01JPOSCATKERTAS00000000005";
        let cat_tissu = "01JPOSCATTISSU000000000006";

        let categories = [
            (cat_benang, "benang", "BE"),
            (cat_dos, "Dos Snack", "DO"),
            (cat_gelas, "gelas plastik", "GE"),
            (cat_kantong, "kantong plastik", "KA"),
            (cat_kertas, "kertas", "KE"),
            (cat_tissu, "Tissu & Kemasan", "TI"),
        ];
        for (id, name, code) in categories {
            tx.execute(
                "INSERT INTO categories (id, store_id, name, initial_code, updated_hlc, created_at, updated_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?6)",
                params![id, store_id, name, code, hlc, now],
            )
            .map_err(map_db_err)?;
        }

        // Products matching screenshots 1000018814.jpg, 1000018828.jpg, 1000018836.jpg
        let products: &[(&str, &str, &str, Option<&str>, &str, i64, f64, i64, i64, i64)] = &[
            ("01JPOSPROD0000000000000001", cat_kantong, "Asera Bening 14", Some("2000000010011"), "bks", 0, 0.0, 23_000, 28_000, 1),
            ("01JPOSPROD0000000000000002", cat_kantong, "Atlas 55 ungu B ikat", Some("2000000010028"), "ikat", 0, 0.0, 165_000, 185_000, 1),
            ("01JPOSPROD0000000000000003", cat_benang, "Benang karung Warna", Some("2000000010035"), "roll", 0, 0.0, 12_000, 15_000, 0),
            ("01JPOSPROD0000000000000004", cat_kantong, "Bika Bulat 18", Some("2000000010042"), "ikat", 0, 0.0, 74_000, 85_000, 0),
            ("01JPOSPROD0000000000000005", cat_kantong, "Bola Dunia No 7", Some("2000000010059"), "bks", 0, 0.0, 11_500, 14_000, 0),
            ("01JPOSPROD0000000000000006", cat_kantong, "Bola Dunia Roll No 10", Some("2000000010066"), "roll", 0, 0.0, 12_500, 15_000, 0),
            ("01JPOSPROD0000000000000007", cat_dos, "Dos R8 Putih Ivory Depaper (10 bks)", Some("2000000010073"), "Krg", 1, 1.0, 640_000, 700_000, 1),
            ("01JPOSPROD0000000000000008", cat_gelas, "Gelas 18 Slim Atlas (8gram)", Some("2000000010080"), "Bks", 1, 640.0, 7_500, 9_500, 1),
            ("01JPOSPROD0000000000000009", cat_gelas, "Gelas 55 Lima Lima Uk 12", Some("2000000010097"), "Dos", 1, 23.0, 295_000, 325_000, 0),
            ("01JPOSPROD0000000000000010", cat_gelas, "Gelas 57 Maju 12, 14, 16 OZ (40bks)", Some("2000000010103"), "Dos", 1, 51.0, 310_000, 350_000, 0),
            ("01JPOSPROD0000000000000011", cat_kantong, "kantong atom 15 bening (krg)", Some("2000000010110"), "krg", 1, 12.0, 1_010_000, 1_100_000, 1),
            ("01JPOSPROD0000000000000012", cat_tissu, "tissu see u roll (dos)", Some("2000000010127"), "dos", 1, 30.0, 95_000, 115_000, 1),
        ];

        for (idx, (id, cat_id, name, barcode, unit, track, qty, cost, sell, fav)) in
            products.iter().enumerate()
        {
            let sku_code = format!("BRG-{:03}", idx + 1);
            tx.execute(
                "INSERT INTO products (id, store_id, category_id, name, sku_code, barcode, unit, has_variants, track_stock, stock_qty, min_stock_alert, cost_price, sell_price, is_favorite, updated_hlc, created_at, updated_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, 0, ?8, ?9, 5, ?10, ?11, ?12, ?13, ?14, ?14)",
                params![id, store_id, cat_id, name, sku_code, barcode, unit, track, qty, cost, sell, fav, hlc, now],
            )
            .map_err(map_db_err)?;
        }

        // Sample wholesale pricing tiers
        tx.execute(
            "INSERT INTO wholesale_prices (id, product_id, min_qty, wholesale_price, updated_hlc, created_at, updated_at)
             VALUES ('01JPOSWHOLESALE00000000001', '01JPOSPROD0000000000000008', 20.0, 8800, ?1, ?2, ?2),
                    ('01JPOSWHOLESALE00000000002', '01JPOSPROD0000000000000008', 50.0, 8200, ?1, ?2, ?2),
                    ('01JPOSWHOLESALE00000000003', '01JPOSPROD0000000000000012', 5.0, 108000, ?1, ?2, ?2)",
            params![hlc, now],
        )
        .map_err(map_db_err)?;

        // Customers matching screenshot 1000018844.jpg
        let cust_dapur = "01JPOSCUSTDAPURYR000000006";
        let customers = [
            ("01JPOSCUSTKIOSLTF000000001", "01", "Kios Lutfi", "0895413141683"),
            ("01JPOSCUSTDAHLAN0000000002", "02", "DahLan", "+6285240211152"),
            ("01JPOSCUSTARWIN00000000004", "04", "Arwin Toko 2 Putra", "085340933359"),
            ("01JPOSCUSTEDHAS00000000005", "05", "Bapak Edhas", "082156039898"),
            (cust_dapur, "06", "Dapur YR", "081288844101"),
            ("01JPOSCUSTCATERNG000000007", "07", "Catering Maharani", "081242071183"),
        ];
        for (id, code, name, phone) in customers {
            tx.execute(
                "INSERT INTO customers (id, store_id, customer_code, name, phone, updated_hlc, created_at, updated_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?7)",
                params![id, store_id, code, name, phone, hlc, now],
            )
            .map_err(map_db_err)?;
        }

        // Sample transactions matching 1000018834.jpg & 1000018836.jpg (#2187 & #2186)
        let tx_2187 = "01JPOSTX000000000000002187";
        tx.execute(
            "INSERT INTO transactions (id, store_id, receipt_no, queue_number, device_id, cashier_id, customer_id, status, total_items, subtotal, discount_amount, tax_amount, total_amount, total_cost, paid_amount, change_amount, primary_payment, transacted_at, created_at, updated_at)
             VALUES (?1, ?2, '#2187', 4, ?3, ?4, NULL, 'COMPLETED', 4, 1445000, 0, 0, 1445000, 1295000, 1445000, 0, 'Cash', ?5, ?5, ?5)",
            params![tx_2187, store_id, self.device_id, owner_id, now],
        )
        .map_err(map_db_err)?;

        tx.execute(
            "INSERT INTO transaction_items (id, transaction_id, product_id, product_name, unit, qty, cost_price, unit_price, is_wholesale, discount_amount, subtotal)
             VALUES ('01JPOSTXITEM00000000000001', ?1, '01JPOSPROD0000000000000011', 'kantong atom 15 bening (krg)', 'krg', 1, 1010000, 1100000, 0, 0, 1100000),
                    ('01JPOSTXITEM00000000000002', ?1, '01JPOSPROD0000000000000012', 'tissu see u roll (dos)', 'dos', 3, 95000, 115000, 0, 0, 345000)",
            params![tx_2187],
        )
        .map_err(map_db_err)?;

        tx.execute(
            "INSERT INTO transaction_payments (id, transaction_id, payment_method_id, amount, paid_at)
             VALUES ('01JPOSTXPAY000000000000001', ?1, ?2, 1445000, ?3)",
            params![tx_2187, pm_cash, now],
        )
        .map_err(map_db_err)?;

        let tx_2186 = "01JPOSTX000000000000002186";
        tx.execute(
            "INSERT INTO transactions (id, store_id, receipt_no, queue_number, device_id, cashier_id, customer_id, status, total_items, subtotal, discount_amount, tax_amount, total_amount, total_cost, paid_amount, change_amount, primary_payment, transacted_at, created_at, updated_at)
             VALUES (?1, ?2, '#2186', 3, ?3, ?4, ?5, 'COMPLETED', 2, 1450000, 0, 0, 1450000, 1390000, 1450000, 0, 'Cash', ?6, ?6, ?6)",
            params![tx_2186, store_id, self.device_id, owner_id, cust_dapur, now],
        )
        .map_err(map_db_err)?;

        tx.execute(
            "INSERT INTO transaction_items (id, transaction_id, product_id, product_name, unit, qty, cost_price, unit_price, is_wholesale, discount_amount, subtotal)
             VALUES ('01JPOSTXITEM00000000000003', ?1, '01JPOSPROD0000000000000007', 'Dos R8 Putih Ivory Depaper (10 bks)', 'Krg', 2, 640000, 700000, 0, 0, 1400000),
                    ('01JPOSTXITEM00000000000004', ?1, '01JPOSPROD0000000000000001', 'Asera Bening 14', 'bks', 2, 23000, 25000, 0, 0, 50000)",
            params![tx_2186],
        )
        .map_err(map_db_err)?;

        tx.execute(
            "INSERT INTO transaction_payments (id, transaction_id, payment_method_id, amount, paid_at)
             VALUES ('01JPOSTXPAY000000000000002', ?1, ?2, 1450000, ?3)",
            params![tx_2186, pm_cash, now],
        )
        .map_err(map_db_err)?;

        // Sample Expense matching 1000018838.jpg & 1000018840.jpg
        let today_date: String = now.chars().take(10).collect();
        tx.execute(
            "INSERT INTO expenses (id, store_id, user_id, name, amount, expense_date, note, updated_hlc, created_at, updated_at)
             VALUES ('01JPOSEXPENSE0000000000001', ?1, ?2, 'ekspedisi lintas abadi', 2304000, ?3, 'barang', ?4, ?5, ?5)",
            params![store_id, owner_id, today_date, hlc, now],
        )
        .map_err(map_db_err)?;

        tx.commit().map_err(map_db_err)?;
        Ok(())
    }

    /// Ensures the built-in `dev` diagnostic account exists in both `users` and `enterprise_users`.
    pub fn ensure_dev_account(&self) -> DomainResult<()> {
        let conn = self.conn()?;
        let store_id: Option<String> = conn
            .query_row(
                "SELECT id FROM stores ORDER BY created_at ASC LIMIT 1",
                [],
                |r| r.get(0),
            )
            .ok();
        let Some(store_id) = store_id else {
            return Ok(());
        };

        let dev_count: i64 = conn
            .query_row(
                "SELECT COUNT(1) FROM users WHERE username = 'dev'",
                [],
                |r| r.get(0),
            )
            .unwrap_or(0);
        if dev_count == 0 {
            let now = now_iso();
            let hlc = next_hlc(&self.device_id);
            let dev_pw = auth::hash_secret("dev12345")?;
            let dev_pin = auth::hash_secret("999999")?;
            conn.execute(
                "INSERT OR IGNORE INTO users (id, store_id, username, full_name, role, password_hash, pin_hash, permissions_json, is_active, updated_hlc, created_at, updated_at)
                 VALUES ('01JPOSUSERDEV0000000000005', ?1, 'dev', 'System Developer', 'DEV', ?2, ?3, '{}', 1, ?4, ?5, ?5)",
                params![store_id, dev_pw, dev_pin, hlc, now],
            )
            .map_err(map_db_err)?;
            conn.execute(
                "INSERT OR IGNORE INTO enterprise_users (id, store_id, username, full_name, role_code, password_hash, pin_hash, is_active, created_at, updated_at)
                 VALUES ('01JPOSUSERDEV0000000000005', ?1, 'dev', 'System Developer', 'DEV', ?2, ?3, 1, ?4, ?4)",
                params![store_id, dev_pw, dev_pin, now],
            )
            .map_err(map_db_err)?;
        }
        Ok(())
    }
}

pub(crate) fn map_db_err(e: rusqlite::Error) -> DomainError {
    DomainError::Database(e.to_string())
}
