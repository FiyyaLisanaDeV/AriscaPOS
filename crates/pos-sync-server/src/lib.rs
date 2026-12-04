use axum::extract::{Query, State};
use axum::http::{HeaderMap, StatusCode};
use axum::routing::{get, post};
use axum::{Json, Router};
use pos_core::hlc::now_iso;
use pos_core::models::{
    RejectedEvent, SyncDeltaEnvelope, SyncPullResponse, SyncPushRequest, SyncPushResponse,
};
use serde::Deserialize;
use sqlx::sqlite::{SqliteConnectOptions, SqlitePoolOptions};
use sqlx::{Row, SqlitePool};
use std::str::FromStr;
use tower_http::cors::CorsLayer;

#[derive(Clone)]
pub struct SyncServerState {
    pub pool: SqlitePool,
    /// Optional Bearer API token (`KASMINI_SYNC_TOKEN`) required on all `/api/v1/*` routes.
    pub api_token: Option<String>,
}

fn authorize_request(state: &SyncServerState, headers: &HeaderMap) -> Result<(), (StatusCode, String)> {
    if let Some(expected) = state.api_token.as_deref().filter(|s| !s.trim().is_empty()) {
        let provided = headers
            .get(axum::http::header::AUTHORIZATION)
            .and_then(|v| v.to_str().ok())
            .and_then(|s| s.strip_prefix("Bearer "))
            .map(str::trim);
        if provided != Some(expected) {
            return Err((
                StatusCode::UNAUTHORIZED,
                "Unauthorized: Bearer token tidak valid atau tidak disertakan".into(),
            ));
        }
    }
    Ok(())
}

#[derive(Debug, Deserialize)]
pub struct PullQuery {
    pub store_id: String,
    #[serde(default)]
    pub since_seq: i64,
    #[serde(default = "default_limit")]
    pub limit: i64,
}

fn default_limit() -> i64 {
    200
}

pub async fn init_pool(db_url: &str) -> Result<SqlitePool, sqlx::Error> {
    let opts = SqliteConnectOptions::from_str(db_url)?.create_if_missing(true);
    let pool = SqlitePoolOptions::new()
        .max_connections(5)
        .connect_with(opts)
        .await?;

    sqlx::query(
        "CREATE TABLE IF NOT EXISTS server_event_log (
            server_seq     INTEGER PRIMARY KEY AUTOINCREMENT,
            event_id       TEXT NOT NULL UNIQUE,
            store_id       TEXT NOT NULL,
            device_id      TEXT NOT NULL,
            aggregate_type TEXT NOT NULL,
            aggregate_id   TEXT NOT NULL,
            event_type     TEXT NOT NULL,
            payload_json   TEXT NOT NULL,
            hlc_ts         TEXT NOT NULL,
            received_at    TEXT NOT NULL
        )",
    )
    .execute(&pool)
    .await?;

    sqlx::query(
        "CREATE TABLE IF NOT EXISTS server_stock_reconciliation (
            store_id    TEXT NOT NULL,
            product_id  TEXT NOT NULL,
            stock_qty   REAL NOT NULL DEFAULT 0,
            updated_at  TEXT NOT NULL,
            PRIMARY KEY (store_id, product_id)
        )",
    )
    .execute(&pool)
    .await?;

    sqlx::query(
        "CREATE TABLE IF NOT EXISTS remote_approvals (
            id                TEXT PRIMARY KEY,
            store_id          TEXT NOT NULL,
            requester_name    TEXT NOT NULL,
            action_type       TEXT NOT NULL,
            reference_id      TEXT NOT NULL,
            reason_code       TEXT NOT NULL,
            payload_json      TEXT NOT NULL,
            status            TEXT NOT NULL DEFAULT 'PENDING',
            decision_note     TEXT,
            requested_at      TEXT NOT NULL,
            resolved_at       TEXT
        )",
    )
    .execute(&pool)
    .await?;

    Ok(pool)
}

pub fn build_router(state: SyncServerState) -> Router {
    Router::new()
        .route("/health", get(health))
        .route("/api/v1/sync/push", post(sync_push))
        .route("/api/v1/sync/pull", get(sync_pull))
        .route("/api/v1/approvals", post(submit_remote_approval).get(list_remote_approvals))
        .route("/api/v1/approvals/{id}/resolve", post(resolve_remote_approval))
        .layer(CorsLayer::permissive())
        .with_state(state)
}

