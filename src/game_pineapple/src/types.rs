//! Хранимые типы (CBOR в stable memory) и представления для API (Candid).
//! Новые поля хранимых типов — только `#[serde(default)]` / `Option`.

use candid::{CandidType, Principal};
use ic_stable_structures::storable::{Bound, Storable};
use ofc::{Board, Card};
use serde::{Deserialize, Serialize};
use std::borrow::Cow;

macro_rules! cbor_storable {
    ($t:ty) => {
        impl Storable for $t {
            const BOUND: Bound = Bound::Unbounded;
            fn to_bytes(&self) -> Cow<'_, [u8]> {
                let mut buf = vec![];
                ciborium::into_writer(self, &mut buf).expect("cbor encode");
                Cow::Owned(buf)
            }
            fn into_bytes(self) -> Vec<u8> {
                let mut buf = vec![];
                ciborium::into_writer(&self, &mut buf).expect("cbor encode");
                buf
            }
            fn from_bytes(bytes: Cow<'_, [u8]>) -> Self {
                ciborium::from_reader(bytes.as_ref()).expect("cbor decode")
            }
        }
    };
}

#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub struct StoredPrincipal(pub Principal);
cbor_storable!(StoredPrincipal);

// ───────────────────────────── Настройки ─────────────────────────────

#[derive(CandidType, Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Settings {
    /// Цены очка для столов, e8s (0,01 / 0,1 / 1 TIME).
    pub stakes_e8s: Vec<u64>,
    /// Бай-ин в очках.
    pub buyin_points: u64,
    /// Ниже этого стека (в очках) — автодокупка до бай-ина или выход из-за стола.
    pub min_stack_points: u64,
    /// Плата за раздачу с каждого игрока, e8s (только на работу канистры).
    pub fee_per_player_e8s: u64,
    /// Время на обычный ход и на раскладку фэнтезиленда, сек.
    pub move_secs: u64,
    pub fantasy_move_secs: u64,
    /// Запас времени на раздачу, сек.
    pub time_bank_secs: u64,
    /// Пауза между раздачами, сек.
    pub between_hands_secs: u64,
    /// Пропущенных ходов подряд, после которых игрок встаёт из-за стола.
    pub max_missed: u32,
    /// Пересылать плату в «Операционные расходы», когда накопилось не меньше, e8s.
    pub forward_min_e8s: u64,
    /// Пересылать не чаще, чем раз в столько секунд (меньше переводов — меньше комиссий).
    #[serde(default = "default_forward_interval")]
    pub forward_interval_secs: u64,
    /// Хранить завершённые раздачи (с семенами для проверки) столько дней.
    #[serde(default = "default_history_days")]
    pub history_days: u64,
    /// Комиссия леджера TIME за перевод, e8s.
    pub ledger_fee_e8s: u64,
    /// Играть могут только подтверждённые люди.
    pub require_verified: bool,
    /// Приём новых игр остановлен (текущие доигрываются).
    pub paused: bool,
}

fn default_forward_interval() -> u64 {
    86_400
}
fn default_history_days() -> u64 {
    90
}

/// Верхний предел платы, зашитый в код: владелец не может поднять её выше.
pub const MAX_FEE_PER_PLAYER_E8S: u64 = 1_000_000; // 0,01 TIME

impl Default for Settings {
    fn default() -> Self {
        Self {
            stakes_e8s: vec![1_000_000, 10_000_000, 100_000_000],
            buyin_points: 200,
            min_stack_points: 50,
            fee_per_player_e8s: 100_000,
            move_secs: 30,
            fantasy_move_secs: 90,
            time_bank_secs: 60,
            between_hands_secs: 6,
            max_missed: 3,
            forward_min_e8s: 10_000_000,
            forward_interval_secs: default_forward_interval(),
            history_days: default_history_days(),
            ledger_fee_e8s: 10_000,
            require_verified: true,
            paused: false,
        }
    }
}

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct Config {
    pub owner: Principal,
    pub ledger: Option<Principal>,
    pub core: Option<Principal>,
    pub settings: Settings,
}
cbor_storable!(Config);

