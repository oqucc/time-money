//! Правила Open Face Chinese Pineapple для двух игроков.
//!
//! Чистая логика без зависимостей от ICP: карты, оценка комбинаций из 3 и 5 карт,
//! проверка фола, роялти, подсчёт очков, фэнтезиленд и проверяемая раздача.
//! Всё детерминировано и покрыто тестами; канистра игры только хранит состояние
//! и вызывает эти функции.

pub mod deal;

use serde::{Deserialize, Serialize};
use std::cmp::Ordering;

// ───────────────────────────── Карты ─────────────────────────────

/// Карта: `rank * 4 + suit`. Ранг 0..=12 — двойка..туз; масть 0..=3 — ♠ ♥ ♦ ♣.
#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub struct Card(pub u8);

pub const DECK_SIZE: u8 = 52;
const RANKS: &[u8; 13] = b"23456789TJQKA";
const SUITS: &[u8; 4] = b"shdc";

impl Card {
    pub fn new(rank: u8, suit: u8) -> Option<Card> {
        (rank < 13 && suit < 4).then_some(Card(rank * 4 + suit))
    }
    pub fn from_id(id: u8) -> Option<Card> {
        (id < DECK_SIZE).then_some(Card(id))
    }
    pub fn rank(self) -> u8 {
        self.0 / 4
    }
    pub fn suit(self) -> u8 {
        self.0 % 4
    }
    /// «As», «Td», «2c».
    pub fn parse(s: &str) -> Option<Card> {
        let b = s.as_bytes();
        if b.len() != 2 {
            return None;
        }
        let rank = RANKS.iter().position(|&r| r == b[0].to_ascii_uppercase())? as u8;
        let suit = SUITS.iter().position(|&x| x == b[1].to_ascii_lowercase())? as u8;
        Card::new(rank, suit)
    }
}

impl std::fmt::Display for Card {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{}{}", RANKS[self.rank() as usize] as char, SUITS[self.suit() as usize] as char)
    }
}

/// Разобрать строку карт через пробел: «As Kd Qh».
pub fn cards(s: &str) -> Vec<Card> {
    s.split_whitespace().map(|c| Card::parse(c).unwrap_or_else(|| panic!("карта «{c}»"))).collect()
}

// ───────────────────────────── Оценка комбинаций ─────────────────────────────

/// Категории по возрастанию силы. Для трёх карт возможны только 0, 1, 3.
#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub enum Category {
    HighCard = 0,
    Pair = 1,
    TwoPair = 2,
    Trips = 3,
    Straight = 4,
    Flush = 5,
    FullHouse = 6,
    Quads = 7,
    StraightFlush = 8,
}

/// Сила комбинации: категория и ранги для сравнения по старшинству.
/// Для сравнения рук разной длины (верх 3 карты против середины 5) ранги
/// сравниваются по порядку; при совпадении всех рангов более короткая рука
/// не сильнее более длинной — это стандартное правило OFC.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
pub struct HandValue {
    pub category: Category,
    pub ranks: Vec<u8>,
}

impl PartialOrd for HandValue {
    fn partial_cmp(&self, other: &Self) -> Option<Ordering> {
        Some(self.cmp(other))
    }
}
impl Ord for HandValue {
    fn cmp(&self, other: &Self) -> Ordering {
        self.category.cmp(&other.category).then_with(|| self.ranks.cmp(&other.ranks))
    }
}

/// Ранги, сгруппированные по количеству: сначала большие группы, внутри — старшие.
fn grouped(cards: &[Card]) -> Vec<(u8, u8)> {
    let mut counts = [0u8; 13];
    for c in cards {
        counts[c.rank() as usize] += 1;
    }
    let mut g: Vec<(u8, u8)> = (0..13u8).filter(|&r| counts[r as usize] > 0).map(|r| (counts[r as usize], r)).collect();
    g.sort_by(|a, b| b.cmp(a));
    g
}

