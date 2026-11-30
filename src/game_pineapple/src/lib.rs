//! «Ананас» (Open Face Chinese Pineapple) на двоих, ставки в TIME.
//!
//! - Деньги: игрок пополняет игровой баланс (ICRC-2 `transfer_from`), играет с него,
//!   выводит в любой момент. Расчёт раздачи — внутри канистры, без вызовов леджера.
//! - Честность: колода не тасуется заранее; каждая сдача берёт свежий `raw_rand`
//!   (см. `ofc::deal`). После раздачи семена публикуются для проверки.
//! - Плата только за работу канистры: фиксированная сумма с игрока за раздачу.
//!   Копится и пересылается в банк времени ядра, на счёт «Операционные расходы».
//! - Игра не выпускает TIME: только принимает и возвращает переводы игроков.
//!
//! Состояние — в stable memory; обновление посреди раздачи безопасно. Обновление
//! откладывается, пока идут исходящие вызовы (леджер, ядро, raw_rand).

pub mod types;

use candid::{Nat, Principal};
use ic_cdk::api::{canister_cycle_balance, canister_self, msg_caller, time};
use ic_cdk::call::Call;
use ic_cdk::{init, post_upgrade, pre_upgrade, query, update};
use ic_stable_structures::memory_manager::{MemoryId, MemoryManager, VirtualMemory};
use ic_stable_structures::{DefaultMemoryImpl, StableBTreeMap, StableCell};
use icrc_ledger_types::icrc1::account::Account;
use icrc_ledger_types::icrc1::transfer::{TransferArg, TransferError};
use icrc_ledger_types::icrc2::transfer_from::{TransferFromArgs, TransferFromError};
use ofc::{Board, Card, Row};
use sha2::{Digest, Sha256};
use std::cell::RefCell;
use std::collections::{BTreeMap, BTreeSet};
use std::time::Duration;
use types::*;

type Memory = VirtualMemory<DefaultMemoryImpl>;

const NS_PER_SEC: u64 = 1_000_000_000;
const NS_PER_DAY: u64 = 86_400 * NS_PER_SEC;
const MAINTENANCE_PERIOD: Duration = Duration::from_secs(3_600);
const VERIFIED_CACHE_NS: u64 = 10 * 60 * NS_PER_SEC;
const DAYS_RESPONSE: usize = 60;

/// Субсчёт ядра «Операционные расходы» (тот же, что `OPEX_SUBACCOUNT` в time_core;
/// совпадение проверяет интеграционный тест).
const OPEX_SUBACCOUNT: [u8; 32] = {
    let mut s = [0u8; 32];
    s[0] = b'O';
    s[1] = b'P';
    s[2] = b'E';
    s[3] = b'X';
    s
};

// Каждой структуре — свой MemoryId. НИКОГДА не переиспользовать номера.
const MEM_CONFIG: MemoryId = MemoryId::new(0);
const MEM_BALANCES: MemoryId = MemoryId::new(1);
const MEM_TABLES: MemoryId = MemoryId::new(2);
const MEM_PLAYER_TABLE: MemoryId = MemoryId::new(3);
const MEM_WAITING: MemoryId = MemoryId::new(4);
const MEM_PRIVATE: MemoryId = MemoryId::new(5);
const MEM_HANDS: MemoryId = MemoryId::new(6);
const MEM_PLAYER_HANDS: MemoryId = MemoryId::new(7);
const MEM_TOTALS: MemoryId = MemoryId::new(8);
const MEM_DAYS: MemoryId = MemoryId::new(9);
const MEM_FORWARDS: MemoryId = MemoryId::new(10);

thread_local! {
    static MM: RefCell<MemoryManager<DefaultMemoryImpl>> =
        RefCell::new(MemoryManager::init(DefaultMemoryImpl::default()));
    static CONFIG: RefCell<StableCell<Config, Memory>> = RefCell::new(StableCell::init(
        mem(MEM_CONFIG),
        Config { owner: Principal::anonymous(), ledger: None, core: None, settings: Settings::default() },
    ));
    /// Свободный игровой баланс игрока, e8s.
    static BALANCES: RefCell<StableBTreeMap<StoredPrincipal, u64, Memory>> =
        RefCell::new(StableBTreeMap::init(mem(MEM_BALANCES)));
    /// Только открытые столы (закрытые удаляются; раздачи остаются в истории).
    static TABLES: RefCell<StableBTreeMap<u64, Table, Memory>> =
        RefCell::new(StableBTreeMap::init(mem(MEM_TABLES)));
    static PLAYER_TABLE: RefCell<StableBTreeMap<StoredPrincipal, u64, Memory>> =
        RefCell::new(StableBTreeMap::init(mem(MEM_PLAYER_TABLE)));
    /// Цена очка → открытый стол, ждущий соперника.
    static WAITING: RefCell<StableBTreeMap<u64, u64, Memory>> =
        RefCell::new(StableBTreeMap::init(mem(MEM_WAITING)));
    /// Код приглашения → стол.
    static PRIVATE: RefCell<StableBTreeMap<String, u64, Memory>> =
        RefCell::new(StableBTreeMap::init(mem(MEM_PRIVATE)));
    static HANDS: RefCell<StableBTreeMap<u64, HandRecord, Memory>> =
        RefCell::new(StableBTreeMap::init(mem(MEM_HANDS)));
    /// «principal:номер раздачи» → номер раздачи (история игрока).
    static PLAYER_HANDS: RefCell<StableBTreeMap<String, u64, Memory>> =
        RefCell::new(StableBTreeMap::init(mem(MEM_PLAYER_HANDS)));
    static TOTALS: RefCell<StableCell<Totals, Memory>> =
        RefCell::new(StableCell::init(mem(MEM_TOTALS), Totals::default()));
    static DAYS: RefCell<StableBTreeMap<u64, DayStats, Memory>> =
        RefCell::new(StableBTreeMap::init(mem(MEM_DAYS)));
    static FORWARDS: RefCell<StableBTreeMap<u64, Forward, Memory>> =
        RefCell::new(StableBTreeMap::init(mem(MEM_FORWARDS)));

    // ── heap: сбрасывается при обновлении, это допустимо ──
    /// Исходящих вызовов в процессе (обновление в это время отклоняется).
    static IN_CALLS: RefCell<u32> = const { RefCell::new(0) };
    /// Игроки с незавершённой денежной операцией.
    static BUSY: RefCell<BTreeSet<Principal>> = const { RefCell::new(BTreeSet::new()) };
    static FORWARDING: RefCell<bool> = const { RefCell::new(false) };
    /// Кэш подтверждённых людей: principal → когда проверено.
    static VERIFIED: RefCell<BTreeMap<Principal, u64>> = const { RefCell::new(BTreeMap::new()) };
}

