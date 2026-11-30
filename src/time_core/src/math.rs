//! Чистая математика ядра: без обращений к IC API, полностью покрыта unit-тестами.
//!
//! Единицы:
//! - время — наносекунды (`ns`), как `ic0.time`;
//! - множитель k — ppm (1_000_000 = 1.0);
//! - токен — e8s (1 TIME = 100_000_000 e8s = 1 час базового генезиса);
//! - цены — micro-USD (1 USD = 1_000_000).

/// 1.0 в ppm.
pub const PPM: u64 = 1_000_000;
/// Наносекунд в секунде.
pub const NS_PER_SEC: u64 = 1_000_000_000;
/// Наносекунд в часе.
pub const NS_PER_HOUR: u64 = 3_600 * NS_PER_SEC;
/// Наносекунд в сутках.
pub const NS_PER_DAY: u64 = 86_400 * NS_PER_SEC;
/// e8s в одном TIME.
pub const E8S_PER_TIME: u64 = 100_000_000;
/// Часов в месяце (365.25 * 24 / 12 ≈ 730.5; используем 730, как в документе архитектуры).
pub const HOURS_PER_MONTH: u64 = 730;

/// Делитель для перевода накопительного индекса (ppm·ns) в e8s.
///
/// При k = 1.0 за 1 час накапливается PPM · NS_PER_HOUR = 3.6e18 единиц индекса,
/// что должно дать E8S_PER_TIME = 1e8 e8s → делитель 3.6e10.
pub const INDEX_PER_E8S: u128 = (PPM as u128) * (NS_PER_HOUR as u128) / (E8S_PER_TIME as u128);

/// Отрезок кусочно-постоянной функции k(t).
///
/// `a_start` — накопленный индекс пользователя Σ k·Δt к моменту `start_ns`;
/// `t_start` — накопленный индекс казны Σ (1 − k)·Δt к моменту `start_ns`.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct SegmentMath {
    pub start_ns: u64,
    pub a_start: u128,
    pub t_start: u128,
    pub k_ppm: u64,
}

impl SegmentMath {
    /// Индексы (пользователь, казна) в момент `t` (t ≥ start_ns).
    pub fn indices_at(&self, t: u64) -> (u128, u128) {
        let dt = t.saturating_sub(self.start_ns) as u128;
        let k = self.k_ppm.min(PPM) as u128;
        (self.a_start + k * dt, self.t_start + (PPM as u128 - k) * dt)
    }

    /// Следующий отрезок, начинающийся в `t` с новым k.
    pub fn next(&self, t: u64, new_k_ppm: u64) -> SegmentMath {
        let (a, tr) = self.indices_at(t);
        SegmentMath { start_ns: t, a_start: a, t_start: tr, k_ppm: new_k_ppm }
    }
}

/// Перевод разницы индексов в e8s (с округлением вниз).
pub fn index_delta_to_e8s(from: u128, to: u128) -> u64 {
    let d = to.saturating_sub(from) / INDEX_PER_E8S;
    u64::try_from(d).unwrap_or(u64::MAX)
}

/// Конец окна начисления для пользователя.
///
/// Верифицированный пользователь копит до `now`; неверифицированный — не дольше
/// `cap_ns` с момента регистрации (решение: 30 дней).
pub fn accrual_window_end(now: u64, registered_at: u64, verified: bool, cap_ns: u64) -> u64 {
    if verified {
        now
    } else {
        now.min(registered_at.saturating_add(cap_ns))
    }
}

/// Стоимость корзины страны в micro-USD.
///
/// `basket_local_milli` — корзина в местной валюте × 1000;
/// `local_per_usd_micro` — курс: единиц местной валюты за 1 USD × 1_000_000.
pub fn basket_usd_micro(basket_local_milli: u64, local_per_usd_micro: u64) -> Option<u64> {
    if local_per_usd_micro == 0 {
        return None;
    }
    // usd = (B/1e3) / (F/1e6) = B·1e3/F  →  micro-USD = B·1e9/F
    let v = (basket_local_milli as u128) * 1_000_000_000u128 / (local_per_usd_micro as u128);
    u64::try_from(v).ok()
}