#[derive(CandidType, Deserialize, Clone, Debug, Default)]
pub struct InitArgs {
    pub owner: Option<Principal>,
    pub ledger: Option<Principal>,
    pub core: Option<Principal>,
}

// ───────────────────────────── Столы и раздачи ─────────────────────────────

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Seat {
    pub player: Principal,
    pub stack_e8s: u64,
    #[serde(default)]
    pub missed: u32,
    #[serde(default)]
    pub leave: bool,
    /// Фэнтезиленд в следующей раздаче.
    #[serde(default)]
    pub fantasy_next: bool,
}

/// Запись о сдаче карт: проверяется после раздачи.
#[derive(CandidType, Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct DealRecord {
    pub seat: u8,
    /// Сколько карт уже было сдано в раздаче к этому моменту (по порядку записей).
    pub dealt_before: u32,
    pub seed: Vec<u8>,
    pub cards: Vec<u8>,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct HandState {
    pub id: u64,
    pub started_at: u64,
    pub boards: [Board; 2],
    pub discards: [Vec<Card>; 2],
    pub fantasy: [bool; 2],
    /// Следующая улица игрока (0..5); фэнтезиленд — одна «улица».
    pub street: [u8; 2],
    pub pending: [Option<Vec<Card>>; 2],
    /// Когда игроку сданы текущие карты (нс) и до какого момента он должен сходить.
    pub dealt_at: [u64; 2],
    pub deadline: [Option<u64>; 2],
    pub bank_ns: [u64; 2],
    pub dealt: Vec<Card>,
    pub deals: Vec<DealRecord>,
    /// Идёт запрос случайности для сдачи (защита от двойной сдачи).
    pub dealing: bool,
    pub fee_e8s: u64,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub enum TableStatus {
    Waiting,
    Playing,
    Closed,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Table {
    pub id: u64,
    pub stake_e8s: u64,
    pub private_code: Option<String>,
    pub created_at: u64,
    pub status: TableStatus,
    pub seats: [Option<Seat>; 2],
    /// Кнопка (дилер) ходит вторым.
    pub button: u8,
    pub hands_played: u64,
    pub hand: Option<HandState>,
    /// Когда начнётся следующая раздача (пауза после итога).
    pub next_hand_at: Option<u64>,
    pub last_hand_id: Option<u64>,
}
cbor_storable!(Table);

/// Завершённая раздача — публична, с семенами для проверки.
#[derive(CandidType, Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct HandRecord {
    pub id: u64,
    pub table_id: u64,
    pub finished_at: u64,
    pub stake_e8s: u64,
    pub players: Vec<Principal>,
    pub boards: Vec<BoardView>,
    pub discards: Vec<Vec<u8>>,
    pub fantasy: Vec<bool>,
    pub fouls: Vec<bool>,
    pub royalties: Vec<Vec<i32>>,
    /// Итог по рядам для места 0 (верх, середина, низ).
    pub lines: Vec<i32>,
    pub scoop: i32,
    /// Очки в пользу места 0.
    pub points: i32,
    /// Сколько TIME перешло к месту 0 (отрицательно — от него), e8s.
    pub transfer_e8s: i64,
    pub fee_per_player_e8s: u64,
    pub deals: Vec<DealRecord>,
    /// Фэнтезиленд в следующей раздаче.
    pub fantasy_next: Vec<bool>,
}
cbor_storable!(HandRecord);

// ───────────────────────────── Статистика ─────────────────────────────

#[derive(CandidType, Serialize, Deserialize, Clone, Debug, Default, PartialEq)]
pub struct Totals {
    pub hands: u64,
    pub fees_collected_e8s: u64,
    /// Накоплено и ещё не переслано в «Операционные расходы».
    pub fees_pending_e8s: u64,
    pub fees_forwarded_e8s: u64,
    /// Комиссии леджера за пересылки (оплачены из собранной платы).
    pub forward_ledger_fees_e8s: u64,
    pub forwards: u64,
    pub deposits_e8s: u64,
    pub withdrawals_e8s: u64,
    /// Выводы с неизвестным исходом — требуют сверки.
    pub unresolved_e8s: u64,
    pub next_table_id: u64,
    pub next_hand_id: u64,
    /// Когда последний раз пересылали плату в банк (нс).
    #[serde(default)]
    pub last_forward_at: u64,
    /// Удалено старых раздач из истории.
    #[serde(default)]
    pub hands_pruned: u64,
}
cbor_storable!(Totals);

#[derive(CandidType, Serialize, Deserialize, Clone, Debug, Default, PartialEq)]
pub struct DayStats {
    pub day: u64,
    pub hands: u64,
    pub fees_e8s: u64,
    /// Баланс циклов канистры в начале дня (для расчёта расхода).
    pub cycles_at_start: u128,
}
cbor_storable!(DayStats);

#[derive(CandidType, Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Forward {
    pub at: u64,
    pub amount_e8s: u64,
    pub ledger_fee_e8s: u64,
    pub block_index: u64,
}
cbor_storable!(Forward);

