use core_domain::auth::{EnterpriseModule, EnterpriseRole, OwnerSession};
use core_domain::costing::{
    CostingEvaluation, CostingRule, CostingScope, PricingModel, evaluate_product_costing,
};
use core_domain::models::{
    AnomalyFlag, ApprovalRequest, AuditLogRecord, AuditPort, ChainVerificationReport,
    EnterpriseUser, FraudPolicy, NewAuditRecord, OwnerPort, SalesPort,
};
use core_domain::{DomainError, DomainResult};
use jiff::Timestamp;
use serde::{Deserialize, Serialize};
use shared_audit::anomaly::scan_for_anomalies;
use shared_audit::hash_chain::verify_hash_chain;
use ulid::Ulid;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct UpsertCostingRuleCommand {
    pub id: Option<String>,
    pub name: String,
    pub scope_type: CostingScope,
    pub category_id: Option<String>,
    pub unit_name: Option<String>,
    pub product_id: Option<String>,
    #[serde(default)]
    pub variant_name: Option<String>,
    #[serde(default)]
    pub min_qty: Option<f64>,
    pub pricing_model: PricingModel,
    pub value_num: i64,
    pub min_margin_floor_bps: i64,
    pub rounding_step_rp: i64,
    pub priority: i64,
    pub is_active: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BulkRepriceSummary {
    pub repriced_count: usize,
    pub floor_enforced_count: usize,
}

/// Bounded Context: Modul Owner (Superuser Exclusive).
/// Owns Dynamic Costing Engine, Approval Resolution, Audit Hash-Chain Verification, Anomaly Resolution, and 4-Role Users.
pub struct OwnerModule<'a> {
    owner_port: &'a dyn OwnerPort,
    audit_port: &'a dyn AuditPort,
}

impl<'a> OwnerModule<'a> {
    pub fn new(owner_port: &'a dyn OwnerPort, audit_port: &'a dyn AuditPort) -> Self {
        Self {
            owner_port,
            audit_port,
        }
    }

    pub fn list_costing_rules(&self, session: &OwnerSession) -> DomainResult<Vec<CostingRule>> {
        self.owner_port.list_costing_rules(&session.0.store_id)
    }

    pub fn upsert_costing_rule(
        &self,
        session: &OwnerSession,
        cmd: UpsertCostingRuleCommand,
    ) -> DomainResult<CostingRule> {
        if cmd.name.trim().is_empty() {
            return Err(DomainError::Validation("Nama aturan modal/pricing wajib diisi".into()));
        }
        let now = Timestamp::now().to_string();
        let rule = CostingRule {
            id: cmd.id.unwrap_or_else(|| Ulid::generate().to_string()),
            store_id: session.0.store_id.clone(),
            name: cmd.name.trim().to_string(),
            scope_type: cmd.scope_type,
            category_id: cmd.category_id,
            unit_name: cmd.unit_name,
            product_id: cmd.product_id,
            variant_name: cmd.variant_name,
            min_qty: cmd.min_qty.unwrap_or(1.0).max(1.0),
            pricing_model: cmd.pricing_model,
            value_num: cmd.value_num,
            min_margin_floor_bps: cmd.min_margin_floor_bps.max(0),
            rounding_step_rp: cmd.rounding_step_rp.max(1),
            priority: cmd.priority,
            is_active: cmd.is_active,
            created_by: session.0.sub.clone(),
            created_at: now.clone(),
            updated_at: now,
        };

        let saved = self.owner_port.upsert_costing_rule(&rule)?;
        self.audit_port.append_chained(NewAuditRecord {
            store_id: session.0.store_id.clone(),
            user_id: session.0.sub.clone(),
            user_role: session.0.role.as_str().into(),
            module: EnterpriseModule::Owner,
            action: "COSTING_RULE_UPSERTED".into(),
            entity_type: "COSTING_RULE".into(),
            entity_id: saved.id.clone(),
            reason_code: Some(saved.pricing_model.as_str().into()),
            old_value: None,
            new_value: serde_json::to_value(&saved).ok(),
            ip_address: session.0.ip_address.clone(),
            device_id: session.0.device_id.clone(),
        })?;

        Ok(saved)
    }

