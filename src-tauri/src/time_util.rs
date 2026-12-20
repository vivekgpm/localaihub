//! Minimal UTC timestamp formatting backed by `std::time::SystemTime`.
//!
//! Avoids pulling in an external date/time crate solely for RFC 3339 audit
//! timestamps and `YYYY-MM` budget prefixes. Uses Howard Hinnant's
//! `civil_from_days` algorithm (public domain).

use std::time::{SystemTime, UNIX_EPOCH};

/// Convert days since Unix epoch (1970-01-01) to proleptic Gregorian `(year, month, day)`.
fn civil_from_days(days_since_epoch: i64) -> (i64, u32, u32) {
    let z = days_since_epoch + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = (z - era * 146_097) as u64; // [0, 146096]
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365; // [0, 399]
    let y = yoe as i64 + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100); // [0, 365]
    let mp = (5 * doy + 2) / 153; // [0, 11]
    let d = doy - (153 * mp + 2) / 5 + 1; // [1, 31]
    let m = if mp < 10 { mp + 3 } else { mp - 9 }; // [1, 12]
    let y = if m <= 2 { y + 1 } else { y };
    (y, m as u32, d as u32)
}

fn format_rfc3339_utc(unix_secs: u64, subsec_nanos: u32) -> String {
    let days = (unix_secs / 86_400) as i64;
    let sod = unix_secs % 86_400;
    let hour = sod / 3600;
    let minute = (sod % 3600) / 60;
    let second = sod % 60;
    let (year, month, day) = civil_from_days(days);
    format!("{year:04}-{month:02}-{day:02}T{hour:02}:{minute:02}:{second:02}.{subsec_nanos:09}Z")
}

fn format_year_month_utc(unix_secs: u64) -> String {
    let days = (unix_secs / 86_400) as i64;
    let (year, month, _) = civil_from_days(days);
    format!("{year:04}-{month:02}")
}

/// Current UTC timestamp in RFC 3339 format with fixed 9-digit fractional seconds
/// so lexicographic sorting matches chronological order.
pub fn utc_now_rfc3339() -> String {
    let elapsed = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default();
    format_rfc3339_utc(elapsed.as_secs(), elapsed.subsec_nanos())
}

/// Current UTC month prefix formatted as `YYYY-MM`.
pub fn utc_now_year_month() -> String {
    let elapsed = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default();
    format_year_month_utc(elapsed.as_secs())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn formats_unix_epoch() {
        assert_eq!(format_rfc3339_utc(0, 0), "1970-01-01T00:00:00.000000000Z");
        assert_eq!(format_year_month_utc(0), "1970-01");
    }

    #[test]
    fn handles_century_and_leap_years() {
        assert_eq!(civil_from_days(11_016), (2000, 2, 29));
        assert_eq!(civil_from_days(19_782), (2024, 2, 29));
        assert_eq!(civil_from_days(47_541), (2100, 3, 1));
        assert_eq!(
            format_rfc3339_utc(19_782 * 86_400 + 3_723, 42),
            "2024-02-29T01:02:03.000000042Z"
        );
        assert_eq!(format_year_month_utc(19_782 * 86_400), "2024-02");
    }
}
