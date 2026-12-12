use crate::state::AppState;
use pos_core::hlc::{new_ulid, now_iso};
use pos_core::models::{DiagnosticLogInput, SyncPullResponse, SyncPushRequest, SyncPushResponse};
use serde::Serialize;
use std::sync::atomic::{AtomicBool, Ordering};

static SYNC_IN_FLIGHT: AtomicBool = AtomicBool::new(false);

struct SyncGuard;
impl Drop for SyncGuard {
    fn drop(&mut self) {
        SYNC_IN_FLIGHT.store(false, Ordering::SeqCst);
    }
}

async fn log_sync_diagnostic(
    state: &AppState,
    store_id: &str,
    level: &str,
    action_name: &str,
    status_code: &str,
    detail: String,
) {
    let db = state.db.clone();
    let sid = store_id.to_string();
    let entry = DiagnosticLogInput {
        id: None,
        trace_id: new_ulid(),
        timestamp: Some(now_iso()),
        level: level.to_string(),
        layer: "SYNC_WORKER".to_string(),
        action_name: action_name.to_string(),
        ui_route: "/sync".to_string(),
        user_id: None,
        user_role: None,
        duration_ms: 0,
        status_code: status_code.to_string(),
        request_json: "{}".to_string(),
        response_json: "{}".to_string(),
        anomaly_detail: Some(detail),
    };
    let _ = tokio::task::spawn_blocking(move || db.append_diagnostic_logs(&sid, &[entry])).await;
}

#[derive(Debug, Clone, Serialize)]
pub struct SyncCycleReport {
    pub online: bool,
    pub pushed_count: usize,
    pub rejected_count: usize,
    pub pulled_count: usize,
    pub pending_remaining: i64,
    pub negative_stock_warnings: Vec<String>,
    pub error: Option<String>,
}

