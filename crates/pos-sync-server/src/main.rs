use pos_sync_server::{SyncServerState, build_router, init_pool};
use std::net::SocketAddr;
use tracing_subscriber::EnvFilter;

#[tokio::main]
async fn main() {
    tracing_subscriber::fmt()
        .with_env_filter(EnvFilter::try_from_default_env().unwrap_or_else(|_| "info".into()))
        .init();

    let db_url = std::env::var("SYNC_DATABASE_URL")
        .unwrap_or_else(|_| "sqlite://kasmini_sync_master.db".to_string());
    let port: u16 = std::env::var("SYNC_PORT")
        .ok()
        .and_then(|p| p.parse().ok())
        .unwrap_or(8787);

    let pool = init_pool(&db_url)
        .await
        .expect("Gagal inisialisasi database sync server");
    let api_token = std::env::var("KASMINI_SYNC_TOKEN")
        .ok()
        .filter(|s| !s.trim().is_empty());
    if api_token.is_none() {
        tracing::warn!("KASMINI_SYNC_TOKEN belum diset! Set environment variable KASMINI_SYNC_TOKEN untuk autentikasi LAN produksi.");
    }
    let app = build_router(SyncServerState { pool, api_token });

    let addr = SocketAddr::from(([0, 0, 0, 0], port));
    tracing::info!("Kasmini POS Sync Server listening on http://{addr}");
    let listener = tokio::net::TcpListener::bind(addr).await.unwrap();
    axum::serve(listener, app).await.unwrap();
}
