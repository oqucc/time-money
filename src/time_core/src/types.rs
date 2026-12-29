//! Типы публичного API (Candid) и типы, хранимые в stable memory.
//!
//! Хранимые типы сериализуются в CBOR с `Bound::Unbounded`: новые поля добавляются
//! только как `Option<T>` / `#[serde(default)]`, чтобы старые записи читались после
//! обновления канистры (правило раздела 8 документа архитектуры).

use candid::{CandidType, Principal};
use ic_stable_structures::storable::{Bound, Storable};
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

// ───────────────────────────── Конфигурация ─────────────────────────────

/// Параметры регулятора, оракула и защиты. Все доли — в ppm (1_000_000 = 1.0).
#[derive(CandidType, Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Params {
    /// Чувствительность регулятора α.
    pub alpha_ppm: u64,
    /// Нижняя граница множителя k.
    pub k_min_ppm: u64,
    /// Верхняя граница скорости «на руки» (решение 30.11.2026: 0,8; остальное — банку).
    pub k_max_ppm: u64,
    /// Максимальное изменение k за один шаг регулятора. 100% — без ограничения:
    /// k сразу встаёт туда, куда указывает отклонение цены (решение 30.11.2026).
    pub max_step_ppm: u64,
    /// Минимальный интервал между шагами регулятора, сек.
    pub tick_interval_secs: u64,
    /// Рыночная цена старше этого считается устаревшей (безопасный режим), сек.
    pub price_max_age_secs: u64,
    /// Данные оракула старше этого считаются устаревшими (безопасный режим), сек.
    pub oracle_max_age_secs: u64,
    /// Минимум стран в корзине для работы регулятора.
    pub min_countries: u32,
    /// Максимальный скачок корзины страны за одно обновление без флага force.
    pub max_basket_jump_ppm: u64,
    /// Окно скользящей средней, дней.
    pub sma_days: u32,
    /// Лимит накопления до верификации, сек (решение: 30 дней).
    pub preverify_cap_secs: u64,
    /// Лимит регистраций в час (защита от спама: вычисления оплачивает проект).
    pub registrations_per_hour: u32,
}

#[derive(CandidType, Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct SavingsTerm {
    pub years: u8,
    pub share_ppm: u64,
}

/// Решение основателя 30.11.2026: при k = 0,8 бонус 2% / 4% / 7% / 12% / 20%.
pub fn default_savings_terms() -> Vec<SavingsTerm> {
    [(1, 100_000), (2, 200_000), (4, 350_000), (8, 600_000), (16, 1_000_000)]
        .into_iter()
        .map(|(years, share_ppm)| SavingsTerm { years, share_ppm })
        .collect()
}

impl Default for Params {
    fn default() -> Self {
        Self {
            alpha_ppm: 1_000_000,
            k_min_ppm: 10_000,
            k_max_ppm: 800_000,
            max_step_ppm: 1_000_000,
            tick_interval_secs: 86_400,
            price_max_age_secs: 2 * 86_400,
            oracle_max_age_secs: 45 * 86_400,
            min_countries: 4,
            max_basket_jump_ppm: 1_000_000,
            sma_days: 50,
            preverify_cap_secs: 30 * 86_400,
            registrations_per_hour: 1_000,
        }
    }
}

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct Config {
    pub schema_version: u32,
    pub owner: Principal,
    #[serde(default)]
    pub admins: Vec<Principal>,
    /// Явный ID леджера. Если `None` — берётся из `PUBLIC_CANISTER_ID:ledger`.
    #[serde(default)]
    pub ledger: Option<Principal>,
    pub params: Params,
    /// Exchange Rate Canister. `None` — mainnet `uf6dk-…`; в тестах подменяется.
    #[serde(default)]
    pub xrc: Option<Principal>,
    /// «Накопление»: срок в годах → какая доля банковской части генезиса (1 − k)
    /// идёт бонусом к вложенному времени. Бонус = сумма · доля · (1 − k), за весь срок.
    /// Отдельно от `Params`, чтобы не ломать интерфейс `owner_set_params`.
    #[serde(default = "default_savings_terms")]
    pub savings_terms: Vec<SavingsTerm>,
}
cbor_storable!(Config);

#[derive(CandidType, Deserialize, Clone, Debug, Default)]
pub struct InitArgs {
    /// Владелец (основатель). По умолчанию — тот, кто устанавливает канистру.
    pub owner: Option<Principal>,
    /// Явный ID леджера (для тестов). Иначе — переменная окружения канистры.
    pub ledger: Option<Principal>,
}

