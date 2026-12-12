use crate::{AuthContext, Database, map_db_err};
use pos_core::DomainResult;
use pos_core::hlc::{new_ulid, now_iso};
use pos_core::models::{
    BackendHealthReport, DiagnosticLogInput, DiagnosticLogQuery, DiagnosticLogRecord,
    DiagnosticSummary, HealthCheckItem,
};
use pos_core::rbac::{Permission, require_permission};
use rusqlite::params;
use rusqlite::types::Value as SqlValue;

fn normalize_level(level: &str) -> &'static str {
    match level.trim().to_uppercase().as_str() {
        "WARN" | "WARNING" => "WARN",
        "ERROR" | "ERR" | "CRITICAL" => "ERROR",
        "MISMATCH" => "MISMATCH",
        _ => "INFO",
    }
}

fn normalize_layer(layer: &str) -> &'static str {
    match layer.trim().to_uppercase().as_str() {
        "IPC_CORE" => "IPC_CORE",
        "IPC_ENTERPRISE" => "IPC_ENTERPRISE",
        "IPC_TAX" => "IPC_TAX",
        "WEB_OFFLINE" => "WEB_OFFLINE",
        "HARDWARE" => "HARDWARE",
        "ANDROID_BRIDGE" => "ANDROID_BRIDGE",
        "SYNC_WORKER" => "SYNC_WORKER",
        "HEALTH_CHECK" => "HEALTH_CHECK",
        _ => "UI_RUNTIME",
    }
}

impl Database {
    /// Appends a batch of diagnostic log entries for `store_id` and prunes rows beyond 5,000.
    pub fn append_diagnostic_logs(
        &self,
        store_id: &str,
        entries: &[DiagnosticLogInput],
    ) -> DomainResult<usize> {
        if entries.is_empty() {
            return Ok(0);
        }

        let mut conn = self.conn()?;
        let tx = conn.transaction().map_err(map_db_err)?;
        let default_ts = now_iso();

        {
            let mut stmt = tx
                .prepare(
                    "INSERT OR REPLACE INTO system_diagnostic_logs (
                        id, store_id, trace_id, timestamp, level, layer, action_name,
                        ui_route, user_id, user_role, duration_ms, status_code,
                        request_json, response_json, anomaly_detail
                    ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15)",
                )
                .map_err(map_db_err)?;

            for entry in entries {
                let id = entry
                    .id
                    .as_deref()
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(ToString::to_string)
                    .unwrap_or_else(new_ulid);
                let ts = entry
                    .timestamp
                    .as_deref()
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(ToString::to_string)
                    .unwrap_or_else(|| default_ts.clone());
                let level = normalize_level(&entry.level);
                let layer = normalize_layer(&entry.layer);
                let req_json = if entry.request_json.trim().is_empty() {
                    "{}".to_string()
                } else {
                    entry.request_json.clone()
                };
                let res_json = if entry.response_json.trim().is_empty() {
                    "{}".to_string()
                } else {
                    entry.response_json.clone()
                };

                stmt.execute(params![
                    id,
                    store_id,
                    entry.trace_id,
                    ts,
                    level,
                    layer,
                    entry.action_name,
                    entry.ui_route,
                    entry.user_id,
                    entry.user_role,
                    entry.duration_ms.max(0),
                    entry.status_code,
                    req_json,
                    res_json,
                    entry.anomaly_detail,
                ])
                .map_err(map_db_err)?;
            }
        }

        // Auto-prune keeping newest 5,000 rows per store
        tx.execute(
            "DELETE FROM system_diagnostic_logs
             WHERE store_id = ?1
               AND id NOT IN (
                   SELECT id FROM system_diagnostic_logs
                   WHERE store_id = ?1
                   ORDER BY timestamp DESC, id DESC
                   LIMIT 5000
               )",
            params![store_id],
        )
        .map_err(map_db_err)?;