    pub fn delete_costing_rule(&self, session: &OwnerSession, rule_id: &str) -> DomainResult<()> {
        self.owner_port
            .delete_costing_rule(&session.0.store_id, rule_id)?;
        self.audit_port.append_chained(NewAuditRecord {
            store_id: session.0.store_id.clone(),
            user_id: session.0.sub.clone(),
            user_role: session.0.role.as_str().into(),
            module: EnterpriseModule::Owner,
            action: "COSTING_RULE_DELETED".into(),
            entity_type: "COSTING_RULE".into(),
            entity_id: rule_id.to_string(),
            reason_code: None,
            old_value: None,
            new_value: None,
            ip_address: session.0.ip_address.clone(),
            device_id: session.0.device_id.clone(),
        })?;
        Ok(())
    }

    /// Simulates Dynamic Costing Engine output for live Owner UI preview.
    pub fn simulate_costing(
        &self,
        session: &OwnerSession,
        category_id: Option<&str>,
        unit: &str,
        cost_price: i64,
    ) -> DomainResult<Option<CostingEvaluation>> {
        let rules = self.owner_port.list_costing_rules(&session.0.store_id)?;
        Ok(evaluate_product_costing(&rules, None, category_id, unit, cost_price))
    }

    /// Recomputes sell_price across all products with cost_price > 0 using active Costing Rules.
    pub fn bulk_reprice_catalog(&self, session: &OwnerSession) -> DomainResult<BulkRepriceSummary> {
        let rules = self.owner_port.list_costing_rules(&session.0.store_id)?;
        let targets = self.owner_port.list_products_for_reprice(&session.0.store_id)?;
        let mut repriced = 0usize;
        let mut floor_hits = 0usize;

        for p in targets {
            if p.cost_price <= 0 {
                continue;
            }
            if let Some(eval) = evaluate_product_costing(
                &rules,
                Some(&p.id),
                p.category_id.as_deref(),
                &p.unit,
                p.cost_price,
            ) {
                if eval.floor_enforced {
                    floor_hits += 1;
                }
                if eval.sell_price != p.current_sell_price {
                    self.owner_port.apply_product_reprice(&p.id, eval.sell_price)?;
                    repriced += 1;
                }
            }
        }

        self.audit_port.append_chained(NewAuditRecord {
            store_id: session.0.store_id.clone(),
            user_id: session.0.sub.clone(),
            user_role: session.0.role.as_str().into(),
            module: EnterpriseModule::Owner,
            action: "COSTING_BULK_REPRICE".into(),
            entity_type: "CATALOG".into(),
            entity_id: session.0.store_id.clone(),
            reason_code: None,
            old_value: None,
            new_value: Some(serde_json::json!({
                "repriced_count": repriced,
                "floor_enforced_count": floor_hits
            })),
            ip_address: session.0.ip_address.clone(),
            device_id: session.0.device_id.clone(),
        })?;

        Ok(BulkRepriceSummary {
            repriced_count: repriced,
            floor_enforced_count: floor_hits,
        })
    }

    pub fn list_approvals(
        &self,
        session: &OwnerSession,
        status: Option<&str>,
    ) -> DomainResult<Vec<ApprovalRequest>> {
        self.owner_port
            .list_approval_requests(&session.0.store_id, status)
    }

    pub fn resolve_approval_remote(
        &self,
        session: &OwnerSession,
        approval_id: &str,
        approved: bool,
        decision_note: &str,
    ) -> DomainResult<ApprovalRequest> {
        let resolved = self.owner_port.resolve_approval_request(
            approval_id,
            approved,
            "REMOTE_OWNER",
            &session.0.sub,
            decision_note,
        )?;
        self.audit_port.append_chained(NewAuditRecord {
            store_id: session.0.store_id.clone(),
            user_id: session.0.sub.clone(),
            user_role: session.0.role.as_str().into(),
            module: EnterpriseModule::Owner,
            action: if approved {
                "APPROVAL_GRANTED_REMOTE".into()
            } else {
                "APPROVAL_REJECTED_REMOTE".into()
            },
            entity_type: "APPROVAL_REQUEST".into(),
            entity_id: approval_id.to_string(),
            reason_code: Some(resolved.action_type.clone()),
            old_value: Some(serde_json::json!({ "status": "PENDING" })),
            new_value: Some(serde_json::json!({ "status": resolved.status, "note": decision_note })),
            ip_address: session.0.ip_address.clone(),
            device_id: session.0.device_id.clone(),
        })?;
        Ok(resolved)
    }

