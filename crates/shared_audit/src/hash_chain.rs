use core_domain::models::{AuditLogRecord, ChainVerificationReport};
use sha2::{Digest, Sha256};

pub const GENESIS_HASH: &str = "0000000000000000000000000000000000000000000000000000000000000000";

/// Computes canonical SHA-256 hash chaining this audit log entry to `prev_hash`.
#[allow(clippy::too_many_arguments)]
pub fn compute_audit_row_hash(
    prev_hash: &str,
    id: &str,
    timestamp: &str,
    user_id: &str,
    user_role: &str,
    module: &str,
    action: &str,
    entity_type: &str,
    entity_id: &str,
    reason_code: Option<&str>,
    old_value: Option<&str>,
    new_value: Option<&str>,
    ip_address: &str,
    device_id: &str,
) -> String {
    let mut hasher = Sha256::new();
    for field in [
        prev_hash,
        id,
        timestamp,
        user_id,
        user_role,
        module,
        action,
        entity_type,
        entity_id,
        reason_code.unwrap_or(""),
        old_value.unwrap_or(""),
        new_value.unwrap_or(""),
        ip_address,
        device_id,
    ] {
        hasher.update(field.as_bytes());
        hasher.update(b"|");
    }
    hex::encode(hasher.finalize())
}

/// Walks the entire audit log sequence in chronological order to detect any
/// tampered byte, reordered row, or deleted record.
pub fn verify_hash_chain(records: &[AuditLogRecord]) -> ChainVerificationReport {
    let mut expected_prev = GENESIS_HASH.to_string();

    for rec in records {
        if rec.prev_hash != expected_prev {
            return ChainVerificationReport {
                is_valid: false,
                total_records: records.len(),
                broken_at_seq_id: Some(rec.seq_id),
                message: format!(
                    "TAMPER DETECTED pada seq_id {}: prev_hash terputus (terdeteksi penghapusan atau penyisipan ilegal).",
                    rec.seq_id
                ),
            };
        }

        let recomputed = compute_audit_row_hash(
            &rec.prev_hash,
            &rec.id,
            &rec.timestamp,
            &rec.user_id,
            &rec.user_role,
            &rec.module,
            &rec.action,
            &rec.entity_type,
            &rec.entity_id,
            rec.reason_code.as_deref(),
            rec.old_value.as_deref(),
            rec.new_value.as_deref(),
            &rec.ip_address,
            &rec.device_id,
        );

        if recomputed != rec.row_hash {
            return ChainVerificationReport {
                is_valid: false,
                total_records: records.len(),
                broken_at_seq_id: Some(rec.seq_id),
                message: format!(
                    "TAMPER DETECTED pada seq_id {}: row_hash tidak cocok dengan isi log (data telah dimanipulasi).",
                    rec.seq_id
                ),
            };
        }

        expected_prev = rec.row_hash.clone();
    }

    ChainVerificationReport {
        is_valid: true,
        total_records: records.len(),
        broken_at_seq_id: None,
        message: format!(
            "Integritas SHA-256 Hash Chain valid 100% ({} log terverifikasi tanpa manipulasi).",
            records.len()
        ),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn mk_rec(seq: i64, prev: &str, action: &str) -> AuditLogRecord {
        let id = format!("01JAUDIT{seq:04}");
        let ts = "2026-12-02T15:00:00Z";
        let hash = compute_audit_row_hash(
            prev, &id, ts, "u1", "KASIR", "SALES", action, "TRANSACTION", "tx1", None, None, Some("{}"), "127.0.0.1", "DEV1",
        );
        AuditLogRecord {
            seq_id: seq,
            id,
            store_id: "s1".into(),
            user_id: "u1".into(),
            user_role: "KASIR".into(),
            module: "SALES".into(),
            action: action.into(),
            entity_type: "TRANSACTION".into(),
            entity_id: "tx1".into(),
            reason_code: None,
            old_value: None,
            new_value: Some("{}".into()),
            ip_address: "127.0.0.1".into(),
            device_id: "DEV1".into(),
            timestamp: ts.into(),
            prev_hash: prev.into(),
            row_hash: hash,
        }
    }

    #[test]
    fn valid_chain_passes_and_single_byte_tamper_is_caught() {
        let r1 = mk_rec(1, GENESIS_HASH, "SHIFT_OPENED");
        let r2 = mk_rec(2, &r1.row_hash, "CHECKOUT_COMPLETED");
        let r3 = mk_rec(3, &r2.row_hash, "VOID_APPROVED");

        assert!(verify_hash_chain(&[r1.clone(), r2.clone(), r3.clone()]).is_valid);

        // Simulate attacker hex-editing record 2's action
        let mut tampered_r2 = r2.clone();
        tampered_r2.action = "CHECKOUT_TAMPERED".into();
        let report = verify_hash_chain(&[r1, tampered_r2, r3]);
        assert!(!report.is_valid);
        assert_eq!(report.broken_at_seq_id, Some(2));
    }
}
