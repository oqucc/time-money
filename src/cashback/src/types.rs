//! Хранимые типы (CBOR в stable memory) и представления для API (Candid).
//! Новые поля хранимых типов — только `#[serde(default)]` / `Option`.

use candid::{CandidType, Principal};
use ic_stable_structures::storable::{Bound, Storable};
use icrc_ledger_types::icrc1::account::Account;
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

// ───────────────────────────── Настройки ─────────────────────────────

#[derive(CandidType, Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Settings {
    /// Минимальная ставка кешбэка, б.п. (решение 12.12.2026: 20% = 2000).
    pub min_rate_bps: u32,
    /// Цена 10¹² циклов в micro-USD (циклы привязаны к XDR: 1 T ≈ 1 XDR ≈ 1,35 $).
    pub usd_per_tcycles_micro: u64,
    /// Сколько живёт код привязки, сек.
    pub code_ttl_secs: u64,
    /// Сумма-код не выдаётся повторно столько секунд после истечения
    /// (чтобы запоздалый перевод не привязал чужой аккаунт).
    pub amount_quarantine_secs: u64,
    /// После отвязки аккаунт приложения нельзя привязать к другому человеку столько секунд.
    pub relink_cooldown_secs: u64,
    /// Обновлять каталог SNS раз в столько секунд.
    pub catalog_refresh_secs: u64,
    /// Подключать приложения и получать кешбэк могут только подтверждённые люди.
    pub require_verified: bool,
    /// Максимум строк в одном отчёте приложения.
    pub max_entries_per_report: u32,
    /// Приём новых привязок и отчётов остановлен.
    pub paused: bool,
}

impl Default for Settings {
    fn default() -> Self {
        Settings {
            min_rate_bps: 2_000,
            usd_per_tcycles_micro: 1_350_000,
            code_ttl_secs: 30 * 60,
            amount_quarantine_secs: 24 * 3_600,
            relink_cooldown_secs: 7 * 86_400,
            catalog_refresh_secs: 86_400,
            require_verified: true,
            max_entries_per_report: 5_000,
            paused: false,
        }
    }
}

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct Config {
    pub owner: Principal,
    /// Ядро time_core: проверка «подтверждённый человек».
    pub core: Option<Principal>,
    /// Канистра SNS-W (список всех SNS).
    pub sns_wasm: Principal,
    pub settings: Settings,
    #[serde(default)]
    pub catalog_refreshed_at: u64,
}
cbor_storable!(Config);

#[derive(CandidType, Deserialize, Clone, Debug, Default)]
pub struct InitArgs {
    pub owner: Option<Principal>,
    pub core: Option<Principal>,
    /// По умолчанию — SNS-W основной сети `qaa6y-5yaaa-aaaaa-aaafa-cai`.
    pub sns_wasm: Option<Principal>,
}

// ───────────────────────────── Каталог ─────────────────────────────

/// Условия участия приложения в кешбэке (режим посредничества: считает и платит реестр).
#[derive(CandidType, Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Terms {
    /// Ставка, б.п. Не меньше `min_rate_bps`.
    pub rate_bps: u32,
    /// Цена одного целого токена приложения, micro-USD (в тесте — ручной ввод).
    pub token_usd_micro: u64,
    /// Кто ещё, кроме канистр приложения из SNS root, может присылать отчёты.
    pub reporters: Vec<Principal>,
    pub updated_at: u64,
}

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
pub struct AppStats {
    pub reports: u64,
    pub cycles_total: u64,
    pub due_units: u64,
    pub paid_units: u64,
    pub last_period: Option<String>,
    /// Последний расчёт не покрыт эскроу полностью — «не платит».
    pub last_shortfall: bool,
    pub links: u64,
    /// Возвращено из эскроу после выхода из программы (публичная запись).
    #[serde(default)]
    pub returned_units: u64,
    #[serde(default)]
    pub last_return: Option<EscrowReturn>,
}