fn ranks_of(g: &[(u8, u8)]) -> Vec<u8> {
    g.iter().map(|&(_, r)| r).collect()
}

/// Оценить 3 или 5 карт.
pub fn evaluate(cards: &[Card]) -> HandValue {
    assert!(cards.len() == 3 || cards.len() == 5, "оценивается 3 или 5 карт");
    let g = grouped(cards);
    if cards.len() == 3 {
        let category = match g[0].0 {
            3 => Category::Trips,
            2 => Category::Pair,
            _ => Category::HighCard,
        };
        return HandValue { category, ranks: ranks_of(&g) };
    }
    let flush = cards.iter().all(|c| c.suit() == cards[0].suit());
    let straight_high = if g.len() == 5 {
        let hi = g[0].1;
        let lo = g[4].1;
        if hi - lo == 4 {
            Some(hi)
        } else if ranks_of(&g) == [12, 3, 2, 1, 0] {
            Some(3) // «колесо» A-2-3-4-5: старшая карта — пятёрка
        } else {
            None
        }
    } else {
        None
    };
    let (category, ranks) = match (straight_high, flush, g[0].0, g.get(1).map(|x| x.0)) {
        (Some(h), true, _, _) => (Category::StraightFlush, vec![h]),
        (_, _, 4, _) => (Category::Quads, ranks_of(&g)),
        (_, _, 3, Some(2)) => (Category::FullHouse, ranks_of(&g)),
        (_, true, _, _) => (Category::Flush, ranks_of(&g)),
        (Some(h), false, _, _) => (Category::Straight, vec![h]),
        (_, _, 3, _) => (Category::Trips, ranks_of(&g)),
        (_, _, 2, Some(2)) => (Category::TwoPair, ranks_of(&g)),
        (_, _, 2, _) => (Category::Pair, ranks_of(&g)),
        _ => (Category::HighCard, ranks_of(&g)),
    };
    HandValue { category, ranks }
}

// ───────────────────────────── Раскладка ─────────────────────────────

#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq)]
pub enum Row {
    Top,
    Middle,
    Bottom,
}

impl Row {
    pub fn capacity(self) -> usize {
        match self {
            Row::Top => 3,
            Row::Middle | Row::Bottom => 5,
        }
    }
}

/// Раскладка игрока: верх 3, середина 5, низ 5.
#[derive(Serialize, Deserialize, Clone, Debug, Default, PartialEq, Eq)]
pub struct Board {
    pub top: Vec<Card>,
    pub middle: Vec<Card>,
    pub bottom: Vec<Card>,
}

