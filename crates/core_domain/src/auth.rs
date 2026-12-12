use crate::error::{DomainError, DomainResult};
use jiff::Timestamp;
use jsonwebtoken::{Algorithm, DecodingKey, EncodingKey, Header, Validation, decode, encode};
use serde::{Deserialize, Serialize};

/// 4 Strict Enterprise Roles with mutually exclusive operational boundaries.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum EnterpriseRole {
    Kasir,
    AdminStok,
    AdminKeuangan,
    Owner,
    Dev,
}

impl EnterpriseRole {
    pub fn as_str(&self) -> &'static str {
        match self {
            EnterpriseRole::Kasir => "KASIR",
            EnterpriseRole::AdminStok => "ADMIN_STOK",
            EnterpriseRole::AdminKeuangan => "ADMIN_KEUANGAN",
            EnterpriseRole::Owner => "OWNER",
            EnterpriseRole::Dev => "DEV",
        }
    }

    pub fn from_code(code: &str) -> DomainResult<Self> {
        match code.trim().to_uppercase().as_str() {
            "KASIR" => Ok(EnterpriseRole::Kasir),
            "ADMIN_STOK" => Ok(EnterpriseRole::AdminStok),
            "ADMIN_KEUANGAN" => Ok(EnterpriseRole::AdminKeuangan),
            "OWNER" => Ok(EnterpriseRole::Owner),
            "DEV" => Ok(EnterpriseRole::Dev),
            other => Err(DomainError::Validation(format!("Role enterprise tidak valid: {other}"))),
        }
    }

    pub fn allowed_modules(&self) -> &'static [EnterpriseModule] {
        match self {
            EnterpriseRole::Kasir => &[EnterpriseModule::Sales],
            EnterpriseRole::AdminStok => &[EnterpriseModule::Stock],
            EnterpriseRole::AdminKeuangan => &[EnterpriseModule::Finance],
            EnterpriseRole::Owner => &[
                EnterpriseModule::Sales,
                EnterpriseModule::Stock,
                EnterpriseModule::Finance,
                EnterpriseModule::Owner,
            ],
            EnterpriseRole::Dev => &[
                EnterpriseModule::Auth,
                EnterpriseModule::Sales,
                EnterpriseModule::Stock,
                EnterpriseModule::Finance,
                EnterpriseModule::Owner,
                EnterpriseModule::System,
            ],
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum EnterpriseModule {
    Auth,
    Sales,
    Stock,
    Finance,
    Owner,
    System,
}

impl EnterpriseModule {
    pub fn as_str(&self) -> &'static str {
        match self {
            EnterpriseModule::Auth => "AUTH",
            EnterpriseModule::Sales => "SALES",
            EnterpriseModule::Stock => "STOCK",
            EnterpriseModule::Finance => "FINANCE",
            EnterpriseModule::Owner => "OWNER",
            EnterpriseModule::System => "SYSTEM",
        }
    }
}

/// Cryptographically signed JWT Session Claims stored in Rust AppState (never trusted from JS).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SessionClaims {
    pub sub: String,
    pub username: String,
    pub full_name: String,
    pub store_id: String,
    pub role: EnterpriseRole,
    pub device_id: String,
    pub ip_address: String,
    pub jti: String,
    pub iat: usize,
    pub exp: usize,
}

/// Compile-time Typed Session Tokens — impossible for one module to invoke another module's service!
#[derive(Debug, Clone)]
pub struct SalesSession(pub SessionClaims);

#[derive(Debug, Clone)]
pub struct StockSession(pub SessionClaims);

#[derive(Debug, Clone)]
pub struct FinanceReadOnlySession(pub SessionClaims);

#[derive(Debug, Clone)]
pub struct OwnerSession(pub SessionClaims);

pub struct JwtAuthority {
    secret: Vec<u8>,
    ttl_seconds: i64,
}

impl JwtAuthority {
    pub fn new(secret: impl Into<Vec<u8>>, ttl_seconds: i64) -> Self {
        Self {
            secret: secret.into(),
            ttl_seconds: ttl_seconds.max(300),
        }
    }

    pub fn issue_token(
        &self,
        user_id: String,
        username: String,
        full_name: String,
        store_id: String,
        role: EnterpriseRole,
        device_id: String,
        ip_address: String,
    ) -> DomainResult<(String, SessionClaims)> {
        let now_sec = Timestamp::now().as_second();
        let claims = SessionClaims {
            sub: user_id,
            username,
            full_name,
            store_id,
            role,
            device_id,
            ip_address,
            jti: ulid::Ulid::generate().to_string(),
            iat: now_sec as usize,
            exp: (now_sec + self.ttl_seconds) as usize,
        };
        let enc_key = EncodingKey::from_secret(&self.secret)
            .map_err(|e| DomainError::Internal(format!("JWT key error: {e}")))?;
        let token = encode(&Header::new(Algorithm::HS256), &claims, &enc_key)
            .map_err(|e| DomainError::Internal(format!("JWT sign failed: {e}")))?;
        Ok((token, claims))
    }