#[derive(CandidType, Serialize, Deserialize, Clone, Debug)]
pub struct EscrowReturn {
    pub at: u64,
    pub to: Account,
    pub amount: u64,
    pub block: u64,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct App {
    pub root: Principal,
    pub governance: Option<Principal>,
    pub ledger: Option<Principal>,
    pub index: Option<Principal>,
    pub swap: Option<Principal>,
    pub dapps: Vec<Principal>,
    pub name: String,
    pub description: String,
    pub url: String,
    pub symbol: String,
    pub decimals: u8,
    pub fee: u64,
    pub refreshed_at: u64,
    /// SNS не ответил при последнем обновлении каталога.
    #[serde(default)]
    pub stale: bool,
    pub terms: Option<Terms>,
    #[serde(default)]
    pub stats: AppStats,
}
cbor_storable!(App);

impl App {
    /// Канистры самого приложения и SNS: с них привязка невозможна (это не человек).
    pub fn is_system(&self, p: &Principal) -> bool {
        *p == self.root
            || self.governance.as_ref() == Some(p)
            || self.ledger.as_ref() == Some(p)
            || self.index.as_ref() == Some(p)
            || self.swap.as_ref() == Some(p)
            || self.dapps.contains(p)
    }
    pub fn status(&self) -> &'static str {
        match &self.terms {
            None => "not_joined",
            Some(_) if self.stats.last_shortfall => "unpaid",
            Some(_) if self.stats.reports == 0 => "joined",
            Some(_) => "paying",
        }
    }
}

#[derive(CandidType, Deserialize, Clone, Debug)]
pub struct AppView {
    pub root: Principal,
    pub name: String,
    pub description: String,
    pub url: String,
    pub symbol: String,
    pub decimals: u8,
    pub ledger: Option<Principal>,
    pub index: Option<Principal>,
    /// `not_joined` — в каталоге, кешбэк не платит; `joined` — условия заданы, отчётов
    /// ещё не было; `paying` — платит; `unpaid` — последний расчёт не покрыт эскроу.
    pub status: String,
    pub rate_bps: Option<u32>,
    pub token_usd_micro: Option<u64>,
    /// Доступна привязка способом «код-сумма».
    pub transfer_link: bool,
    pub links: u64,
    pub reports: u64,
    pub stale: bool,
    pub last_return: Option<EscrowReturn>,
}

#[derive(CandidType, Deserialize, Clone, Debug)]
pub struct TermsInput {
    pub rate_bps: u32,
    pub token_usd_micro: u64,
    pub reporters: Vec<Principal>,
}

// ───────────────────────────── Привязка ─────────────────────────────

/// Выданный код: сумма-код (ключ `ledger/amount`) — и после истечения хранится
/// до конца карантина.
#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct AmountCode {
    pub root: Principal,
    pub owner: Principal,
    pub created_at: u64,
    pub expires_at: u64,
    /// Код уже использован (хранится только ради карантина суммы).
    #[serde(default)]
    pub used: bool,
}
cbor_storable!(AmountCode);

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct WindowCode {
    pub root: Principal,
    pub owner: Principal,
    pub expires_at: u64,
}
cbor_storable!(WindowCode);

/// Незавершённая привязка человека к приложению (ключ `owner/root`).
#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct Pending {
    pub amount: Option<u64>,
    pub window_code: String,
    pub created_at: u64,
    pub expires_at: u64,
    #[serde(default)]
    pub last_check_at: u64,
}
cbor_storable!(Pending);

/// Связь «аккаунт в приложении → человек» (ключ `root/app_principal`).
#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct Link {
    pub owner: Principal,
    /// `transfer` или `window`.
    pub method: String,
    pub tx_id: Option<u64>,
    pub linked_at: u64,
}
cbor_storable!(Link);

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct Unlinked {
    pub owner: Principal,
    pub at: u64,
}
cbor_storable!(Unlinked);

#[derive(CandidType, Deserialize, Clone, Debug)]
pub struct LinkStart {
    pub root: Principal,
    pub app_name: String,
    /// Способ «код-сумма»: перевести ровно эту сумму (в минимальных единицах) на `to`.
    pub amount: Option<u64>,
    pub amount_text: Option<String>,
    pub to: Account,
    pub ledger: Option<Principal>,
    pub symbol: String,
    /// Способ «окно приложения»: код для страницы `/time-connect` приложения.
    pub window_code: String,
    pub expires_at: u64,
}

#[derive(CandidType, Deserialize, Clone, Debug)]
pub struct MyLink {
    pub root: Principal,
    pub app_name: String,
    pub symbol: String,
    pub status: String,
    /// Аккаунт человека в приложении (после привязки).
    pub app_principal: Option<Principal>,
    pub method: Option<String>,
    pub linked_at: Option<u64>,
    /// Незавершённая привязка.
    pub pending: Option<LinkStart>,
    pub cycles_total: u64,
    pub cashback_units: u64,
}

// ───────────────────────────── Активность и кешбэк ─────────────────────────────

/// Строка отчёта приложения: только principal в приложении и циклы за период.
#[derive(CandidType, Deserialize, Clone, Debug)]
pub struct ActivityEntry {
    pub user: Principal,
    pub cycles: u64,
}