impl Board {
    pub fn row(&self, r: Row) -> &Vec<Card> {
        match r {
            Row::Top => &self.top,
            Row::Middle => &self.middle,
            Row::Bottom => &self.bottom,
        }
    }
    pub fn row_mut(&mut self, r: Row) -> &mut Vec<Card> {
        match r {
            Row::Top => &mut self.top,
            Row::Middle => &mut self.middle,
            Row::Bottom => &mut self.bottom,
        }
    }
    pub fn free(&self, r: Row) -> usize {
        r.capacity() - self.row(r).len()
    }
    pub fn len(&self) -> usize {
        self.top.len() + self.middle.len() + self.bottom.len()
    }
    pub fn is_empty(&self) -> bool {
        self.len() == 0
    }
    pub fn is_complete(&self) -> bool {
        self.len() == 13
    }
    pub fn all_cards(&self) -> impl Iterator<Item = Card> + '_ {
        self.top.iter().chain(self.middle.iter()).chain(self.bottom.iter()).copied()
    }

    /// Положить карты в ряды. Проверяет только вместимость — кто какие карты
    /// имеет право класть, проверяет вызывающий код.
    pub fn place(&mut self, placements: &[(Card, Row)]) -> Result<(), String> {
        let mut next = self.clone();
        for &(card, row) in placements {
            if next.free(row) == 0 {
                return Err(format!("Ряд {row:?} уже заполнен"));
            }
            next.row_mut(row).push(card);
        }
        *self = next;
        Ok(())
    }

    /// Фол: ряды не по возрастанию силы снизу вверх. Только для полной раскладки.
    pub fn is_foul(&self) -> bool {
        assert!(self.is_complete());
        let (t, m, b) = (evaluate(&self.top), evaluate(&self.middle), evaluate(&self.bottom));
        t > m || m > b
    }

    /// Роялти (верх, середина, низ). У фола роялти нет.
    pub fn royalties(&self) -> [i32; 3] {
        if self.is_foul() {
            return [0; 3];
        }
        [royalty_top(&self.top), royalty_middle(&self.middle), royalty_bottom(&self.bottom)]
    }

    /// Пара дам и выше в верхнем ряду без фола → фэнтезиленд.
    pub fn qualifies_fantasyland(&self) -> bool {
        if self.is_foul() {
            return false;
        }
        let t = evaluate(&self.top);
        t.category == Category::Trips || (t.category == Category::Pair && t.ranks[0] >= 10)
    }

    /// Остаться в фэнтезиленде: тройка наверху, фулл-хаус и выше в середине
    /// или каре и выше внизу (без фола).
    pub fn stays_in_fantasyland(&self) -> bool {
        if self.is_foul() {
            return false;
        }
        evaluate(&self.top).category == Category::Trips
            || evaluate(&self.middle).category >= Category::FullHouse
            || evaluate(&self.bottom).category >= Category::Quads
    }
}

fn is_royal(v: &HandValue) -> bool {
    v.category == Category::StraightFlush && v.ranks[0] == 12
}

/// Верх: пары 66 (1) … AA (9); тройки 222 (10) … AAA (22).
pub fn royalty_top(cards: &[Card]) -> i32 {
    let v = evaluate(cards);
    match v.category {
        Category::Trips => 10 + v.ranks[0] as i32,
        Category::Pair if v.ranks[0] >= 4 => v.ranks[0] as i32 - 3,
        _ => 0,
    }
}

/// Середина: тройка 2, стрит 4, флеш 8, фулл-хаус 12, каре 20, стрит-флеш 30, роял 50.
pub fn royalty_middle(cards: &[Card]) -> i32 {
    let v = evaluate(cards);
    if is_royal(&v) {
        return 50;
    }
    match v.category {
        Category::Trips => 2,
        Category::Straight => 4,
        Category::Flush => 8,
        Category::FullHouse => 12,
        Category::Quads => 20,
        Category::StraightFlush => 30,
        _ => 0,
    }
}

/// Низ: стрит 2, флеш 4, фулл-хаус 6, каре 10, стрит-флеш 15, роял 25.
pub fn royalty_bottom(cards: &[Card]) -> i32 {
    let v = evaluate(cards);
    if is_royal(&v) {
        return 25;
    }
    match v.category {
        Category::Straight => 2,
        Category::Flush => 4,
        Category::FullHouse => 6,
        Category::Quads => 10,
        Category::StraightFlush => 15,
        _ => 0,
    }
}

// ───────────────────────────── Подсчёт ─────────────────────────────

/// Итог раздачи с точки зрения игрока A (у B — те же числа с обратным знаком).
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
pub struct Score {
    /// Результат по рядам для A: +1, 0, −1 (верх, середина, низ).
    pub lines: [i32; 3],
    /// Бонус за выигрыш всех трёх рядов: +3 / −3 / 0.
    pub scoop: i32,
    pub royalties_a: [i32; 3],
    pub royalties_b: [i32; 3],
    pub foul_a: bool,
    pub foul_b: bool,
    /// Итого очков в пользу A.
    pub total: i32,
}

pub const SCOOP_BONUS: i32 = 3;

