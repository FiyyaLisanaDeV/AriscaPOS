use core_domain::auth::{
    EnterpriseModule, FinanceReadOnlySession, JwtAuthority, OwnerSession, SalesSession,
    StockSession,
};
use core_domain::models::{AuditPort, FraudPolicy, NewAuditRecord};
use core_domain::{DomainError, DomainResult};
use infra_sqlite::EnterpriseSqliteAdapter;
use std::sync::{Arc, RwLock};

/// Enterprise Zero-Trust Session & Infrastructure State stored exclusively inside Rust memory.
#[derive(Clone)]
pub struct EnterpriseState {
    pub adapter: EnterpriseSqliteAdapter,
    pub jwt: Arc<JwtAuthority>,
    pub active_token: Arc<RwLock<Option<String>>>,
    pub fraud_policy: Arc<RwLock<FraudPolicy>>,
}

impl EnterpriseState {
    pub fn new(adapter: EnterpriseSqliteAdapter, jwt_secret: Vec<u8>) -> Self {
        Self {
            adapter,
            jwt: Arc::new(JwtAuthority::new(jwt_secret, 12 * 3600)),
            active_token: Arc::new(RwLock::new(None)),
            fraud_policy: Arc::new(RwLock::new(FraudPolicy::default())),
        }
    }

    pub fn set_token(&self, token: Option<String>) -> DomainResult<()> {
        let mut g = self
            .active_token
            .write()
            .map_err(|_| DomainError::Internal("JWT lock poisoned".into()))?;
        *g = token;
        Ok(())
    }

    fn read_token(&self) -> DomainResult<String> {
        let g = self
            .active_token
            .read()
            .map_err(|_| DomainError::Internal("JWT lock poisoned".into()))?;
        g.clone()
            .ok_or_else(|| DomainError::Unauthorized("Sesi enterprise tidak aktif — silakan login".into()))
    }

    fn log_unauthorized(&self, token: &str, attempted_module: EnterpriseModule, err_msg: &str) {
        if let Ok(claims) = self.jwt.verify_token(token) {
            let _ = self.adapter.append_chained(NewAuditRecord {
                store_id: claims.store_id,
                user_id: claims.sub,
                user_role: claims.role.as_str().into(),
                module: EnterpriseModule::System,
                action: "UNAUTHORIZED_ACCESS_ATTEMPT".into(),
                entity_type: "IPC_MODULE".into(),
                entity_id: attempted_module.as_str().into(),
                reason_code: Some("RBAC_DENIED".into()),
                old_value: None,
                new_value: Some(serde_json::json!({ "error": err_msg })),
                ip_address: claims.ip_address,
                device_id: claims.device_id,
            });
        }
    }

    pub fn guard_sales(&self) -> DomainResult<SalesSession> {
        let tok = self.read_token()?;
        self.jwt.authorize_sales(&tok).map_err(|e| {
            self.log_unauthorized(&tok, EnterpriseModule::Sales, &e.to_string());
            e
        })
    }

    pub fn guard_stock(&self) -> DomainResult<StockSession> {
        let tok = self.read_token()?;
        self.jwt.authorize_stock(&tok).map_err(|e| {
            self.log_unauthorized(&tok, EnterpriseModule::Stock, &e.to_string());
            e
        })
    }

    pub fn guard_finance_readonly(&self) -> DomainResult<FinanceReadOnlySession> {
        let tok = self.read_token()?;
        self.jwt.authorize_finance_readonly(&tok).map_err(|e| {
            self.log_unauthorized(&tok, EnterpriseModule::Finance, &e.to_string());
            e
        })
    }

    pub fn guard_owner(&self) -> DomainResult<OwnerSession> {
        let tok = self.read_token()?;
        self.jwt.authorize_owner(&tok).map_err(|e| {
            self.log_unauthorized(&tok, EnterpriseModule::Owner, &e.to_string());
            e
        })
    }

    pub fn policy(&self) -> FraudPolicy {
        self.fraud_policy
            .read()
            .map(|g| g.clone())
            .unwrap_or_default()
    }
}