    /// Instant Local PIN Override (usable offline at Kasir terminal when Owner is physically present).
    pub fn approve_with_owner_pin(
        &self,
        store_id: &str,
        device_id: &str,
        ip_address: &str,
        approval_id: &str,
        owner_pin: &str,
        decision_note: &str,
    ) -> DomainResult<ApprovalRequest> {
        let owner = self
            .owner_port
            .verify_owner_pin(owner_pin)?
            .ok_or_else(|| DomainError::Unauthorized("PIN Owner tidak valid!".into()))?;

        let resolved = self.owner_port.resolve_approval_request(
            approval_id,
            true,
            "LOCAL_PIN",
            &owner.id,
            decision_note,
        )?;

        self.audit_port.append_chained(NewAuditRecord {
            store_id: store_id.to_string(),
            user_id: owner.id,
            user_role: EnterpriseRole::Owner.as_str().into(),
            module: EnterpriseModule::Owner,
            action: "APPROVAL_GRANTED_LOCAL_PIN".into(),
            entity_type: "APPROVAL_REQUEST".into(),
            entity_id: approval_id.to_string(),
            reason_code: Some(resolved.action_type.clone()),
            old_value: Some(serde_json::json!({ "status": "PENDING" })),
            new_value: Some(serde_json::json!({ "status": "APPROVED", "channel": "LOCAL_PIN" })),
            ip_address: ip_address.to_string(),
            device_id: device_id.to_string(),
        })?;

        Ok(resolved)
    }

    pub fn verify_audit_integrity(&self, session: &OwnerSession) -> DomainResult<ChainVerificationReport> {
        let all = self.audit_port.fetch_all_audit_logs_asc(&session.0.store_id)?;
        Ok(verify_hash_chain(&all))
    }

    pub fn list_audit_logs(
        &self,
        session: &OwnerSession,
        module: Option<&str>,
        limit: i64,
    ) -> DomainResult<Vec<AuditLogRecord>> {
        self.audit_port
            .list_audit_logs(&session.0.store_id, module, limit)
    }

    pub fn run_anomaly_scan(
        &self,
        session: &OwnerSession,
        sales_port: &dyn SalesPort,
        policy: &FraudPolicy,
    ) -> DomainResult<Vec<AnomalyFlag>> {
        let shifts = sales_port.list_recent_shifts(&session.0.store_id, 50)?;
        let logs = self.audit_port.list_audit_logs(&session.0.store_id, None, 200)?;
        let detected = scan_for_anomalies(&session.0.store_id, policy, &shifts, &logs);
        for flag in &detected {
            let _ = self.audit_port.insert_anomaly(flag);
        }
        self.audit_port.list_anomalies(&session.0.store_id, None)
    }

    pub fn list_anomalies(
        &self,
        session: &OwnerSession,
        status: Option<&str>,
    ) -> DomainResult<Vec<AnomalyFlag>> {
        self.audit_port.list_anomalies(&session.0.store_id, status)
    }

    pub fn resolve_anomaly(
        &self,
        session: &OwnerSession,
        anomaly_id: &str,
        status: &str,
    ) -> DomainResult<()> {
        self.audit_port
            .resolve_anomaly(anomaly_id, status, &session.0.sub)
    }

    pub fn list_users(&self, session: &OwnerSession) -> DomainResult<Vec<EnterpriseUser>> {
        self.owner_port.list_enterprise_users(&session.0.store_id)
    }

    pub fn create_user(
        &self,
        session: &OwnerSession,
        username: &str,
        full_name: &str,
        role: EnterpriseRole,
        password: &str,
        pin: Option<&str>,
    ) -> DomainResult<EnterpriseUser> {
        let created = self.owner_port.create_enterprise_user(
            &session.0.store_id,
            username,
            full_name,
            role,
            password,
            pin,
        )?;
        self.audit_port.append_chained(NewAuditRecord {
            store_id: session.0.store_id.clone(),
            user_id: session.0.sub.clone(),
            user_role: session.0.role.as_str().into(),
            module: EnterpriseModule::Owner,
            action: "ENTERPRISE_USER_CREATED".into(),
            entity_type: "USER".into(),
            entity_id: created.id.clone(),
            reason_code: Some(created.role.as_str().into()),
            old_value: None,
            new_value: serde_json::to_value(&created).ok(),
            ip_address: session.0.ip_address.clone(),
            device_id: session.0.device_id.clone(),
        })?;
        Ok(created)
    }
}