fn mem(id: MemoryId) -> Memory {
    MM.with(|m| m.borrow().get(id))
}

// ───────────────────────────── Доступ к состоянию ─────────────────────────────

fn config() -> Config {
    CONFIG.with(|c| c.borrow().get().clone())
}
fn settings() -> Settings {
    config().settings
}
fn update_config(f: impl FnOnce(&mut Config)) {
    CONFIG.with(|c| {
        let mut cfg = c.borrow().get().clone();
        f(&mut cfg);
        c.borrow_mut().set(cfg);
    });
}
fn totals() -> Totals {
    TOTALS.with(|t| t.borrow().get().clone())
}
fn update_totals(f: impl FnOnce(&mut Totals)) {
    TOTALS.with(|t| {
        let mut v = t.borrow().get().clone();
        f(&mut v);
        t.borrow_mut().set(v);
    });
}
fn balance(p: Principal) -> u64 {
    BALANCES.with(|b| b.borrow().get(&StoredPrincipal(p)).unwrap_or(0))
}
fn set_balance(p: Principal, v: u64) {
    BALANCES.with(|b| {
        if v == 0 {
            b.borrow_mut().remove(&StoredPrincipal(p));
        } else {
            b.borrow_mut().insert(StoredPrincipal(p), v);
        }
    });
}
fn credit(p: Principal, v: u64) {
    set_balance(p, balance(p).saturating_add(v));
}
fn load(id: u64) -> Option<Table> {
    TABLES.with(|t| t.borrow().get(&id))
}
fn save(t: &Table) {
    TABLES.with(|m| m.borrow_mut().insert(t.id, t.clone()));
}
fn table_of(p: Principal) -> Option<u64> {
    PLAYER_TABLE.with(|m| m.borrow().get(&StoredPrincipal(p)))
}
fn seat_of(t: &Table, p: Principal) -> Option<usize> {
    t.seats.iter().position(|s| s.as_ref().is_some_and(|s| s.player == p))
}
fn day_of(now: u64) -> u64 {
    now / NS_PER_DAY
}
fn touch_day(now: u64, f: impl FnOnce(&mut DayStats)) {
    let day = day_of(now);
    DAYS.with(|d| {
        let mut m = d.borrow_mut();
        let mut s = m.get(&day).unwrap_or(DayStats { day, cycles_at_start: canister_cycle_balance(), ..Default::default() });
        f(&mut s);
        m.insert(day, s);
    });
}

// ───────────────────────────── Права и защита ─────────────────────────────

fn require_player() -> Result<Principal, String> {
    let c = msg_caller();
    if c == Principal::anonymous() {
        return Err("Войдите через Internet Identity".into());
    }
    Ok(c)
}

fn require_owner() -> Result<(), String> {
    if msg_caller() != config().owner {
        return Err("Только владелец".into());
    }
    Ok(())
}

/// Учёт исходящего вызова: пока он идёт, обновление канистры отклоняется.
struct CallGuard;
impl CallGuard {
    fn new() -> Self {
        IN_CALLS.with(|c| *c.borrow_mut() += 1);
        CallGuard
    }
}
impl Drop for CallGuard {
    fn drop(&mut self) {
        IN_CALLS.with(|c| *c.borrow_mut() -= 1);
    }
}

/// Одна денежная операция игрока за раз (защита от повторного входа).
struct BusyGuard(Principal);
impl BusyGuard {
    fn new(p: Principal) -> Result<Self, String> {
        BUSY.with(|b| {
            if !b.borrow_mut().insert(p) {
                return Err("Предыдущая операция ещё выполняется".to_string());
            }
            Ok(BusyGuard(p))
        })
    }
}
impl Drop for BusyGuard {
    fn drop(&mut self) {
        BUSY.with(|b| b.borrow_mut().remove(&self.0));
    }
}

/// Сбрасывает флаг «идёт сдача» у стола при любом исходе (в том числе trap).
struct DealingGuard(u64);
impl Drop for DealingGuard {
    fn drop(&mut self) {
        if let Some(mut t) = load(self.0) {
            if let Some(h) = t.hand.as_mut() {
                if h.dealing {
                    h.dealing = false;
                    save(&t);
                }
            }
        }
    }
}

// ───────────────────────────── Жизненный цикл ─────────────────────────────

#[init]
fn init(args: Option<InitArgs>) {
    let args = args.unwrap_or_default();
    let owner = args.owner.unwrap_or_else(msg_caller);
    if owner == Principal::anonymous() {
        ic_cdk::trap("Владелец не может быть анонимным");
    }
    update_config(|c| {
        c.owner = owner;
        c.ledger = args.ledger;
        c.core = args.core;
    });
    start_timers();
}

#[pre_upgrade]
fn pre_upgrade() {
    let calls = IN_CALLS.with(|c| *c.borrow());
    if calls > 0 {
        ic_cdk::trap(format!("Обновление отложено: идут исходящие вызовы ({calls}). Повторите через минуту"));
    }
}

#[post_upgrade]
fn post_upgrade(args: Option<InitArgs>) {
    if let Some(a) = args {
        update_config(|c| {
            if a.ledger.is_some() {
                c.ledger = a.ledger;
            }
            if a.core.is_some() {
                c.core = a.core;
            }
        });
    }
    start_timers();
    // Таймеры столов живут в heap и после обновления потеряны — восстановить.
    // Сдача во время обновления невозможна (pre_upgrade), поэтому флаг сбрасываем.
    let now = time();
    let ids: Vec<u64> = TABLES.with(|t| t.borrow().keys().collect());
    for id in ids {
        let Some(mut t) = load(id) else { continue };
        if let Some(h) = t.hand.as_mut() {
            if h.dealing {
                h.dealing = false;
                save(&t);
            }
        }
        rearm(&t, now);
    }
}

fn rearm(t: &Table, now: u64) {
    let at_ns = |at: u64| Duration::from_nanos(at.saturating_sub(now) + 50_000_000);
    match &t.hand {
        Some(h) => {
            let mut any = false;
            for d in h.deadline.iter().flatten() {
                schedule(t.id, at_ns(*d));
                any = true;
            }
            if !any {
                schedule(t.id, Duration::from_secs(1)); // сдать карты / подвести итог
            }
        }
        None => {
            if let Some(at) = t.next_hand_at {
                schedule(t.id, at_ns(at));
            }
        }
    }
}