pub fn score(a: &Board, b: &Board) -> Score {
    let (foul_a, foul_b) = (a.is_foul(), b.is_foul());
    let (ra, rb) = (a.royalties(), b.royalties());
    let lines = match (foul_a, foul_b) {
        (true, true) => [0; 3],
        (true, false) => [-1; 3],
        (false, true) => [1; 3],
        (false, false) => {
            let cmp = |x: &[Card], y: &[Card]| match evaluate(x).cmp(&evaluate(y)) {
                Ordering::Greater => 1,
                Ordering::Less => -1,
                Ordering::Equal => 0,
            };
            [cmp(&a.top, &b.top), cmp(&a.middle, &b.middle), cmp(&a.bottom, &b.bottom)]
        }
    };
    let won: i32 = lines.iter().sum();
    let scoop = if lines == [1; 3] {
        SCOOP_BONUS
    } else if lines == [-1; 3] {
        -SCOOP_BONUS
    } else {
        0
    };
    let total = won + scoop + ra.iter().sum::<i32>() - rb.iter().sum::<i32>();
    Score { lines, scoop, royalties_a: ra, royalties_b: rb, foul_a, foul_b, total }
}

// ───────────────────────────── Ход игрока ─────────────────────────────

/// Сколько карт сдаётся и сколько нужно сбросить на каждой улице.
/// Улица 0 — 5 карт без сброса; улицы 1–4 — по 3, одна в сброс.
/// Фэнтезиленд — 14 карт за раз, одна в сброс.
pub fn street_deal(street: u8, fantasyland: bool) -> (usize, usize) {
    match (fantasyland, street) {
        (true, _) => (14, 1),
        (false, 0) => (5, 0),
        (false, _) => (3, 1),
    }
}

pub const STREETS: u8 = 5;

/// Применить ход: каждая карта из `hand` должна быть либо разложена, либо сброшена.
pub fn apply_move(
    board: &mut Board,
    hand: &[Card],
    placements: &[(Card, Row)],
    discards: &[Card],
    discard_count: usize,
) -> Result<(), String> {
    if discards.len() != discard_count {
        return Err(format!("Нужно сбросить карт: {discard_count}"));
    }
    if placements.len() + discards.len() != hand.len() {
        return Err("Нужно разложить или сбросить каждую карту на руке".into());
    }
    let mut used: Vec<Card> = placements.iter().map(|p| p.0).chain(discards.iter().copied()).collect();
    used.sort();
    let mut expected = hand.to_vec();
    expected.sort();
    if used != expected {
        return Err("Можно ходить только своими картами, каждой по одному разу".into());
    }
    board.place(placements)
}