#[derive(CandidType, Serialize, Deserialize, Clone, Debug, Default)]
pub struct Report {
    pub at: u64,
    /// Строк в отчёте (всего, включая неподключённых — они отбрасываются и не хранятся).
    pub entries: u32,
    /// Строк с подключёнными людьми.
    pub matched: u32,
    /// Из них подтверждённые люди.
    pub verified: u32,
    pub cycles_matched: u64,
    pub due_units: u64,
    pub paid_units: u64,
    pub block: Option<u64>,
    /// `processing`, `paid`, `partial`, `nothing`, `failed`, `unknown`.
    pub status: String,
    pub error: Option<String>,
}
cbor_storable!(Report);

#[derive(CandidType, Deserialize, Clone, Debug)]
pub struct ReportView {
    pub period: String,
    pub report: Report,
}

/// Итоги человека по приложению (ключ `owner/root`).
#[derive(Serialize, Deserialize, Clone, Debug, Default)]
pub struct UserApp {
    pub cycles_total: u64,
    pub cashback_units: u64,
    pub periods: u32,
    pub last_period: Option<String>,
}
cbor_storable!(UserApp);

#[derive(CandidType, Deserialize, Clone, Debug)]
pub struct CashbackView {
    pub root: Principal,
    pub app_name: String,
    pub symbol: String,
    pub decimals: u8,
    pub ledger: Option<Principal>,
    /// Замороженный кешбэк в минимальных единицах токена (не выводится — решение 12.12.2026).
    pub frozen_units: u64,
    pub frozen_text: String,
    /// Стоимость по цене из условий приложения, micro-USD.
    pub value_usd_micro: u64,
    pub cycles_total: u64,
    pub cycles_usd_micro: u64,
    pub periods: u32,
    pub last_period: Option<String>,
}

#[derive(CandidType, Deserialize, Clone, Debug)]
pub struct StatsView {
    pub apps: u64,
    pub joined: u64,
    pub links: u64,
    pub reports: u64,
    pub catalog_refreshed_at: u64,
    pub settings: Settings,
    pub core: Option<Principal>,
    pub sns_wasm: Principal,
    pub owner: Principal,
}

// ───────────────────────────── Интерфейсы SNS и индекса ─────────────────────────────
// Подмножества настоящих типов: лишние поля в ответах Candid отбрасывает.

#[derive(CandidType, Deserialize, Clone, Debug, Default)]
pub struct Empty {}

#[derive(CandidType, Deserialize, Clone, Debug)]
pub struct DeployedSns {
    pub root_canister_id: Option<Principal>,
    pub governance_canister_id: Option<Principal>,
    pub index_canister_id: Option<Principal>,
    pub swap_canister_id: Option<Principal>,
    pub ledger_canister_id: Option<Principal>,
}

#[derive(CandidType, Deserialize, Clone, Debug)]
pub struct ListDeployedSnsesResponse {
    pub instances: Vec<DeployedSns>,
}

#[derive(CandidType, Deserialize, Clone, Debug)]
pub struct ListSnsCanistersResponse {
    pub root: Option<Principal>,
    pub swap: Option<Principal>,
    pub ledger: Option<Principal>,
    pub index: Option<Principal>,
    pub governance: Option<Principal>,
    pub dapps: Vec<Principal>,
    pub archives: Vec<Principal>,
}

#[derive(CandidType, Deserialize, Clone, Debug)]
pub struct GetMetadataResponse {
    pub url: Option<String>,
    pub logo: Option<String>,
    pub name: Option<String>,
    pub description: Option<String>,
}

#[derive(CandidType, Deserialize, Clone, Debug)]
pub struct GetAccountTransactionsArgs {
    pub account: Account,
    pub start: Option<candid::Nat>,
    pub max_results: candid::Nat,
}

#[derive(CandidType, Deserialize, Clone, Debug)]
pub struct IdxTransfer {
    pub to: Account,
    pub from: Account,
    pub amount: candid::Nat,
}

#[derive(CandidType, Deserialize, Clone, Debug)]
pub struct IdxTransaction {
    pub kind: String,
    pub timestamp: u64,
    pub transfer: Option<IdxTransfer>,
}

#[derive(CandidType, Deserialize, Clone, Debug)]
pub struct IdxTransactionWithId {
    pub id: candid::Nat,
    pub transaction: IdxTransaction,
}

#[derive(CandidType, Deserialize, Clone, Debug)]
pub struct IdxTransactions {
    pub transactions: Vec<IdxTransactionWithId>,
    pub oldest_tx_id: Option<candid::Nat>,
}

#[derive(CandidType, Deserialize, Clone, Debug)]
pub struct IdxError {
    pub message: String,
}

#[derive(CandidType, Deserialize, Clone, Debug)]
pub enum IdxResult {
    Ok(IdxTransactions),
    Err(IdxError),
}