fn start_timers() {
    ic_cdk_timers::set_timer_interval(MAINTENANCE_PERIOD, || async {
        let now = time();
        touch_day(now, |_| {});
        prune_history(now);
        let s = settings();
        let t = totals();
        let due = t.last_forward_at == 0 || now.saturating_sub(t.last_forward_at) >= s.forward_interval_secs * NS_PER_SEC;
        if due && t.fees_pending_e8s >= s.forward_min_e8s {
            let _ = forward_fees().await;
        }
    });
}

/// Сколько старых раздач удалять за один проход (ограничение инструкций).
const PRUNE_BATCH: usize = 500;

/// Удалить раздачи старше `history_days`: хранение — главная постоянная статья
/// расхода циклов. Раздачи идут по возрастанию номера и времени завершения.
fn prune_history(now: u64) {
    let keep_ns = settings().history_days.saturating_mul(NS_PER_DAY);
    let cutoff = now.saturating_sub(keep_ns);
    let old: Vec<HandRecord> = HANDS.with(|h| {
        h.borrow().iter().take(PRUNE_BATCH).map(|e| e.value()).take_while(|r| r.finished_at < cutoff).collect()
    });
    if old.is_empty() {
        return;
    }
    for r in &old {
        HANDS.with(|h| h.borrow_mut().remove(&r.id));
        for p in &r.players {
            PLAYER_HANDS.with(|m| m.borrow_mut().remove(&format!("{}:{:020}", p.to_text(), r.id)));
        }
    }
    update_totals(|t| t.hands_pruned += old.len() as u64);
}

/// Разбудить стол через `delay`: автоход по истечении времени, сдача, новая раздача.
fn schedule(table_id: u64, delay: Duration) {
    ic_cdk_timers::set_timer(delay, async move { tick_table(table_id).await });
}

/// ID соседней канистры: явный из настроек, иначе — из переменной окружения,
/// которую icp-cli задаёт при деплое (`PUBLIC_CANISTER_ID:<имя>`).
fn env_principal(name: &str) -> Option<Principal> {
    let var = format!("PUBLIC_CANISTER_ID:{name}");
    if ic_cdk::api::env_var_name_exists(&var) {
        Principal::from_text(ic_cdk::api::env_var_value(&var)).ok()
    } else {
        None
    }
}
fn ledger_id() -> Option<Principal> {
    config().ledger.or_else(|| env_principal("ledger"))
}
fn core_id() -> Option<Principal> {
    config().core.or_else(|| env_principal("time_core"))
}
fn ledger() -> Result<Principal, String> {
    ledger_id().ok_or_else(|| "Леджер не настроен".to_string())
}

// ───────────────────────────── Баланс: пополнение и вывод ─────────────────────────────

/// Забрать `amount_e8s` с кошелька игрока на игровой баланс. Перед этим кошелёк
/// должен разрешить игре списание (`icrc2_approve` на сумму + комиссия леджера).
#[update]
async fn deposit(amount_e8s: u64) -> Result<u64, String> {
    let p = require_player()?;
    if amount_e8s == 0 {
        return Err("Сумма должна быть больше нуля".into());
    }
    let _busy = BusyGuard::new(p)?;
    let ledger = ledger()?;
    let arg = TransferFromArgs {
        spender_subaccount: None,
        from: Account { owner: p, subaccount: None },
        to: Account { owner: canister_self(), subaccount: None },
        amount: Nat::from(amount_e8s),
        fee: None,
        memo: None,
        created_at_time: Some(time()),
    };
    let _call = CallGuard::new();
    let res = Call::unbounded_wait(ledger, "icrc2_transfer_from")
        .with_arg(arg)
        .await
        .map_err(|e| format!("Леджер недоступен: {e:?}"))?
        .candid::<Result<Nat, TransferFromError>>()
        .map_err(|e| format!("Ответ леджера не разобран: {e:?}"))?;
    match res {
        Ok(_) => {
            credit(p, amount_e8s);
            update_totals(|t| t.deposits_e8s = t.deposits_e8s.saturating_add(amount_e8s));
            Ok(balance(p))
        }
        Err(TransferFromError::InsufficientAllowance { .. }) => Err("Кошелёк не разрешил списание этой суммы".into()),
        Err(TransferFromError::InsufficientFunds { .. }) => Err("В кошельке недостаточно TIME".into()),
        Err(e) => Err(format!("Леджер отклонил пополнение: {e:?}")),
    }
}

/// Вывести `amount_e8s` с игрового баланса в кошелёк. Комиссия леджера
/// удерживается из суммы: на кошелёк придёт `amount_e8s − комиссия`.
#[update]
async fn withdraw(amount_e8s: u64) -> Result<u64, String> {
    let p = require_player()?;
    let _busy = BusyGuard::new(p)?;
    let fee = settings().ledger_fee_e8s;
    if amount_e8s <= fee {
        return Err("Сумма должна быть больше комиссии леджера".into());
    }
    let have = balance(p);
    if amount_e8s > have {
        return Err("На игровом балансе недостаточно TIME".into());
    }
    let ledger = ledger()?;
    // Сага: списать до вызова, при отказе леджера вернуть, неизвестный исход — в сверку.
    set_balance(p, have - amount_e8s);
    let arg = TransferArg {
        from_subaccount: None,
        to: Account { owner: p, subaccount: None },
        amount: Nat::from(amount_e8s - fee),
        fee: Some(Nat::from(fee)),
        memo: None,
        created_at_time: Some(time()),
    };
    let _call = CallGuard::new();
    let resp = Call::unbounded_wait(ledger, "icrc1_transfer").with_arg(arg).await;
    match resp {
        Err(e) => {
            credit(p, amount_e8s);
            Err(format!("Леджер недоступен: {e:?}"))
        }
        Ok(r) => match r.candid::<Result<Nat, TransferError>>() {
            Ok(Ok(_)) => {
                update_totals(|t| t.withdrawals_e8s = t.withdrawals_e8s.saturating_add(amount_e8s));
                Ok(balance(p))
            }
            Ok(Err(e)) => {
                credit(p, amount_e8s);
                Err(format!("Леджер отклонил вывод: {e:?}"))
            }
            Err(e) => {
                update_totals(|t| t.unresolved_e8s = t.unresolved_e8s.saturating_add(amount_e8s));
                Err(format!("Исход вывода неизвестен, требуется сверка: {e:?}"))
            }
        },
    }
}