// ───────────────────────────── Пользователи ─────────────────────────────

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct User {
    pub registered_at: u64,
    #[serde(default)]
    pub verified_at: Option<u64>,
    #[serde(default)]
    pub provider: Option<String>,
    /// Момент, до которого начисление уже учтено в `pending_e8s`.
    pub settled_until: u64,
    /// Учтённое, но ещё не выпущенное в леджер время.
    pub pending_e8s: u64,
    /// Всего выпущено пользователю.
    pub claimed_e8s: u64,
    #[serde(default)]
    pub claims: u32,
    /// Пожертвования: какая доля поступающего времени уходит в банк, ppm.
    #[serde(default)]
    pub donation_ppm: u64,
    /// Всего подарено банку времени, e8s (основа силы голоса в будущей DAO).
    #[serde(default)]
    pub donated_e8s: u64,
    /// Действующие «Накопления».
    #[serde(default)]
    pub savings: Vec<Saving>,
}
cbor_storable!(User);

/// Одно «Накопление»: вложенное время + бонус, выплачиваются равномерно за срок.
#[derive(CandidType, Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Saving {
    pub id: u64,
    pub years: u8,
    pub principal_e8s: u64,
    pub bonus_e8s: u64,
    pub start: u64,
    pub end: u64,
    /// Уже выплачено (учтено в начислении), e8s.
    pub paid_e8s: u64,
}

impl Saving {
    pub fn total(&self) -> u64 {
        self.principal_e8s + self.bonus_e8s
    }
    /// Сколько должно быть выплачено к моменту `now` (равномерно, без округления вверх).
    pub fn owed_at(&self, now: u64) -> u64 {
        let dur = self.end.saturating_sub(self.start).max(1) as u128;
        let el = now.saturating_sub(self.start).min(self.end - self.start) as u128;
        (self.total() as u128 * el / dur) as u64
    }
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub struct StoredPrincipal(pub Principal);
impl Storable for StoredPrincipal {
    const BOUND: Bound = Bound::Bounded { max_size: 29, is_fixed_size: false };
    fn to_bytes(&self) -> Cow<'_, [u8]> {
        Cow::Owned(self.0.as_slice().to_vec())
    }
    fn into_bytes(self) -> Vec<u8> {
        self.0.as_slice().to_vec()
    }
    fn from_bytes(bytes: Cow<'_, [u8]>) -> Self {
        StoredPrincipal(Principal::from_slice(&bytes))
    }
}

// ───────────────────────────── Регулятор ─────────────────────────────

#[derive(Serialize, Deserialize, Clone, Copy, Debug)]
pub struct Segment {
    pub start_ns: u64,
    pub a_start: u128,
    pub t_start: u128,
    pub k_ppm: u64,
}
cbor_storable!(Segment);

impl From<Segment> for crate::math::SegmentMath {
    fn from(s: Segment) -> Self {
        Self { start_ns: s.start_ns, a_start: s.a_start, t_start: s.t_start, k_ppm: s.k_ppm }
    }
}
impl From<crate::math::SegmentMath> for Segment {
    fn from(s: crate::math::SegmentMath) -> Self {
        Self { start_ns: s.start_ns, a_start: s.a_start, t_start: s.t_start, k_ppm: s.k_ppm }
    }
}

#[derive(CandidType, Serialize, Deserialize, Clone, Debug, Default)]
pub struct MarketPrice {
    /// Цена 1 TIME в micro-USD. 0 — цены нет.
    pub price_usd_micro: u64,
    pub updated_at: u64,
    /// Источник: в прототипе — «manual»; далее — пулы DEX (TWAP).
    pub source: String,
}
cbor_storable!(MarketPrice);

#[derive(CandidType, Serialize, Deserialize, Clone, Debug, PartialEq)]
pub enum RegulatorStatus {
    /// Регулятор ещё ни разу не запускался.
    NotStarted,
    /// Нормальная работа.
    Active,
    /// Безопасный режим: k заморожен. Причина — для журнала и интерфейса.
    SafeMode(String),
}