    pub fn verify_token(&self, token: &str) -> DomainResult<SessionClaims> {
        let mut validation = Validation::new(Algorithm::HS256);
        validation.validate_exp = true;
        let dec_key = DecodingKey::from_secret(&self.secret)
            .map_err(|e| DomainError::Internal(format!("JWT key error: {e}")))?;
        decode::<SessionClaims>(token, &dec_key, &validation)
            .map(|data| data.claims)
            .map_err(|e| DomainError::Unauthorized(format!("Sesi JWT tidak valid / kedaluwarsa: {e}")))
    }

    pub fn authorize_sales(&self, token: &str) -> DomainResult<SalesSession> {
        let claims = self.verify_token(token)?;
        if matches!(
            claims.role,
            EnterpriseRole::Kasir | EnterpriseRole::Owner | EnterpriseRole::Dev
        ) {
            Ok(SalesSession(claims))
        } else {
            Err(DomainError::Forbidden(format!(
                "Role {} dilarang mengakses Modul Penjualan (SALES)",
                claims.role.as_str()
            )))
        }
    }

    pub fn authorize_stock(&self, token: &str) -> DomainResult<StockSession> {
        let claims = self.verify_token(token)?;
        if matches!(
            claims.role,
            EnterpriseRole::AdminStok | EnterpriseRole::Owner | EnterpriseRole::Dev
        ) {
            Ok(StockSession(claims))
        } else {
            Err(DomainError::Forbidden(format!(
                "Role {} dilarang mengakses Modul Manajemen Stok (STOCK)",
                claims.role.as_str()
            )))
        }
    }

    pub fn authorize_finance_readonly(&self, token: &str) -> DomainResult<FinanceReadOnlySession> {
        let claims = self.verify_token(token)?;
        if matches!(
            claims.role,
            EnterpriseRole::AdminKeuangan | EnterpriseRole::Owner | EnterpriseRole::Dev
        ) {
            Ok(FinanceReadOnlySession(claims))
        } else {
            Err(DomainError::Forbidden(format!(
                "Role {} dilarang mengakses Modul Keuangan (FINANCE)",
                claims.role.as_str()
            )))
        }
    }

    pub fn authorize_owner(&self, token: &str) -> DomainResult<OwnerSession> {
        let claims = self.verify_token(token)?;
        if matches!(claims.role, EnterpriseRole::Owner | EnterpriseRole::Dev) {
            Ok(OwnerSession(claims))
        } else {
            Err(DomainError::Forbidden(format!(
                "Role {} dilarang mengakses Modul Superuser OWNER",
                claims.role.as_str()
            )))
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn jwt_typed_module_guards_block_cross_module_access() {
        let auth = JwtAuthority::new(b"test-enterprise-secret-key-2026".to_vec(), 3600);

        let (kasir_tok, _) = auth
            .issue_token("u1".into(), "kasir".into(), "Kasir".into(), "s1".into(), EnterpriseRole::Kasir, "d1".into(), "127.0.0.1".into())
            .unwrap();
        assert!(auth.authorize_sales(&kasir_tok).is_ok());
        assert!(auth.authorize_stock(&kasir_tok).is_err());
        assert!(auth.authorize_finance_readonly(&kasir_tok).is_err());
        assert!(auth.authorize_owner(&kasir_tok).is_err());

        let (stok_tok, _) = auth
            .issue_token("u2".into(), "stok".into(), "Admin Stok".into(), "s1".into(), EnterpriseRole::AdminStok, "d1".into(), "127.0.0.1".into())
            .unwrap();
        assert!(auth.authorize_stock(&stok_tok).is_ok());
        assert!(auth.authorize_sales(&stok_tok).is_err());
        assert!(auth.authorize_finance_readonly(&stok_tok).is_err());
        assert!(auth.authorize_owner(&stok_tok).is_err());

        let (fin_tok, _) = auth
            .issue_token("u3".into(), "keuangan".into(), "Admin Keuangan".into(), "s1".into(), EnterpriseRole::AdminKeuangan, "d1".into(), "127.0.0.1".into())
            .unwrap();
        assert!(auth.authorize_finance_readonly(&fin_tok).is_ok());
        assert!(auth.authorize_sales(&fin_tok).is_err());
        assert!(auth.authorize_stock(&fin_tok).is_err());
        assert!(auth.authorize_owner(&fin_tok).is_err());

        let (owner_tok, _) = auth
            .issue_token("u4".into(), "owner".into(), "Owner".into(), "s1".into(), EnterpriseRole::Owner, "d1".into(), "127.0.0.1".into())
            .unwrap();
        assert!(auth.authorize_sales(&owner_tok).is_ok());
        assert!(auth.authorize_stock(&owner_tok).is_ok());
        assert!(auth.authorize_finance_readonly(&owner_tok).is_ok());
        assert!(auth.authorize_owner(&owner_tok).is_ok());
    }
}