// ───────────────────────────── Посадка за стол ─────────────────────────────

async fn ensure_verified(p: Principal) -> Result<(), String> {
    if !settings().require_verified {
        return Ok(());
    }
    let now = time();
    if VERIFIED.with(|v| v.borrow().get(&p).is_some_and(|t| now.saturating_sub(*t) < VERIFIED_CACHE_NS)) {
        return Ok(());
    }
    let core = core_id().ok_or("Ядро не настроено")?;
    let _call = CallGuard::new();
    let ok = Call::bounded_wait(core, "is_verified")
        .with_arg(p)
        .await
        .map_err(|e| format!("Ядро недоступно: {e:?}"))?
        .candid::<bool>()
        .map_err(|e| format!("Ответ ядра не разобран: {e:?}"))?;
    if !ok {
        return Err("Играть могут только подтверждённые люди: пройдите подтверждение в кабинете".into());
    }
    VERIFIED.with(|v| v.borrow_mut().insert(p, time()));
    Ok(())
}

/// Проверки и списание бай-ина с баланса — синхронно, после всех await.
fn take_seat(p: Principal, stake: u64) -> Result<Seat, String> {
    let s = settings();
    if s.paused {
        return Err("Приём новых игр временно остановлен".into());
    }
    if !s.stakes_e8s.contains(&stake) {
        return Err("Такой ставки нет".into());
    }
    if table_of(p).is_some() {
        return Err("Вы уже за столом".into());
    }
    let need = s.buyin_points.saturating_mul(stake);
    let have = balance(p);
    if have < need {
        return Err(format!("Для этого стола нужно {} TIME на игровом балансе", e8s_text(need)));
    }
    set_balance(p, have - need);
    Ok(Seat { player: p, stack_e8s: need, missed: 0, leave: false, fantasy_next: false })
}

fn e8s_text(v: u64) -> String {
    let whole = v / 100_000_000;
    let frac = v % 100_000_000;
    if frac == 0 {
        whole.to_string()
    } else {
        format!("{whole}.{}", format!("{frac:08}").trim_end_matches('0'))
    }
}

fn new_table(seat: Seat, stake: u64, code: Option<String>) -> Table {
    let mut id = 0;
    update_totals(|t| {
        id = t.next_table_id;
        t.next_table_id += 1;
    });
    let p = seat.player;
    let t = Table {
        id,
        stake_e8s: stake,
        private_code: code,
        created_at: time(),
        status: TableStatus::Waiting,
        seats: [Some(seat), None],
        button: 0,
        hands_played: 0,
        hand: None,
        next_hand_at: None,
        last_hand_id: None,
    };
    save(&t);
    PLAYER_TABLE.with(|m| m.borrow_mut().insert(StoredPrincipal(p), id));
    t
}

/// Второй игрок сел — стол начинает игру.
fn seat_second(mut t: Table, seat: Seat) -> Table {
    let p = seat.player;
    t.seats[1] = Some(seat);
    t.status = TableStatus::Playing;
    // Кнопка у того, кто ждал: первым ходит пришедший.
    t.button = 0;
    t.next_hand_at = Some(time());
    PLAYER_TABLE.with(|m| m.borrow_mut().insert(StoredPrincipal(p), t.id));
    if t.private_code.is_none() {
        WAITING.with(|w| w.borrow_mut().remove(&t.stake_e8s));
    }
    save(&t);
    t
}

/// Найти соперника по ставке: сесть за ждущий стол или открыть свой.
#[update]
async fn join_queue(stake_e8s: u64) -> Result<TableView, String> {
    let p = require_player()?;
    ensure_verified(p).await?;
    let seat = take_seat(p, stake_e8s)?;
    let waiting = WAITING.with(|w| w.borrow().get(&stake_e8s)).and_then(load);
    let t = match waiting {
        Some(t) if t.status == TableStatus::Waiting && t.seats[1].is_none() => {
            let t = seat_second(t, seat);
            start_hand(t.id);
            advance(t.id).await;
            t
        }
        _ => {
            let t = new_table(seat, stake_e8s, None);
            WAITING.with(|w| w.borrow_mut().insert(stake_e8s, t.id));
            t
        }
    };
    view_for(t.id, p).ok_or_else(|| "Стол не найден".into())
}

const CODE_ALPHABET: &[u8; 32] = b"ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

/// Закрытый стол: код приглашения для друга.
#[update]
async fn create_private(stake_e8s: u64) -> Result<TableView, String> {
    let p = require_player()?;
    ensure_verified(p).await?;
    let rnd = {
        let _call = CallGuard::new();
        ic_cdk::management_canister::raw_rand().await.map_err(|e| format!("Нет случайности: {e:?}"))?
    };
    let seat = take_seat(p, stake_e8s)?;
    let mut code: String = rnd.iter().take(6).map(|b| CODE_ALPHABET[(*b % 32) as usize] as char).collect();
    if PRIVATE.with(|m| m.borrow().contains_key(&code)) {
        code = rnd.iter().skip(6).take(8).map(|b| CODE_ALPHABET[(*b % 32) as usize] as char).collect();
    }
    let t = new_table(seat, stake_e8s, Some(code.clone()));
    PRIVATE.with(|m| m.borrow_mut().insert(code, t.id));
    view_for(t.id, p).ok_or_else(|| "Стол не найден".into())
}

#[update]
async fn join_private(code: String) -> Result<TableView, String> {
    let p = require_player()?;
    let code = code.trim().to_uppercase();
    ensure_verified(p).await?;
    let t = PRIVATE.with(|m| m.borrow().get(&code)).and_then(load).ok_or("Стол с таким кодом не найден")?;
    if t.status != TableStatus::Waiting || t.seats[1].is_some() {
        return Err("За этим столом уже играют".into());
    }
    if seat_of(&t, p).is_some() {
        return Err("Это ваш стол — отправьте код другу".into());
    }
    let seat = take_seat(p, t.stake_e8s)?;
    PRIVATE.with(|m| m.borrow_mut().remove(&code));
    let t = seat_second(t, seat);
    start_hand(t.id);
    advance(t.id).await;
    view_for(t.id, p).ok_or_else(|| "Стол не найден".into())
}

