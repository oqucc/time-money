//! ВРЕМЯ ДЕНЬГИ — монетарное ядро (прототип v0).
//!
//! Модули ядра в одной канистре (разделение на канистры — когда появится реальная
//! верификация World ID с проверкой zk-доказательств):
//! - генезис времени с ленивым начислением через накопительный индекс;
//! - лимит накопления до верификации (30 дней);
//! - регулятор множителя k по рыночной цене и индексу корзины;
//! - оракул минимальных корзин (медиана стран → USD → SMA за 50 дней);
//! - реестр верификации (в прототипе — заглушка: отметку ставит администратор);
//! - выпуск TIME в стандартный ICRC-леджер DFINITY (эта канистра — minting account).
//!
//! Все данные — в stable memory (`ic-stable-structures`), `pre_upgrade` не нужен.

pub mod math;
pub mod types;
pub mod xrc;

use candid::{Nat, Principal};
use ic_cdk::api::{msg_caller, time};
use ic_cdk::call::Call;
use ic_cdk::{init, post_upgrade, pre_upgrade, query, update};
use ic_stable_structures::memory_manager::{MemoryId, MemoryManager, VirtualMemory};
use ic_stable_structures::{DefaultMemoryImpl, StableBTreeMap, StableCell};
use icrc_ledger_types::icrc1::account::Account;
use icrc_ledger_types::icrc1::transfer::{Memo, TransferArg, TransferError};
use icrc_ledger_types::icrc2::transfer_from::{TransferFromArgs, TransferFromError};
use math::*;
use std::cell::RefCell;
use std::collections::BTreeSet;
use std::time::Duration;
use types::*;

type Memory = VirtualMemory<DefaultMemoryImpl>;

const SCHEMA_VERSION: u32 = 3;
const MAX_COUNTRIES: u64 = 32;
const MAX_ADMINS: usize = 10;
const HISTORY_RESPONSE_DAYS: u64 = 120;
const TIMER_PERIOD: Duration = Duration::from_secs(3_600);
/// Курс из XRC считается свежим неделю: дольше — нужен повторный запрос.
const FX_MAX_AGE_NS: u64 = 7 * 86_400 * NS_PER_SEC;
/// Автообновление курсов таймером — раз в сутки (форекс у XRC дневной).
const FX_AUTO_INTERVAL_NS: u64 = 20 * 3_600 * NS_PER_SEC;
/// Ручное обновление не чаще раза в минуту: каждый запрос к XRC стоит циклов.
const FX_MANUAL_COOLDOWN_NS: u64 = 60 * NS_PER_SEC;
const FX_MAX_CURRENCIES: usize = 32;

// Каждой структуре — свой MemoryId. НИКОГДА не переиспользовать номера.
const MEM_CONFIG: MemoryId = MemoryId::new(0);
const MEM_USERS: MemoryId = MemoryId::new(1);
const MEM_NULLIFIERS: MemoryId = MemoryId::new(2);
const MEM_SEGMENTS: MemoryId = MemoryId::new(3);
const MEM_MARKET: MemoryId = MemoryId::new(4);
const MEM_REGULATOR: MemoryId = MemoryId::new(5);
const MEM_TOTALS: MemoryId = MemoryId::new(6);
const MEM_COUNTRIES: MemoryId = MemoryId::new(7);
const MEM_ORACLE_HISTORY: MemoryId = MemoryId::new(8);
const MEM_FX: MemoryId = MemoryId::new(9);
const MEM_OPEX: MemoryId = MemoryId::new(10);

thread_local! {
    static MM: RefCell<MemoryManager<DefaultMemoryImpl>> =
        RefCell::new(MemoryManager::init(DefaultMemoryImpl::default()));

    static CONFIG: RefCell<StableCell<Config, Memory>> = RefCell::new(StableCell::init(
        mem(MEM_CONFIG),
        Config {
            schema_version: SCHEMA_VERSION,
            owner: Principal::anonymous(),
            admins: vec![],
            ledger: None,
            params: Params::default(),
            xrc: None,
            savings_terms: default_savings_terms(),
        },
    ));
    static USERS: RefCell<StableBTreeMap<StoredPrincipal, User, Memory>> =
        RefCell::new(StableBTreeMap::init(mem(MEM_USERS)));
    /// «провайдер:nullifier» → principal. Nullifier сжигается навсегда.
    static NULLIFIERS: RefCell<StableBTreeMap<String, StoredPrincipal, Memory>> =
        RefCell::new(StableBTreeMap::init(mem(MEM_NULLIFIERS)));
    /// Отрезки k(t), ключ — начало отрезка (нс).
    static SEGMENTS: RefCell<StableBTreeMap<u64, Segment, Memory>> =
        RefCell::new(StableBTreeMap::init(mem(MEM_SEGMENTS)));
    static MARKET: RefCell<StableCell<MarketPrice, Memory>> =
        RefCell::new(StableCell::init(mem(MEM_MARKET), MarketPrice::default()));
    static REGULATOR: RefCell<StableCell<RegulatorState, Memory>> =
        RefCell::new(StableCell::init(mem(MEM_REGULATOR), RegulatorState::default()));
    static TOTALS: RefCell<StableCell<Totals, Memory>> =
        RefCell::new(StableCell::init(mem(MEM_TOTALS), Totals::default()));
    static COUNTRIES: RefCell<StableBTreeMap<String, Country, Memory>> =
        RefCell::new(StableBTreeMap::init(mem(MEM_COUNTRIES)));
    /// День от эпохи → медиана корзин (micro-USD/мес).
    static ORACLE_HISTORY: RefCell<StableBTreeMap<u64, u64, Memory>> =
        RefCell::new(StableBTreeMap::init(mem(MEM_ORACLE_HISTORY)));
    /// Журнал расходов «Операционных расходов»: номер → запись.
    static OPEX_JOURNAL: RefCell<StableBTreeMap<u64, OpexSpend, Memory>> =
        RefCell::new(StableBTreeMap::init(mem(MEM_OPEX)));
    /// Валюта → последний курс из XRC.
    static FX_RATES: RefCell<StableBTreeMap<String, FxRate, Memory>> =
        RefCell::new(StableBTreeMap::init(mem(MEM_FX)));

    // ── Состояние в heap: сбрасывается при обновлении, это допустимо ──
    /// Пользователи с незавершённым выпуском (защита от реентерабельности).
    static IN_FLIGHT: RefCell<BTreeSet<Principal>> = const { RefCell::new(BTreeSet::new()) };
    /// (час от эпохи, число регистраций в этом часе).
    static REG_WINDOW: RefCell<(u64, u32)> = const { RefCell::new((0, 0)) };
    /// Идёт обновление курсов (не запускать второе параллельно).
    static FX_BUSY: RefCell<bool> = const { RefCell::new(false) };
    /// Идёт оплата из операционных расходов.
    static OPEX_BUSY: RefCell<bool> = const { RefCell::new(false) };
    /// Когда последний раз запускали обновление курсов (нс).
    static FX_LAST_RUN: RefCell<u64> = const { RefCell::new(0) };
}

fn mem(id: MemoryId) -> Memory {
    MM.with(|m| m.borrow().get(id))
}

// ───────────────────────────── Доступ к состоянию ─────────────────────────────

