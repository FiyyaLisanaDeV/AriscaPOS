use core_domain::auth::{EnterpriseModule, EnterpriseRole, SalesSession};
use core_domain::models::{
    AnomalyFlag, ApprovalRequest, AuditPort, FraudPolicy, HeldSaleRecord, NewAuditRecord,
    SalesPort, ShiftReconciliation,
};
use core_domain::{DomainError, DomainResult};
use jiff::Timestamp;
use serde::{Deserialize, Serialize};
use ulid::Ulid;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SalesCheckoutCheckInput {
    pub subtotal: i64,
    pub manual_discount_amount: i64,
    pub checkout_payload_json: String,
    pub reason_note: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "outcome", rename_all = "SCREAMING_SNAKE_CASE")]
pub enum SalesInterceptionDecision {
    AllowDirectCheckout {
        shift_id: Option<String>,
        discount_bps: i64,
    },
    HeldForApproval {
        held_sale: HeldSaleRecord,
        approval_request: ApprovalRequest,
        message: String,
    },
}

/// Bounded Context: Modul Operasi Penjualan (Strictly isolated to KASIR / OWNER).
/// Has ZERO compile-time access to Stock adjustment writes, Costing rules, or Profit reports.
pub struct SalesModule<'a> {
    sales_port: &'a dyn SalesPort,
    audit_port: &'a dyn AuditPort,
    policy: FraudPolicy,
}

impl<'a> SalesModule<'a> {
    pub fn new(sales_port: &'a dyn SalesPort, audit_port: &'a dyn AuditPort, policy: FraudPolicy) -> Self {
        Self {
            sales_port,
            audit_port,
            policy,
        }
    }

    pub fn open_shift(&self, session: &SalesSession, opening_cash: i64) -> DomainResult<ShiftReconciliation> {
        if opening_cash < 0 {
            return Err(DomainError::Validation("Modal awal shift tidak boleh negatif".into()));
        }
        if let Some(existing) = self.sales_port.get_open_shift(&session.0.sub)? {
            return Ok(existing);
        }

        let shift = self.sales_port.open_shift(
            &session.0.store_id,
            &session.0.sub,
            &session.0.full_name,
            &session.0.device_id,
            opening_cash,
        )?;

        self.audit_port.append_chained(NewAuditRecord {
            store_id: session.0.store_id.clone(),
            user_id: session.0.sub.clone(),
            user_role: session.0.role.as_str().into(),
            module: EnterpriseModule::Sales,
            action: "SHIFT_OPENED".into(),
            entity_type: "SHIFT".into(),
            entity_id: shift.id.clone(),
            reason_code: None,
            old_value: None,
            new_value: Some(serde_json::json!({ "opening_cash": opening_cash })),
            ip_address: session.0.ip_address.clone(),
            device_id: session.0.device_id.clone(),
        })?;

        Ok(shift)
    }

    /// Blind Shift Closing: Kasir inputs physical cash BEFORE seeing expected system cash.
    /// Automatically logs discrepancy in `audit_logs` and raises `CASH_DRAWER_SHORTAGE` anomaly if short!
    pub fn blind_close_shift(
        &self,
        session: &SalesSession,
        shift_id: &str,
        actual_physical_cash: i64,
        notes: &str,
    ) -> DomainResult<ShiftReconciliation> {
        if actual_physical_cash < 0 {
            return Err(DomainError::Validation("Jumlah uang fisik tidak boleh negatif".into()));
        }

        let closed = self
            .sales_port
            .blind_close_shift(shift_id, actual_physical_cash, notes)?;

        self.audit_port.append_chained(NewAuditRecord {
            store_id: session.0.store_id.clone(),
            user_id: session.0.sub.clone(),
            user_role: session.0.role.as_str().into(),
            module: EnterpriseModule::Sales,
            action: "BLIND_SHIFT_CLOSED".into(),
            entity_type: "SHIFT".into(),
            entity_id: closed.id.clone(),
            reason_code: Some(closed.discrepancy_status.clone()),
            old_value: None,
            new_value: Some(serde_json::json!({
                "opening_cash": closed.opening_cash,
                "actual_physical_cash": closed.actual_physical_cash,
                "expected_system_cash": closed.expected_system_cash,
                "discrepancy_amount": closed.discrepancy_amount,
                "discrepancy_status": closed.discrepancy_status,
            })),
            ip_address: session.0.ip_address.clone(),
            device_id: session.0.device_id.clone(),
        })?;

        // Immediate real-time anomaly alert on cash drawer shortage
        if let Some(diff) = closed.discrepancy_amount {
            if diff < -self.policy.cash_shortage_tolerance_rp {
                let _ = self.audit_port.insert_anomaly(&AnomalyFlag {
                    id: Ulid::generate().to_string(),
                    store_id: session.0.store_id.clone(),
                    rule_code: "CASH_DRAWER_SHORTAGE".into(),
                    severity: "CRITICAL".into(),
                    suspect_user_id: Some(session.0.sub.clone()),
                    suspect_name: Some(session.0.full_name.clone()),
                    reference_id: Some(closed.id.clone()),
                    summary: format!(
                        "Blind Shift Close SHORTAGE Rp {} oleh {}",
                        diff.unsigned_abs(),
                        session.0.full_name
                    ),
                    evidence_json: serde_json::json!({
                        "actual": closed.actual_physical_cash,
                        "expected": closed.expected_system_cash,
                        "discrepancy": diff
                    })
                    .to_string(),
                    status: "OPEN".into(),
                    detected_at: Timestamp::now().to_string(),
                    resolved_by: None,
                    resolved_at: None,
                });
            }
        }

        Ok(closed)
    }