/// Встать из-за стола. Во время раздачи — после её окончания.
#[update]
fn leave_table() -> Result<(), String> {
    let p = require_player()?;
    let id = table_of(p).ok_or("Вы не за столом")?;
    let mut t = load(id).ok_or("Стол не найден")?;
    if t.hand.is_some() {
        let s = seat_of(&t, p).ok_or("Вы не за этим столом")?;
        if let Some(seat) = t.seats[s].as_mut() {
            seat.leave = true;
        }
        save(&t);
        return Ok(());
    }
    close_table(t);
    Ok(())
}

/// Закрыть стол: стеки — на балансы игроков, стол удаляется (раздачи — в истории).
fn close_table(t: Table) {
    for seat in t.seats.iter().flatten() {
        credit(seat.player, seat.stack_e8s);
        PLAYER_TABLE.with(|m| m.borrow_mut().remove(&StoredPrincipal(seat.player)));
    }
    if let Some(code) = &t.private_code {
        PRIVATE.with(|m| m.borrow_mut().remove(code));
    }
    WAITING.with(|w| {
        if w.borrow().get(&t.stake_e8s) == Some(t.id) {
            w.borrow_mut().remove(&t.stake_e8s);
        }
    });
    TABLES.with(|m| m.borrow_mut().remove(&t.id));
}

// ───────────────────────────── Раздача ─────────────────────────────

/// Начать раздачу: удержать плату, подготовить состояние. Карты сдаёт `advance`.
fn start_hand(table_id: u64) {
    let Some(mut t) = load(table_id) else { return };
    if t.hand.is_some() || t.seats.iter().any(|s| s.is_none()) {
        return;
    }
    let s = settings();
    let fee = s.fee_per_player_e8s;
    let mut fantasy = [false; 2];
    let mut taken = 0u64;
    for (i, seat) in t.seats.iter_mut().enumerate() {
        let seat = seat.as_mut().expect("оба места заняты");
        let f = fee.min(seat.stack_e8s);
        seat.stack_e8s -= f;
        taken += f;
        fantasy[i] = seat.fantasy_next;
    }
    let now = time();
    update_totals(|x| {
        x.fees_collected_e8s += taken;
        x.fees_pending_e8s += taken;
    });
    touch_day(now, |d| d.fees_e8s += taken);
    let mut id = 0;
    update_totals(|x| {
        id = x.next_hand_id;
        x.next_hand_id += 1;
    });
    t.hand = Some(HandState {
        id,
        started_at: now,
        boards: [Board::default(), Board::default()],
        discards: [vec![], vec![]],
        fantasy,
        street: [0; 2],
        pending: [None, None],
        dealt_at: [0; 2],
        deadline: [None, None],
        bank_ns: [s.time_bank_secs * NS_PER_SEC; 2],
        dealt: vec![],
        deals: vec![],
        dealing: false,
        fee_e8s: fee,
    });
    t.next_hand_at = None;
    save(&t);
}

fn finished(h: &HandState, seat: usize) -> bool {
    h.boards[seat].is_complete()
}

/// Кому сейчас нужны карты: фэнтезиленд — сразу 14; обычные игроки — по очереди,
/// первым ходит место без кнопки, на каждой улице.
fn seats_to_deal(t: &Table, h: &HandState) -> Vec<usize> {
    let mut out = vec![];
    for s in 0..2 {
        if h.fantasy[s] && h.pending[s].is_none() && h.boards[s].is_empty() && h.street[s] == 0 {
            out.push(s);
        }
    }
    let first = 1 - t.button as usize;
    let order = [first, 1 - first];
    let actor = order
        .iter()
        .copied()
        .filter(|&s| !h.fantasy[s] && !finished(h, s))
        .min_by_key(|&s| (h.street[s], if s == first { 0 } else { 1 }));
    if let Some(s) = actor {
        // Пока один обычный игрок держит карты, другому не сдаём.
        let busy_other = order.iter().any(|&o| o != s && !h.fantasy[o] && h.pending[o].is_some());
        if h.pending[s].is_none() && !busy_other {
            out.push(s);
        }
    }
    out
}

/// Довести стол до следующего состояния, требующего действия игрока:
/// сдать карты (с запросом свежей случайности) или подвести итог.
async fn advance(table_id: u64) {
    let Some(mut t) = load(table_id) else { return };
    let Some(h) = t.hand.as_ref() else { return };
    if h.dealing {
        return;
    }
    if finished(h, 0) && finished(h, 1) {
        settle(t);
        return;
    }
    let need = seats_to_deal(&t, h);
    if need.is_empty() {
        return;
    }
    t.hand.as_mut().expect("раздача").dealing = true;
    save(&t);
    let _dealing = DealingGuard(table_id);
    let rnd = {
        let _call = CallGuard::new();
        ic_cdk::management_canister::raw_rand().await
    };
    let Some(mut t) = load(table_id) else { return };
    let Some(h) = t.hand.as_mut() else { return };
    h.dealing = false;
    let seed: [u8; 32] = match rnd.ok().and_then(|r| r.try_into().ok()) {
        Some(s) => s,
        None => {
            save(&t);
            schedule(table_id, Duration::from_secs(2)); // повторить сдачу
            return;
        }
    };
    let s = settings();
    let now = time();
    for (k, seat) in need.into_iter().enumerate() {
        // Несколько сдач в один момент — подсемена от одного raw_rand.
        let sub: [u8; 32] = if k == 0 {
            seed
        } else {
            let mut hasher = Sha256::new();
            hasher.update(seed);
            hasher.update([k as u8]);
            hasher.finalize().into()
        };
        let (count, _) = ofc::street_deal(h.street[seat], h.fantasy[seat]);
        let cards = ofc::deal::draw(&sub, &h.dealt, count);
        h.deals.push(DealRecord {
            seat: seat as u8,
            dealt_before: h.dealt.len() as u32,
            seed: sub.to_vec(),
            cards: cards.iter().map(|c| c.0).collect(),
        });
        h.dealt.extend(&cards);
        h.pending[seat] = Some(cards);
        h.dealt_at[seat] = now;
        let move_ns = if h.fantasy[seat] { s.fantasy_move_secs } else { s.move_secs } * NS_PER_SEC;
        let deadline = now + move_ns + h.bank_ns[seat];
        h.deadline[seat] = Some(deadline);
        schedule(table_id, Duration::from_nanos(deadline - now + 50_000_000));
    }
    save(&t);
}

