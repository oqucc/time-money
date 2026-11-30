//! Проверяемая раздача.
//!
//! Колода заранее не тасуется. Когда игроку нужны карты, канистра получает свежие
//! 32 байта `raw_rand` (seed) и вытягивает карты из ещё не вышедших:
//!
//! ```text
//! оставшиеся = все 52 карты, кроме уже сданных в этой раздаче, по возрастанию id
//! для j = 0..k:
//!     n = len(оставшиеся)
//!     для c = 0, 1, 2, …:
//!         h = первые 8 байт SHA-256(seed ‖ j as u32 BE ‖ c as u32 BE), как u64 BE
//!         если h < 2^64 − (2^64 mod n): взять оставшиеся[h mod n], убрать её, выйти
//! ```
//!
//! Отбраковка (последняя проверка) убирает смещение остатка от деления: все карты
//! равновероятны. После раздачи seed публикуется, и любой может повторить расчёт
//! (в браузере — через WebCrypto SHA-256).

use crate::{Card, DECK_SIZE};
use sha2::{Digest, Sha256};

/// Карты, ещё не вышедшие в этой раздаче, по возрастанию id.
pub fn remaining(dealt: &[Card]) -> Vec<Card> {
    let mut used = [false; DECK_SIZE as usize];
    for c in dealt {
        used[c.0 as usize] = true;
    }
    (0..DECK_SIZE).filter(|&id| !used[id as usize]).map(Card).collect()
}

fn word(seed: &[u8; 32], j: u32, c: u32) -> u64 {
    let mut h = Sha256::new();
    h.update(seed);
    h.update(j.to_be_bytes());
    h.update(c.to_be_bytes());
    let d = h.finalize();
    u64::from_be_bytes(d[..8].try_into().expect("8 байт"))
}

/// Вытянуть `k` карт из оставшихся по seed. Паникует, если карт не хватает
/// (раздача рассчитана так, что хватает всегда: максимум 17 + 17 из 52).
pub fn draw(seed: &[u8; 32], dealt: &[Card], k: usize) -> Vec<Card> {
    let mut rest = remaining(dealt);
    assert!(rest.len() >= k, "в колоде не хватает карт");
    let mut out = Vec::with_capacity(k);
    for j in 0..k as u32 {
        let n = rest.len() as u64;
        let zone = u64::MAX - (u64::MAX % n + 1) % n; // наибольшее кратное n, минус 1
        let mut c = 0u32;
        let idx = loop {
            let h = word(seed, j, c);
            if h <= zone {
                break (h % n) as usize;
            }
            c += 1;
        };
        out.push(rest.remove(idx));
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn deterministic_and_disjoint() {
        let seed = [7u8; 32];
        let a = draw(&seed, &[], 5);
        assert_eq!(a, draw(&seed, &[], 5), "тот же seed — те же карты");
        let b = draw(&[8u8; 32], &a, 3);
        assert!(b.iter().all(|c| !a.contains(c)), "уже сданные карты не выходят повторно");
        let mut all = a.clone();
        all.extend(&b);
        let mut uniq = all.clone();
        uniq.sort();
        uniq.dedup();
        assert_eq!(uniq.len(), all.len());
    }

    #[test]
    fn whole_deck_is_a_permutation() {
        let d = draw(&[42u8; 32], &[], 52);
        let mut s = d.clone();
        s.sort();
        assert_eq!(s, (0..52).map(Card).collect::<Vec<_>>());
    }

    /// Равномерность: частоты первой карты по 52 000 seed'ам — хи-квадрат.
    #[test]
    fn first_card_is_uniform() {
        let mut counts = [0u32; 52];
        let trials = 52_000u32;
        for t in 0..trials {
            let mut seed = [0u8; 32];
            seed[..4].copy_from_slice(&t.to_le_bytes());
            counts[draw(&seed, &[], 1)[0].0 as usize] += 1;
        }
        let expected = trials as f64 / 52.0;
        let chi2: f64 = counts.iter().map(|&c| (c as f64 - expected).powi(2) / expected).sum();
        // 51 степень свободы: критическое значение для p = 0.001 ≈ 87.97.
        assert!(chi2 < 87.97, "распределение неравномерно: χ² = {chi2:.1}");
    }

    /// Контрольный вектор: на нём сверяется проверка раздачи в браузере.
    #[test]
    fn reference_vector() {
        let seed: [u8; 32] = core::array::from_fn(|i| i as u8);
        let got: Vec<String> = draw(&seed, &[], 5).iter().map(|c| c.to_string()).collect();
        assert_eq!(got, ["Th", "4c", "9d", "9h", "Jh"]);
    }
}