async fn health() -> Json<serde_json::Value> {
    Json(serde_json::json!({
        "status": "ok",
        "service": "kasmini-pos-sync-server",
        "timestamp": now_iso()
    }))
}

/// Idempotent event ingestion & delta-based stock reconciler.
/// Duplicate ULID `event_id`s are safely acked without double-counting stock or revenue.
async fn sync_push(
    State(state): State<SyncServerState>,
    headers: HeaderMap,
    Json(req): Json<SyncPushRequest>,
) -> Result<Json<SyncPushResponse>, (StatusCode, String)> {
    authorize_request(&state, &headers)?;
    let mut acked_event_ids = Vec::new();
    let mut rejected_events = Vec::new();
    let mut negative_stock_warnings = Vec::new();
    let now = now_iso();

    let mut db_tx = state
        .pool
        .begin()
        .await
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;

    for ev in req.events {
        if ev.event_id.trim().is_empty() || serde_json::from_str::<serde_json::Value>(&ev.payload_json).is_err() {
            rejected_events.push(RejectedEvent {
                event_id: ev.event_id,
                error_code: "INVALID_PAYLOAD".into(),
                error_message: "Payload JSON tidak valid atau event_id kosong".into(),
            });
            continue;
        }

        let inserted = sqlx::query(
            "INSERT OR IGNORE INTO server_event_log
             (event_id, store_id, device_id, aggregate_type, aggregate_id, event_type, payload_json, hlc_ts, received_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)",
        )
        .bind(&ev.event_id)
        .bind(&req.store_id)
        .bind(&req.device_id)
        .bind(&ev.aggregate_type)
        .bind(&ev.aggregate_id)
        .bind(&ev.event_type)
        .bind(&ev.payload_json)
        .bind(&ev.hlc_ts)
        .bind(&now)
        .execute(&mut *db_tx)
        .await
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;

        // Reconcile stock delta transactionally for BOTH manual adjustments AND sales/voids
        if inserted.rows_affected() > 0 {
            let mut deltas: Vec<(String, f64)> = Vec::new();
            if let Ok(v) = serde_json::from_str::<serde_json::Value>(&ev.payload_json) {
                if ev.aggregate_type == "STOCK_MOVEMENT" {
                    if let (Some(prod_id), Some(delta)) = (v["product_id"].as_str(), v["qty_delta"].as_f64()) {
                        deltas.push((prod_id.to_string(), delta));
                    }
                } else if ev.aggregate_type == "TRANSACTION" && (ev.event_type == "TX_CREATED" || ev.event_type == "TX_CANCELLED") {
                    let sign = if ev.event_type == "TX_CREATED" { -1.0 } else { 1.0 };
                    if let Some(items) = v["items"].as_array() {
                        for it in items {
                            if let (Some(pid), Some(qty)) = (it["product_id"].as_str(), it["qty"].as_f64()) {
                                deltas.push((pid.to_string(), sign * qty));
                            }
                        }
                    }
                }
            }

            for (prod_id, delta) in deltas {
                let cur: f64 = sqlx::query_scalar(
                    "SELECT stock_qty FROM server_stock_reconciliation WHERE store_id = ?1 AND product_id = ?2",
                )
                .bind(&req.store_id)
                .bind(&prod_id)
                .fetch_optional(&mut *db_tx)
                .await
                .unwrap_or(None)
                .unwrap_or(0.0);

                let reconciled = cur + delta;
                let _ = sqlx::query(
                    "INSERT INTO server_stock_reconciliation (store_id, product_id, stock_qty, updated_at)
                     VALUES (?1, ?2, ?3, ?4)
                     ON CONFLICT(store_id, product_id) DO UPDATE SET stock_qty = excluded.stock_qty, updated_at = excluded.updated_at",
                )
                .bind(&req.store_id)
                .bind(&prod_id)
                .bind(reconciled)
                .bind(&now)
                .execute(&mut *db_tx)
                .await;

                if reconciled < 0.0 {
                    negative_stock_warnings.push(format!(
                        "Stok negatif terdeteksi untuk produk {prod_id}: {reconciled}"
                    ));
                }
            }
        }

        acked_event_ids.push(ev.event_id);
    }

    let server_seq: i64 = sqlx::query_scalar(
        "SELECT COALESCE(MAX(server_seq), 0) FROM server_event_log WHERE store_id = ?1",
    )
    .bind(&req.store_id)
    .fetch_one(&mut *db_tx)
    .await
    .unwrap_or(0);

    db_tx
        .commit()
        .await
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;

    Ok(Json(SyncPushResponse {
        acked_event_ids,
        rejected_events,
        server_seq,
        negative_stock_warnings,
    }))
}