/// Применить ход места `seat` и записать время.
fn apply(t: &mut Table, seat: usize, placements: &[(Card, Row)], discards: &[Card], auto: bool) -> Result<(), String> {
    let s = settings();
    let h = t.hand.as_mut().ok_or("Раздача не идёт")?;
    let hand = h.pending[seat].clone().ok_or("Сейчас не ваш ход")?;
    let (_, discard_count) = ofc::street_deal(h.street[seat], h.fantasy[seat]);
    ofc::apply_move(&mut h.boards[seat], &hand, placements, discards, discard_count)?;
    h.discards[seat].extend_from_slice(discards);
    h.pending[seat] = None;
    h.street[seat] = if h.fantasy[seat] { ofc::STREETS } else { h.street[seat] + 1 };
    let now = time();
    let used = now.saturating_sub(h.dealt_at[seat]);
    let move_ns = if h.fantasy[seat] { s.fantasy_move_secs } else { s.move_secs } * NS_PER_SEC;
    h.bank_ns[seat] = h.bank_ns[seat].saturating_sub(used.saturating_sub(move_ns));
    h.deadline[seat] = None;
    if let Some(st) = t.seats[seat].as_mut() {
        st.missed = if auto { st.missed + 1 } else { 0 };
        if auto && st.missed >= s.max_missed {
            st.leave = true;
        }
    }
    Ok(())
}

fn row_of(r: &RowArg) -> Row {
    match r {
        RowArg::Top => Row::Top,
        RowArg::Middle => Row::Middle,
        RowArg::Bottom => Row::Bottom,
    }
}

/// Ход: разложить карты с руки по рядам, лишнюю — в сброс.
#[update]
async fn play(placements: Vec<Placement>, discards: Vec<u8>) -> Result<TableView, String> {
    let p = require_player()?;
    let id = table_of(p).ok_or("Вы не за столом")?;
    let mut t = load(id).ok_or("Стол не найден")?;
    let seat = seat_of(&t, p).ok_or("Вы не за этим столом")?;
    let pl: Vec<(Card, Row)> = placements
        .iter()
        .map(|x| Card::from_id(x.card).map(|c| (c, row_of(&x.row))).ok_or("Неизвестная карта"))
        .collect::<Result<_, _>>()?;
    let ds: Vec<Card> = discards.iter().map(|&c| Card::from_id(c).ok_or("Неизвестная карта")).collect::<Result<_, _>>()?;
    apply(&mut t, seat, &pl, &ds, false)?;
    save(&t);
    advance(id).await;
    view_for(id, p).ok_or_else(|| "Стол закрыт".into())
}

/// Таймер стола: автоход тем, у кого вышло время; сдача; новая раздача.
async fn tick_table(table_id: u64) {
    let Some(mut t) = load(table_id) else { return };
    let now = time();
    if let Some(h) = t.hand.clone() {
        let mut changed = false;
        for seat in 0..2 {
            if let (Some(hand), Some(deadline)) = (&h.pending[seat], h.deadline[seat]) {
                if deadline <= now {
                    let (_, discard_count) = ofc::street_deal(h.street[seat], h.fantasy[seat]);
                    let (pl, ds) = ofc::auto_move(&h.boards[seat], hand, discard_count);
                    if apply(&mut t, seat, &pl, &ds, true).is_ok() {
                        changed = true;
                    }
                }
            }
        }
        if changed {
            save(&t);
        }
        advance(table_id).await;
    } else if t.status == TableStatus::Playing && t.next_hand_at.is_some_and(|at| at <= now) {
        start_hand(table_id);
        advance(table_id).await;
    }
}

/// Итог раздачи: очки, перенос между стеками (не больше стека проигравшего),
/// фэнтезиленд, история; затем — следующая раздача или закрытие стола.
fn settle(mut t: Table) {
    let h = t.hand.take().expect("раздача");
    let s = settings();
    let sc = ofc::score(&h.boards[0], &h.boards[1]);
    let loser = if sc.total > 0 { 1 } else { 0 };
    let want = (sc.total.unsigned_abs() as u64).saturating_mul(t.stake_e8s);
    let amount = want.min(t.seats[loser].as_ref().map_or(0, |x| x.stack_e8s));
    if sc.total != 0 {
        let winner = 1 - loser;
        t.seats[loser].as_mut().expect("место").stack_e8s -= amount;
        t.seats[winner].as_mut().expect("место").stack_e8s += amount;
    }
    let mut fantasy_next = [false; 2];
    for (i, next) in fantasy_next.iter_mut().enumerate() {
        let b = &h.boards[i];
        *next = if h.fantasy[i] { b.stays_in_fantasyland() } else { b.qualifies_fantasyland() };
        if let Some(seat) = t.seats[i].as_mut() {
            seat.fantasy_next = *next;
        }
    }
    let players: Vec<Principal> = t.seats.iter().map(|x| x.as_ref().expect("место").player).collect();
    let record = HandRecord {
        id: h.id,
        table_id: t.id,
        finished_at: time(),
        stake_e8s: t.stake_e8s,
        players: players.clone(),
        boards: h.boards.iter().map(BoardView::from).collect(),
        discards: h.discards.iter().map(|d| d.iter().map(|c| c.0).collect()).collect(),
        fantasy: h.fantasy.to_vec(),
        fouls: vec![sc.foul_a, sc.foul_b],
        royalties: vec![sc.royalties_a.to_vec(), sc.royalties_b.to_vec()],
        lines: sc.lines.to_vec(),
        scoop: sc.scoop,
        points: sc.total,
        transfer_e8s: if sc.total >= 0 { amount as i64 } else { -(amount as i64) },
        fee_per_player_e8s: h.fee_e8s,
        deals: h.deals.clone(),
        fantasy_next: fantasy_next.to_vec(),
    };
    HANDS.with(|m| m.borrow_mut().insert(h.id, record));
    for p in &players {
        PLAYER_HANDS.with(|m| m.borrow_mut().insert(format!("{}:{:020}", p.to_text(), h.id), h.id));
    }
    update_totals(|x| x.hands += 1);
    touch_day(time(), |d| d.hands += 1);
    t.last_hand_id = Some(h.id);
    t.hands_played += 1;
    t.button = 1 - t.button;

    // Короткий стек: докупка до бай-ина с баланса, иначе — встать.
    let min = s.min_stack_points.saturating_mul(t.stake_e8s);
    let buyin = s.buyin_points.saturating_mul(t.stake_e8s);
    for seat in t.seats.iter_mut().flatten() {
        if seat.stack_e8s < min {
            let need = buyin - seat.stack_e8s;
            let have = balance(seat.player);
            if have >= need {
                set_balance(seat.player, have - need);
                seat.stack_e8s = buyin;
            } else {
                seat.leave = true;
            }
        }
    }
    if s.paused || t.seats.iter().flatten().any(|x| x.leave) {
        close_table(t);
        return;
    }
    let delay = Duration::from_secs(s.between_hands_secs);
    t.next_hand_at = Some(time() + delay.as_nanos() as u64);
    save(&t);
    schedule(t.id, delay);
}