/// Медиана (для чётного числа — среднее двух центральных). Устойчива к одной
/// стране с искажённой статистикой.
pub fn median(values: &[u64]) -> Option<u64> {
    if values.is_empty() {
        return None;
    }
    let mut v = values.to_vec();
    v.sort_unstable();
    let n = v.len();
    if n % 2 == 1 {
        Some(v[n / 2])
    } else {
        Some(((v[n / 2 - 1] as u128 + v[n / 2] as u128) / 2) as u64)
    }
}

/// Скользящая средняя за `window` календарных дней, заканчивая днём `today`.
///
/// `history` — отсортированные по дню пары (день, значение). Пропущенные дни
/// заполняются последним известным значением (forward-fill). Дни до первого
/// известного значения не учитываются. Возвращает (среднее, число учтённых дней).
pub fn sma_forward_filled(history: &[(u64, u64)], today: u64, window: u32) -> Option<(u64, u32)> {
    if window == 0 {
        return None;
    }
    let first_day = today.saturating_sub(window as u64 - 1);
    // Последнее значение до окна (для заполнения начала окна).
    let mut last: Option<u64> = history
        .iter()
        .rev()
        .find(|(d, _)| *d < first_day)
        .map(|(_, v)| *v);
    let mut idx = history.partition_point(|(d, _)| *d < first_day);
    let mut sum: u128 = 0;
    let mut count: u32 = 0;
    for day in first_day..=today {
        while idx < history.len() && history[idx].0 == day {
            last = Some(history[idx].1);
            idx += 1;
        }
        if let Some(v) = last {
            sum += v as u128;
            count += 1;
        }
    }
    if count == 0 {
        None
    } else {
        Some(((sum / count as u128) as u64, count))
    }
}

/// Целевая цена 1 TIME (micro-USD) из месячной стоимости корзины (micro-USD).
pub fn target_price_per_time(monthly_basket_usd_micro: u64) -> u64 {
    monthly_basket_usd_micro / HOURS_PER_MONTH
}

/// Параметры регулятора в ppm.
#[derive(Clone, Copy, Debug)]
pub struct RegulatorMath {
    pub alpha_ppm: u64,
    pub k_min_ppm: u64,
    pub k_max_ppm: u64,
    pub max_step_ppm: u64,
}

/// Новый множитель k по рыночной цене `p` и целевой `t` (оба micro-USD).
///
/// k* = clamp(k_max · (1 + α·(P − T)/T), k_min, k_max): при цене на цели —
/// потолок k_max (решение 30.11.2026: 0,8), при падении цены k снижается на тот же
/// процент. Затем изменение ограничено `max_step_ppm` относительно текущего k.
pub fn next_k(current_k_ppm: u64, p: u64, t: u64, r: RegulatorMath) -> u64 {
    if t == 0 {
        return current_k_ppm;
    }
    let d_ppm: i128 = ((p as i128) - (t as i128)) * (PPM as i128) / (t as i128);
    let lo = r.k_min_ppm.min(r.k_max_ppm) as i128;
    let hi = r.k_max_ppm.max(r.k_min_ppm).min(PPM) as i128;
    let target: i128 = hi + hi * (r.alpha_ppm as i128) * d_ppm / (PPM as i128 * PPM as i128);
    let target = target.clamp(lo, hi);
    let cur = current_k_ppm as i128;
    let step = r.max_step_ppm as i128;
    let limited = target.clamp(cur - step, cur + step);
    limited.clamp(lo, hi) as u64
}

#[cfg(test)]
mod tests {
    use super::*;

    const R: RegulatorMath = RegulatorMath {
        alpha_ppm: PPM,
        k_min_ppm: 500_000,
        k_max_ppm: PPM,
        max_step_ppm: 20_000,
    };

    #[test]
    fn one_hour_at_full_rate_is_one_time() {
        let s = SegmentMath { start_ns: 0, a_start: 0, t_start: 0, k_ppm: PPM };
        let (a, tr) = s.indices_at(NS_PER_HOUR);
        assert_eq!(index_delta_to_e8s(0, a), E8S_PER_TIME);
        assert_eq!(tr, 0);
    }

    #[test]
    fn half_rate_splits_between_user_and_treasury() {
        let s = SegmentMath { start_ns: 0, a_start: 0, t_start: 0, k_ppm: 500_000 };
        let (a, tr) = s.indices_at(2 * NS_PER_HOUR);
        assert_eq!(index_delta_to_e8s(0, a), E8S_PER_TIME);
        assert_eq!(index_delta_to_e8s(0, tr), E8S_PER_TIME);
    }