async fn sync_pull(
    State(state): State<SyncServerState>,
    headers: HeaderMap,
    Query(q): Query<PullQuery>,
) -> Result<Json<SyncPullResponse>, (StatusCode, String)> {
    authorize_request(&state, &headers)?;
    let rows = sqlx::query(
        "SELECT server_seq, event_id, aggregate_type, aggregate_id, event_type, payload_json, hlc_ts, device_id
         FROM server_event_log
         WHERE store_id = ?1 AND server_seq > ?2
         ORDER BY server_seq ASC
         LIMIT ?3",
    )
    .bind(&q.store_id)
    .bind(q.since_seq)
    .bind(q.limit.clamp(1, 1000))
    .fetch_all(&state.pool)
    .await
    .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;

    let mut latest_seq = q.since_seq;
    let mut deltas = Vec::with_capacity(rows.len());
    for row in rows {
        let seq: i64 = row.get(0);
        latest_seq = latest_seq.max(seq);
        deltas.push(SyncDeltaEnvelope {
            server_seq: seq,
            event_id: row.get(1),
            aggregate_type: row.get(2),
            aggregate_id: row.get(3),
            event_type: row.get(4),
            payload_json: row.get(5),
            hlc_ts: row.get(6),
            device_id: row.get(7),
        });
    }

    Ok(Json(SyncPullResponse { latest_seq, deltas }))
}

#[derive(Debug, Deserialize)]
struct RemoteApprovalSubmit {
    id: String,
    store_id: String,
    requester_name: String,
    action_type: String,
    reference_id: String,
    reason_code: String,
    payload_json: String,
}

#[derive(Debug, Deserialize)]
struct RemoteApprovalQuery {
    store_id: String,
    status: Option<String>,
}

#[derive(Debug, Deserialize)]
struct RemoteApprovalDecision {
    approved: bool,
    decision_note: Option<String>,
}

async fn submit_remote_approval(
    State(state): State<SyncServerState>,
    headers: HeaderMap,
    Json(body): Json<RemoteApprovalSubmit>,
) -> Result<Json<serde_json::Value>, (StatusCode, String)> {
    authorize_request(&state, &headers)?;
    let now = now_iso();
    sqlx::query(
        "INSERT OR IGNORE INTO remote_approvals (id, store_id, requester_name, action_type, reference_id, reason_code, payload_json, status, requested_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, 'PENDING', ?8)",
    )
    .bind(&body.id)
    .bind(&body.store_id)
    .bind(&body.requester_name)
    .bind(&body.action_type)
    .bind(&body.reference_id)
    .bind(&body.reason_code)
    .bind(&body.payload_json)
    .bind(&now)
    .execute(&state.pool)
    .await
    .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;

    Ok(Json(serde_json::json!({ "id": body.id, "status": "PENDING" })))
}

async fn list_remote_approvals(
    State(state): State<SyncServerState>,
    headers: HeaderMap,
    Query(q): Query<RemoteApprovalQuery>,
) -> Result<Json<Vec<serde_json::Value>>, (StatusCode, String)> {
    authorize_request(&state, &headers)?;
    let rows = sqlx::query(
        "SELECT id, store_id, requester_name, action_type, reference_id, reason_code, payload_json, status, decision_note, requested_at, resolved_at
         FROM remote_approvals
         WHERE store_id = ?1 AND (?2 IS NULL OR status = ?2)
         ORDER BY requested_at DESC LIMIT 100",
    )
    .bind(&q.store_id)
    .bind(&q.status)
    .fetch_all(&state.pool)
    .await
    .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;

    let list = rows
        .into_iter()
        .map(|r| {
            serde_json::json!({
                "id": r.get::<String, _>(0),
                "store_id": r.get::<String, _>(1),
                "requester_name": r.get::<String, _>(2),
                "action_type": r.get::<String, _>(3),
                "reference_id": r.get::<String, _>(4),
                "reason_code": r.get::<String, _>(5),
                "payload_json": r.get::<String, _>(6),
                "status": r.get::<String, _>(7),
                "decision_note": r.get::<Option<String>, _>(8),
                "requested_at": r.get::<String, _>(9),
                "resolved_at": r.get::<Option<String>, _>(10),
            })
        })
        .collect();
    Ok(Json(list))
}

