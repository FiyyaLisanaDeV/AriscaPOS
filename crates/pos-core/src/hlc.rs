use jiff::{Timestamp, ZonedDateTime};
use std::sync::Mutex;
use ulid::Ulid;

static HLC_STATE: Mutex<(u64, u64)> = Mutex::new((0, 0));

/// Generates a globally unique, time-sortable ULID string safe for offline creation.
pub fn new_ulid() -> String {
    Ulid::generate().to_string()
}

/// Returns current timestamp in RFC-3339 format with the device's local timezone offset
/// (e.g. `2026-12-03T14:09:27+08:00` for WITA / `+07:00` for WIB), so both ISO parsing
/// and `substr(ts, 1, 10)` local-date grouping roll over accurately at local midnight (00:00).
pub fn now_iso() -> String {
    ZonedDateTime::now()
        .strftime("%Y-%m-%dT%H:%M:%S%:z")
        .to_string()
}

/// Returns today's calendar date (`YYYY-MM-DD`) in the device's local timezone (WIB/WITA/WIT).
pub fn today_local_date() -> String {
    ZonedDateTime::now().date().to_string()
}

/// Generates a lexicographically sortable, thread-safe Hybrid Logical Clock (HLC) timestamp.
/// Format: `{epoch_ms:013}-{counter:04}-{device_id}`
/// Immune to minor device clock drift across offline Android & Windows nodes.
pub fn next_hlc(device_id: &str) -> String {
    let physical_ms = Timestamp::now().as_millisecond().max(0) as u64;
    let mut state = HLC_STATE.lock().unwrap_or_else(|e| e.into_inner());
    let (prev_ms, prev_cnt) = *state;

    let (ts_ms, counter) = if physical_ms > prev_ms {
        *state = (physical_ms, 0);
        (physical_ms, 0)
    } else {
        let next = prev_cnt.saturating_add(1);
        *state = (prev_ms, next);
        (prev_ms, next)
    };

    format!("{ts_ms:013}-{counter:04}-{device_id}")
}

/// Advances local HLC upon receiving a remote HLC timestamp during sync pull.
pub fn observe_remote_hlc(remote_hlc: &str) {
    if let Some((ms_part, rest)) = remote_hlc.split_once('-') {
        if let Ok(remote_ms) = ms_part.parse::<u64>() {
            let mut state = HLC_STATE.lock().unwrap_or_else(|e| e.into_inner());
            if remote_ms > state.0 {
                let remote_cnt = rest
                    .split_once('-')
                    .and_then(|(cnt_part, _)| cnt_part.parse::<u64>().ok())
                    .unwrap_or(0);
                *state = (remote_ms, remote_cnt);
            }
        }
    }
}

/// Generates a valid EAN-13 barcode (prefix 200 for in-store products + check digit).
pub fn generate_ean13_from_seed(seed_num: u64) -> String {
    let body = format!("200{:09}", seed_num % 1_000_000_000);
    let digits: Vec<u32> = body.chars().filter_map(|c| c.to_digit(10)).collect();
    let sum: u32 = digits
        .iter()
        .enumerate()
        .map(|(idx, &d)| if idx % 2 == 0 { d } else { d * 3 })
        .sum();
    let check_digit = (10 - (sum % 10)) % 10;
    format!("{body}{check_digit}")
}

/// Generates a unique internal AWB / shipping receipt code for `Cetak Resi`.
pub fn generate_awb_code(courier_prefix: &str) -> String {
    let clean: String = courier_prefix
        .chars()
        .filter(|c| c.is_ascii_alphanumeric())
        .take(3)
        .collect::<String>()
        .to_uppercase();
    let prefix = if clean.is_empty() {
        "RES".to_string()
    } else {
        clean
    };
    let ulid = new_ulid();
    let suffix = &ulid[ulid.len().saturating_sub(10)..];
    format!("{prefix}-{suffix}")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn hlc_is_strictly_monotonic() {
        let a = next_hlc("devA");
        let b = next_hlc("devA");
        let c = next_hlc("devA");
        assert!(a < b && b < c, "HLC must strictly increase: {a} < {b} < {c}");
    }

    #[test]
    fn ean13_check_digit_is_valid() {
        let code = generate_ean13_from_seed(123456);
        assert_eq!(code.len(), 13);
        let digits: Vec<u32> = code.chars().map(|c| c.to_digit(10).unwrap()).collect();
        let sum: u32 = digits[..12]
            .iter()
            .enumerate()
            .map(|(i, &d)| if i % 2 == 0 { d } else { d * 3 })
            .sum();
        assert_eq!((sum + digits[12]) % 10, 0);
    }

    #[test]
    fn local_date_matches_now_iso_prefix() {
        let iso = now_iso();
        let today = today_local_date();
        assert_eq!(&iso[..10], today);
    }
}