    /// Anti-Fraud Checkout Interceptor:
    /// If Role == KASIR and manual discount > 5% (500 bps), holds transaction and creates ApprovalRequest.
    pub fn evaluate_checkout_interception(
        &self,
        session: &SalesSession,
        input: SalesCheckoutCheckInput,
    ) -> DomainResult<SalesInterceptionDecision> {
        let open_shift = self.sales_port.get_open_shift(&session.0.sub)?;
        if session.0.role == EnterpriseRole::Kasir && open_shift.is_none() {
            return Err(DomainError::Validation(
                "Kasir wajib melakukan Buka Shift (input modal awal) sebelum bertransaksi.".into(),
            ));
        }

        let discount_bps = if input.subtotal > 0 && input.manual_discount_amount > 0 {
            ((input.manual_discount_amount as i128 * 10_000) / input.subtotal as i128) as i64
        } else {
            0
        };

        if session.0.role == EnterpriseRole::Kasir
            && discount_bps > self.policy.max_cashier_discount_bps
        {
            let hold_ref = Ulid::generate().to_string();
            let (held_sale, approval) = self.sales_port.create_held_sale_and_approval(
                &session.0.store_id,
                open_shift.as_ref().map(|s| s.id.as_str()),
                &session.0.sub,
                &session.0.full_name,
                "DISCOUNT_OVERRIDE",
                &hold_ref,
                &input.checkout_payload_json,
                input.subtotal,
                input.manual_discount_amount,
                discount_bps,
                "MANUAL_DISCOUNT_EXCEEDS_5_PCT",
                input.reason_note.as_deref().unwrap_or("Diskon manual kasir melebihi batas"),
            )?;

            self.audit_port.append_chained(NewAuditRecord {
                store_id: session.0.store_id.clone(),
                user_id: session.0.sub.clone(),
                user_role: session.0.role.as_str().into(),
                module: EnterpriseModule::Sales,
                action: "CHECKOUT_HELD_DISCOUNT_LIMIT".into(),
                entity_type: "HELD_SALE".into(),
                entity_id: held_sale.id.clone(),
                reason_code: Some("MANUAL_DISCOUNT_EXCEEDS_5_PCT".into()),
                old_value: None,
                new_value: Some(serde_json::json!({
                    "subtotal": input.subtotal,
                    "discount_amount": input.manual_discount_amount,
                    "discount_bps": discount_bps,
                    "limit_bps": self.policy.max_cashier_discount_bps,
                    "approval_id": approval.id
                })),
                ip_address: session.0.ip_address.clone(),
                device_id: session.0.device_id.clone(),
            })?;

            return Ok(SalesInterceptionDecision::HeldForApproval {
                held_sale,
                approval_request: approval,
                message: format!(
                    "Diskon {:.1}% melebihi batas maksimal Kasir ({:.1}%). Transaksi ditahan — masukkan PIN Owner atau tunggu persetujuan remote.",
                    discount_bps as f64 / 100.0,
                    self.policy.max_cashier_discount_bps as f64 / 100.0
                ),
            });
        }

        Ok(SalesInterceptionDecision::AllowDirectCheckout {
            shift_id: open_shift.map(|s| s.id),
            discount_bps,
        })
    }

    /// Anti-Fraud Void Interceptor: Kasir CANNOT void directly; creates ApprovalRequest & immutable audit entry.
    pub fn request_void_approval(
        &self,
        session: &SalesSession,
        transaction_id: &str,
        reason_code: &str,
        reason_note: &str,
    ) -> DomainResult<ApprovalRequest> {
        if reason_code.trim().is_empty() {
            return Err(DomainError::Validation("Alasan (Reason Code) wajib diisi untuk pembatalan transaksi".into()));
        }

        let approval = self.sales_port.create_void_approval_request(
            &session.0.store_id,
            &session.0.sub,
            &session.0.full_name,
            transaction_id,
            reason_code,
            reason_note,
        )?;

        self.audit_port.append_chained(NewAuditRecord {
            store_id: session.0.store_id.clone(),
            user_id: session.0.sub.clone(),
            user_role: session.0.role.as_str().into(),
            module: EnterpriseModule::Sales,
            action: "VOID_APPROVAL_REQUESTED".into(),
            entity_type: "TRANSACTION".into(),
            entity_id: transaction_id.to_string(),
            reason_code: Some(reason_code.to_string()),
            old_value: None,
            new_value: Some(serde_json::json!({ "approval_id": approval.id, "note": reason_note })),
            ip_address: session.0.ip_address.clone(),
            device_id: session.0.device_id.clone(),
        })?;

        Ok(approval)
    }

    pub fn log_no_sale_drawer_open(&self, session: &SalesSession, reason: &str) -> DomainResult<i64> {
        let shift = self
            .sales_port
            .get_open_shift(&session.0.sub)?
            .ok_or_else(|| DomainError::Validation("Tidak ada shift aktif".into()))?;
        let count = self.sales_port.increment_shift_no_sale(&shift.id)?;
        self.audit_port.append_chained(NewAuditRecord {
            store_id: session.0.store_id.clone(),
            user_id: session.0.sub.clone(),
            user_role: session.0.role.as_str().into(),
            module: EnterpriseModule::Sales,
            action: "NO_SALE_DRAWER_OPENED".into(),
            entity_type: "SHIFT".into(),
            entity_id: shift.id,
            reason_code: Some("NO_SALE".into()),
            old_value: None,
            new_value: Some(serde_json::json!({ "count": count, "reason": reason })),
            ip_address: session.0.ip_address.clone(),
            device_id: session.0.device_id.clone(),
        })?;
        Ok(count)
    }
}
