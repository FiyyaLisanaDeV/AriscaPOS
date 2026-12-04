use serde::{Deserialize, Serialize};
use thiserror::Error;

#[derive(Debug, Error, Serialize, Deserialize, Clone, PartialEq, Eq)]
#[serde(tag = "code", content = "message")]
pub enum DomainError {
    #[error("Akses ditolak: {0}")]
    Forbidden(String),

    #[error("Autentikasi gagal: {0}")]
    Unauthorized(String),

    #[error("Data tidak ditemukan: {0}")]
    NotFound(String),

    #[error("Validasi gagal: {0}")]
    Validation(String),

    #[error("Pelanggaran keamanan / integritas: {0}")]
    SecurityViolation(String),

    #[error("Transaksi ditahan menunggu persetujuan Owner: {0}")]
    ApprovalRequired(String),

    #[error("Kesalahan database: {0}")]
    Database(String),

    #[error("Kesalahan internal: {0}")]
    Internal(String),
}

pub type DomainResult<T> = Result<T, DomainError>;