    #[test]
    fn segments_chain_conserves_total_time() {
        // Сумма доли пользователя и казны всегда равна базовому генезису.
        let s0 = SegmentMath { start_ns: 0, a_start: 0, t_start: 0, k_ppm: PPM };
        let s1 = s0.next(5 * NS_PER_HOUR, 730_000);
        let s2 = s1.next(9 * NS_PER_HOUR, 980_000);
        let (a, tr) = s2.indices_at(24 * NS_PER_HOUR);
        let total = index_delta_to_e8s(0, a) + index_delta_to_e8s(0, tr);
        assert!((24 * E8S_PER_TIME).abs_diff(total) <= 2);
    }

    #[test]
    fn window_cap_for_unverified() {
        let cap = 30 * NS_PER_DAY;
        assert_eq!(accrual_window_end(10 * NS_PER_DAY, 0, false, cap), 10 * NS_PER_DAY);
        assert_eq!(accrual_window_end(45 * NS_PER_DAY, 0, false, cap), 30 * NS_PER_DAY);
        assert_eq!(accrual_window_end(45 * NS_PER_DAY, 0, true, cap), 45 * NS_PER_DAY);
    }

    #[test]
    fn basket_conversion() {
        // 2590.51 MXN при курсе 18.5 MXN/USD ≈ 140.03 USD
        let v = basket_usd_micro(2_590_510, 18_500_000).unwrap();
        assert_eq!(v, 140_027_567);
        assert_eq!(basket_usd_micro(1, 0), None);
    }

    #[test]
    fn median_odd_even_and_outlier() {
        assert_eq!(median(&[]), None);
        assert_eq!(median(&[5]), Some(5));
        assert_eq!(median(&[1, 100, 3]), Some(3));
        assert_eq!(median(&[4, 1, 3, 2]), Some(2));
        // Одна «искажённая» страна не сдвигает медиану.
        assert_eq!(median(&[140, 135, 150, 145, 9_999]), Some(145));
    }

    #[test]
    fn sma_with_forward_fill() {
        let h = vec![(10, 100), (12, 200)];
        // Окно 5 дней, заканчивая днём 13: дни 9..=13 → 9 пропущен (нет данных),
        // 10=100, 11=100 (fill), 12=200, 13=200 (fill) → 600/4 = 150
        assert_eq!(sma_forward_filled(&h, 13, 5), Some((150, 4)));
        // Значение до окна заполняет начало окна.
        assert_eq!(sma_forward_filled(&h, 20, 3), Some((200, 3)));
        assert_eq!(sma_forward_filled(&[], 20, 3), None);
        assert_eq!(sma_forward_filled(&h, 5, 3), None);
    }

    #[test]
    fn target_price() {
        // Корзина 300 USD/мес → ≈ 0.41 USD за час
        assert_eq!(target_price_per_time(300_000_000), 410_958);
    }

    #[test]
    fn regulator_direction_clamp_and_step() {
        // Цена на 10% ниже цели → цель k = 0.9, но шаг ограничен 2%.
        assert_eq!(next_k(PPM, 900_000, 1_000_000, R), 980_000);
        // Цена выше цели → k не выше k_max (1.0).
        assert_eq!(next_k(PPM, 2_000_000, 1_000_000, R), PPM);
        // Сильное падение не опускает k ниже k_min.
        assert_eq!(next_k(510_000, 1, 1_000_000, R), 500_000);
        // Цена у цели — k возвращается вверх с ограниченным шагом.
        assert_eq!(next_k(900_000, 1_000_000, 1_000_000, R), 920_000);
        // Нулевая цель — безопасный отказ.
        assert_eq!(next_k(777_000, 5, 0, R), 777_000);
        // Потолок 0,8: цена на цели → 0,8; на 25% ниже → 0,6; выше цели → 0,8.
        let r8 = RegulatorMath { alpha_ppm: PPM, k_min_ppm: 10_000, k_max_ppm: 800_000, max_step_ppm: PPM };
        assert_eq!(next_k(PPM, 1_000_000, 1_000_000, r8), 800_000);
        assert_eq!(next_k(800_000, 750_000, 1_000_000, r8), 600_000);
        assert_eq!(next_k(600_000, 3_000_000, 1_000_000, r8), 800_000);
        assert_eq!(next_k(800_000, 1, 1_000_000, r8), 10_000);
    }
}