// ───────────────────────────── Плата → банк времени ─────────────────────────────

/// Переслать накопленную плату на счёт «Операционные расходы» ядра.
async fn forward_fees() -> Result<Forward, String> {
    let cfg = config();
    let core = core_id().ok_or("Ядро не настроено")?;
    let ledger = ledger()?;
    let fee = cfg.settings.ledger_fee_e8s;
    if FORWARDING.with(|f| std::mem::replace(&mut *f.borrow_mut(), true)) {
        return Err("Пересылка уже идёт".into());
    }
    struct Reset;
    impl Drop for Reset {
        fn drop(&mut self) {
            FORWARDING.with(|f| *f.borrow_mut() = false);
        }
    }
    let _reset = Reset;
    let amount = totals().fees_pending_e8s;
    if amount <= fee {
        return Err("Пока нечего пересылать".into());
    }
    update_totals(|t| t.fees_pending_e8s -= amount);
    let arg = TransferArg {
        from_subaccount: None,
        to: Account { owner: core, subaccount: Some(OPEX_SUBACCOUNT) },
        amount: Nat::from(amount - fee),
        fee: Some(Nat::from(fee)),
        memo: None,
        created_at_time: Some(time()),
    };
    let _call = CallGuard::new();
    let resp = Call::unbounded_wait(ledger, "icrc1_transfer").with_arg(arg).await;
    match resp.map(|r| r.candid::<Result<Nat, TransferError>>()) {
        Ok(Ok(Ok(block))) => {
            let f = Forward {
                at: time(),
                amount_e8s: amount - fee,
                ledger_fee_e8s: fee,
                block_index: u64::try_from(block.0).unwrap_or(u64::MAX),
            };
            let mut n = 0;
            update_totals(|t| {
                t.last_forward_at = time();
                t.fees_forwarded_e8s += amount - fee;
                t.forward_ledger_fees_e8s += fee;
                n = t.forwards;
                t.forwards += 1;
            });
            FORWARDS.with(|m| m.borrow_mut().insert(n, f.clone()));
            Ok(f)
        }
        Ok(Err(e)) => {
            update_totals(|t| t.unresolved_e8s += amount);
            Err(format!("Исход пересылки неизвестен, требуется сверка: {e:?}"))
        }
        Ok(Ok(Err(e))) => {
            update_totals(|t| t.fees_pending_e8s += amount);
            Err(format!("Леджер отклонил пересылку: {e:?}"))
        }
        Err(e) => {
            update_totals(|t| t.fees_pending_e8s += amount);
            Err(format!("Леджер недоступен: {e:?}"))
        }
    }
}

#[update]
async fn owner_forward_fees() -> Result<Forward, String> {
    require_owner()?;
    forward_fees().await
}

#[update]
fn owner_set_settings(s: Settings) -> Result<(), String> {
    require_owner()?;
    if s.fee_per_player_e8s > MAX_FEE_PER_PLAYER_E8S {
        return Err(format!("Плата не может быть больше {} TIME", e8s_text(MAX_FEE_PER_PLAYER_E8S)));
    }
    if s.stakes_e8s.is_empty() || s.stakes_e8s.contains(&0) || s.stakes_e8s.len() > 10 {
        return Err("Ставки: от 1 до 10 значений больше нуля".into());
    }
    if s.buyin_points < 20 || s.min_stack_points == 0 || s.min_stack_points > s.buyin_points {
        return Err("Бай-ин не меньше 20 очков; минимальный стек — от 1 до бай-ина".into());
    }
    if s.history_days < 7 || s.forward_interval_secs < 3_600 {
        return Err("История — не меньше 7 дней; пересылка — не чаще раза в час".into());
    }
    if s.move_secs < 5 || s.fantasy_move_secs < s.move_secs || s.max_missed == 0 {
        return Err("Время хода не меньше 5 секунд; на фэнтезиленд — не меньше обычного".into());
    }
    update_config(|c| c.settings = s);
    Ok(())
}

// ───────────────────────────── Чтение ─────────────────────────────

fn seat_view(t: &Table, i: usize, viewer: Principal) -> Option<SeatView> {
    let seat = t.seats[i].as_ref()?;
    let me = seat.player == viewer;
    let (board, hidden, placed, fantasy, street, pending, count, discards, deadline, bank) = match &t.hand {
        Some(h) => {
            let hide = !me && h.fantasy[i];
            (
                if hide { BoardView::default() } else { BoardView::from(&h.boards[i]) },
                hide,
                h.boards[i].len() as u32,
                h.fantasy[i],
                h.street[i],
                if me { h.pending[i].as_ref().map(|v| v.iter().map(|c| c.0).collect()).unwrap_or_default() } else { vec![] },
                h.pending[i].as_ref().map_or(0, |v| v.len() as u32),
                if me { h.discards[i].iter().map(|c| c.0).collect() } else { vec![] },
                h.deadline[i],
                h.bank_ns[i],
            )
        }
        None => (BoardView::default(), false, 0, false, 0, vec![], 0, vec![], None, 0),
    };
    Some(SeatView {
        player: seat.player,
        is_me: me,
        stack_e8s: seat.stack_e8s,
        board,
        board_hidden: hidden,
        cards_placed: placed,
        fantasy,
        street,
        pending,
        pending_count: count,
        my_discards: discards,
        to_act: count > 0,
        deadline_ns: deadline,
        bank_ns: bank,
        missed: seat.missed,
        leaving: seat.leave,
        fantasy_next: seat.fantasy_next,
    })
}