/// Runs a single push-then-pull offline synchronization cycle against `pos-sync-server`.
/// Protected by an in-flight lock so periodic & manual syncs never push duplicate batches.
pub async fn run_sync_cycle(state: &AppState, store_id: &str) -> SyncCycleReport {
    if SYNC_IN_FLIGHT
        .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
        .is_err()
    {
        return SyncCycleReport {
            online: true,
            pushed_count: 0,
            rejected_count: 0,
            pulled_count: 0,
            pending_remaining: state.db.count_pending_outbox().unwrap_or(0),
            negative_stock_warnings: Vec::new(),
            error: Some("Sinkronisasi sedang berjalan".into()),
        };
    }
    let _guard = SyncGuard;

    let base_url = state.get_sync_url().trim_end_matches('/').to_string();
    let api_token = state
        .db
        .get_sync_state("sync_api_token")
        .filter(|s| !s.trim().is_empty())
        .or_else(|| std::env::var("KASMINI_SYNC_TOKEN").ok().filter(|s| !s.trim().is_empty()));

    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(6))
        .build()
        .unwrap_or_else(|_| reqwest::Client::new());

    let db = state.db.clone();
    let pending = tokio::task::spawn_blocking(move || db.fetch_pending_outbox(100))
        .await
        .ok()
        .and_then(Result::ok)
        .unwrap_or_default();

    let mut pushed_count = 0usize;
    let mut rejected_count = 0usize;
    let mut negative_stock_warnings = Vec::new();

    if !pending.is_empty() {
        let req = SyncPushRequest {
            device_id: state.db.device_id().to_string(),
            store_id: store_id.to_string(),
            events: pending,
        };

        let mut builder = client
            .post(format!("{base_url}/api/v1/sync/push"))
            .json(&req);
        if let Some(ref tok) = api_token {
            builder = builder.bearer_auth(tok);
        }

        match builder.send().await {
            Ok(resp) if resp.status().is_success() => {
                if let Ok(push_res) = resp.json::<SyncPushResponse>().await {
                    pushed_count = push_res.acked_event_ids.len();
                    rejected_count = push_res.rejected_events.len();
                    negative_stock_warnings = push_res.negative_stock_warnings;
                    if rejected_count > 0 || !negative_stock_warnings.is_empty() {
                        log_sync_diagnostic(
                            state,
                            store_id,
                            "WARN",
                            "SYNC_PUSH_WARNINGS",
                            "SYNC_WARN",
                            format!(
                                "rejected_count={rejected_count}, negative_stock_warnings={:?}",
                                negative_stock_warnings
                            ),
                        )
                        .await;
                    }
                    let db_mark = state.db.clone();
                    let _ = tokio::task::spawn_blocking(move || {
                        db_mark.mark_outbox_results(
                            &push_res.acked_event_ids,
                            &push_res.rejected_events,
                        )
                    })
                    .await;
                }
            }
            Ok(resp) => {
                let status = resp.status();
                log_sync_diagnostic(
                    state,
                    store_id,
                    "ERROR",
                    "SYNC_PUSH_HTTP_ERROR",
                    &format!("HTTP_{}", status.as_u16()),
                    format!("Server sync push returned HTTP {status}"),
                )
                .await;
                return SyncCycleReport {
                    online: false,
                    pushed_count: 0,
                    rejected_count: 0,
                    pulled_count: 0,
                    pending_remaining: state.db.count_pending_outbox().unwrap_or(0),
                    negative_stock_warnings,
                    error: Some(format!("Server sync HTTP {status}")),
                };
            }
            Err(e) => {
                return SyncCycleReport {
                    online: false,
                    pushed_count: 0,
                    rejected_count: 0,
                    pulled_count: 0,
                    pending_remaining: state.db.count_pending_outbox().unwrap_or(0),
                    negative_stock_warnings,
                    error: Some(format!("Mode Offline ({e})")),
                };
            }
        }
    }

    // Pull downstream deltas using monotonic cursor
    let db_seq = state.db.clone();
    let since_seq = tokio::task::spawn_blocking(move || db_seq.get_last_pull_seq())
        .await
        .ok()
        .and_then(Result::ok)
        .unwrap_or(0);

    let mut pull_builder = client.get(format!(
        "{base_url}/api/v1/sync/pull?store_id={store_id}&since_seq={since_seq}"
    ));
    if let Some(ref tok) = api_token {
        pull_builder = pull_builder.bearer_auth(tok);
    }

    let mut pulled_count = 0usize;
    match pull_builder.send().await {
        Ok(resp) if resp.status().is_success() => {
            if let Ok(pull_res) = resp.json::<SyncPullResponse>().await {
                let db_apply = state.db.clone();
                pulled_count = tokio::task::spawn_blocking(move || {
                    db_apply.apply_pull_deltas(pull_res.latest_seq, &pull_res.deltas)
                })
                .await
                .ok()
                .and_then(Result::ok)
                .unwrap_or(0);
            }
        }
        Ok(resp) => {
            let status = resp.status();
            log_sync_diagnostic(
                state,
                store_id,
                "ERROR",
                "SYNC_PULL_HTTP_ERROR",
                &format!("HTTP_{}", status.as_u16()),
                format!("Server sync pull returned HTTP {status}"),
            )
            .await;
            return SyncCycleReport {
                online: false,
                pushed_count,
                rejected_count,
                pulled_count: 0,
                pending_remaining: state.db.count_pending_outbox().unwrap_or(0),
                negative_stock_warnings,
                error: Some(format!("Server sync HTTP {status}")),
            };
        }
        Err(e) => {
            return SyncCycleReport {
                online: false,
                pushed_count,
                rejected_count,
                pulled_count: 0,
                pending_remaining: state.db.count_pending_outbox().unwrap_or(0),
                negative_stock_warnings,
                error: Some(format!("Mode Offline ({e})")),
            };
        }
    }

    let pending_remaining = state.db.count_pending_outbox().unwrap_or(0);
    SyncCycleReport {
        online: true,
        pushed_count,
        rejected_count,
        pulled_count,
        pending_remaining,
        negative_stock_warnings,
        error: None,
    }
}