async fn resolve_remote_approval(
    State(state): State<SyncServerState>,
    headers: HeaderMap,
    axum::extract::Path(id): axum::extract::Path<String>,
    Json(body): Json<RemoteApprovalDecision>,
) -> Result<Json<serde_json::Value>, (StatusCode, String)> {
    authorize_request(&state, &headers)?;
    let status = if body.approved { "APPROVED" } else { "REJECTED" };
    let now = now_iso();
    let res = sqlx::query(
        "UPDATE remote_approvals SET status = ?1, decision_note = ?2, resolved_at = ?3 WHERE id = ?4 AND status = 'PENDING'",
    )
    .bind(status)
    .bind(body.decision_note.unwrap_or_default())
    .bind(&now)
    .bind(&id)
    .execute(&state.pool)
    .await
    .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
    if res.rows_affected() == 0 {
        return Err((
            StatusCode::CONFLICT,
            "Permintaan approval tidak ditemukan atau sudah diselesaikan".into(),
        ));
    }
    Ok(Json(serde_json::json!({ "id": id, "status": status, "resolved_at": now })))
}

#[cfg(test)]
mod tests {
    use super::*;
    use pos_core::models::OutboxEvent;

    #[tokio::test]
    async fn push_is_idempotent_and_pull_advances_cursor() {
        let pool = init_pool("sqlite::memory:").await.unwrap();
        let state = SyncServerState {
            pool,
            api_token: Some("test-secret-token".into()),
        };
        let mut headers = HeaderMap::new();
        headers.insert(
            axum::http::header::AUTHORIZATION,
            "Bearer test-secret-token".parse().unwrap(),
        );

        let ev = OutboxEvent {
            event_id: "01JPOSEV000000000000000001".into(),
            aggregate_type: "STOCK_MOVEMENT".into(),
            aggregate_id: "01JPOSMOV1".into(),
            event_type: "STOCK_ADJUSTED".into(),
            payload_json: serde_json::json!({ "product_id": "P1", "qty_delta": -5.0 }).to_string(),
            hlc_ts: "1733150000000-0000-DEV1".into(),
            device_id: "DEV1".into(),
            status: "PENDING".into(),
            retry_count: 0,
            last_error: None,
            created_at: now_iso(),
        };

        let req = SyncPushRequest {
            device_id: "DEV1".into(),
            store_id: "S1".into(),
            events: vec![ev.clone()],
        };

        // Missing Bearer token must be rejected with 401 Unauthorized
        let unauth = sync_push(State(state.clone()), HeaderMap::new(), Json(req.clone())).await;
        assert_eq!(unauth.unwrap_err().0, StatusCode::UNAUTHORIZED);

        // First push ingests & warns negative stock (-5)
        let Json(res1) = sync_push(State(state.clone()), headers.clone(), Json(req.clone()))
            .await
            .unwrap();
        assert_eq!(res1.acked_event_ids.len(), 1);
        assert_eq!(res1.negative_stock_warnings.len(), 1);
        assert_eq!(res1.server_seq, 1);

        // Retry duplicate push is idempotent (no duplicate seq, no double deduction)
        let Json(res2) = sync_push(State(state.clone()), headers.clone(), Json(req))
            .await
            .unwrap();
        assert_eq!(res2.acked_event_ids.len(), 1);
        assert_eq!(res2.server_seq, 1);

        // Pull returns delta since seq 0
        let Json(pull) = sync_pull(
            State(state),
            headers,
            Query(PullQuery {
                store_id: "S1".into(),
                since_seq: 0,
                limit: 50,
            }),
        )
        .await
        .unwrap();
        assert_eq!(pull.latest_seq, 1);
        assert_eq!(pull.deltas.len(), 1);
    }
}