fn view_for(id: u64, viewer: Principal) -> Option<TableView> {
    let t = load(id)?;
    let my_seat = seat_of(&t, viewer);
    let s = settings();
    let discard_now = match (&t.hand, my_seat) {
        (Some(h), Some(i)) if h.pending[i].is_some() => ofc::street_deal(h.street[i], h.fantasy[i]).1 as u32,
        _ => 0,
    };
    Some(TableView {
        id: t.id,
        stake_e8s: t.stake_e8s,
        private_code: if my_seat.is_some() { t.private_code.clone() } else { None },
        status: format!("{:?}", t.status),
        my_seat: my_seat.map(|x| x as u8),
        button: t.button,
        seats: (0..2).map(|i| seat_view(&t, i, viewer)).collect(),
        hand_id: t.hand.as_ref().map(|h| h.id),
        discard_now,
        next_hand_at: t.next_hand_at,
        last_hand: t.last_hand_id.and_then(|h| HANDS.with(|m| m.borrow().get(&h))),
        fee_per_player_e8s: s.fee_per_player_e8s,
        buyin_points: s.buyin_points,
        server_time_ns: time(),
    })
}

/// Мой стол (или ничего, если я не за столом).
#[query]
fn get_my_table() -> Option<TableView> {
    let p = msg_caller();
    table_of(p).and_then(|id| view_for(id, p))
}

#[query]
fn get_lobby() -> LobbyView {
    let p = msg_caller();
    let now = time();
    LobbyView {
        balance_e8s: balance(p),
        table_id: table_of(p),
        settings: settings(),
        waiting: WAITING.with(|w| w.borrow().iter().map(|e| (*e.key(), e.value())).collect()),
        tables_playing: TABLES.with(|t| t.borrow().iter().filter(|e| e.value().status == TableStatus::Playing).count() as u64),
        verified: VERIFIED.with(|v| v.borrow().get(&p).map(|t| now.saturating_sub(*t) < VERIFIED_CACHE_NS)).filter(|x| *x),
    }
}

/// Завершённая раздача — публично, с семенами для проверки.
#[query]
fn get_hand(id: u64) -> Option<HandRecord> {
    HANDS.with(|m| m.borrow().get(&id))
}

#[query]
fn get_my_hands(offset: u64, limit: u64) -> Vec<HandRecord> {
    let prefix = format!("{}:", msg_caller().to_text());
    let limit = limit.min(50) as usize;
    let ids: Vec<u64> = PLAYER_HANDS.with(|m| {
        m.borrow()
            .range(prefix.clone()..)
            .take_while(|e| e.key().starts_with(&prefix))
            .map(|e| e.value())
            .collect()
    });
    ids.into_iter().rev().skip(offset as usize).take(limit).filter_map(|id| HANDS.with(|m| m.borrow().get(&id))).collect()
}

/// Статистика для «Банка времени → Операционные расходы».
#[query]
fn get_game_stats() -> GameStats {
    let days: Vec<DayStats> = DAYS.with(|d| d.borrow().iter().rev().take(DAYS_RESPONSE).map(|e| e.value()).collect());
    let forwards: Vec<Forward> = FORWARDS.with(|f| f.borrow().iter().rev().take(50).map(|e| e.value()).collect());
    let (stacks, active) = TABLES.with(|t| {
        t.borrow().iter().fold((0u64, 0u64), |(s, a), e| {
            let t = e.value();
            (s + t.seats.iter().flatten().map(|x| x.stack_e8s).sum::<u64>(), a + u64::from(t.status == TableStatus::Playing))
        })
    });
    let (balances, players) = BALANCES.with(|b| b.borrow().iter().fold((0u64, 0u64), |(s, n), e| (s + e.value(), n + 1)));
    GameStats {
        totals: totals(),
        days,
        forwards,
        cycles_balance: canister_cycle_balance(),
        balances_e8s: balances,
        stacks_e8s: stacks,
        players,
        tables_active: active,
        settings: settings(),
        core: core_id(),
        ledger: ledger_id(),
        server_time_ns: time(),
    }
}

#[query]
fn is_owner() -> bool {
    msg_caller() == config().owner
}

ic_cdk::export_candid!();

#[cfg(test)]
mod tests {
    use super::*;

    fn p(n: u8) -> Principal {
        Principal::self_authenticating([n])
    }

    fn table(fantasy: [bool; 2]) -> Table {
        let seat = |n| Some(Seat { player: p(n), stack_e8s: 1, missed: 0, leave: false, fantasy_next: false });
        Table {
            id: 1,
            stake_e8s: 1,
            private_code: None,
            created_at: 0,
            status: TableStatus::Playing,
            seats: [seat(1), seat(2)],
            button: 0,
            hands_played: 0,
            hand: Some(HandState {
                id: 0,
                started_at: 0,
                boards: [Board::default(), Board::default()],
                discards: [vec![], vec![]],
                fantasy,
                street: [0; 2],
                pending: [None, None],
                dealt_at: [0; 2],
                deadline: [None, None],
                bank_ns: [0; 2],
                dealt: vec![],
                deals: vec![],
                dealing: false,
                fee_e8s: 0,
            }),
            next_hand_at: None,
            last_hand_id: None,
        }
    }

    #[test]
    fn turn_order_without_fantasyland() {
        let mut t = table([false, false]);
        // Кнопка у места 0 → первым ходит место 1.
        assert_eq!(seats_to_deal(&t, t.hand.as_ref().unwrap()), vec![1]);
        let h = t.hand.as_mut().unwrap();
        h.pending[1] = Some(vec![Card(0)]);
        assert!(seats_to_deal(&t, t.hand.as_ref().unwrap()).is_empty(), "пока место 1 держит карты, месту 0 не сдаём");
        let h = t.hand.as_mut().unwrap();
        h.pending[1] = None;
        h.street[1] = 1;
        assert_eq!(seats_to_deal(&t, t.hand.as_ref().unwrap()), vec![0]);
    }

    #[test]
    fn fantasyland_is_dealt_at_once_and_hidden_from_opponent() {
        let mut t = table([true, false]);
        assert_eq!(seats_to_deal(&t, t.hand.as_ref().unwrap()), vec![0, 1], "фэнтезиленд и первый ход — сразу");
        let h = t.hand.as_mut().unwrap();
        h.pending[0] = Some((0..14).map(Card).collect());
        h.boards[0].place(&[(Card(20), ofc::Row::Bottom)]).unwrap();
        let mine = seat_view(&t, 0, p(1)).unwrap();
        assert_eq!(mine.pending.len(), 14);
        assert_eq!(mine.board.bottom, vec![20]);
        let theirs = seat_view(&t, 0, p(2)).unwrap();
        assert!(theirs.board_hidden && theirs.board.bottom.is_empty(), "раскладка фэнтезиленда скрыта до конца");
        assert!(theirs.pending.is_empty() && theirs.pending_count == 14, "чужие карты — только числом");
        assert_eq!(ofc::street_deal(0, true), (14, 1));
    }
}
