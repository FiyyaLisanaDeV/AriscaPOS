use pos_core::{DomainError, DomainResult};
use pos_db::{AuthContext, Database};
use std::sync::{Arc, RwLock};

#[derive(Clone)]
pub struct AppState {
    pub db: Database,
    pub session: Arc<RwLock<Option<AuthContext>>>,
    pub sync_url: Arc<RwLock<String>>,
}

impl AppState {
    pub fn new(db: Database, default_sync_url: String) -> Self {
        Self {
            db,
            session: Arc::new(RwLock::new(None)),
            sync_url: Arc::new(RwLock::new(default_sync_url)),
        }
    }

    pub fn current_ctx(&self) -> DomainResult<AuthContext> {
        let guard = self
            .session
            .read()
            .map_err(|_| DomainError::Internal("Session lock poisoned".into()))?;
        guard
            .clone()
            .ok_or_else(|| DomainError::Unauthorized("Silakan login terlebih dahulu".into()))
    }

    pub fn set_session(&self, ctx: Option<AuthContext>) -> DomainResult<()> {
        let mut guard = self
            .session
            .write()
            .map_err(|_| DomainError::Internal("Session lock poisoned".into()))?;
        *guard = ctx;
        Ok(())
    }

    pub fn get_sync_url(&self) -> String {
        self.sync_url
            .read()
            .map(|g| g.clone())
            .unwrap_or_else(|_| "http://127.0.0.1:8787".to_string())
    }

    pub fn set_sync_url(&self, url: String) {
        if let Ok(mut guard) = self.sync_url.write() {
            *guard = url;
        }
    }
}