/// Автоход при истечении времени: карты кладутся снизу вверх, последние — в сброс.
pub fn auto_move(board: &Board, hand: &[Card], discard_count: usize) -> (Vec<(Card, Row)>, Vec<Card>) {
    let to_place = hand.len() - discard_count;
    let mut free = [(Row::Bottom, board.free(Row::Bottom)), (Row::Middle, board.free(Row::Middle)), (Row::Top, board.free(Row::Top))];
    let mut placements = Vec::with_capacity(to_place);
    for &card in &hand[..to_place] {
        let slot = free.iter_mut().find(|(_, n)| *n > 0).expect("хватает мест: раздача рассчитана на 13 карт");
        slot.1 -= 1;
        placements.push((card, slot.0));
    }
    (placements, hand[to_place..].to_vec())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn board(top: &str, mid: &str, bot: &str) -> Board {
        Board { top: cards(top), middle: cards(mid), bottom: cards(bot) }
    }

    #[test]
    fn card_encoding_roundtrip() {
        for id in 0..52 {
            let c = Card(id);
            assert_eq!(Card::parse(&c.to_string()), Some(c));
        }
        assert_eq!(Card::parse("As").unwrap().rank(), 12);
        assert_eq!(Card::parse("2c").unwrap().suit(), 3);
        assert!(Card::parse("1s").is_none());
    }

    #[test]
    fn five_card_categories() {
        let cat = |s: &str| evaluate(&cards(s)).category;
        assert_eq!(cat("As Ks Qs Js Ts"), Category::StraightFlush);
        assert_eq!(cat("9h 9d 9s 9c 2h"), Category::Quads);
        assert_eq!(cat("9h 9d 9s 2c 2h"), Category::FullHouse);
        assert_eq!(cat("Ah 9h 7h 4h 2h"), Category::Flush);
        assert_eq!(cat("5h 4d 3s 2c Ah"), Category::Straight);
        assert_eq!(cat("Th Jd Qs Kc Ah"), Category::Straight);
        assert_eq!(cat("9h 9d 9s Kc 2h"), Category::Trips);
        assert_eq!(cat("9h 9d Ks Kc 2h"), Category::TwoPair);
        assert_eq!(cat("9h 9d Ks Qc 2h"), Category::Pair);
        assert_eq!(cat("9h 7d Ks Qc 2h"), Category::HighCard);
        assert_eq!(cat("Qh Kd As 2c 3h"), Category::HighCard, "Q-K-A-2-3 не стрит");
    }

    #[test]
    fn ordering_and_kickers() {
        let v = |s: &str| evaluate(&cards(s));
        assert!(v("5h 4d 3s 2c Ah") < v("6h 5d 4s 3c 2h"), "колесо — младший стрит");
        assert!(v("Kh Kd 3s 3c 2h") < v("Kh Kd 4s 4c 2h"));
        assert!(v("Kh Kd 4s 4c 2h") < v("Kh Kd 4s 4c 3h"));
        assert!(v("Ah Kh 9h 4h 2h") > v("Ah Qh Jh Th 8h"));
        assert_eq!(v("Ah Kh 9h 4h 2h").cmp(&v("As Ks 9s 4s 2s")), Ordering::Equal);
    }

    #[test]
    fn top_versus_middle_comparison() {
        // Верх QQ с тузом против середины QQ с тузом и мелочью — середина не слабее.
        assert!(!board("Qh Qd Ah", "Qs Qc As 5d 3c", "Kh Kd Ks 2s 2d").is_foul());
        // Верх QQK против середины QQJ — верх сильнее середины → фол.
        assert!(board("Qh Qd Kh", "Qs Qc Js 5d 3c", "Ah Ad As 2s 2d").is_foul());
        // Тройка наверху сильнее двух пар в середине → фол.
        assert!(board("5h 5d 5s", "Ks Kc Qs Qd 3c", "Ah Ad As 2s 2d").is_foul());
    }

    #[test]
    fn royalties_table() {
        assert_eq!(royalty_top(&cards("6h 6d 2c")), 1);
        assert_eq!(royalty_top(&cards("5h 5d Ac")), 0);
        assert_eq!(royalty_top(&cards("Ah Ad Kc")), 9);
        assert_eq!(royalty_top(&cards("2h 2d 2c")), 10);
        assert_eq!(royalty_top(&cards("Ah Ad Ac")), 22);
        assert_eq!(royalty_middle(&cards("9h 9d 9s Kc 2h")), 2);
        assert_eq!(royalty_middle(&cards("Ah 9h 7h 4h 2h")), 8);
        assert_eq!(royalty_middle(&cards("As Ks Qs Js Ts")), 50);
        assert_eq!(royalty_middle(&cards("9s 8s 7s 6s 5s")), 30);
        assert_eq!(royalty_bottom(&cards("9h 9d 9s 2c 2h")), 6);
        assert_eq!(royalty_bottom(&cards("9h 9d 9s 9c 2h")), 10);
        assert_eq!(royalty_bottom(&cards("As Ks Qs Js Ts")), 25);
        assert_eq!(royalty_bottom(&cards("9h 9d 9s Kc 2h")), 0, "тройка внизу без бонуса");
    }

    #[test]
    fn scoring_lines_scoop_royalties_and_fouls() {
        let a = board("Qh Qd 2c", "Ks Kc 7d 6d 3c", "Ah Ad As 8h 8d"); // QQ (7) + FH (6)
        let b = board("Jh Td 2s", "Jc Jd 5s 4s 3s", "Tc Ts 9c 9s 4h");
        let s = score(&a, &b);
        assert_eq!(s.lines, [1, 1, 1]);
        assert_eq!(s.scoop, 3);
        assert_eq!(s.royalties_a, [7, 0, 6]);
        assert_eq!(s.total, 3 + 3 + 13);
        assert_eq!(score(&b, &a).total, -s.total, "игра с нулевой суммой");

        // Фол у B: A получает 6 + свои роялти, роялти B не считаются.
        let foul = board("Ah Ad Ac", "2s 3c 4d 5h 7s", "Ks Qd 8h 6c 9c");
        assert!(foul.is_foul());
        let s = score(&a, &foul);
        assert_eq!(s.total, 6 + 13);
        assert_eq!(s.royalties_b, [0; 3]);
        // Оба фол — ноль.
        assert_eq!(score(&foul, &foul).total, 0);
    }

    #[test]
    fn fantasyland_rules() {
        let qq = board("Qh Qd 2c", "Ks Kc 7d 6d 3c", "Ah Ad As 8h 8d");
        assert!(qq.qualifies_fantasyland());
        assert!(!qq.stays_in_fantasyland());
        let jj = board("Jh Jd 2c", "Ks Kc 7d 6d 3c", "Ah Ad As 8h 8d");
        assert!(!jj.qualifies_fantasyland());
        let trips = board("3h 3d 3c", "Ks Kc Kd 6d 2c", "Ah Ad As 8h 8d");
        assert!(trips.qualifies_fantasyland() && trips.stays_in_fantasyland());
        let quads = board("4h 2d 3c", "Ks Kc 7d 6d 2c", "Ah Ad As Ac 8d");
        assert!(quads.stays_in_fantasyland());
    }

    #[test]
    fn moves_are_validated() {
        let mut b = Board::default();
        let hand = cards("As Kd Qh Jc Ts");
        let pl: Vec<(Card, Row)> = hand.iter().map(|&c| (c, Row::Bottom)).collect();
        apply_move(&mut b, &hand, &pl, &[], 0).unwrap();
        assert_eq!(b.bottom.len(), 5);
        // Ряд переполнен.
        let hand = cards("2s 3s 4s");
        assert!(apply_move(&mut b, &hand, &[(hand[0], Row::Bottom), (hand[1], Row::Top)], &[hand[2]], 1).is_err());
        // Чужая карта.
        assert!(apply_move(&mut b, &hand, &[(Card::parse("9h").unwrap(), Row::Top), (hand[1], Row::Top)], &[hand[2]], 1).is_err());
        // Не сброшено.
        assert!(apply_move(&mut b, &hand, &[(hand[0], Row::Top), (hand[1], Row::Top)], &[], 1).is_err());
        apply_move(&mut b, &hand, &[(hand[0], Row::Top), (hand[1], Row::Middle)], &[hand[2]], 1).unwrap();
        assert_eq!((b.top.len(), b.middle.len()), (1, 1));
    }

    #[test]
    fn auto_move_fills_bottom_up() {
        let b = Board::default();
        let hand = cards("As Kd Qh Jc Ts");
        let (pl, d) = auto_move(&b, &hand, 0);
        assert!(pl.iter().all(|p| p.1 == Row::Bottom) && d.is_empty());
        let hand14: Vec<Card> = (0..14).map(Card).collect();
        let (pl, d) = auto_move(&b, &hand14, 1);
        let mut b2 = b.clone();
        b2.place(&pl).unwrap();
        assert!(b2.is_complete() && d.len() == 1);
    }
}
