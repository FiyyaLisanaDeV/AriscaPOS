use core_domain::models::{AnomalyFlag, AuditLogRecord, FraudPolicy, ShiftReconciliation};
use jiff::Timestamp;
use std::collections::HashMap;
use ulid::Ulid;

/// Evaluates shift reconciliations and immutable audit logs to detect suspicious POS fraud patterns:
/// 1. CASH_DRAWER_SHORTAGE: physical cash < system expected beyond tolerance
/// 2. LATE_SHIFT_VOID_SPIKE: repeated voids inside a single shift
/// 3. OFF_PEAK_DISCOUNT_ABUSE: excessive manual discounts during quiet/late hours
/// 4. SWEETHEARTING_CART_ABORT: repeated no-sale drawer opens or cart removals
pub fn scan_for_anomalies(
    store_id: &str,
    policy: &FraudPolicy,
    shifts: &[ShiftReconciliation],
    recent_logs: &[AuditLogRecord],
) -> Vec<AnomalyFlag> {
    let now = Timestamp::now().to_string();
    let mut flags = Vec::new();

    // Rule 1 & 2 & 4a: Shift-level discrepancy, void spikes, and No-Sale abuse
    for s in shifts {
        if let Some(diff) = s.discrepancy_amount {
            if diff < -policy.cash_shortage_tolerance_rp {
                flags.push(AnomalyFlag {
                    id: Ulid::generate().to_string(),
                    store_id: store_id.to_string(),
                    rule_code: "CASH_DRAWER_SHORTAGE".into(),
                    severity: "CRITICAL".into(),
                    suspect_user_id: Some(s.cashier_id.clone()),
                    suspect_name: Some(s.cashier_name.clone()),
                    reference_id: Some(s.id.clone()),
                    summary: format!(
                        "Selisih kas kurang Rp {} pada shift {}",
                        diff.unsigned_abs(),
                        s.cashier_name
                    ),
                    evidence_json: serde_json::json!({
                        "shift_id": s.id,
                        "opening_cash": s.opening_cash,
                        "actual_physical_cash": s.actual_physical_cash,
                        "expected_system_cash": s.expected_system_cash,
                        "discrepancy_amount": diff,
                    })
                    .to_string(),
                    status: "OPEN".into(),
                    detected_at: now.clone(),
                    resolved_by: None,
                    resolved_at: None,
                });
            }
        }

        if s.void_count >= policy.late_shift_void_threshold {
            flags.push(AnomalyFlag {
                id: Ulid::generate().to_string(),
                store_id: store_id.to_string(),
                rule_code: "LATE_SHIFT_VOID_SPIKE".into(),
                severity: "HIGH".into(),
                suspect_user_id: Some(s.cashier_id.clone()),
                suspect_name: Some(s.cashier_name.clone()),
                reference_id: Some(s.id.clone()),
                summary: format!(
                    "Kasir {} melakukan {}x void dalam satu shift (batas: {})",
                    s.cashier_name, s.void_count, policy.late_shift_void_threshold
                ),
                evidence_json: serde_json::json!({
                    "shift_id": s.id,
                    "void_count": s.void_count,
                    "threshold": policy.late_shift_void_threshold
                })
                .to_string(),
                status: "OPEN".into(),
                detected_at: now.clone(),
                resolved_by: None,
                resolved_at: None,
            });
        }

        if s.no_sale_drawer_opens >= 3 {
            flags.push(AnomalyFlag {
                id: Ulid::generate().to_string(),
                store_id: store_id.to_string(),
                rule_code: "SWEETHEARTING_CART_ABORT".into(),
                severity: "MEDIUM".into(),
                suspect_user_id: Some(s.cashier_id.clone()),
                suspect_name: Some(s.cashier_name.clone()),
                reference_id: Some(s.id.clone()),
                summary: format!(
                    "Pembukaan laci tanpa transaksi (No-Sale) sebanyak {}x oleh {}",
                    s.no_sale_drawer_opens, s.cashier_name
                ),
                evidence_json: serde_json::json!({
                    "shift_id": s.id,
                    "no_sale_drawer_opens": s.no_sale_drawer_opens
                })
                .to_string(),
                status: "OPEN".into(),
                detected_at: now.clone(),
                resolved_by: None,
                resolved_at: None,
            });
        }
    }

    // Rule 3: Off-peak excessive discount abuse & unauthorized IPC probes
    let mut unauth_counts: HashMap<String, i64> = HashMap::new();
    for log in recent_logs {
        if log.action == "CHECKOUT_HELD_DISCOUNT_LIMIT" || log.action == "DISCOUNT_OVERRIDE_APPROVED" {
            if let Some(new_val) = &log.new_value {
                if let Ok(v) = serde_json::from_str::<serde_json::Value>(new_val) {
                    let disc_bps = v["discount_bps"].as_i64().unwrap_or(0);
                    let hour: u8 = if let Ok(ts) = log.timestamp.parse::<jiff::Timestamp>() {
                        let offset = jiff::ZonedDateTime::now().offset();
                        offset.to_datetime(ts).hour().clamp(0, 23) as u8
                    } else {
                        log.timestamp
                            .get(11..13)
                            .and_then(|h| h.parse().ok())
                            .unwrap_or(12)
                    };
                    let is_off_peak = hour >= policy.off_peak_start_hour && hour <= policy.off_peak_end_hour;

                    if disc_bps >= policy.off_peak_discount_alert_bps || (is_off_peak && disc_bps > policy.max_cashier_discount_bps) {
                        flags.push(AnomalyFlag {
                            id: Ulid::generate().to_string(),
                            store_id: store_id.to_string(),
                            rule_code: "OFF_PEAK_DISCOUNT_ABUSE".into(),
                            severity: "HIGH".into(),
                            suspect_user_id: Some(log.user_id.clone()),
                            suspect_name: Some(log.user_role.clone()),
                            reference_id: Some(log.entity_id.clone()),
                            summary: format!(
                                "Diskon tinggi {:.1}% terdeteksi (jam {:02}:00) pada entitas {}",
                                disc_bps as f64 / 100.0,
                                hour,
                                log.entity_id
                            ),
                            evidence_json: serde_json::json!({
                                "audit_seq": log.seq_id,
                                "discount_bps": disc_bps,
                                "hour": hour,
                                "is_off_peak": is_off_peak
                            })
                            .to_string(),
                            status: "OPEN".into(),
                            detected_at: now.clone(),
                            resolved_by: None,
                            resolved_at: None,
                        });
                    }
                }
            }
        }

        if log.action == "UNAUTHORIZED_ACCESS_ATTEMPT" {
            *unauth_counts.entry(log.user_id.clone()).or_insert(0) += 1;
        }
    }

    for (uid, cnt) in unauth_counts {
        if cnt >= 2 {
            flags.push(AnomalyFlag {
                id: Ulid::generate().to_string(),
                store_id: store_id.to_string(),
                rule_code: "UNAUTHORIZED_IPC_PROBE".into(),
                severity: "CRITICAL".into(),
                suspect_user_id: Some(uid.clone()),
                suspect_name: None,
                reference_id: None,
                summary: format!(
                    "Terdeteksi {cnt}x percobaan akses ilegal lintas modul oleh user {uid}"
                ),
                evidence_json: serde_json::json!({ "attempts": cnt, "user_id": uid }).to_string(),
                status: "OPEN".into(),
                detected_at: now.clone(),
                resolved_by: None,
                resolved_at: None,
            });
        }
    }

    flags
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn flags_cash_shortage_and_late_shift_void_spike() {
        let shift = ShiftReconciliation {
            id: "sh1".into(),
            store_id: "s1".into(),
            cashier_id: "u_kasir".into(),
            cashier_name: "Kasir 1".into(),
            device_id: "DEV1".into(),
            opened_at: "2026-12-02T08:00:00Z".into(),
            closed_at: Some("2026-12-02T21:00:00Z".into()),
            opening_cash: 500_000,
            actual_physical_cash: Some(900_000),
            expected_system_cash: Some(1_050_000),
            discrepancy_amount: Some(-150_000),
            discrepancy_status: "SHORTAGE".into(),
            void_count: 3,
            discount_total: 0,
            no_sale_drawer_opens: 4,
            closing_notes: "".into(),
        };

        let flags = scan_for_anomalies("s1", &FraudPolicy::default(), &[shift], &[]);
        assert_eq!(flags.len(), 3);
        assert!(flags.iter().any(|f| f.rule_code == "CASH_DRAWER_SHORTAGE"));
        assert!(flags.iter().any(|f| f.rule_code == "LATE_SHIFT_VOID_SPIKE"));
        assert!(flags.iter().any(|f| f.rule_code == "SWEETHEARTING_CART_ABORT"));
    }
}