#[derive(CandidType, Serialize, Deserialize, Clone, Debug)]
pub struct RegulatorState {
    pub last_tick_at: u64,
    pub status: RegulatorStatus,
    #[serde(default)]
    pub last_target_usd_micro: u64,
    #[serde(default)]
    pub last_price_usd_micro: u64,
}
impl Default for RegulatorState {
    fn default() -> Self {
        Self {
            last_tick_at: 0,
            status: RegulatorStatus::NotStarted,
            last_target_usd_micro: 0,
            last_price_usd_micro: 0,
        }
    }
}
cbor_storable!(RegulatorState);

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
pub struct Totals {
    pub users: u64,
    pub verified: u64,
    pub minted_e8s: u64,
    /// Реализованная доля казны (невыпущенный счётчик).
    pub treasury_e8s: u64,
    /// Суммы в процессе выпуска (между отправкой в леджер и ответом).
    pub in_flight_e8s: u64,
    /// Выпуски с неизвестным исходом — требуют сверки администратором.
    pub unresolved_e8s: u64,
    pub claim_seq: u64,
    /// «Накопления»: ещё не выплачено (вложено + бонус), e8s.
    #[serde(default)]
    pub savings_outstanding_e8s: u64,
    /// Всего вложено в «Накопления» (сожжено), e8s.
    #[serde(default)]
    pub savings_principal_e8s: u64,
    /// Всего бонусов «Накоплений» (зарезервировано из казны), e8s.
    #[serde(default)]
    pub savings_bonus_e8s: u64,
    #[serde(default)]
    pub savings_opened: u64,
    /// Всего подарено банку времени, e8s.
    #[serde(default)]
    pub donated_e8s: u64,
    /// Сколько людей сейчас дарят часть времени.
    #[serde(default)]
    pub donors: u64,
}
cbor_storable!(Totals);

// ───────────────────────────── Оракул ─────────────────────────────

#[derive(CandidType, Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Country {
    /// ISO-код страны, напр. «MX».
    pub code: String,
    pub name: String,
    /// ISO-код валюты, напр. «MXN».
    pub currency: String,
    /// Минимальная корзина на человека в месяц, местная валюта × 1000.
    pub basket_local_milli: u64,
    /// Курс: единиц местной валюты за 1 USD × 1_000_000.
    pub local_per_usd_micro: u64,
    /// Отчётный период, напр. «2026-10».
    pub period: String,
    /// Ссылка на официальный отчёт.
    pub source_url: String,
    /// SHA-256 файла отчёта (hex) — чтобы любой мог сверить источник.
    pub source_sha256: String,
    pub updated_at: u64,
    pub updated_by: Principal,
}
cbor_storable!(Country);

#[derive(CandidType, Deserialize, Clone, Debug)]
pub struct CountryInput {
    pub code: String,
    pub name: String,
    pub currency: String,
    pub basket_local_milli: u64,
    pub local_per_usd_micro: u64,
    pub period: String,
    pub source_url: String,
    pub source_sha256: String,
}

/// Курс валюты из XRC, хранится в канистре.
#[derive(CandidType, Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct FxRate {
    /// ISO-код валюты, напр. «MXN».
    pub currency: String,
    /// Единиц валюты за 1 USD × 1_000_000.
    pub local_per_usd_micro: u64,
    /// Дата форекс-данных у XRC (секунды от эпохи).
    pub forex_timestamp: Option<u64>,
    /// Сколько источников XRC дали курс.
    pub sources: u64,
    /// Когда канистра получила курс (нс).
    pub fetched_at: u64,
}
cbor_storable!(FxRate);

#[derive(CandidType, Deserialize, Clone, Debug)]
pub struct FxResult {
    pub currency: String,
    pub rate: Option<FxRate>,
    pub error: Option<String>,
}

/// Субсчёт ядра «Операционные расходы» в банке времени. Туда игры пересылают
/// плату за работу канистр; оттуда владелец оплачивает расходы. Это обычный счёт
/// леджера (не minting account: у того субсчёт пустой), переводы с него — не выпуск.
pub const OPEX_SUBACCOUNT: [u8; 32] = {
    let mut s = [0u8; 32];
    s[0] = b'O';
    s[1] = b'P';
    s[2] = b'E';
    s[3] = b'X';
    s
};

/// Запись журнала расходов из «Операционных расходов».
#[derive(CandidType, Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct OpexSpend {
    pub id: u64,
    pub at: u64,
    pub to_owner: Principal,
    pub to_subaccount: Option<Vec<u8>>,
    pub amount_e8s: u64,
    pub purpose: String,
    pub block_index: u64,
    pub by: Principal,
}
cbor_storable!(OpexSpend);

// ───────────────────────────── Ответы API ─────────────────────────────