fn config() -> Config {
    CONFIG.with(|c| c.borrow().get().clone())
}
fn params() -> Params {
    config().params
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
fn get_user(p: Principal) -> Option<User> {
    USERS.with(|u| u.borrow().get(&StoredPrincipal(p)))
}
fn put_user(p: Principal, user: User) {
    USERS.with(|u| u.borrow_mut().insert(StoredPrincipal(p), user));
}

fn ledger_id() -> Option<Principal> {
    if let Some(l) = config().ledger {
        return Some(l);
    }
    const VAR: &str = "PUBLIC_CANISTER_ID:ledger";
    if ic_cdk::api::env_var_name_exists(VAR) {
        Principal::from_text(ic_cdk::api::env_var_value(VAR)).ok()
    } else {
        None
    }
}

// ───────────────────────────── Права доступа ─────────────────────────────

fn require_authenticated() -> Result<(), String> {
    if msg_caller() == Principal::anonymous() {
        return Err("Требуется вход через Internet Identity".into());
    }
    Ok(())
}

fn is_owner(p: &Principal) -> bool {
    *p != Principal::anonymous() && config().owner == *p
}

fn is_admin(p: &Principal) -> bool {
    let cfg = config();
    *p != Principal::anonymous() && (cfg.owner == *p || cfg.admins.contains(p))
}

fn require_owner() -> Result<(), String> {
    require_authenticated()?;
    if !is_owner(&msg_caller()) {
        return Err("Только владелец".into());
    }
    Ok(())
}

fn require_admin() -> Result<(), String> {
    require_authenticated()?;
    if !is_admin(&msg_caller()) {
        return Err("Только администратор".into());
    }
    Ok(())
}

/// Блокировка на время выпуска: второй claim того же пользователя отклоняется,
/// пока первый ждёт ответа леджера. `Drop` снимает блокировку даже при trap в callback.
struct CallerGuard(Principal);
impl CallerGuard {
    fn new(p: Principal) -> Result<Self, String> {
        IN_FLIGHT.with(|s| {
            if !s.borrow_mut().insert(p) {
                return Err("Предыдущий запрос ещё обрабатывается".into());
            }
            Ok(CallerGuard(p))
        })
    }
}
impl Drop for CallerGuard {
    fn drop(&mut self) {
        IN_FLIGHT.with(|s| {
            s.borrow_mut().remove(&self.0);
        });
    }
}

// ───────────────────────────── Индекс начисления ─────────────────────────────

fn current_segment() -> SegmentMath {
    SEGMENTS.with(|s| {
        s.borrow()
            .last_key_value()
            .map(|(_, v)| v.into())
            .expect("segments initialized in init")
    })
}

fn segment_at(t: u64) -> SegmentMath {
    SEGMENTS.with(|s| {
        let s = s.borrow();
        s.iter_from_prev_key(&t.saturating_add(1))
            .next()
            .map(|e| e.value().into())
            .or_else(|| s.first_key_value().map(|(_, v)| v.into()))
            .expect("segments initialized in init")
    })
}

fn indices_at(t: u64) -> (u128, u128) {
    let seg = segment_at(t);
    seg.indices_at(t.max(seg.start_ns))
}

/// Начисление за [from, to): (пользователю, казне), e8s.
fn accrual_between(from: u64, to: u64) -> (u64, u64) {
    if to <= from {
        return (0, 0);
    }
    let (a0, t0) = indices_at(from);
    let (a1, t1) = indices_at(to);
    (index_delta_to_e8s(a0, a1), index_delta_to_e8s(t0, t1))
}

fn push_segment(now: u64, new_k: u64) {
    let next = current_segment().next(now, new_k);
    SEGMENTS.with(|s| s.borrow_mut().insert(now, next.into()));
}

/// Итог учёта начисления пользователя: что изменить в общих счётчиках.
#[derive(Default)]
struct Settled {
    /// В казну: доля банка в генезисе + пожертвования.
    treasury: u64,
    /// Из них пожертвовано человеком.
    donated: u64,
    /// Выплачено из «Накоплений».
    dripped: u64,
}

fn ppm_of(v: u64, ppm: u64) -> u64 {
    (v as u128 * ppm as u128 / PPM as u128) as u64
}

/// Учесть начисление пользователя до `now`: генезис (с лимитом до верификации)
/// и выплаты «Накоплений»; доля пожертвования уходит в казну.
/// Изменяет только `user`; общие счётчики меняет `commit`.
fn settle(user: &mut User, now: u64, cap_ns: u64) -> Settled {
    let mut out = Settled::default();
    let end = accrual_window_end(now, user.registered_at, user.verified_at.is_some(), cap_ns);
    let mut incoming = 0u64;
    if end > user.settled_until {
        let (du, dt) = accrual_between(user.settled_until, end);
        incoming += du;
        out.treasury += dt;
        user.settled_until = end;
    }
    for sv in user.savings.iter_mut() {
        let owed = sv.owed_at(now);
        let d = owed.saturating_sub(sv.paid_e8s);
        sv.paid_e8s = owed.max(sv.paid_e8s);
        out.dripped += d;
    }
    user.savings.retain(|sv| sv.paid_e8s < sv.total());
    incoming += out.dripped;
    let donated = ppm_of(incoming, user.donation_ppm);
    user.pending_e8s = user.pending_e8s.saturating_add(incoming - donated);
    user.donated_e8s = user.donated_e8s.saturating_add(donated);
    out.treasury += donated;
    out.donated = donated;
    out
}

/// Применить итог учёта к общим счётчикам (только для сохраняемого учёта).
fn commit(s: &Settled) {
    update_totals(|t| {
        t.treasury_e8s = t.treasury_e8s.saturating_add(s.treasury);
        t.donated_e8s = t.donated_e8s.saturating_add(s.donated);
        t.savings_outstanding_e8s = t.savings_outstanding_e8s.saturating_sub(s.dripped);
    });
}

// ───────────────────────────── Жизненный цикл ─────────────────────────────

fn start_timer() {
    ic_cdk_timers::set_timer_interval(TIMER_PERIOD, || async {
        // Сначала свежие курсы для сохранённых стран (раз в сутки), потом шаг
        // регулятора — чтобы медиана корзин считалась по сегодняшним курсам.
        let now = time();
        let stale: Vec<String> = fx_currencies_in_use()
            .into_iter()
            .filter(|cur| fx_get(cur).is_none_or(|r| now.saturating_sub(r.fetched_at) >= FX_AUTO_INTERVAL_NS))
            .collect();
        if !stale.is_empty() {
            let _ = refresh_fx(stale).await;
        }
        // Шаг регулятора не чаще tick_interval_secs; ошибка «рано» — норма.
        let _ = regulator_tick(time(), false);
    });
}

#[init]
fn init(args: Option<InitArgs>) {
    let args = args.unwrap_or_default();
    let owner = args.owner.unwrap_or_else(msg_caller);
    if owner == Principal::anonymous() {
        // Анонимный владелец = канистрой никто не управляет. Деплой с anonymous
        // identity должен падать сразу, а не тихо оставлять ядро без хозяина.
        ic_cdk::trap("Владелец не может быть анонимным: деплойте именованной identity или передайте owner");
    }
    update_config(|c| {
        c.schema_version = SCHEMA_VERSION;
        c.owner = owner;
        c.ledger = args.ledger;
    });
    let now = time();
    SEGMENTS.with(|s| {
        if s.borrow().is_empty() {
            s.borrow_mut().insert(now, Segment { start_ns: now, a_start: 0, t_start: 0, k_ppm: params().k_max_ppm });
        }
    });
    start_timer();
}

/// Обновление посреди исходящего вызова опасно: ответ придёт в новый код, а
/// продолжение старого (например, сага выдачи TIME) потеряется — сумма застрянет
/// «в процессе». Поэтому, пока идут вызовы, обновление отклоняется: выкладку
/// достаточно повторить через минуту. Все наши вызовы завершаются за конечное время.
#[pre_upgrade]
fn pre_upgrade() {
    let claims = IN_FLIGHT.with(|f| f.borrow().len());
    let fx = FX_BUSY.with(|b| *b.borrow()) || OPEX_BUSY.with(|b| *b.borrow());
    if claims > 0 || fx {
        ic_cdk::trap(format!(
            "Обновление отложено: идут исходящие вызовы (выдач TIME: {claims}, курсы: {fx}). Повторите через минуту"
        ));
    }
}

#[post_upgrade]
fn post_upgrade(args: Option<InitArgs>) {
    // Данные уже в stable memory. Аргументы при обновлении меняют только ID леджера,
    // если он передан явно; владелец при обновлении не меняется.
    if let Some(InitArgs { ledger: Some(l), .. }) = args {
        update_config(|c| c.ledger = Some(l));
    }
    migrate();
    start_timer();
}

/// Миграции хранимой конфигурации между версиями схемы. Каждая — один раз.
fn migrate() {
    let from = config().schema_version;
    if from < 2 {
        // 30.11.2026, решение основателя: скорость 1–99%, шаг без ограничения,
        // минимум 4 страны, допустимый скачок корзины 100%.
        update_config(|c| {
            c.params.k_min_ppm = 10_000;
            c.params.k_max_ppm = 990_000;
            c.params.max_step_ppm = PPM;
            c.params.min_countries = 4;
            c.params.max_basket_jump_ppm = PPM;
        });
    }
    if from < 3 {
        // 30.11.2026, решение основателя: потолок скорости «на руки» 0,8 (20% — банку
        // времени), «Накопление» с таблицей бонусов. Скорость выше потолка — сразу вниз.
        update_config(|c| {
            c.params.k_max_ppm = 800_000;
            c.savings_terms = default_savings_terms();
        });
        let k = current_segment().k_ppm;
        if k > 800_000 {
            push_segment(time(), 800_000);
        }
    }
    update_config(|c| c.schema_version = SCHEMA_VERSION);
}

// ───────────────────────────── Пользователь ─────────────────────────────

#[update(guard = "require_authenticated")]
fn register() -> Result<MeView, String> {
    let caller = msg_caller();
    let now = time();
    if get_user(caller).is_none() {
        let limit = params().registrations_per_hour;
        let hour = now / NS_PER_HOUR;
        REG_WINDOW.with(|w| {
            let mut w = w.borrow_mut();
            if w.0 != hour {
                *w = (hour, 0);
            }
            if w.1 >= limit {
                return Err("Слишком много регистраций, попробуйте позже".to_string());
            }
            w.1 += 1;
            Ok(())
        })?;
        put_user(
            caller,
            User {
                registered_at: now,
                verified_at: None,
                provider: None,
                settled_until: now,
                pending_e8s: 0,
                claimed_e8s: 0,
                claims: 0,
                donation_ppm: 0,
                donated_e8s: 0,
                savings: vec![],
            },
        );
        update_totals(|t| t.users += 1);
    }
    Ok(me_view(caller, now))
}

fn me_view(p: Principal, now: u64) -> MeView {
    let cap = params().preverify_cap_secs * NS_PER_SEC;
    let k = current_segment().k_ppm;
    match get_user(p) {
        None => MeView {
            principal: p,
            registered: false,
            registered_at: None,
            verified: false,
            verified_at: None,
            provider: None,
            accrued_e8s: 0,
            claimable_e8s: 0,
            claimed_e8s: 0,
            claims: 0,
            rate_e8s_per_hour: 0,
            accrual_stops_at: None,
            server_time_ns: now,
            donation_ppm: 0,
            donated_e8s: 0,
            savings: vec![],
            savings_rate_e8s_per_hour: 0,
        },
        Some(mut u) => {
            let verified = u.verified_at.is_some();
            settle(&mut u, now, cap); // только для расчёта, не сохраняется
            let savings: Vec<SavingView> = u
                .savings
                .iter()
                .map(|sv| SavingView { saving: sv.clone(), rate_e8s_per_hour: saving_rate(sv) })
                .collect();
            let savings_rate: u64 = savings.iter().map(|v| v.rate_e8s_per_hour).sum();
            let genesis_rate = if verified || u.registered_at.saturating_add(cap) > now { k * E8S_PER_TIME / PPM } else { 0 };
            let stops_at = (!verified).then(|| u.registered_at.saturating_add(cap));
            let active = verified || stops_at.is_some_and(|s| now < s);
            MeView {
                principal: p,
                registered: true,
                registered_at: Some(u.registered_at),
                verified,
                verified_at: u.verified_at,
                provider: u.provider.clone(),
                accrued_e8s: u.pending_e8s,
                claimable_e8s: if verified { u.pending_e8s } else { 0 },
                claimed_e8s: u.claimed_e8s,
                claims: u.claims,
                // Чистая скорость: генезис + «Накопления», минус пожертвование.
                rate_e8s_per_hour: if active { ppm_of(genesis_rate + savings_rate, PPM - u.donation_ppm) } else { 0 },
                accrual_stops_at: stops_at,
                server_time_ns: now,
                donation_ppm: u.donation_ppm,
                donated_e8s: u.donated_e8s,
                savings,
                savings_rate_e8s_per_hour: savings_rate,
            }
        }
    }
}

#[query]
fn get_me() -> MeView {
    me_view(msg_caller(), time())
}

/// Выпустить накопленное время в леджер.
///
/// Порядок (saga): учесть начисление → списать pending ДО await → выпуск →
/// при отказе леджера вернуть pending. Ответ леджера с неизвестным исходом
/// (ошибка декодирования) НЕ компенсируется, а уходит в сверку: двойной выпуск
/// хуже задержки.
#[update(guard = "require_authenticated")]
async fn claim() -> Result<ClaimOk, String> {
    let caller = msg_caller();
    let _guard = CallerGuard::new(caller)?;
    let now = time();
    let ledger = ledger_id().ok_or("Леджер не настроен")?;
    let cap = params().preverify_cap_secs * NS_PER_SEC;

    let mut user = get_user(caller).ok_or("Сначала зарегистрируйтесь")?;
    if user.verified_at.is_none() {
        return Err("Накопленное время разблокируется после верификации".into());
    }
    let settled = settle(&mut user, now, cap);
    commit(&settled);
    let amount = user.pending_e8s;
    if amount == 0 {
        put_user(caller, user);
        return Err("Пока нечего получать".into());
    }
    user.pending_e8s = 0;
    put_user(caller, user);
    let seq = {
        let mut seq = 0;
        update_totals(|t| {
            t.in_flight_e8s = t.in_flight_e8s.saturating_add(amount);
            t.claim_seq += 1;
            seq = t.claim_seq;
        });
        seq
    };

    let arg = TransferArg {
        from_subaccount: None,
        to: Account { owner: caller, subaccount: None },
        amount: Nat::from(amount),
        fee: None, // выпуск из minting account — без комиссии
        memo: Some(Memo::from(seq)),
        created_at_time: Some(now),
    };
    // Леджер — наша доверенная канистра: unbounded wait гарантирует ответ.
    let response = Call::unbounded_wait(ledger, "icrc1_transfer").with_arg(arg).await;

    // ── callback: никаких trap ниже этой строки ──
    let outcome: Result<Nat, (String, bool)> = match response {
        // Вызов отклонён — леджер его не выполнил: безопасно вернуть.
        Err(e) => Err((format!("Леджер недоступен: {e:?}"), true)),
        Ok(r) => match r.candid::<Result<Nat, TransferError>>() {
            Ok(Ok(block)) => Ok(block),
            Ok(Err(e)) => Err((format!("Леджер отклонил выпуск: {e:?}"), true)),
            Err(e) => Err((format!("Исход выпуска неизвестен, требуется сверка: {e:?}"), false)),
        },
    };
    let mut user = get_user(caller).unwrap_or_else(|| unreachable_user(now));
    match outcome {
        Ok(block_index) => {
            user.claimed_e8s = user.claimed_e8s.saturating_add(amount);
            user.claims = user.claims.saturating_add(1);
            put_user(caller, user);
            update_totals(|t| {
                t.in_flight_e8s = t.in_flight_e8s.saturating_sub(amount);
                t.minted_e8s = t.minted_e8s.saturating_add(amount);
            });
            Ok(ClaimOk { amount_e8s: amount, block_index })
        }
        Err((msg, compensate)) => {
            if compensate {
                user.pending_e8s = user.pending_e8s.saturating_add(amount);
                put_user(caller, user);
                update_totals(|t| t.in_flight_e8s = t.in_flight_e8s.saturating_sub(amount));
            } else {
                update_totals(|t| {
                    t.in_flight_e8s = t.in_flight_e8s.saturating_sub(amount);
                    t.unresolved_e8s = t.unresolved_e8s.saturating_add(amount);
                });
            }
            Err(msg)
        }
    }
}

/// Пользователь не может исчезнуть (удаления нет), но callback не должен паниковать.
fn unreachable_user(now: u64) -> User {
    User {
        registered_at: now,
        verified_at: None,
        provider: None,
        settled_until: now,
        pending_e8s: 0,
        claimed_e8s: 0,
        claims: 0,
        donation_ppm: 0,
        donated_e8s: 0,
        savings: vec![],
    }
}

// ───────────────────────────── Накопление и пожертвования ─────────────────────────────

/// Год «Накопления» — 365 суток (8 760 часов), как в расчётах документа.
const NS_PER_YEAR: u64 = 365 * NS_PER_DAY;
const MAX_SAVINGS: usize = 16;
/// Самый длинный срок «Накопления»: за него вкладчик получает всю банковскую долю (1 − k).
pub const SAVING_MAX_YEARS: u8 = 20;

/// Доля банковской части генезиса, которая идёт бонусом за срок: срок / 20 лет.
/// Линейно — каждый год ожидания стоит одинаково, поэтому нет выгоды «перекладывать»
/// короткие вклады вместо одного длинного (и наоборот).
pub fn saving_share_ppm(years: u8) -> Option<u64> {
    (1..=SAVING_MAX_YEARS).contains(&years).then(|| years as u64 * PPM / SAVING_MAX_YEARS as u64)
}

/// Все сроки с их долями — для статистики и интерфейса.
/// Время в обороте: всё выпущенное (и уходящее в выпуск) минус сожжённое во вкладах.
/// Именно его люди могут вложить в «Накопление» прямо сейчас.
fn circulating_e8s(t: &Totals) -> u64 {
    t.minted_e8s
        .saturating_add(t.in_flight_e8s)
        .saturating_add(t.unresolved_e8s)
        .saturating_sub(t.savings_principal_e8s)
}

/// Запас банка: какую долю вклада банк может отдать бонусом за 20 лет, даже если всё
/// время в обороте вложат на 20 лет одновременно: казна / оборот (не больше 100%).
/// Каждый вклад с бонусом не выше этой доли не уменьшает её (казна и оборот убывают
/// вместе), поэтому обещанное банк выплатит всем.
pub fn bank_cap_ppm(treasury_e8s: u64, circulating_e8s: u64) -> u64 {
    if circulating_e8s == 0 {
        return PPM;
    }
    (treasury_e8s as u128 * PPM as u128 / circulating_e8s as u128).min(PPM as u128) as u64
}

/// Доля банка за 20 лет, которую «Накопление» даёт сейчас: (1 − k), но не больше запаса банка.
fn savings_bank_share_ppm(k_ppm: u64, t: &Totals) -> u64 {
    (PPM - k_ppm.min(PPM)).min(bank_cap_ppm(t.treasury_e8s, circulating_e8s(t)))
}

fn savings_terms_auto() -> Vec<SavingsTerm> {
    (1..=SAVING_MAX_YEARS).map(|years| SavingsTerm { years, share_ppm: saving_share_ppm(years).unwrap_or(0) }).collect()
}
const MIN_SAVING_E8S: u64 = 1_000_000; // 0,01 TIME

fn saving_rate(sv: &Saving) -> u64 {
    let dur = sv.end.saturating_sub(sv.start).max(1) as u128;
    (sv.total() as u128 * NS_PER_HOUR as u128 / dur) as u64
}

/// Бонус к сумме: по таблице сроков и текущей скорости генезиса, затем пределы:
/// (1) бонусы всех «Накоплений» человека вместе не быстрее его доли банка при
///     потолке скорости (1 − k_max) — так выпуск никогда не превышает 1 TIME в час
///     на человека; (2) бонус резервируется из казны и не больше её.
fn saving_quote(user: &User, amount: u64, years: u8, now: u64) -> Result<SavingPreview, String> {
    let p = params();
    let share_ppm = saving_share_ppm(years).ok_or(format!("Срок — от 1 до {SAVING_MAX_YEARS} лет"))?;
    if amount < MIN_SAVING_E8S {
        return Err("Сумма — не меньше 0,01 TIME".into());
    }
    let k = current_segment().k_ppm;
    let t = totals();
    let full_ppm = PPM - k.min(PPM);
    let bank_ppm = savings_bank_share_ppm(k, &t);
    let of = |ppm: u64| (amount as u128 * share_ppm as u128 * ppm as u128 / (PPM as u128 * PPM as u128)) as u64;
    let nominal = of(full_ppm);
    let by_bank = of(bank_ppm);
    let dur = years as u64 * NS_PER_YEAR;
    let cap_rate = (PPM - p.k_max_ppm.min(PPM)) as u128 * E8S_PER_TIME as u128 / PPM as u128; // e8s/час
    let used_rate: u128 = user
        .savings
        .iter()
        .filter(|sv| sv.end > now)
        .map(|sv| sv.bonus_e8s as u128 * NS_PER_HOUR as u128 / sv.end.saturating_sub(sv.start).max(1) as u128)
        .sum();
    let by_cap = (cap_rate.saturating_sub(used_rate) * dur as u128 / NS_PER_HOUR as u128) as u64;
    let treasury = t.treasury_e8s;
    let mut bonus = nominal;
    let mut limited_by = None;
    if bonus > by_bank {
        bonus = by_bank;
        limited_by = Some(
            "Бонус ограничен запасом банка времени: его должно хватить, даже если всё время в обороте вложат на 20 лет"
                .to_string(),
        );
    }
    if bonus > by_cap {
        bonus = by_cap;
        limited_by = Some("Бонус ограничен вашей личной долей банка времени".to_string());
    }
    if bonus > treasury {
        bonus = treasury;
        limited_by = Some("Бонус ограничен текущим резервом банка времени".to_string());
    }
    let total = amount + bonus;
    Ok(SavingPreview {
        years,
        amount_e8s: amount,
        bonus_nominal_e8s: nominal,
        bonus_e8s: bonus,
        total_e8s: total,
        rate_e8s_per_hour: (total as u128 * NS_PER_HOUR as u128 / dur as u128) as u64,
        ends_at: now + dur,
        limited_by,
    })
}

/// Рассчитать «Накопление» без вложения: бонус, сумма, прибавка к скорости.
#[query]
fn preview_saving(amount_e8s: u64, years: u8) -> Result<SavingPreview, String> {
    let caller = msg_caller();
    let now = time();
    let mut user = get_user(caller).ok_or("Сначала зарегистрируйтесь")?;
    let cap = params().preverify_cap_secs * NS_PER_SEC;
    settle(&mut user, now, cap);
    saving_quote(&user, amount_e8s, years, now)
}

/// «Накопление»: вложить TIME из кошелька на срок. Сумма сжигается (уходит с рынка),
/// бонус резервируется из казны; вместе они выплачиваются равномерно за срок через
/// обычное «Получить накопленное». Досрочного выхода нет.
/// Перед вызовом кошелёк разрешает ядру списание суммы (`icrc2_approve`).
#[update(guard = "require_authenticated")]
async fn open_saving(amount_e8s: u64, years: u8) -> Result<SavingView, String> {
    let caller = msg_caller();
    let _guard = CallerGuard::new(caller)?;
    let ledger = ledger_id().ok_or("Леджер не настроен")?;
    let user = get_user(caller).ok_or("Сначала зарегистрируйтесь")?;
    if user.verified_at.is_none() {
        return Err("«Накопление» доступно после подтверждения".into());
    }
    if user.savings.len() >= MAX_SAVINGS {
        return Err(format!("Не больше {MAX_SAVINGS} действующих «Накоплений»"));
    }
    saving_quote(&user, amount_e8s, years, time())?; // проверить срок и сумму до сжигания

    // Сжигание: перевод с кошелька человека на счёт выпуска (minting account).
    let arg = TransferFromArgs {
        spender_subaccount: None,
        from: Account { owner: caller, subaccount: None },
        to: Account { owner: ic_cdk::api::canister_self(), subaccount: None },
        amount: Nat::from(amount_e8s),
        fee: None,
        memo: None,
        created_at_time: Some(time()),
    };
    let response = Call::unbounded_wait(ledger, "icrc2_transfer_from").with_arg(arg).await;
    // ── callback: никаких trap ниже этой строки ──
    let burned = match response {
        Err(e) => return Err(format!("Леджер недоступен: {e:?}")),
        Ok(r) => match r.candid::<Result<Nat, TransferFromError>>() {
            Ok(Ok(_)) => amount_e8s,
            Ok(Err(TransferFromError::InsufficientAllowance { .. })) => {
                return Err("Кошелёк не разрешил списание этой суммы".into())
            }
            Ok(Err(TransferFromError::InsufficientFunds { .. })) => return Err("В кошельке недостаточно TIME".into()),
            Ok(Err(e)) => return Err(format!("Леджер отклонил вложение: {e:?}")),
            Err(e) => {
                update_totals(|t| t.unresolved_e8s = t.unresolved_e8s.saturating_add(amount_e8s));
                return Err(format!("Исход вложения неизвестен, требуется сверка: {e:?}"));
            }
        },
    };

    let now = time();
    let cap = params().preverify_cap_secs * NS_PER_SEC;
    let mut user = get_user(caller).unwrap_or_else(|| unreachable_user(now));
    let settled = settle(&mut user, now, cap);
    commit(&settled);
    // Сумма уже сожжена: даже если расчёт бонуса не удался — вложение без бонуса.
    let quote = saving_quote(&user, burned, years, now).unwrap_or(SavingPreview {
        years,
        amount_e8s: burned,
        bonus_nominal_e8s: 0,
        bonus_e8s: 0,
        total_e8s: burned,
        rate_e8s_per_hour: 0,
        ends_at: now + years.max(1) as u64 * NS_PER_YEAR,
        limited_by: None,
    });
    let mut id = 0;
    update_totals(|t| {
        t.treasury_e8s = t.treasury_e8s.saturating_sub(quote.bonus_e8s);
        t.savings_outstanding_e8s = t.savings_outstanding_e8s.saturating_add(quote.total_e8s);
        t.savings_principal_e8s = t.savings_principal_e8s.saturating_add(burned);
        t.savings_bonus_e8s = t.savings_bonus_e8s.saturating_add(quote.bonus_e8s);
        id = t.savings_opened;
        t.savings_opened += 1;
    });
    let sv = Saving {
        id,
        years,
        principal_e8s: burned,
        bonus_e8s: quote.bonus_e8s,
        start: now,
        end: quote.ends_at,
        paid_e8s: 0,
    };
    user.savings.push(sv.clone());
    put_user(caller, user);
    Ok(SavingView { rate_e8s_per_hour: saving_rate(&sv), saving: sv })
}

/// Пожертвования: какая доля поступающего времени (генезис + «Накопления») уходит
/// в банк времени. Подаренное копится в счётчике человека — основа силы голоса.
#[update(guard = "require_authenticated")]
fn set_donation(ppm: u64) -> Result<MeView, String> {
    let caller = msg_caller();
    if ppm > PPM {
        return Err("Доля пожертвования — от 0 до 100%".into());
    }
    let mut user = get_user(caller).ok_or("Сначала зарегистрируйтесь")?;
    if user.verified_at.is_none() {
        return Err("Пожертвования доступны после подтверждения".into());
    }
    let now = time();
    let cap = params().preverify_cap_secs * NS_PER_SEC;
    // Всё до этого часа — по старой доле.
    let settled = settle(&mut user, now, cap);
    commit(&settled);
    let was = user.donation_ppm;
    user.donation_ppm = ppm;
    put_user(caller, user);
    update_totals(|t| {
        if was == 0 && ppm > 0 {
            t.donors += 1;
        } else if was > 0 && ppm == 0 {
            t.donors = t.donors.saturating_sub(1);
        }
    });
    Ok(me_view(caller, now))
}

// ───────────────────────────── Верификация ─────────────────────────────

fn verify_internal(p: Principal, provider: &str, nullifier: &str, now: u64) -> Result<(), String> {
    if nullifier.is_empty() || nullifier.len() > 128 {
        return Err("Некорректный nullifier".into());
    }
    let mut user = get_user(p).ok_or("Пользователь не зарегистрирован")?;
    if user.verified_at.is_some() {
        return Err("Уже верифицирован".into());
    }
    let key = format!("{provider}:{nullifier}");
    // Nullifier навсегда привязан к первому аккаунту. Тот же аккаунт может пройти
    // подтверждение снова (например, после отзыва); любой другой — нет.
    match NULLIFIERS.with(|n| n.borrow().get(&key)) {
        Some(StoredPrincipal(owner)) if owner != p => {
            return Err("Этот человек уже подтверждён на другом аккаунте".into());
        }
        _ => {}
    }
    let cap = params().preverify_cap_secs * NS_PER_SEC;
    // Учесть накопленное до верификации (не дольше лимита), остаток окна сгорает.
    let settled = settle(&mut user, now, cap);
    commit(&settled);
    user.settled_until = now;
    user.verified_at = Some(now);
    user.provider = Some(provider.to_string());
    put_user(p, user);
    NULLIFIERS.with(|n| n.borrow_mut().insert(key, StoredPrincipal(p)));
    update_totals(|t| t.verified += 1);
    Ok(())
}

/// Прототип: администратор отмечает пользователя как верифицированного.
/// `nullifier` — уникальный идентификатор человека у провайдера (для World ID —
/// nullifier hash из доказательства). Повторно использовать его нельзя.
#[update(guard = "require_admin")]
fn admin_verify(p: Principal, nullifier: String) -> Result<(), String> {
    verify_internal(p, "mock", &nullifier, time())
}

/// Точка подключения World ID. В прототипе отключена: проверка zk-доказательства
/// в канистре — отдельный этап (раздел 5.3 ж документа архитектуры).
#[update(guard = "require_authenticated")]
fn verify_world_id(_proof: String) -> Result<(), String> {
    Err("Верификация World ID появится на следующем этапе".into())
}

#[update(guard = "require_admin")]
fn admin_revoke_verification(p: Principal) -> Result<(), String> {
    let now = time();
    let mut user = get_user(p).ok_or("Пользователь не зарегистрирован")?;
    if user.verified_at.is_none() {
        return Err("Не верифицирован".into());
    }
    let cap = params().preverify_cap_secs * NS_PER_SEC;
    let settled = settle(&mut user, now, cap);
    commit(&settled);
    user.verified_at = None;
    user.settled_until = now;
    put_user(p, user);
    update_totals(|t| t.verified = t.verified.saturating_sub(1));
    // Nullifier остаётся сожжённым.
    Ok(())
}

// ───────────────────────────── Оракул корзины ─────────────────────────────

fn day_of(now: u64) -> u64 {
    now / NS_PER_DAY
}

fn countries() -> Vec<Country> {
    COUNTRIES.with(|c| c.borrow().iter().map(|e| e.value().clone()).collect())
}

fn median_now() -> Option<u64> {
    let vals: Vec<u64> = countries()
        .iter()
        .filter_map(|c| basket_usd_micro(c.basket_local_milli, c.local_per_usd_micro))
        .collect();
    median(&vals)
}

/// Записать медиану корзин за сегодня в историю.
fn snapshot_oracle(now: u64) {
    if let Some(m) = median_now() {
        ORACLE_HISTORY.with(|h| h.borrow_mut().insert(day_of(now), m));
    }
}

fn history_vec() -> Vec<(u64, u64)> {
    ORACLE_HISTORY.with(|h| h.borrow().iter().map(|e| (*e.key(), e.value())).collect())
}

/// (SMA, учтено дней, целевая цена T)
fn index_now(now: u64) -> (Option<u64>, u32, Option<u64>) {
    let p = params();
    let mut history = history_vec();
    // Сегодняшнее значение — по текущим данным, даже если снимок ещё не сделан.
    if let Some(m) = median_now() {
        let today = day_of(now);
        if let Some(last) = history.last_mut().filter(|(d, _)| *d == today) {
            last.1 = m;
        } else {
            history.push((today, m));
        }
    }
    match sma_forward_filled(&history, day_of(now), p.sma_days) {
        Some((sma, days)) => (Some(sma), days, Some(target_price_per_time(sma))),
        None => (None, 0, None),
    }
}

fn validate_country(c: &CountryInput) -> Result<(), String> {
    let upper = |s: &str, n: std::ops::RangeInclusive<usize>| {
        n.contains(&s.len()) && s.chars().all(|ch| ch.is_ascii_uppercase())
    };
    if !upper(&c.code, 2..=3) {
        return Err("Код страны: 2–3 заглавные латинские буквы".into());
    }
    if !upper(&c.currency, 3..=3) {
        return Err("Код валюты: 3 заглавные латинские буквы".into());
    }
    if c.name.trim().is_empty() || c.name.chars().count() > 64 {
        return Err("Название страны: 1–64 символа".into());
    }
    if c.period.len() > 16 {
        return Err("Период: не длиннее 16 символов".into());
    }
    if c.source_url.len() > 512 || !(c.source_url.is_empty() || c.source_url.starts_with("https://")) {
        return Err("Ссылка на источник должна начинаться с https://".into());
    }
    if !(c.source_sha256.is_empty()
        || (c.source_sha256.len() == 64 && c.source_sha256.chars().all(|ch| ch.is_ascii_hexdigit())))
    {
        return Err("SHA-256 источника: 64 hex-символа".into());
    }
    if c.basket_local_milli == 0 || c.local_per_usd_micro == 0 {
        return Err("Корзина и курс должны быть больше нуля".into());
    }
    basket_usd_micro(c.basket_local_milli, c.local_per_usd_micro).ok_or("Переполнение при пересчёте")?;
    Ok(())
}

/// Внести или обновить корзину страны (этап 1: ручной ввод с указанием источника).
/// Скачок больше `max_basket_jump_ppm` отклоняется без `force` — защита от опечаток.
#[update(guard = "require_admin")]
fn oracle_upsert_country(input: CountryInput, force: bool) -> Result<CountryView, String> {
    let mut input = input;
    let now = time();
    // Курс берётся из канистры (XRC), а не из рук администратора. Ручной курс
    // принимается, только если свежего курса из XRC нет (валюта не поддерживается).
    input.currency = input.currency.trim().to_uppercase();
    match fx_get(&input.currency) {
        Some(r) if now.saturating_sub(r.fetched_at) <= FX_MAX_AGE_NS => input.local_per_usd_micro = r.local_per_usd_micro,
        _ if input.local_per_usd_micro > 0 => {}
        _ => return Err(format!("Нет курса {}: нажмите «Обновить курсы»", input.currency)),
    }
    validate_country(&input)?;
    let p = params();
    let new_usd = basket_usd_micro(input.basket_local_milli, input.local_per_usd_micro).unwrap_or(0);
    let existing = COUNTRIES.with(|c| c.borrow().get(&input.code));
    match &existing {
        Some(old) if !force => {
            let old_usd = basket_usd_micro(old.basket_local_milli, old.local_per_usd_micro).unwrap_or(0);
            if old_usd > 0 {
                let jump = (new_usd as i128 - old_usd as i128).unsigned_abs() * PPM as u128 / old_usd as u128;
                if jump > p.max_basket_jump_ppm as u128 {
                    return Err(format!(
                        "Изменение корзины {:.1}% превышает допустимые {:.1}%. Проверьте данные или используйте force",
                        jump as f64 / 10_000.0,
                        p.max_basket_jump_ppm as f64 / 10_000.0
                    ));
                }
            }
        }
        None if COUNTRIES.with(|c| c.borrow().len()) >= MAX_COUNTRIES => {
            return Err("Достигнут лимит стран".into());
        }
        _ => {}
    }
    let country = Country {
        code: input.code.clone(),
        name: input.name.trim().to_string(),
        currency: input.currency,
        basket_local_milli: input.basket_local_milli,
        local_per_usd_micro: input.local_per_usd_micro,
        period: input.period,
        source_url: input.source_url,
        source_sha256: input.source_sha256.to_lowercase(),
        updated_at: now,
        updated_by: msg_caller(),
    };
    COUNTRIES.with(|c| c.borrow_mut().insert(input.code, country.clone()));
    snapshot_oracle(now);
    Ok(CountryView { country, basket_usd_micro: new_usd })
}

#[update(guard = "require_admin")]
fn oracle_remove_country(code: String) -> Result<(), String> {
    COUNTRIES
        .with(|c| c.borrow_mut().remove(&code))
        .map(|_| snapshot_oracle(time()))
        .ok_or_else(|| "Страна не найдена".to_string())
}

#[query]
fn get_oracle() -> OracleView {
    let now = time();
    let (sma, days, target) = index_now(now);
    let list = countries();
    let newest = list.iter().map(|c| c.updated_at).max();
    let from_day = day_of(now).saturating_sub(HISTORY_RESPONSE_DAYS);
    OracleView {
        countries: list
            .into_iter()
            .map(|c| {
                let usd = basket_usd_micro(c.basket_local_milli, c.local_per_usd_micro).unwrap_or(0);
                CountryView { country: c, basket_usd_micro: usd }
            })
            .collect(),
        median_now_usd_micro: median_now(),
        sma_usd_micro: sma,
        sma_days_counted: days,
        target_price_usd_micro: target,
        history: history_vec().into_iter().filter(|(d, _)| *d >= from_day).collect(),
        newest_update_at: newest,
    }
}

// ───────────────────────────── Курсы валют (XRC) ─────────────────────────────

fn xrc_id() -> Principal {
    config().xrc.unwrap_or_else(|| Principal::from_text(xrc::XRC_MAINNET).expect("XRC id"))
}

fn fx_get(currency: &str) -> Option<FxRate> {
    FX_RATES.with(|f| f.borrow().get(&currency.to_string()))
}

fn fx_currencies_in_use() -> Vec<String> {
    let set: BTreeSet<String> = countries().into_iter().map(|c| c.currency).collect();
    set.into_iter().collect()
}

/// Сбрасывает флаг занятости при любом выходе (включая trap в callback).
struct FxBusyGuard;
impl FxBusyGuard {
    fn new() -> Result<Self, String> {
        FX_BUSY.with(|b| {
            if *b.borrow() {
                return Err("Курсы уже обновляются, подождите".to_string());
            }
            *b.borrow_mut() = true;
            Ok(FxBusyGuard)
        })
    }
}
impl Drop for FxBusyGuard {
    fn drop(&mut self) {
        FX_BUSY.with(|b| *b.borrow_mut() = false);
    }
}

/// Запросить курсы у XRC параллельно, сохранить и применить к странам.
async fn refresh_fx(currencies: Vec<String>) -> Result<Vec<FxResult>, String> {
    let _busy = FxBusyGuard::new()?;
    let now = time();
    FX_LAST_RUN.with(|t| *t.borrow_mut() = now);
    let xrc = xrc_id();
    let futures = currencies.iter().map(|cur| xrc::fetch(xrc, cur, now));
    let answers = futures::future::join_all(futures).await;

    let fetched_at = time();
    let mut results = Vec::with_capacity(currencies.len());
    let mut changed = false;
    for (cur, answer) in currencies.into_iter().zip(answers) {
        match answer {
            Ok(q) => {
                let rate = FxRate {
                    currency: cur.clone(),
                    local_per_usd_micro: q.local_per_usd_micro,
                    forex_timestamp: q.forex_timestamp,
                    sources: q.sources,
                    fetched_at,
                };
                FX_RATES.with(|f| f.borrow_mut().insert(cur.clone(), rate.clone()));
                // Курс — рыночные данные: применяем к странам без проверки скачка.
                // updated_at страны не трогаем — он отражает свежесть корзины.
                let codes: Vec<String> =
                    countries().into_iter().filter(|c| c.currency == cur).map(|c| c.code).collect();
                for code in codes {
                    COUNTRIES.with(|c| {
                        let mut map = c.borrow_mut();
                        if let Some(mut country) = map.get(&code) {
                            if basket_usd_micro(country.basket_local_milli, rate.local_per_usd_micro).is_some() {
                                country.local_per_usd_micro = rate.local_per_usd_micro;
                                map.insert(code, country);
                                changed = true;
                            }
                        }
                    });
                }
                results.push(FxResult { currency: cur, rate: Some(rate), error: None });
            }
            Err(e) => {
                // Ошибка — оставляем прошлый курс (если был) и сообщаем причину.
                let previous = fx_get(&cur);
                results.push(FxResult { currency: cur, rate: previous, error: Some(e) });
            }
        }
    }
    if changed {
        snapshot_oracle(fetched_at);
    }
    Ok(results)
}

/// Обновить курсы указанных валют из XRC (кнопка «Обновить курсы»).
#[update(guard = "require_admin")]
async fn admin_refresh_fx(currencies: Vec<String>) -> Result<Vec<FxResult>, String> {
    let mut list: Vec<String> = currencies.iter().map(|c| c.trim().to_uppercase()).collect();
    list.sort();
    list.dedup();
    list.retain(|c| c != "USD");
    if list.is_empty() {
        return Err("Не указаны валюты".into());
    }
    if list.len() > FX_MAX_CURRENCIES {
        return Err(format!("Не больше {FX_MAX_CURRENCIES} валют за раз"));
    }
    if let Some(bad) = list.iter().find(|c| c.len() != 3 || !c.chars().all(|ch| ch.is_ascii_uppercase())) {
        return Err(format!("Код валюты «{bad}»: 3 латинские буквы"));
    }
    let now = time();
    let last = FX_LAST_RUN.with(|t| *t.borrow());
    if last != 0 && now.saturating_sub(last) < FX_MANUAL_COOLDOWN_NS {
        return Err("Курсы обновлялись меньше минуты назад".into());
    }
    refresh_fx(list).await
}

#[query]
fn get_fx_rates() -> Vec<FxRate> {
    FX_RATES.with(|f| f.borrow().iter().map(|e| e.value().clone()).collect())
}

/// Сменить канистру курсов (на случай миграции XRC; в тестах — заглушка).
#[update(guard = "require_owner")]
fn owner_set_xrc(xrc: Option<Principal>) -> Result<(), String> {
    update_config(|c| c.xrc = xrc);
    Ok(())
}

// ───────────────────────────── Банк времени: операционные расходы ─────────────────────────────

/// Подтверждён ли человек — для игр и других модулей (без персональных данных).
#[query]
fn is_verified(p: Principal) -> bool {
    get_user(p).is_some_and(|u| u.verified_at.is_some())
}

/// Счёт «Операционные расходы» в леджере TIME.
#[query]
fn get_opex_account() -> Account {
    Account { owner: ic_cdk::api::canister_self(), subaccount: Some(OPEX_SUBACCOUNT) }
}

#[query]
fn get_opex_journal(offset: u64, limit: u64) -> Vec<OpexSpend> {
    let limit = limit.min(200) as usize;
    OPEX_JOURNAL.with(|j| j.borrow().iter().rev().skip(offset as usize).take(limit).map(|e| e.value()).collect())
}

struct OpexGuard;
impl OpexGuard {
    fn new() -> Result<Self, String> {
        OPEX_BUSY.with(|b| {
            if *b.borrow() {
                return Err("Оплата уже выполняется".to_string());
            }
            *b.borrow_mut() = true;
            Ok(OpexGuard)
        })
    }
}
impl Drop for OpexGuard {
    fn drop(&mut self) {
        OPEX_BUSY.with(|b| *b.borrow_mut() = false);
    }
}

/// Оплатить расход со счёта «Операционные расходы» (например, обмен на циклы).
/// Только владелец; каждая оплата попадает в публичный журнал.
#[update(guard = "require_owner")]
async fn owner_opex_pay(to: Account, amount_e8s: u64, purpose: String) -> Result<OpexSpend, String> {
    let purpose = purpose.trim().to_string();
    if purpose.is_empty() || purpose.chars().count() > 200 {
        return Err("Укажите назначение платежа (до 200 символов)".into());
    }
    if amount_e8s == 0 {
        return Err("Сумма должна быть больше нуля".into());
    }
    if to.owner == ic_cdk::api::canister_self() && to.subaccount.is_none() {
        return Err("Перевод на счёт выпуска сжёг бы токены".into());
    }
    let _busy = OpexGuard::new()?;
    let ledger = ledger_id().ok_or("Леджер не настроен")?;
    let caller = msg_caller();
    let now = time();
    let arg = TransferArg {
        from_subaccount: Some(OPEX_SUBACCOUNT),
        to,
        amount: Nat::from(amount_e8s),
        fee: None,
        memo: None,
        created_at_time: Some(now),
    };
    let block = Call::unbounded_wait(ledger, "icrc1_transfer")
        .with_arg(arg)
        .await
        .map_err(|e| format!("Леджер недоступен: {e:?}"))?
        .candid::<Result<Nat, TransferError>>()
        .map_err(|e| format!("Ответ леджера не разобран, проверьте журнал леджера: {e:?}"))?
        .map_err(|e| format!("Леджер отклонил платёж: {e:?}"))?;
    let id = OPEX_JOURNAL.with(|j| j.borrow().last_key_value().map(|(k, _)| k + 1).unwrap_or(0));
    let entry = OpexSpend {
        id,
        at: now,
        to_owner: to.owner,
        to_subaccount: to.subaccount.map(|s| s.to_vec()),
        amount_e8s,
        purpose,
        block_index: u64::try_from(block.0).unwrap_or(u64::MAX),
        by: caller,
    };
    OPEX_JOURNAL.with(|j| j.borrow_mut().insert(id, entry.clone()));
    Ok(entry)
}

// ───────────────────────────── Регулятор ─────────────────────────────

fn regulator_tick(now: u64, force: bool) -> Result<TickReport, String> {
    let p = params();
    let state = REGULATOR.with(|r| r.borrow().get().clone());
    if !force && state.last_tick_at != 0 && now < state.last_tick_at + p.tick_interval_secs * NS_PER_SEC {
        return Err("Шаг регулятора ещё не наступил".into());
    }
    snapshot_oracle(now);
    let k_before = current_segment().k_ppm;
    let (_, _, target) = index_now(now);
    let list = countries();
    let oldest_update = list.iter().map(|c| c.updated_at).min();
    let market = MARKET.with(|m| m.borrow().get().clone());

    let status = if (list.len() as u32) < p.min_countries {
        RegulatorStatus::SafeMode(format!("В корзине {} стран(ы), нужно не меньше {}", list.len(), p.min_countries))
    } else if oldest_update.is_some_and(|t| now.saturating_sub(t) > p.oracle_max_age_secs * NS_PER_SEC) {
        RegulatorStatus::SafeMode("Данные корзины устарели".into())
    } else if target.is_none() {
        RegulatorStatus::SafeMode("Нет индекса корзины".into())
    } else if market.price_usd_micro == 0 {
        RegulatorStatus::SafeMode("Нет рыночной цены".into())
    } else if now.saturating_sub(market.updated_at) > p.price_max_age_secs * NS_PER_SEC {
        RegulatorStatus::SafeMode("Рыночная цена устарела".into())
    } else {
        RegulatorStatus::Active
    };

    let k_after = if status == RegulatorStatus::Active {
        let k = next_k(
            k_before,
            market.price_usd_micro,
            target.unwrap_or(0),
            RegulatorMath {
                alpha_ppm: p.alpha_ppm,
                k_min_ppm: p.k_min_ppm,
                k_max_ppm: p.k_max_ppm,
                max_step_ppm: p.max_step_ppm,
            },
        );
        if k != k_before {
            push_segment(now, k);
        }
        k
    } else {
        // Безопасный режим замораживает k, но не выше потолка и не ниже минимума:
        // границы скорости — жёсткое правило владельца, а не подсказка регулятору.
        clamp_k_to_bounds(now, &p)
    };

    REGULATOR.with(|r| {
        r.borrow_mut().set(RegulatorState {
            last_tick_at: now,
            status: status.clone(),
            last_target_usd_micro: target.unwrap_or(0),
            last_price_usd_micro: market.price_usd_micro,
        })
    });
    Ok(TickReport {
        status,
        k_before_ppm: k_before,
        k_after_ppm: k_after,
        target_usd_micro: target,
        price_usd_micro: (market.price_usd_micro > 0).then_some(market.price_usd_micro),
    })
}

/// Внеочередной шаг регулятора (администратор). Ограничение шага k действует всегда.
#[update(guard = "require_admin")]
fn admin_regulator_tick() -> Result<TickReport, String> {
    regulator_tick(time(), true)
}

/// Прототип: рыночная цена вводится вручную (пула на DEX ещё нет).
#[update(guard = "require_admin")]
fn admin_set_market_price(price_usd_micro: u64) -> Result<(), String> {
    if price_usd_micro == 0 || price_usd_micro > 1_000_000_000_000 {
        return Err("Некорректная цена".into());
    }
    MARKET.with(|m| {
        m.borrow_mut().set(MarketPrice { price_usd_micro, updated_at: time(), source: "manual".into() })
    });
    Ok(())
}

#[query]
fn get_k_history(limit: u32) -> Vec<KPoint> {
    let limit = limit.clamp(1, 500) as usize;
    SEGMENTS.with(|s| {
        let s = s.borrow();
        let mut v: Vec<KPoint> =
            s.iter().rev().take(limit).map(|e| KPoint { start_ns: *e.key(), k_ppm: e.value().k_ppm }).collect();
        v.reverse();
        v
    })
}

// ───────────────────────────── Статистика и админ ─────────────────────────────

#[query]
fn get_stats() -> StatsView {
    let t = totals();
    StatsView {
        users: t.users,
        verified: t.verified,
        minted_e8s: t.minted_e8s,
        treasury_e8s: t.treasury_e8s,
        in_flight_e8s: t.in_flight_e8s,
        unresolved_e8s: t.unresolved_e8s,
        k_ppm: current_segment().k_ppm,
        market: MARKET.with(|m| m.borrow().get().clone()),
        regulator: REGULATOR.with(|r| r.borrow().get().clone()),
        params: params(),
        ledger: ledger_id(),
        server_time_ns: time(),
        savings_outstanding_e8s: t.savings_outstanding_e8s,
        savings_principal_e8s: t.savings_principal_e8s,
        savings_bonus_e8s: t.savings_bonus_e8s,
        savings_opened: t.savings_opened,
        donated_e8s: t.donated_e8s,
        donors: t.donors,
        savings_terms: savings_terms_auto(),
        circulating_e8s: circulating_e8s(&t),
        savings_bank_cap_ppm: bank_cap_ppm(t.treasury_e8s, circulating_e8s(&t)),
        savings_bank_share_ppm: savings_bank_share_ppm(current_segment().k_ppm, &t),
    }
}

#[derive(candid::CandidType, serde::Deserialize)]
pub struct Role {
    pub is_owner: bool,
    pub is_admin: bool,
}

#[query]
fn my_role() -> Role {
    let c = msg_caller();
    Role { is_owner: is_owner(&c), is_admin: is_admin(&c) }
}

#[query(guard = "require_admin")]
fn admin_list_users(offset: u64, limit: u64) -> Vec<UserRow> {
    let limit = limit.clamp(1, 100) as usize;
    USERS.with(|u| {
        u.borrow()
            .iter()
            .skip(offset as usize)
            .take(limit)
            .map(|e| {
                let v = e.value();
                UserRow {
                    principal: e.key().0,
                    registered_at: v.registered_at,
                    verified_at: v.verified_at,
                    claimed_e8s: v.claimed_e8s,
                }
            })
            .collect()
    })
}

fn validate_params(p: &Params) -> Result<(), String> {
    if p.k_min_ppm > p.k_max_ppm || p.k_max_ppm > PPM || p.k_min_ppm == 0 {
        return Err("Нужно 0 < k_min ≤ k_max ≤ 1.0".into());
    }
    if p.max_step_ppm == 0 || p.max_step_ppm > PPM {
        return Err("Шаг скорости: больше 0 и не больше 100%".into());
    }
    if p.max_basket_jump_ppm == 0 {
        return Err("Допустимый скачок корзины должен быть больше 0".into());
    }
    if p.alpha_ppm > 10 * PPM {
        return Err("α не больше 10".into());
    }
    if !(1..=365).contains(&p.sma_days) {
        return Err("Окно средней: 1–365 дней".into());
    }
    if p.tick_interval_secs < 60 {
        return Err("Интервал регулятора не меньше 60 секунд".into());
    }
    if p.preverify_cap_secs == 0 || p.preverify_cap_secs > 365 * 86_400 {
        return Err("Лимит до верификации: до 365 дней".into());
    }
    if p.min_countries == 0 || p.min_countries as u64 > MAX_COUNTRIES {
        return Err("Минимум стран: 1–32".into());
    }
    Ok(())
}

#[update(guard = "require_owner")]
fn owner_set_savings_terms(_t: Vec<SavingsTerm>) -> Result<(), String> {
    // Метод оставлен ради совместимости интерфейса (Candid): сроки больше не настраиваются.
    Err(format!("Сроки «Накопления» считаются автоматически: 1–{SAVING_MAX_YEARS} лет, бонус = срок / {SAVING_MAX_YEARS} × (1 − скорость)"))
}

#[update(guard = "require_owner")]
fn owner_set_params(p: Params) -> Result<(), String> {
    validate_params(&p)?;
    update_config(|c| c.params = p.clone());
    // Новые границы скорости действуют сразу, не дожидаясь шага регулятора.
    clamp_k_to_bounds(time(), &p);
    Ok(())
}

/// Если текущая скорость вне [k_min, k_max] — сразу вернуть её в границы. Возвращает k после.
fn clamp_k_to_bounds(now: u64, p: &Params) -> u64 {
    let k = current_segment().k_ppm;
    let bounded = k.clamp(p.k_min_ppm, p.k_max_ppm);
    if bounded != k {
        push_segment(now, bounded);
    }
    bounded
}

#[update(guard = "require_owner")]
fn owner_add_admin(p: Principal) -> Result<(), String> {
    if p == Principal::anonymous() {
        return Err("Анонимный principal не может быть администратором".into());
    }
    let mut err = None;
    update_config(|c| {
        if c.admins.contains(&p) {
            err = Some("Уже администратор");
        } else if c.admins.len() >= MAX_ADMINS {
            err = Some("Слишком много администраторов");
        } else {
            c.admins.push(p);
        }
    });
    err.map_or(Ok(()), |e| Err(e.into()))
}

#[update(guard = "require_owner")]
fn owner_remove_admin(p: Principal) -> Result<(), String> {
    let mut found = false;
    update_config(|c| {
        let before = c.admins.len();
        c.admins.retain(|a| *a != p);
        found = c.admins.len() != before;
    });
    if found { Ok(()) } else { Err("Не администратор".into()) }
}

#[query]
fn list_admins() -> Vec<Principal> {
    config().admins
}

ic_cdk::export_candid!();
