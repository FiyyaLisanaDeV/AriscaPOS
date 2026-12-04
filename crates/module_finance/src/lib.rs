use core_domain::auth::{EnterpriseModule, FinanceReadOnlySession};
use core_domain::models::{
    AuditPort, FinanceReadOnlySnapshot, FinanceReadPort, NewAuditRecord, ShiftReconciliation,
};
use core_domain::DomainResult;

/// Bounded Context: Modul Keuangan (STRICTLY READ-ONLY for ADMIN_KEUANGAN / OWNER).
/// Compile-time guarantee: only accepts `FinanceReadPort` (backed by SQLite `PRAGMA query_only = ON`).
/// Cannot mutate sales, stock, products, users, or costing rules under any circumstance!
pub struct FinanceReadOnlyModule<'a> {
    finance_read_port: &'a dyn FinanceReadPort,
    audit_port: &'a dyn AuditPort,
}

impl<'a> FinanceReadOnlyModule<'a> {
    pub fn new(finance_read_port: &'a dyn FinanceReadPort, audit_port: &'a dyn AuditPort) -> Self {
        Self {
            finance_read_port,
            audit_port,
        }
    }

    pub fn get_financial_snapshot(
        &self,
        session: &FinanceReadOnlySession,
        date_from: &str,
        date_to: &str,
    ) -> DomainResult<FinanceReadOnlySnapshot> {
        let snap = self
            .finance_read_port
            .get_readonly_snapshot(&session.0.store_id, date_from, date_to)?;

        let _ = self.audit_port.append_chained(NewAuditRecord {
            store_id: session.0.store_id.clone(),
            user_id: session.0.sub.clone(),
            user_role: session.0.role.as_str().into(),
            module: EnterpriseModule::Finance,
            action: "FINANCE_REPORT_VIEWED".into(),
            entity_type: "REPORT".into(),
            entity_id: format!("{date_from}..{date_to}"),
            reason_code: None,
            old_value: None,
            new_value: Some(serde_json::json!({
                "total_sales": snap.total_sales,
                "total_transactions": snap.total_transactions
            })),
            ip_address: session.0.ip_address.clone(),
            device_id: session.0.device_id.clone(),
        });

        Ok(snap)
    }

    pub fn list_shift_reconciliations(
        &self,
        session: &FinanceReadOnlySession,
        limit: i64,
    ) -> DomainResult<Vec<ShiftReconciliation>> {
        self.finance_read_port
            .list_shift_reconciliations_readonly(&session.0.store_id, limit)
    }
}