#[derive(CandidType, Deserialize, Clone, Debug)]
pub struct MeView {
    pub principal: Principal,
    pub registered: bool,
    pub registered_at: Option<u64>,
    pub verified: bool,
    pub verified_at: Option<u64>,
    pub provider: Option<String>,
    /// Начислено к `server_time_ns` (учтённое + неучтённое), e8s.
    pub accrued_e8s: u64,
    /// Можно получить сейчас (только у верифицированных).
    pub claimable_e8s: u64,
    pub claimed_e8s: u64,
    pub claims: u32,
    /// Текущая скорость начисления, e8s в час (= k · 1 TIME/час).
    pub rate_e8s_per_hour: u64,
    /// Если задано — начисление остановится в этот момент (лимит до верификации).
    pub accrual_stops_at: Option<u64>,
    pub server_time_ns: u64,
    pub donation_ppm: u64,
    pub donated_e8s: u64,
    pub savings: Vec<SavingView>,
    /// Скорость поступления из «Накоплений», e8s в час (до вычета пожертвования).
    pub savings_rate_e8s_per_hour: u64,
}

#[derive(CandidType, Deserialize, Clone, Debug)]
pub struct SavingView {
    pub saving: Saving,
    pub rate_e8s_per_hour: u64,
}

#[derive(CandidType, Deserialize, Clone, Debug)]
pub struct SavingPreview {
    pub years: u8,
    pub amount_e8s: u64,
    /// Бонус по таблице и текущей скорости генезиса.
    pub bonus_nominal_e8s: u64,
    /// Бонус с учётом пределов (личная доля человека, резерв казны).
    pub bonus_e8s: u64,
    pub total_e8s: u64,
    pub rate_e8s_per_hour: u64,
    pub ends_at: u64,
    pub limited_by: Option<String>,
}

#[derive(CandidType, Deserialize, Clone, Debug)]
pub struct CountryView {
    pub country: Country,
    pub basket_usd_micro: u64,
}

#[derive(CandidType, Deserialize, Clone, Debug)]
pub struct OracleView {
    pub countries: Vec<CountryView>,
    /// Медиана корзин сейчас, micro-USD/мес.
    pub median_now_usd_micro: Option<u64>,
    /// Скользящая средняя (индекс I), micro-USD/мес.
    pub sma_usd_micro: Option<u64>,
    /// Сколько дней реально учтено в средней (прогрев до `sma_days`).
    pub sma_days_counted: u32,
    /// Целевая цена T за 1 TIME, micro-USD.
    pub target_price_usd_micro: Option<u64>,
    /// История дневных медиан: (день от эпохи, micro-USD).
    pub history: Vec<(u64, u64)>,
    pub newest_update_at: Option<u64>,
}

#[derive(CandidType, Deserialize, Clone, Debug)]
pub struct KPoint {
    pub start_ns: u64,
    pub k_ppm: u64,
}

#[derive(CandidType, Deserialize, Clone, Debug)]
pub struct StatsView {
    pub users: u64,
    pub verified: u64,
    pub minted_e8s: u64,
    pub treasury_e8s: u64,
    pub in_flight_e8s: u64,
    pub unresolved_e8s: u64,
    pub k_ppm: u64,
    pub market: MarketPrice,
    pub regulator: RegulatorState,
    pub params: Params,
    pub ledger: Option<Principal>,
    pub server_time_ns: u64,
    pub savings_outstanding_e8s: u64,
    pub savings_principal_e8s: u64,
    pub savings_bonus_e8s: u64,
    pub savings_opened: u64,
    pub donated_e8s: u64,
    pub donors: u64,
    pub savings_terms: Vec<SavingsTerm>,
    /// Время в обороте (выпущено минус сожжено во вкладах), e8s.
    pub circulating_e8s: u64,
    /// Запас банка: казна / оборот, ppm (не больше 1 000 000).
    pub savings_bank_cap_ppm: u64,
    /// Доля банка за 20 лет сейчас: min(1 − k, запас банка), ppm. Бонус = вложено × срок/20 × эта доля.
    pub savings_bank_share_ppm: u64,
}

#[derive(CandidType, Deserialize, Clone, Debug)]
pub struct ClaimOk {
    pub amount_e8s: u64,
    pub block_index: candid::Nat,
}

#[derive(CandidType, Deserialize, Clone, Debug)]
pub struct TickReport {
    pub status: RegulatorStatus,
    pub k_before_ppm: u64,
    pub k_after_ppm: u64,
    pub target_usd_micro: Option<u64>,
    pub price_usd_micro: Option<u64>,
}

#[derive(CandidType, Deserialize, Clone, Debug)]
pub struct UserRow {
    pub principal: Principal,
    pub registered_at: u64,
    pub verified_at: Option<u64>,
    pub claimed_e8s: u64,
}
