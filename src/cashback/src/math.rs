//! Чистая арифметика кешбэка (без состояния канистры) — покрыта unit-тестами.

/// Циклов в одном «триллионе циклов» (≈ 1 XDR).
pub const TCYCLES: u128 = 1_000_000_000_000;
/// Базисных пунктов в 100%.
pub const BPS: u128 = 10_000;

/// Кешбэк в минимальных единицах токена приложения.
///
/// `кешбэк = циклы × цена цикла в $ × ставка / цена токена в $`
/// - `usd_per_tcycles_micro` — цена 10¹² циклов в micro-USD (≈ 1 XDR ≈ 1,35 $);
/// - `rate_bps` — ставка в базисных пунктах (2000 = 20%);
/// - `token_usd_micro` — цена одного целого токена в micro-USD;
/// - `decimals` — знаков после запятой у токена.
///
/// Округление вниз: канистра никогда не обещает больше, чем посчитано.
pub fn cashback_units(cycles: u64, usd_per_tcycles_micro: u64, rate_bps: u32, token_usd_micro: u64, decimals: u8) -> u64 {
    if token_usd_micro == 0 || cycles == 0 || rate_bps == 0 {
        return 0;
    }
    let scale = 10u128.pow(decimals.min(18) as u32);
    let num = (cycles as u128)
        .saturating_mul(usd_per_tcycles_micro as u128)
        .saturating_mul(rate_bps as u128)
        .saturating_mul(scale);
    let den = TCYCLES * BPS * token_usd_micro as u128;
    (num / den).min(u64::MAX as u128) as u64
}

/// Сколько стоят циклы в micro-USD.
pub fn cycles_usd_micro(cycles: u64, usd_per_tcycles_micro: u64) -> u64 {
    ((cycles as u128 * usd_per_tcycles_micro as u128) / TCYCLES).min(u64::MAX as u128) as u64
}

/// Делит `pay` пропорционально долгам `due`, округляя вниз. Сумма результата ≤ `pay`.
pub fn pro_rata(due: &[u64], pay: u64) -> Vec<u64> {
    let total: u128 = due.iter().map(|d| *d as u128).sum();
    if total == 0 {
        return vec![0; due.len()];
    }
    if pay as u128 >= total {
        return due.to_vec();
    }
    due.iter().map(|d| ((*d as u128 * pay as u128) / total) as u64).collect()
}

/// Диапазон сумм-кодов привязки для токена с `decimals` знаками:
/// от 0,0001 токена до 0,001 токена (не включая). `None` — у токена слишком мало
/// знаков, сумма-код была бы ощутимой (способ «код-сумма» недоступен).
pub fn code_range(decimals: u8) -> Option<(u64, u64)> {
    if !(4..=18).contains(&decimals) {
        return None;
    }
    let base = 10u64.checked_pow(decimals as u32 - 4)?;
    Some((base, base.checked_mul(10)?))
}

/// Сумма-код из случайного числа: `min + r mod (max - min)`.
pub fn code_amount(range: (u64, u64), r: u64) -> u64 {
    let (min, max) = range;
    min + r % (max - min)
}

/// Сумма в минимальных единицах как текст с десятичной точкой: 10042, 8 → «0.00010042».
pub fn units_text(v: u64, decimals: u8) -> String {
    let d = decimals as usize;
    if d == 0 {
        return v.to_string();
    }
    let s = format!("{v:0>width$}", width = d + 1);
    let (int, frac) = s.split_at(s.len() - d);
    let frac = frac.trim_end_matches('0');
    if frac.is_empty() {
        int.to_string()
    } else {
        format!("{int}.{frac}")
    }
}

/// Период отчёта: 1–20 символов из букв, цифр, «-», «_», «.».
pub fn valid_period(p: &str) -> bool {
    !p.is_empty() && p.len() <= 20 && p.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.'))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cashback_example() {
        // 1 T циклов ≈ 1,35 $; 20% = 0,27 $; токен по 0,5 $ → 0,54 токена (8 знаков).
        let u = cashback_units(1_000_000_000_000, 1_350_000, 2_000, 500_000, 8);
        assert_eq!(u, 54_000_000);
    }

    #[test]
    fn cashback_rounds_down_and_handles_zero() {
        assert_eq!(cashback_units(1, 1_350_000, 2_000, 1_000_000, 8), 0);
        assert_eq!(cashback_units(1_000_000_000_000, 1_350_000, 2_000, 0, 8), 0);
        assert_eq!(cashback_units(0, 1_350_000, 2_000, 1, 8), 0);
    }

    #[test]
    fn cashback_no_overflow() {
        let u = cashback_units(u64::MAX, u64::MAX, u32::MAX, 1, 18);
        assert_eq!(u, u64::MAX);
    }

    #[test]
    fn pro_rata_never_exceeds_pay() {
        assert_eq!(pro_rata(&[100, 200, 300], 1000), vec![100, 200, 300]);
        let r = pro_rata(&[100, 200, 300], 300);
        assert_eq!(r, vec![50, 100, 150]);
        let r = pro_rata(&[1, 1, 1], 2);
        assert!(r.iter().sum::<u64>() <= 2);
        assert_eq!(pro_rata(&[0, 0], 10), vec![0, 0]);
    }

    #[test]
    fn code_ranges() {
        assert_eq!(code_range(8), Some((10_000, 100_000)));
        assert_eq!(code_range(6), Some((100, 1_000)));
        assert_eq!(code_range(4), Some((1, 10)));
        assert_eq!(code_range(3), None);
        let a = code_amount((10_000, 100_000), u64::MAX);
        assert!((10_000..100_000).contains(&a));
    }

    #[test]
    fn units_as_text() {
        assert_eq!(units_text(10_042, 8), "0.00010042");
        assert_eq!(units_text(150_000_000, 8), "1.5");
        assert_eq!(units_text(100_000_000, 8), "1");
        assert_eq!(units_text(7, 0), "7");
    }

    #[test]
    fn periods() {
        assert!(valid_period("2026-12"));
        assert!(!valid_period(""));
        assert!(!valid_period("2026/12"));
        assert!(!valid_period("012345678901234567890"));
    }
}
