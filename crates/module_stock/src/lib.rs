use core_domain::auth::{EnterpriseModule, EnterpriseRole, StockSession};
use core_domain::costing::{CostingEvaluation, evaluate_product_costing};
use core_domain::models::{AuditPort, NewAuditRecord, STOCK_REASON_CODES, StockPort};
use core_domain::{DomainError, DomainResult};
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ReasonedStockAdjustCommand {
    pub product_id: String,
    pub movement_type: String, // RESTOCK | REVISION | WASTE
    pub quantity: f64,
    pub reason_code: String,   // Mandatory! e.g. SUPPLIER_IN, OPNAME_MISSING, DAMAGED, EXPIRED
    pub note: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct StockAdjustReceipt {
    pub movement_id: String,
    pub old_stock: f64,
    pub new_stock: f64,
    pub reason_code: String,
    pub audit_hash: String,
}

/// Bounded Context: Modul Manajemen Stok (Strictly isolated to ADMIN_STOK / OWNER).
/// Has ZERO compile-time access to POS checkout, profit reports, or stock history deletion!
pub struct StockModule<'a> {
    stock_port: &'a dyn StockPort,
    audit_port: &'a dyn AuditPort,
}

impl<'a> StockModule<'a> {
    pub fn new(stock_port: &'a dyn StockPort, audit_port: &'a dyn AuditPort) -> Self {
        Self {
            stock_port,
            audit_port,
        }
    }

    /// Every stock adjustment MUST supply a valid standardized `reason_code` and is permanently recorded
    /// in the SHA-256 hash-chained `audit_logs`. No delete stock history method exists in this crate.
    pub fn adjust_stock_with_reason(
        &self,
        session: &StockSession,
        cmd: ReasonedStockAdjustCommand,
    ) -> DomainResult<StockAdjustReceipt> {
        let code = cmd.reason_code.trim().to_uppercase();
        if !STOCK_REASON_CODES.contains(&code.as_str()) {
            return Err(DomainError::Validation(format!(
                "Reason Code '{code}' tidak valid. Wajib pilih: {}",
                STOCK_REASON_CODES.join(", ")
            )));
        }
        if cmd.note.trim().len() < 3 {
            return Err(DomainError::Validation(
                "Catatan alasan penyesuaian stok wajib diisi (minimal 3 karakter)".into(),
            ));
        }

        let (movement_id, old_stock, new_stock) = self.stock_port.record_reasoned_stock_adjustment(
            &session.0.store_id,
            &session.0.sub,
            &cmd.product_id,
            &cmd.movement_type,
            cmd.quantity,
            &code,
            cmd.note.trim(),
        )?;

        let audit = self.audit_port.append_chained(NewAuditRecord {
            store_id: session.0.store_id.clone(),
            user_id: session.0.sub.clone(),
            user_role: session.0.role.as_str().into(),
            module: EnterpriseModule::Stock,
            action: format!("STOCK_ADJUST_{}", cmd.movement_type.to_uppercase()),
            entity_type: "PRODUCT_STOCK".into(),
            entity_id: cmd.product_id,
            reason_code: Some(code.clone()),
            old_value: Some(serde_json::json!({ "stock_qty": old_stock })),
            new_value: Some(serde_json::json!({
                "stock_qty": new_stock,
                "movement_id": movement_id,
                "note": cmd.note.trim()
            })),
            ip_address: session.0.ip_address.clone(),
            device_id: session.0.device_id.clone(),
        })?;

        Ok(StockAdjustReceipt {
            movement_id,
            old_stock,
            new_stock,
            reason_code: code,
            audit_hash: audit.row_hash,
        })
    }

    /// Strictly reserved for OWNER: Admin Gudang (`ADMIN_STOK`) is forbidden from setting cost_price or sell_price!
    pub fn apply_dynamic_costing_for_product(
        &self,
        session: &StockSession,
        product_id: &str,
        category_id: Option<&str>,
        unit: &str,
        cost_price: i64,
    ) -> DomainResult<Option<CostingEvaluation>> {
        if !matches!(session.0.role, EnterpriseRole::Owner | EnterpriseRole::Dev) {
            return Err(DomainError::Unauthorized(
                "Akses ditolak: Admin Gudang tidak diizinkan menginput atau mengubah Harga Modal & Harga Jual.".into(),
            ));
        }
        let rules = self.stock_port.list_active_costing_rules(&session.0.store_id)?;
        let Some(eval) = evaluate_product_costing(&rules, Some(product_id), category_id, unit, cost_price) else {
            return Ok(None);
        };

        self.stock_port
            .update_product_prices_from_costing(product_id, cost_price, eval.sell_price)?;

        self.audit_port.append_chained(NewAuditRecord {
            store_id: session.0.store_id.clone(),
            user_id: session.0.sub.clone(),
            user_role: session.0.role.as_str().into(),
            module: EnterpriseModule::Stock,
            action: "PRODUCT_AUTO_PRICED_BY_COSTING_ENGINE".into(),
            entity_type: "PRODUCT".into(),
            entity_id: product_id.to_string(),
            reason_code: eval.applied_rule_id.clone(),
            old_value: Some(serde_json::json!({ "cost_price": cost_price })),
            new_value: Some(serde_json::json!({
                "sell_price": eval.sell_price,
                "rule_name": eval.applied_rule_name,
                "floor_enforced": eval.floor_enforced
            })),
            ip_address: session.0.ip_address.clone(),
            device_id: session.0.device_id.clone(),
        })?;

        Ok(Some(eval))
    }
}
