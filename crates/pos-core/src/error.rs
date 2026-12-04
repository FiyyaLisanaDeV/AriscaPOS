use serde::{Deserialize, Serialize};
use thiserror::Error;

#[derive(Debug, Error, Serialize, Deserialize, Clone)]
#[serde(tag = "code", content = "message")]
pub enum DomainError {
    #[error("Akses ditolak: izin '{0}' diperlukan")]
    Forbidden(String),

    #[error("Autentikasi gagal: {0}")]
    Unauthorized(String),

    #[error("Data tidak ditemukan: {0}")]
    NotFound(String),

    #[error("Validasi gagal: {0}")]
    Validation(String),

    #[error("Konflik data: {0}")]
    Conflict(String),

    #[error("Kesalahan database: {0}")]
    Database(String),

    #[error("Kesalahan internal: {0}")]
    Internal(String),
}

pub type DomainResult<T> = Result<T, DomainError>;