// ───────────────────────────── Представления ─────────────────────────────

#[derive(CandidType, Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
pub struct BoardView {
    pub top: Vec<u8>,
    pub middle: Vec<u8>,
    pub bottom: Vec<u8>,
}

impl From<&Board> for BoardView {
    fn from(b: &Board) -> Self {
        let ids = |v: &Vec<Card>| v.iter().map(|c| c.0).collect();
        BoardView { top: ids(&b.top), middle: ids(&b.middle), bottom: ids(&b.bottom) }
    }
}

#[derive(CandidType, Deserialize, Clone, Debug)]
pub enum RowArg {
    Top,
    Middle,
    Bottom,
}

#[derive(CandidType, Deserialize, Clone, Debug)]
pub struct Placement {
    pub card: u8,
    pub row: RowArg,
}

#[derive(CandidType, Deserialize, Clone, Debug)]
pub struct SeatView {
    pub player: Principal,
    pub is_me: bool,
    pub stack_e8s: u64,
    /// Видимая раскладка (у соперника в фэнтезиленде скрыта до конца раздачи).
    pub board: BoardView,
    pub board_hidden: bool,
    pub cards_placed: u32,
    pub fantasy: bool,
    pub street: u8,
    /// Мои текущие карты на руке (у соперника — только их число).
    pub pending: Vec<u8>,
    pub pending_count: u32,
    pub my_discards: Vec<u8>,
    pub to_act: bool,
    pub deadline_ns: Option<u64>,
    pub bank_ns: u64,
    pub missed: u32,
    pub leaving: bool,
    pub fantasy_next: bool,
}

#[derive(CandidType, Deserialize, Clone, Debug)]
pub struct TableView {
    pub id: u64,
    pub stake_e8s: u64,
    pub private_code: Option<String>,
    pub status: String,
    pub my_seat: Option<u8>,
    pub button: u8,
    pub seats: Vec<Option<SeatView>>,
    pub hand_id: Option<u64>,
    pub discard_now: u32,
    pub next_hand_at: Option<u64>,
    pub last_hand: Option<HandRecord>,
    pub fee_per_player_e8s: u64,
    pub buyin_points: u64,
    pub server_time_ns: u64,
}

#[derive(CandidType, Deserialize, Clone, Debug)]
pub struct LobbyView {
    pub balance_e8s: u64,
    pub table_id: Option<u64>,
    pub settings: Settings,
    pub waiting: Vec<(u64, u64)>,
    pub tables_playing: u64,
    pub verified: Option<bool>,
}

#[derive(CandidType, Deserialize, Clone, Debug)]
pub struct GameStats {
    pub totals: Totals,
    pub days: Vec<DayStats>,
    pub forwards: Vec<Forward>,
    pub cycles_balance: u128,
    pub balances_e8s: u64,
    pub stacks_e8s: u64,
    pub players: u64,
    pub tables_active: u64,
    pub settings: Settings,
    pub core: Option<Principal>,
    pub ledger: Option<Principal>,
    pub server_time_ns: u64,
}