        tx.commit().map_err(map_db_err)?;
        Ok(entries.len())
    }

    /// Queries diagnostic logs for the authenticated store (DEV role only).
    pub fn list_diagnostic_logs(
        &self,
        ctx: &AuthContext,
        query: DiagnosticLogQuery,
    ) -> DomainResult<Vec<DiagnosticLogRecord>> {
        require_permission(ctx.role, Some(&ctx.permissions), Permission::ViewDiagnostics)?;

        let conn = self.conn()?;
        let mut sql = String::from(
            "SELECT id, store_id, trace_id, timestamp, level, layer, action_name,
                    ui_route, user_id, user_role, duration_ms, status_code,
                    request_json, response_json, anomaly_detail
             FROM system_diagnostic_logs
             WHERE store_id = ?1",
        );
        let mut bind_vals: Vec<SqlValue> = vec![SqlValue::Text(ctx.store_id.clone())];

        if let Some(ref level) = query.level {
            let trimmed = level.trim();
            if !trimmed.is_empty() && trimmed != "ALL" {
                bind_vals.push(SqlValue::Text(normalize_level(trimmed).to_string()));
                sql.push_str(&format!(" AND level = ?{}", bind_vals.len()));
            }
        }

        if let Some(ref layer) = query.layer {
            let trimmed = layer.trim();
            if !trimmed.is_empty() && trimmed != "ALL" {
                bind_vals.push(SqlValue::Text(normalize_layer(trimmed).to_string()));
                sql.push_str(&format!(" AND layer = ?{}", bind_vals.len()));
            }
        }

        if let Some(ref status_code) = query.status_code {
            let trimmed = status_code.trim();
            if !trimmed.is_empty() && trimmed != "ALL" {
                bind_vals.push(SqlValue::Text(trimmed.to_string()));
                sql.push_str(&format!(" AND status_code = ?{}", bind_vals.len()));
            }
        }

        if let Some(ref user_role) = query.user_role {
            let trimmed = user_role.trim();
            if !trimmed.is_empty() && trimmed != "ALL" {
                bind_vals.push(SqlValue::Text(trimmed.to_uppercase()));
                sql.push_str(&format!(" AND UPPER(COALESCE(user_role, '')) = ?{}", bind_vals.len()));
            }
        }

        if query.only_anomalies == Some(true) {
            sql.push_str(" AND (level IN ('ERROR', 'MISMATCH') OR anomaly_detail IS NOT NULL)");
        }

        if query.only_slow == Some(true) {
            sql.push_str(" AND duration_ms >= 500");
        }

        if let Some(ref search) = query.search {
            let trimmed = search.trim();
            if !trimmed.is_empty() {
                let pattern = format!("%{trimmed}%");
                bind_vals.push(SqlValue::Text(pattern));
                let idx = bind_vals.len();
                sql.push_str(&format!(
                    " AND (action_name LIKE ?{idx} OR trace_id LIKE ?{idx} OR ui_route LIKE ?{idx} OR status_code LIKE ?{idx} OR COALESCE(anomaly_detail, '') LIKE ?{idx})"
                ));
            }
        }

        let limit = query.limit.unwrap_or(200).clamp(1, 1000);
        bind_vals.push(SqlValue::Integer(limit));
        sql.push_str(&format!(
            " ORDER BY timestamp DESC, id DESC LIMIT ?{}",
            bind_vals.len()
        ));

        let mut stmt = conn.prepare(&sql).map_err(map_db_err)?;
        let rows = stmt
            .query_map(rusqlite::params_from_iter(bind_vals), |r| {
                Ok(DiagnosticLogRecord {
                    id: r.get(0)?,
                    store_id: r.get(1)?,
                    trace_id: r.get(2)?,
                    timestamp: r.get(3)?,
                    level: r.get(4)?,
                    layer: r.get(5)?,
                    action_name: r.get(6)?,
                    ui_route: r.get(7)?,
                    user_id: r.get(8)?,
                    user_role: r.get(9)?,
                    duration_ms: r.get(10)?,
                    status_code: r.get(11)?,
                    request_json: r.get(12)?,
                    response_json: r.get(13)?,
                    anomaly_detail: r.get(14)?,
                })
            })
            .map_err(map_db_err)?;

        let mut list = Vec::new();
        for r in rows {
            list.push(r.map_err(map_db_err)?);
        }
        Ok(list)
    }

    /// Returns aggregate diagnostic KPIs for the store (DEV role only).
    pub fn get_diagnostic_summary(&self, ctx: &AuthContext) -> DomainResult<DiagnosticSummary> {
        require_permission(ctx.role, Some(&ctx.permissions), Permission::ViewDiagnostics)?;

        let conn = self.conn()?;
        let (total_logs, error_count, mismatch_count, fallback_count, slow_op_count, avg_duration_ms): (
            i64,
            i64,
            i64,
            i64,
            i64,
            i64,
        ) = conn
            .query_row(
                "SELECT
                    COUNT(1),
                    COALESCE(SUM(CASE WHEN level = 'ERROR' THEN 1 ELSE 0 END), 0),
                    COALESCE(SUM(CASE WHEN level = 'MISMATCH' THEN 1 ELSE 0 END), 0),
                    COALESCE(SUM(CASE WHEN status_code LIKE 'FALLBACK%' OR action_name LIKE '%FALLBACK%' THEN 1 ELSE 0 END), 0),
                    COALESCE(SUM(CASE WHEN duration_ms >= 500 THEN 1 ELSE 0 END), 0),
                    CAST(COALESCE(AVG(duration_ms), 0) AS INTEGER)
                 FROM system_diagnostic_logs
                 WHERE store_id = ?1",
                params![ctx.store_id],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?, r.get(5)?)),
            )
            .map_err(map_db_err)?;

        let dead_letter_count: i64 = conn
            .query_row(
                "SELECT COUNT(1) FROM dead_letter_events WHERE resolved_at IS NULL",
                [],
                |r| r.get(0),
            )
            .unwrap_or(0);

        let pending_outbox_count: i64 = conn
            .query_row(
                "SELECT COUNT(1) FROM outbox_events WHERE status = 'PENDING'",
                [],
                |r| r.get(0),
            )
            .unwrap_or(0);

        Ok(DiagnosticSummary {
            total_logs,
            error_count,
            mismatch_count,
            fallback_count,
            slow_op_count,
            avg_duration_ms,
            dead_letter_count,
            pending_outbox_count,
        })
    }

    /// Clears all diagnostic logs for the store and records an audit entry (DEV role only).
    pub fn clear_diagnostic_logs(&self, ctx: &AuthContext) -> DomainResult<()> {
        require_permission(ctx.role, Some(&ctx.permissions), Permission::ViewDiagnostics)?;

        let conn = self.conn()?;
        conn.execute(
            "DELETE FROM system_diagnostic_logs WHERE store_id = ?1",
            params![ctx.store_id],
        )
        .map_err(map_db_err)?;
        drop(conn);

        let entry = DiagnosticLogInput {
            id: None,
            trace_id: new_ulid(),
            timestamp: Some(now_iso()),
            level: "INFO".into(),
            layer: "IPC_CORE".into(),
            action_name: "DIAGNOSTIC_LOGS_CLEARED".into(),
            ui_route: "/dev/logs".into(),
            user_id: Some(ctx.user_id.clone()),
            user_role: Some(ctx.role.as_str().to_string()),
            duration_ms: 0,
            status_code: "OK".into(),
            request_json: "{}".into(),
            response_json: "{\"cleared\":true}".into(),
            anomaly_detail: None,
        };
        self.append_diagnostic_logs(&ctx.store_id, &[entry])?;
        Ok(())
    }

    /// Runs 8 backend SQLite & domain consistency checks and logs the result (DEV role only).
    pub fn run_backend_health_check(&self, ctx: &AuthContext) -> DomainResult<BackendHealthReport> {
        require_permission(ctx.role, Some(&ctx.permissions), Permission::ViewDiagnostics)?;

        let conn = self.conn()?;
        let checked_at = now_iso();
        let mut items = Vec::with_capacity(8);

        // 1. sqlite_integrity
        let integrity: String = conn
            .query_row("PRAGMA integrity_check;", [], |r| r.get(0))
            .unwrap_or_else(|e| format!("error: {e}"));
        let integrity_ok = integrity.eq_ignore_ascii_case("ok");
        items.push(HealthCheckItem {
            code: "sqlite_integrity".into(),
            title: "SQLite PRAGMA integrity_check".into(),
            passed: integrity_ok,
            severity: if integrity_ok { "OK" } else { "CRITICAL" }.into(),
            detail: if integrity_ok {
                "Database SQLite WAL lolos integrity_check (ok)".into()
            } else {
                format!("Integrity check gagal: {integrity}")
            },
        });

        // 2. shift_table_parity
        let open_legacy_shifts: i64 = conn
            .query_row(
                "SELECT COUNT(1) FROM shifts WHERE store_id = ?1 AND status = 'OPEN'",
                params![ctx.store_id],
                |r| r.get(0),
            )
            .unwrap_or(0);
        let open_ent_shifts: i64 = conn
            .query_row(
                "SELECT COUNT(1) FROM shift_reconciliations WHERE store_id = ?1 AND discrepancy_status = 'OPEN'",
                params![ctx.store_id],
                |r| r.get(0),
            )
            .unwrap_or(0);
        let shift_ok = open_legacy_shifts == open_ent_shifts;
        items.push(HealthCheckItem {
            code: "shift_table_parity".into(),
            title: "Shift Table Parity (shifts vs shift_reconciliations)".into(),
            passed: shift_ok,
            severity: if shift_ok { "OK" } else { "WARN" }.into(),
            detail: format!(
                "Open shifts: legacy={open_legacy_shifts}, enterprise={open_ent_shifts}"
            ),
        });

        // 3. user_table_parity
        let missing_ent_users: i64 = conn
            .query_row(
                "SELECT COUNT(1) FROM users u
                 WHERE u.store_id = ?1 AND u.is_active = 1
                   AND NOT EXISTS (SELECT 1 FROM enterprise_users e WHERE e.username = u.username)",
                params![ctx.store_id],
                |r| r.get(0),
            )
            .unwrap_or(0);
        let user_ok = missing_ent_users == 0;
        items.push(HealthCheckItem {
            code: "user_table_parity".into(),
            title: "User Table Parity (users vs enterprise_users)".into(),
            passed: user_ok,
            severity: if user_ok { "OK" } else { "WARN" }.into(),
            detail: if user_ok {
                "Semua user aktif tersinkron di users & enterprise_users".into()
            } else {
                format!("{missing_ent_users} user aktif belum memiliki entri di enterprise_users")
            },
        });

        // 4. variant_stock_parity
        let variant_mismatches: i64 = conn
            .query_row(
                "SELECT COUNT(1) FROM products p
                 WHERE p.store_id = ?1
                   AND p.has_variants = 1
                   AND p.deleted_at IS NULL
                   AND ABS(p.stock_qty - COALESCE((
                       SELECT SUM(v.stock_qty) FROM product_variants v
                       WHERE v.product_id = p.id AND v.deleted_at IS NULL
                   ), 0)) > 0.001",
                params![ctx.store_id],
                |r| r.get(0),
            )
            .unwrap_or(0);
        let variant_ok = variant_mismatches == 0;
        items.push(HealthCheckItem {
            code: "variant_stock_parity".into(),
            title: "Variant Stock Parity (products vs SUM(product_variants))".into(),
            passed: variant_ok,
            severity: if variant_ok { "OK" } else { "CRITICAL" }.into(),
            detail: if variant_ok {
                "Total stok produk varian cocok 100% dengan jumlah stok variannya".into()
            } else {
                format!("{variant_mismatches} produk bervarian memiliki selisih stock_qty vs total varian")
            },
        });

        // 5. transaction_payment_parity
        let tx_pay_mismatches: i64 = conn
            .query_row(
                "SELECT COUNT(1) FROM transactions t
                 WHERE t.store_id = ?1
                   AND t.status = 'COMPLETED'
                   AND t.deleted_at IS NULL
                   AND ABS(t.paid_amount - COALESCE((
                       SELECT SUM(tp.amount) FROM transaction_payments tp
                       WHERE tp.transaction_id = t.id
                   ), 0)) > 0",
                params![ctx.store_id],
                |r| r.get(0),
            )
            .unwrap_or(0);
        let tx_pay_ok = tx_pay_mismatches == 0;
        items.push(HealthCheckItem {
            code: "transaction_payment_parity".into(),
            title: "Transaction Payment Parity (paid_amount vs transaction_payments)".into(),
            passed: tx_pay_ok,
            severity: if tx_pay_ok { "OK" } else { "CRITICAL" }.into(),
            detail: if tx_pay_ok {
                "Semua transaksi COMPLETED memiliki total pembayaran yang cocok".into()
            } else {
                format!("{tx_pay_mismatches} transaksi COMPLETED memiliki selisih paid_amount vs transaction_payments")
            },
        });

        // 6. orphan_approvals
        let orphan_approvals: i64 = conn
            .query_row(
                "SELECT COUNT(1) FROM approval_requests a
                 WHERE a.store_id = ?1
                   AND (
                       (a.status = 'PENDING' AND a.expires_at < ?2)
                       OR NOT EXISTS (
                           SELECT 1 FROM users u WHERE u.id = a.requester_id
                           UNION ALL
                           SELECT 1 FROM enterprise_users e WHERE e.id = a.requester_id
                       )
                   )",
                params![ctx.store_id, checked_at],
                |r| r.get(0),
            )
            .unwrap_or(0);
        let approvals_ok = orphan_approvals == 0;
        items.push(HealthCheckItem {
            code: "orphan_approvals".into(),
            title: "Orphan & Expired Pending Approvals".into(),
            passed: approvals_ok,
            severity: if approvals_ok { "OK" } else { "WARN" }.into(),
            detail: if approvals_ok {
                "Tidak ada approval_requests yatim atau kedaluwarsa yang masih PENDING".into()
            } else {
                format!("{orphan_approvals} approval_requests berstatus PENDING sudah kedaluwarsa atau requester tidak ditemukan")
            },
        });

        // 7. sync_outbox_dlq
        let dlq_count: i64 = conn
            .query_row(
                "SELECT COUNT(1) FROM dead_letter_events WHERE resolved_at IS NULL",
                [],
                |r| r.get(0),
            )
            .unwrap_or(0);
        let stuck_outbox: i64 = conn
            .query_row(
                "SELECT COUNT(1) FROM outbox_events WHERE status = 'PENDING' AND retry_count >= 5",
                [],
                |r| r.get(0),
            )
            .unwrap_or(0);
        let sync_ok = dlq_count == 0 && stuck_outbox == 0;
        items.push(HealthCheckItem {
            code: "sync_outbox_dlq".into(),
            title: "Sync Outbox & Dead-Letter Queue".into(),
            passed: sync_ok,
            severity: if dlq_count > 0 {
                "CRITICAL"
            } else if stuck_outbox > 0 {
                "WARN"
            } else {
                "OK"
            }
            .into(),
            detail: format!("DLQ unresolved={dlq_count}, outbox retry>=5={stuck_outbox}"),
        });

        // 8. tax_kv_deserialization
        let mut invalid_kv_keys = Vec::new();
        if let Ok(mut stmt) = conn.prepare(
            "SELECT key, value_json FROM app_kv_state WHERE store_id = ?1",
        ) {
            if let Ok(rows) = stmt.query_map(params![ctx.store_id], |r| {
                Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?))
            }) {
                for row in rows.flatten() {
                    if serde_json::from_str::<serde_json::Value>(&row.1).is_err() {
                        invalid_kv_keys.push(row.0);
                    }
                }
            }
        }
        let kv_ok = invalid_kv_keys.is_empty();
        items.push(HealthCheckItem {
            code: "tax_kv_deserialization".into(),
            title: "Tax & App KV JSON Deserialization".into(),
            passed: kv_ok,
            severity: if kv_ok { "OK" } else { "CRITICAL" }.into(),
            detail: if kv_ok {
                "Semua entri app_kv_state & konfigurasi pajak valid JSON".into()
            } else {
                format!("JSON korup pada app_kv_state keys: {}", invalid_kv_keys.join(", "))
            },
        });

        drop(conn);

        let passed_count = items.iter().filter(|i| i.passed).count() as i64;
        let failed_count = items.iter().filter(|i| !i.passed).count() as i64;
        let all_passed = failed_count == 0;
        let anomaly_detail = if all_passed {
            None
        } else {
            let failed_codes: Vec<&str> = items
                .iter()
                .filter(|i| !i.passed)
                .map(|i| i.code.as_str())
                .collect();
            Some(format!("Failed checks: {}", failed_codes.join(", ")))
        };

        let report = BackendHealthReport {
            checked_at: checked_at.clone(),
            all_passed,
            passed_count,
            failed_count,
            items,
        };

        let log_entry = DiagnosticLogInput {
            id: None,
            trace_id: new_ulid(),
            timestamp: Some(checked_at),
            level: if all_passed { "INFO" } else { "MISMATCH" }.into(),
            layer: "HEALTH_CHECK".into(),
            action_name: "BACKEND_HEALTH_CHECK".into(),
            ui_route: "/dev/logs".into(),
            user_id: Some(ctx.user_id.clone()),
            user_role: Some(ctx.role.as_str().to_string()),
            duration_ms: 0,
            status_code: if all_passed { "OK" } else { "MISMATCH" }.into(),
            request_json: "{}".into(),
            response_json: serde_json::to_string(&report).unwrap_or_else(|_| "{}".into()),
            anomaly_detail,
        };
        let _ = self.append_diagnostic_logs(&ctx.store_id, &[log_entry]);

        Ok(report)
    }
}
