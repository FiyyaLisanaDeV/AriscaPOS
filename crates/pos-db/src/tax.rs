use crate::{AuthContext, Database, map_db_err};
use pos_core::hlc::{new_ulid, now_iso};
use pos_core::rbac::{Permission, has_permission};
use pos_core::{DomainError, DomainResult};
use rusqlite::params;
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TaxProfileRecord {
    pub store_id: String,
    pub tax_scheme: String,
    pub npwp: String,
    pub nitku: String,
    pub taxpayer_name: String,
    pub is_pkp: bool,
    pub umkm_start_year: i64,
    pub use_pmk131_dpp: bool,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TaxMonthlyPaymentRecord {
    pub id: String,
    #[serde(default)]
    pub store_id: String,
    pub fiscal_year: i64,
    pub fiscal_month: i64,
    pub tax_kind: String,
    pub kap_code: String,
    pub kjs_code: String,
    pub billing_code: String,
    pub ntpn: String,
    pub paid_amount: i64,
    pub paid_at: Option<String>,
    pub status: String,
    pub notes: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TaxInputVatRecord {
    pub id: String,
    #[serde(default)]
    pub store_id: String,
    pub invoice_no: String,
    pub supplier_name: String,
    pub supplier_npwp: String,
    pub invoice_date: String,
    pub dpp_amount: i64,
    pub vat_amount: i64,
    pub is_creditable: bool,
    pub notes: String,
    pub created_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TaxStoreSnapshot {
    pub profile: TaxProfileRecord,
    pub payments: Vec<TaxMonthlyPaymentRecord>,
    pub input_vats: Vec<TaxInputVatRecord>,
}

fn require_tax_read(ctx: &AuthContext) -> DomainResult<()> {
    let ok = has_permission(ctx.role, Some(&ctx.permissions), Permission::ViewReports)
        || has_permission(ctx.role, Some(&ctx.permissions), Permission::ManageSettings);
    if !ok {
        return Err(DomainError::Forbidden("view_tax".into()));
    }
    Ok(())
}

fn require_tax_write(ctx: &AuthContext) -> DomainResult<()> {
    let ok = has_permission(ctx.role, Some(&ctx.permissions), Permission::ManageSettings);
    if !ok {
        return Err(DomainError::Forbidden("manage_tax (khusus Pemilik Toko)".into()));
    }
    Ok(())
}

impl Database {
    pub fn get_tax_snapshot(&self, ctx: &AuthContext) -> DomainResult<TaxStoreSnapshot> {
        require_tax_read(ctx)?;
        let conn = self.conn()?;

        let store_name: String = conn
            .query_row(
                "SELECT name FROM stores WHERE id = ?1",
                params![ctx.store_id],
                |r| r.get(0),
            )
            .unwrap_or_else(|_| "TOKO PLASTIK ARISCA".into());

        let profile = conn
            .query_row(
                "SELECT store_id, tax_scheme, npwp, nitku, taxpayer_name, is_pkp, umkm_start_year, use_pmk131_dpp, updated_at
                 FROM tax_profiles WHERE store_id = ?1",
                params![ctx.store_id],
                |r| {
                    Ok(TaxProfileRecord {
                        store_id: r.get(0)?,
                        tax_scheme: r.get(1)?,
                        npwp: r.get(2)?,
                        nitku: r.get(3)?,
                        taxpayer_name: r.get(4)?,
                        is_pkp: r.get::<_, i64>(5)? != 0,
                        umkm_start_year: r.get(6)?,
                        use_pmk131_dpp: r.get::<_, i64>(7)? != 0,
                        updated_at: r.get(8)?,
                    })
                },
            )
            .unwrap_or_else(|_| TaxProfileRecord {
                store_id: ctx.store_id.clone(),
                tax_scheme: "UMKM_OP".into(),
                npwp: String::new(),
                nitku: String::new(),
                taxpayer_name: store_name,
                is_pkp: false,
                umkm_start_year: 2024,
                use_pmk131_dpp: true,
                updated_at: now_iso(),
            });

        let mut p_stmt = conn
            .prepare(
                "SELECT id, store_id, fiscal_year, fiscal_month, tax_kind, kap_code, kjs_code, billing_code, ntpn, paid_amount, paid_at, status, notes, updated_at
                 FROM tax_monthly_payments
                 WHERE store_id = ?1
                 ORDER BY fiscal_year DESC, fiscal_month ASC",
            )
            .map_err(map_db_err)?;
        let payments = p_stmt
            .query_map(params![ctx.store_id], |r| {
                Ok(TaxMonthlyPaymentRecord {
                    id: r.get(0)?,
                    store_id: r.get(1)?,
                    fiscal_year: r.get(2)?,
                    fiscal_month: r.get(3)?,
                    tax_kind: r.get(4)?,
                    kap_code: r.get(5)?,
                    kjs_code: r.get(6)?,
                    billing_code: r.get(7)?,
                    ntpn: r.get(8)?,
                    paid_amount: r.get(9)?,
                    paid_at: r.get(10)?,
                    status: r.get(11)?,
                    notes: r.get(12)?,
                    updated_at: r.get(13)?,
                })
            })
            .map_err(map_db_err)?
            .filter_map(Result::ok)
            .collect();

        let mut v_stmt = conn
            .prepare(
                "SELECT id, store_id, invoice_no, supplier_name, supplier_npwp, invoice_date, dpp_amount, vat_amount, is_creditable, notes, created_at
                 FROM tax_input_vat
                 WHERE store_id = ?1
                 ORDER BY invoice_date DESC, created_at DESC",
            )
            .map_err(map_db_err)?;
        let input_vats = v_stmt
            .query_map(params![ctx.store_id], |r| {
                Ok(TaxInputVatRecord {
                    id: r.get(0)?,
                    store_id: r.get(1)?,
                    invoice_no: r.get(2)?,
                    supplier_name: r.get(3)?,
                    supplier_npwp: r.get(4)?,
                    invoice_date: r.get(5)?,
                    dpp_amount: r.get(6)?,
                    vat_amount: r.get(7)?,
                    is_creditable: r.get::<_, i64>(8)? != 0,
                    notes: r.get(9)?,
                    created_at: r.get(10)?,
                })
            })
            .map_err(map_db_err)?
            .filter_map(Result::ok)
            .collect();

        Ok(TaxStoreSnapshot {
            profile,
            payments,
            input_vats,
        })
    }

    pub fn upsert_tax_profile(
        &self,
        ctx: &AuthContext,
        mut input: TaxProfileRecord,
    ) -> DomainResult<TaxProfileRecord> {
        require_tax_write(ctx)?;
        if !matches!(input.tax_scheme.as_str(), "UMKM_OP" | "UMKM_BADAN" | "PKP_UMUM") {
            return Err(DomainError::Validation("Skema pajak tidak valid".into()));
        }
        let now = now_iso();
        input.store_id = ctx.store_id.clone();
        input.updated_at = now.clone();
        let conn = self.conn()?;
        conn.execute(
            "INSERT INTO tax_profiles (store_id, tax_scheme, npwp, nitku, taxpayer_name, is_pkp, umkm_start_year, use_pmk131_dpp, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)
             ON CONFLICT(store_id) DO UPDATE SET
               tax_scheme = excluded.tax_scheme,
               npwp = excluded.npwp,
               nitku = excluded.nitku,
               taxpayer_name = excluded.taxpayer_name,
               is_pkp = excluded.is_pkp,
               umkm_start_year = excluded.umkm_start_year,
               use_pmk131_dpp = excluded.use_pmk131_dpp,
               updated_at = excluded.updated_at",
            params![
                input.store_id,
                input.tax_scheme,
                input.npwp.trim(),
                input.nitku.trim(),
                input.taxpayer_name.trim(),
                input.is_pkp as i64,
                input.umkm_start_year,
                input.use_pmk131_dpp as i64,
                now
            ],
        )
        .map_err(map_db_err)?;
        Ok(input)
    }

    pub fn upsert_tax_payment(
        &self,
        ctx: &AuthContext,
        mut input: TaxMonthlyPaymentRecord,
    ) -> DomainResult<TaxMonthlyPaymentRecord> {
        require_tax_write(ctx)?;
        if !(1..=12).contains(&input.fiscal_month) {
            return Err(DomainError::Validation("Bulan masa pajak harus 1..12".into()));
        }
        if input.paid_amount < 0 {
            return Err(DomainError::Validation("Nominal setor pajak tidak boleh negatif".into()));
        }
        let now = now_iso();
        if input.id.trim().is_empty() {
            input.id = new_ulid();
        }
        input.store_id = ctx.store_id.clone();
        input.updated_at = now.clone();

        let conn = self.conn()?;
        conn.execute(
            "INSERT INTO tax_monthly_payments (id, store_id, fiscal_year, fiscal_month, tax_kind, kap_code, kjs_code, billing_code, ntpn, paid_amount, paid_at, status, notes, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14)
             ON CONFLICT(store_id, fiscal_year, fiscal_month, tax_kind) DO UPDATE SET
               kap_code = excluded.kap_code,
               kjs_code = excluded.kjs_code,
               billing_code = excluded.billing_code,
               ntpn = excluded.ntpn,
               paid_amount = excluded.paid_amount,
               paid_at = excluded.paid_at,
               status = excluded.status,
               notes = excluded.notes,
               updated_at = excluded.updated_at",
            params![
                input.id,
                input.store_id,
                input.fiscal_year,
                input.fiscal_month,
                input.tax_kind,
                input.kap_code.trim(),
                input.kjs_code.trim(),
                input.billing_code.trim(),
                input.ntpn.trim(),
                input.paid_amount,
                input.paid_at,
                input.status,
                input.notes.trim(),
                now
            ],
        )
        .map_err(map_db_err)?;
        Ok(input)
    }

    pub fn add_tax_input_vat(
        &self,
        ctx: &AuthContext,
        mut input: TaxInputVatRecord,
    ) -> DomainResult<TaxInputVatRecord> {
        require_tax_write(ctx)?;
        if input.invoice_no.trim().is_empty() || input.supplier_name.trim().is_empty() {
            return Err(DomainError::Validation("Nomor faktur dan nama supplier wajib diisi".into()));
        }
        if input.dpp_amount < 0 || input.vat_amount < 0 {
            return Err(DomainError::Validation("Nominal DPP / PPN tidak boleh negatif".into()));
        }
        let now = now_iso();
        if input.id.trim().is_empty() {
            input.id = new_ulid();
        }
        input.store_id = ctx.store_id.clone();
        input.created_at = now.clone();
        let conn = self.conn()?;
        conn.execute(
            "INSERT INTO tax_input_vat (id, store_id, invoice_no, supplier_name, supplier_npwp, invoice_date, dpp_amount, vat_amount, is_creditable, notes, created_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)",
            params![
                input.id,
                input.store_id,
                input.invoice_no.trim(),
                input.supplier_name.trim(),
                input.supplier_npwp.trim(),
                input.invoice_date.trim(),
                input.dpp_amount,
                input.vat_amount,
                input.is_creditable as i64,
                input.notes.trim(),
                now
            ],
        )
        .map_err(map_db_err)?;
        Ok(input)
    }

    pub fn delete_tax_input_vat(&self, ctx: &AuthContext, id: &str) -> DomainResult<()> {
        require_tax_write(ctx)?;
        let conn = self.conn()?;
        conn.execute(
            "DELETE FROM tax_input_vat WHERE id = ?1 AND store_id = ?2",
            params![id, ctx.store_id],
        )
        .map_err(map_db_err)?;
        Ok(())
    }

    /// Persistent JSON key-value store backed by SQLite (`app_kv_state`) so stock opname
    /// and enterprise UI state are persisted in the same SQLite DB and included in backups.
    pub fn get_app_kv(&self, ctx: &AuthContext, key: &str) -> DomainResult<Option<String>> {
        let conn = self.conn()?;
        let res = conn
            .query_row(
                "SELECT value_json FROM app_kv_state WHERE store_id = ?1 AND key = ?2",
                params![ctx.store_id, key],
                |r| r.get::<_, String>(0),
            )
            .ok();
        Ok(res)
    }

    pub fn set_app_kv(&self, ctx: &AuthContext, key: &str, value_json: &str) -> DomainResult<()> {
        if ctx.role == pos_core::rbac::Role::AdminKeuangan {
            return Err(DomainError::Forbidden("ADMIN_KEUANGAN bersifat read-only".into()));
        }
        let conn = self.conn()?;
        conn.execute(
            "INSERT INTO app_kv_state (store_id, key, value_json, updated_at)
             VALUES (?1, ?2, ?3, ?4)
             ON CONFLICT(store_id, key) DO UPDATE SET
               value_json = excluded.value_json,
               updated_at = excluded.updated_at",
            params![ctx.store_id, key, value_json, now_iso()],
        )
        .map_err(map_db_err)?;
        Ok(())
    }
}
