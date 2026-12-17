//! Кешбэк за активность в сети ICP («Активность = ценность»).
//!
//! - **Каталог** — все SNS-приложения, целиком из цепочки: SNS-W → root → governance → леджер.
//! - **Привязка** аккаунта человека в приложении к его аккаунту TIME. Связать principal'ы
//!   может только сам человек (Internet Identity выдаёт разный principal на каждый сайт):
//!   - «код-сумма»: человек переводит из кошелька приложения уникальную крошечную сумму на
//!     счёт реестра; индекс леджера показывает отправителя. Сумма остаётся в реестре
//!     (решение 12.12.2026: «Операционные расходы»);
//!   - «окно приложения»: страница приложения вызывает `link_with_code` от имени человека.
//! - **Отчёты** приложения: только `(principal в приложении, циклы за период)`. Строки
//!   неподключённых людей отбрасываются и не хранятся.
//! - **Посредничество** (тестовый режим, решение 12.12.2026): приложение кладёт бюджет на
//!   эскроу-субсчёт (например, SNS-предложением TransferSnsTreasuryFunds), реестр сам
//!   считает кешбэк (ставка ≥ 20%) и переводит его одной суммой в сейф.
//! - **Сейф**: кешбэк навсегда заморожен (решение 12.12.2026). Метода вывода нет.
//!
//! Реестр не выпускает TIME (аксиома 4). Состояние — в stable memory.

pub mod math;
pub mod types;

use candid::{Nat, Principal};
use ic_cdk::api::{canister_self, msg_caller, time};
use ic_cdk::call::Call;
use ic_cdk::{init, post_upgrade, pre_upgrade, query, update};
use ic_stable_structures::memory_manager::{MemoryId, MemoryManager, VirtualMemory};
use ic_stable_structures::{DefaultMemoryImpl, StableBTreeMap, StableCell};
use icrc_ledger_types::icrc::generic_metadata_value::MetadataValue;
use icrc_ledger_types::icrc1::account::{Account, Subaccount};
use icrc_ledger_types::icrc1::transfer::{Memo, TransferArg, TransferError};
use sha2::{Digest, Sha256};
use std::cell::RefCell;
use std::collections::{BTreeMap, BTreeSet};
use std::time::Duration;
use types::*;

type Memory = VirtualMemory<DefaultMemoryImpl>;

const NS: u64 = 1_000_000_000;
const MAINTENANCE: Duration = Duration::from_secs(3_600);
const VERIFIED_CACHE_NS: u64 = 10 * 60 * NS;
/// Не чаще одной проверки перевода за столько секунд на привязку.
const CHECK_COOLDOWN_NS: u64 = 5 * NS;
/// Сколько страниц истории индекса просматривать за одну проверку.
const INDEX_PAGES: usize = 5;
const INDEX_PAGE: u64 = 100;
/// Сколько SNS опрашивать параллельно при обновлении каталога.
const CATALOG_BATCH: usize = 10;
/// Предел незавершённых привязок (защита от спама: вычисления оплачивает проект).
const MAX_PENDING: u64 = 20_000;
const SNS_WASM_MAINNET: &str = "qaa6y-5yaaa-aaaaa-aaafa-cai";

/// Субсчёт сейфа: замороженный кешбэк во всех токенах.
pub const VAULT_SUBACCOUNT: Subaccount = {
    let mut s = [0u8; 32];
    s[0] = b'V';
    s[1] = b'A';
    s[2] = b'U';
    s[3] = b'L';
    s[4] = b'T';
    s
};

/// Эскроу-субсчёт приложения: SHA-256("time-cashback-escrow" ‖ root).
pub fn escrow_subaccount(root: &Principal) -> Subaccount {
    let mut h = Sha256::new();
    h.update(b"time-cashback-escrow");
    h.update(root.as_slice());
    h.finalize().into()
}

// Каждой структуре — свой MemoryId. НИКОГДА не переиспользовать номера.
const MEM_CONFIG: MemoryId = MemoryId::new(0);
const MEM_APPS: MemoryId = MemoryId::new(1);
const MEM_CODES: MemoryId = MemoryId::new(2);
const MEM_WCODES: MemoryId = MemoryId::new(3);
const MEM_PENDING: MemoryId = MemoryId::new(4);
const MEM_LINKS: MemoryId = MemoryId::new(5);
const MEM_USER_LINKS: MemoryId = MemoryId::new(6);
const MEM_UNLINKED: MemoryId = MemoryId::new(7);
const MEM_USED_TX: MemoryId = MemoryId::new(8);
const MEM_REPORTS: MemoryId = MemoryId::new(9);
const MEM_USER_APPS: MemoryId = MemoryId::new(10);
const MEM_VAULT: MemoryId = MemoryId::new(11);

thread_local! {
    static MM: RefCell<MemoryManager<DefaultMemoryImpl>> =
        RefCell::new(MemoryManager::init(DefaultMemoryImpl::default()));
    static CONFIG: RefCell<StableCell<Config, Memory>> = RefCell::new(StableCell::init(
        mem(MEM_CONFIG),
        Config {
            owner: Principal::anonymous(),
            core: None,
            sns_wasm: Principal::from_text(SNS_WASM_MAINNET).unwrap(),
            settings: Settings::default(),
            catalog_refreshed_at: 0,
        },
    ));
    /// root SNS (текст) → приложение.
    static APPS: RefCell<StableBTreeMap<String, App, Memory>> = RefCell::new(StableBTreeMap::init(mem(MEM_APPS)));
    /// «ledger/amount» → сумма-код (хранится до конца карантина).
    static CODES: RefCell<StableBTreeMap<String, AmountCode, Memory>> = RefCell::new(StableBTreeMap::init(mem(MEM_CODES)));
    /// Код окна → кто и к какому приложению.
    static WCODES: RefCell<StableBTreeMap<String, WindowCode, Memory>> = RefCell::new(StableBTreeMap::init(mem(MEM_WCODES)));
    /// «owner/root» → незавершённая привязка.
    static PENDING: RefCell<StableBTreeMap<String, Pending, Memory>> = RefCell::new(StableBTreeMap::init(mem(MEM_PENDING)));
    /// «root/app_principal» → связь с человеком.
    static LINKS: RefCell<StableBTreeMap<String, Link, Memory>> = RefCell::new(StableBTreeMap::init(mem(MEM_LINKS)));
    /// «owner/root» → app_principal.
    static USER_LINKS: RefCell<StableBTreeMap<String, String, Memory>> = RefCell::new(StableBTreeMap::init(mem(MEM_USER_LINKS)));
    /// «root/app_principal» → кто отвязал и когда (пауза перед привязкой к другому человеку).
    static UNLINKED: RefCell<StableBTreeMap<String, Unlinked, Memory>> = RefCell::new(StableBTreeMap::init(mem(MEM_UNLINKED)));
    /// «ledger/tx_id» → когда использован для привязки.
    static USED_TX: RefCell<StableBTreeMap<String, u64, Memory>> = RefCell::new(StableBTreeMap::init(mem(MEM_USED_TX)));
    /// «root/period» → итог отчёта (без principal'ов).
    static REPORTS: RefCell<StableBTreeMap<String, Report, Memory>> = RefCell::new(StableBTreeMap::init(mem(MEM_REPORTS)));
    /// «owner/root» → итоги человека по приложению.
    static USER_APPS: RefCell<StableBTreeMap<String, UserApp, Memory>> = RefCell::new(StableBTreeMap::init(mem(MEM_USER_APPS)));
    /// «owner/ledger» → замороженный кешбэк, минимальные единицы.
    static VAULT: RefCell<StableBTreeMap<String, u64, Memory>> = RefCell::new(StableBTreeMap::init(mem(MEM_VAULT)));

    // ── heap: сбрасывается при обновлении, это допустимо ──
    static IN_CALLS: RefCell<u32> = const { RefCell::new(0) };
    static BUSY: RefCell<BTreeSet<String>> = const { RefCell::new(BTreeSet::new()) };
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
fn app(root: &Principal) -> Option<App> {
    APPS.with(|a| a.borrow().get(&root.to_text()))
}
fn save_app(a: &App) {
    APPS.with(|m| m.borrow_mut().insert(a.root.to_text(), a.clone()));
}
fn key(a: &Principal, b: &Principal) -> String {
    format!("{}/{}", a.to_text(), b.to_text())
}
fn code_key(ledger: &Principal, amount: u64) -> String {
    format!("{}/{amount:020}", ledger.to_text())
}
/// Все значения карты с ключами `prefix/…`.
fn by_prefix<V: ic_stable_structures::Storable + Clone>(
    m: &StableBTreeMap<String, V, Memory>,
    prefix: &str,
) -> Vec<(String, V)> {
    let p = format!("{prefix}/");
    m.range(p.clone()..).take_while(|e| e.key().starts_with(&p)).map(|e| (e.key().clone(), e.value())).collect()
}
fn registry_account() -> Account {
    Account { owner: canister_self(), subaccount: None }
}
fn is_default_sub(s: &Option<Subaccount>) -> bool {
    s.is_none_or(|s| s == [0u8; 32])
}

// ───────────────────────────── Права и защита ─────────────────────────────

fn require_user() -> Result<Principal, String> {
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
fn require_running() -> Result<(), String> {
    if settings().paused {
        return Err("Приём временно остановлен".into());
    }
    Ok(())
}

/// Пока идёт исходящий вызов, обновление канистры отклоняется.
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

/// Одна операция на ключ за раз (повторный вход, гонки за эскроу).
struct BusyGuard(String);
impl BusyGuard {
    fn new(k: String) -> Result<Self, String> {
        BUSY.with(|b| {
            if !b.borrow_mut().insert(k.clone()) {
                return Err("Предыдущая операция ещё выполняется".to_string());
            }
            Ok(BusyGuard(k))
        })
    }
}
impl Drop for BusyGuard {
    fn drop(&mut self) {
        BUSY.with(|b| b.borrow_mut().remove(&self.0));
    }
}

async fn is_verified(p: Principal) -> Result<bool, String> {
    if !settings().require_verified {
        return Ok(true);
    }
    let now = time();
    if VERIFIED.with(|v| v.borrow().get(&p).is_some_and(|t| now.saturating_sub(*t) < VERIFIED_CACHE_NS)) {
        return Ok(true);
    }
    let core = core_id().ok_or("Ядро не настроено")?;
    let _g = CallGuard::new();
    let ok = Call::bounded_wait(core, "is_verified")
        .with_arg(p)
        .await
        .map_err(|e| format!("Ядро недоступно: {e:?}"))?
        .candid::<bool>()
        .map_err(|e| format!("Ответ ядра не разобран: {e:?}"))?;
    if ok {
        VERIFIED.with(|v| v.borrow_mut().insert(p, time()));
    }
    Ok(ok)
}

/// Ядро: из настроек или из переменной окружения канистры, которую задаёт icp-cli
/// при деплое проекта (`PUBLIC_CANISTER_ID:time_core`).
fn core_id() -> Option<Principal> {
    config().core.or_else(|| {
        const VAR: &str = "PUBLIC_CANISTER_ID:time_core";
        if ic_cdk::api::env_var_name_exists(VAR) {
            Principal::from_text(ic_cdk::api::env_var_value(VAR)).ok()
        } else {
            None
        }
    })
}

async fn ensure_verified(p: Principal) -> Result<(), String> {
    if is_verified(p).await? {
        Ok(())
    } else {
        Err("Кешбэк — только для подтверждённых людей: пройдите подтверждение в кабинете".into())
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
        c.core = args.core;
        if let Some(s) = args.sns_wasm {
            c.sns_wasm = s;
        }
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
            if a.core.is_some() {
                c.core = a.core;
            }
            if let Some(s) = a.sns_wasm {
                c.sns_wasm = s;
            }
        });
    }
    // Отчёты, прерванные обновлением, невозможны (pre_upgrade), но на всякий случай
    // «processing» после обновления считаем сбоем — приложение может прислать заново.
    let stuck: Vec<String> = REPORTS.with(|r| {
        r.borrow().iter().filter(|e| e.value().status == "processing").map(|e| e.key().clone()).collect()
    });
    for k in stuck {
        REPORTS.with(|r| r.borrow_mut().remove(&k));
    }
    start_timers();
}

fn start_timers() {
    ic_cdk_timers::set_timer_interval(MAINTENANCE, || async {
        cleanup(time());
        let cfg = config();
        let due = time().saturating_sub(cfg.catalog_refreshed_at) >= cfg.settings.catalog_refresh_secs.saturating_mul(NS);
        if due && cfg.sns_wasm != Principal::anonymous() {
            let _ = refresh_catalog().await;
        }
    });
}

/// Удаляет истёкшие коды и записи, срок которых прошёл.
fn cleanup(now: u64) {
    let s = settings();
    let quarantine = s.amount_quarantine_secs.saturating_mul(NS);
    let old: Vec<String> = CODES.with(|c| {
        c.borrow().iter().filter(|e| now > e.value().expires_at.saturating_add(quarantine)).map(|e| e.key().clone()).collect()
    });
    CODES.with(|c| old.iter().for_each(|k| {
        c.borrow_mut().remove(k);
    }));
    let old: Vec<String> =
        WCODES.with(|c| c.borrow().iter().filter(|e| now > e.value().expires_at).map(|e| e.key().clone()).collect());
    WCODES.with(|c| old.iter().for_each(|k| {
        c.borrow_mut().remove(k);
    }));
    let old: Vec<String> =
        PENDING.with(|c| c.borrow().iter().filter(|e| now > e.value().expires_at).map(|e| e.key().clone()).collect());
    PENDING.with(|c| old.iter().for_each(|k| {
        c.borrow_mut().remove(k);
    }));
    let cooldown = s.relink_cooldown_secs.saturating_mul(NS);
    let old: Vec<String> = UNLINKED
        .with(|c| c.borrow().iter().filter(|e| now > e.value().at.saturating_add(cooldown)).map(|e| e.key().clone()).collect());
    UNLINKED.with(|c| old.iter().for_each(|k| {
        c.borrow_mut().remove(k);
    }));
}

// ───────────────────────────── Каталог SNS ─────────────────────────────

struct Fetched {
    sns: DeployedSns,
    canisters: Option<ListSnsCanistersResponse>,
    meta: Option<GetMetadataResponse>,
    token: Option<Vec<(String, MetadataValue)>>,
}

async fn fetch_sns(sns: DeployedSns) -> Fetched {
    let canisters = match sns.root_canister_id {
        Some(root) => Call::bounded_wait(root, "list_sns_canisters")
            .with_arg(Empty {})
            .await
            .ok()
            .and_then(|r| r.candid::<ListSnsCanistersResponse>().ok()),
        None => None,
    };
    let governance = canisters.as_ref().and_then(|c| c.governance).or(sns.governance_canister_id);
    let meta = match governance {
        Some(g) => Call::bounded_wait(g, "get_metadata")
            .with_arg(Empty {})
            .await
            .ok()
            .and_then(|r| r.candid::<GetMetadataResponse>().ok()),
        None => None,
    };
    let ledger = canisters.as_ref().and_then(|c| c.ledger).or(sns.ledger_canister_id);
    let token = match ledger {
        Some(l) => Call::bounded_wait(l, "icrc1_metadata")
            .await
            .ok()
            .and_then(|r| r.candid::<Vec<(String, MetadataValue)>>().ok()),
        None => None,
    };
    Fetched { sns, canisters, meta, token }
}

fn meta_text(m: &[(String, MetadataValue)], k: &str) -> Option<String> {
    m.iter().find(|(n, _)| n == k).and_then(|(_, v)| match v {
        MetadataValue::Text(t) => Some(t.clone()),
        _ => None,
    })
}
fn meta_nat(m: &[(String, MetadataValue)], k: &str) -> Option<u64> {
    m.iter().find(|(n, _)| n == k).and_then(|(_, v)| match v {
        MetadataValue::Nat(n) => u64::try_from(n.0.clone()).ok(),
        _ => None,
    })
}
fn clip(s: String, n: usize) -> String {
    s.chars().take(n).collect()
}

/// Обновить каталог из SNS-W. Условия участия (`terms`) и статистика сохраняются.
async fn refresh_catalog() -> Result<u32, String> {
    let _busy = BusyGuard::new("catalog".into())?;
    let _g = CallGuard::new();
    let sns_wasm = config().sns_wasm;
    let list = Call::bounded_wait(sns_wasm, "list_deployed_snses")
        .with_arg(Empty {})
        .await
        .map_err(|e| format!("SNS-W недоступен: {e:?}"))?
        .candid::<ListDeployedSnsesResponse>()
        .map_err(|e| format!("Ответ SNS-W не разобран: {e:?}"))?;
    let now = time();
    let mut seen = BTreeSet::new();
    let mut count = 0u32;
    for chunk in list.instances.chunks(CATALOG_BATCH) {
        let results = futures::future::join_all(chunk.iter().cloned().map(fetch_sns)).await;
        for f in results {
            let Some(root) = f.sns.root_canister_id else { continue };
            seen.insert(root);
            let prev = app(&root);
            let Some(c) = f.canisters else {
                // SNS не ответил: оставить прежние данные, пометить устаревшими.
                if let Some(mut a) = prev {
                    a.stale = true;
                    save_app(&a);
                }
                continue;
            };
            let meta = f.meta;
            let token = f.token.unwrap_or_default();
            let mut a = prev.unwrap_or(App {
                root,
                governance: None,
                ledger: None,
                index: None,
                swap: None,
                dapps: vec![],
                name: String::new(),
                description: String::new(),
                url: String::new(),
                symbol: String::new(),
                decimals: 8,
                fee: 0,
                refreshed_at: 0,
                stale: false,
                terms: None,
                stats: AppStats::default(),
            });
            a.governance = c.governance.or(f.sns.governance_canister_id);
            a.ledger = c.ledger.or(f.sns.ledger_canister_id);
            a.index = c.index.or(f.sns.index_canister_id);
            a.swap = c.swap.or(f.sns.swap_canister_id);
            a.dapps = c.dapps;
            if let Some(m) = meta {
                a.name = clip(m.name.unwrap_or_default(), 80);
                a.description = clip(m.description.unwrap_or_default(), 400);
                a.url = clip(m.url.unwrap_or_default(), 200);
            }
            if let Some(s) = meta_text(&token, "icrc1:symbol") {
                a.symbol = clip(s, 16);
            }
            if let Some(d) = meta_nat(&token, "icrc1:decimals") {
                a.decimals = d.min(18) as u8;
            }
            if let Some(f) = meta_nat(&token, "icrc1:fee") {
                a.fee = f;
            }
            if a.name.is_empty() {
                a.name = if a.symbol.is_empty() { root.to_text() } else { a.symbol.clone() };
            }
            a.refreshed_at = now;
            a.stale = false;
            save_app(&a);
            count += 1;
        }
    }
    // Пропавшие из SNS-W — пометить (не удалять: у людей могут быть связи и кешбэк).
    let gone: Vec<App> = APPS.with(|m| m.borrow().iter().map(|e| e.value()).filter(|a| !seen.contains(&a.root)).collect());
    for mut a in gone {
        a.stale = true;
        save_app(&a);
    }
    update_config(|c| c.catalog_refreshed_at = now);
    Ok(count)
}

fn app_view(a: &App) -> AppView {
    AppView {
        root: a.root,
        name: a.name.clone(),
        description: a.description.clone(),
        url: a.url.clone(),
        symbol: a.symbol.clone(),
        decimals: a.decimals,
        ledger: a.ledger,
        index: a.index,
        status: a.status().into(),
        rate_bps: a.terms.as_ref().map(|t| t.rate_bps),
        token_usd_micro: a.terms.as_ref().map(|t| t.token_usd_micro),
        transfer_link: a.ledger.is_some() && a.index.is_some() && math::code_range(a.decimals).is_some(),
        links: a.stats.links,
        reports: a.stats.reports,
        stale: a.stale,
        last_return: a.stats.last_return.clone(),
    }
}

// ───────────────────────────── Привязка ─────────────────────────────

async fn random_u64s() -> Result<Vec<u64>, String> {
    let _g = CallGuard::new();
    let bytes = ic_cdk::management_canister::raw_rand().await.map_err(|e| format!("Нет случайности: {e:?}"))?;
    let (chunks, _) = bytes.as_chunks::<8>();
    Ok(chunks.iter().map(|c| u64::from_le_bytes(*c)).collect())
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

fn pending_view(a: &App, p: &Pending) -> LinkStart {
    LinkStart {
        root: a.root,
        app_name: a.name.clone(),
        amount: p.amount,
        amount_text: p.amount.map(|v| math::units_text(v, a.decimals)),
        to: registry_account(),
        ledger: a.ledger,
        symbol: a.symbol.clone(),
        window_code: p.window_code.clone(),
        expires_at: p.expires_at,
    }
}

/// Начать привязку: выдать сумму-код (если у токена есть индекс) и код окна.
/// Повторный вызов, пока коды живы, возвращает те же коды.
#[update]
async fn link_start(root: Principal) -> Result<LinkStart, String> {
    let me = require_user()?;
    require_running()?;
    let a = app(&root).ok_or("Нет такого приложения в каталоге")?;
    if USER_LINKS.with(|u| u.borrow().contains_key(&key(&me, &root))) {
        return Err("Приложение уже подключено".into());
    }
    let pk = key(&me, &root);
    let now = time();
    if let Some(p) = PENDING.with(|m| m.borrow().get(&pk)).filter(|p| p.expires_at > now) {
        return Ok(pending_view(&a, &p));
    }
    if PENDING.with(|m| m.borrow().len()) >= MAX_PENDING {
        return Err("Слишком много незавершённых привязок, попробуйте позже".into());
    }
    let _busy = BusyGuard::new(format!("user:{me}"))?;
    ensure_verified(me).await?;
    let rnd = random_u64s().await?;
    let s = settings();
    let expires_at = now.saturating_add(s.code_ttl_secs.saturating_mul(NS));
    // После await состояние могло измениться — перечитать.
    let a = app(&root).ok_or("Нет такого приложения в каталоге")?;
    let amount = match (a.ledger, a.index.is_some(), math::code_range(a.decimals)) {
        (Some(ledger), true, Some(range)) => {
            let mut found = None;
            for r in &rnd[..rnd.len().saturating_sub(2)] {
                let v = math::code_amount(range, *r);
                if !CODES.with(|c| c.borrow().contains_key(&code_key(&ledger, v))) {
                    found = Some(v);
                    break;
                }
            }
            let v = found.ok_or("Не удалось выдать уникальную сумму, повторите")?;
            CODES.with(|c| {
                c.borrow_mut()
                    .insert(code_key(&ledger, v), AmountCode { root, owner: me, created_at: now, expires_at, used: false })
            });
            Some(v)
        }
        _ => None,
    };
    let mut wbytes = Vec::with_capacity(16);
    for r in rnd.iter().rev().take(2) {
        wbytes.extend_from_slice(&r.to_le_bytes());
    }
    let window_code = hex(&wbytes);
    WCODES.with(|c| c.borrow_mut().insert(window_code.clone(), WindowCode { root, owner: me, expires_at }));
    let p = Pending { amount, window_code, created_at: now, expires_at, last_check_at: 0 };
    PENDING.with(|m| m.borrow_mut().insert(pk, p.clone()));
    Ok(pending_view(&a, &p))
}

/// Проверки перед записью связи. Вызывается синхронно (после всех await).
fn check_linkable(a: &App, owner: Principal, app_p: Principal) -> Result<(), String> {
    if app_p == Principal::anonymous() {
        return Err("Отправитель анонимный".into());
    }
    if a.is_system(&app_p) || app_p == canister_self() {
        return Err("Перевод пришёл со счёта канистры приложения, а не с личного аккаунта. \
                    Отправьте сумму из своего кошелька в приложении"
            .into());
    }
    if let Some(l) = LINKS.with(|m| m.borrow().get(&key(&a.root, &app_p))) {
        if l.owner != owner {
            return Err("Этот аккаунт приложения уже подключён другим человеком".into());
        }
    }
    if let Some(u) = UNLINKED.with(|m| m.borrow().get(&key(&a.root, &app_p))) {
        let cooldown = settings().relink_cooldown_secs.saturating_mul(NS);
        if u.owner != owner && time() < u.at.saturating_add(cooldown) {
            return Err("Этот аккаунт недавно отключён — привязать его к другому человеку пока нельзя".into());
        }
    }
    if USER_LINKS.with(|u| u.borrow().contains_key(&key(&owner, &a.root))) {
        return Err("Приложение уже подключено".into());
    }
    Ok(())
}

fn write_link(a: &App, owner: Principal, app_p: Principal, method: &str, tx_id: Option<u64>) {
    let now = time();
    LINKS.with(|m| {
        m.borrow_mut().insert(key(&a.root, &app_p), Link { owner, method: method.into(), tx_id, linked_at: now })
    });
    USER_LINKS.with(|m| m.borrow_mut().insert(key(&owner, &a.root), app_p.to_text()));
    UNLINKED.with(|m| m.borrow_mut().remove(&key(&a.root, &app_p)));
    // Коды этой привязки больше не нужны; сумма остаётся в карантине.
    if let Some(p) = PENDING.with(|m| m.borrow_mut().remove(&key(&owner, &a.root))) {
        WCODES.with(|c| c.borrow_mut().remove(&p.window_code));
        if let (Some(v), Some(ledger)) = (p.amount, a.ledger) {
            CODES.with(|c| {
                let k = code_key(&ledger, v);
                let mut m = c.borrow_mut();
                if let Some(mut code) = m.get(&k) {
                    code.used = true;
                    code.expires_at = code.expires_at.min(now);
                    m.insert(k, code);
                }
            });
        }
    }
    let mut a = app(&a.root).unwrap_or_else(|| a.clone());
    a.stats.links = a.stats.links.saturating_add(1);
    save_app(&a);
}

/// Проверить, пришёл ли перевод суммы-кода. Если да — записать связь.
#[update]
async fn link_check(root: Principal) -> Result<MyLink, String> {
    let me = require_user()?;
    let a = app(&root).ok_or("Нет такого приложения в каталоге")?;
    if USER_LINKS.with(|u| u.borrow().contains_key(&key(&me, &root))) {
        return Ok(my_link(&me, &a));
    }
    let pk = key(&me, &root);
    let now = time();
    let mut p = PENDING.with(|m| m.borrow().get(&pk)).filter(|p| p.expires_at > now).ok_or("Нет активного кода: начните подключение заново")?;
    let amount = p.amount.ok_or("Для этого приложения доступно только подключение через окно приложения")?;
    if now.saturating_sub(p.last_check_at) < CHECK_COOLDOWN_NS {
        return Err("Проверка только что была — подождите несколько секунд".into());
    }
    p.last_check_at = now;
    PENDING.with(|m| m.borrow_mut().insert(pk.clone(), p.clone()));
    let (ledger, index) = (a.ledger.ok_or("У приложения нет леджера")?, a.index.ok_or("У приложения нет индекса")?);
    let _busy = BusyGuard::new(format!("user:{me}"))?;

    let mut start: Option<Nat> = None;
    let mut found: Option<(u64, Principal)> = None;
    'pages: for _ in 0..INDEX_PAGES {
        let args = GetAccountTransactionsArgs { account: registry_account(), start: start.clone(), max_results: Nat::from(INDEX_PAGE) };
        let res = {
            let _g = CallGuard::new();
            Call::bounded_wait(index, "get_account_transactions")
                .with_arg(args)
                .await
                .map_err(|e| format!("Индекс недоступен: {e:?}"))?
                .candid::<IdxResult>()
                .map_err(|e| format!("Ответ индекса не разобран: {e:?}"))?
        };
        let txs = match res {
            IdxResult::Ok(t) => t,
            IdxResult::Err(e) => return Err(format!("Индекс: {}", e.message)),
        };
        if txs.transactions.is_empty() {
            break;
        }
        for t in &txs.transactions {
            // Индекс отдаёт от новых к старым: дальше — только переводы до выдачи кода.
            if t.transaction.timestamp < p.created_at {
                break 'pages;
            }
            let Some(tr) = &t.transaction.transfer else { continue };
            let Ok(id) = u64::try_from(t.id.0.clone()) else { continue };
            if tr.to.owner != canister_self() || !is_default_sub(&tr.to.subaccount) || tr.amount != amount {
                continue;
            }
            if USED_TX.with(|u| u.borrow().contains_key(&format!("{}/{id}", ledger.to_text()))) {
                continue;
            }
            found = Some((id, tr.from.owner));
            break 'pages;
        }
        let last = txs.transactions.last().map(|t| t.id.clone()).unwrap();
        if last == 0u64 {
            break;
        }
        start = Some(last - Nat::from(1u64));
    }
    let Some((id, app_p)) = found else {
        return Err(format!(
            "Перевод {} {} пока не виден. Индекс обновляется с задержкой в несколько секунд",
            math::units_text(amount, a.decimals),
            a.symbol
        ));
    };
    // После await — перечитать и проверить всё заново.
    let a = app(&root).ok_or("Нет такого приложения в каталоге")?;
    if PENDING.with(|m| m.borrow().get(&pk)).is_none_or(|q| q.amount != Some(amount)) {
        return Err("Код уже недействителен: начните подключение заново".into());
    }
    USED_TX.with(|u| u.borrow_mut().insert(format!("{}/{id}", ledger.to_text()), time()));
    check_linkable(&a, me, app_p)?;
    write_link(&a, me, app_p, "transfer", Some(id));
    Ok(my_link(&me, &app(&root).unwrap()))
}

/// Способ «окно приложения»: страница приложения вызывает метод от имени человека
/// (caller — его principal в приложении) с кодом, который выдал `link_start`.
#[update]
async fn link_with_code(code: String) -> Result<String, String> {
    let app_p = require_user()?;
    require_running()?;
    let w = WCODES.with(|c| c.borrow().get(&code)).filter(|w| w.expires_at > time()).ok_or("Код недействителен или истёк")?;
    let a = app(&w.root).ok_or("Нет такого приложения в каталоге")?;
    check_linkable(&a, w.owner, app_p)?;
    write_link(&a, w.owner, app_p, "window", None);
    Ok(a.name)
}

/// Отключить приложение (галочка снята). Кешбэк остаётся замороженным в сейфе.
#[update]
fn unlink(root: Principal) -> Result<(), String> {
    let me = require_user()?;
    let uk = key(&me, &root);
    if let Some(p) = PENDING.with(|m| m.borrow_mut().remove(&uk)) {
        WCODES.with(|c| c.borrow_mut().remove(&p.window_code));
    }
    let Some(app_p) = USER_LINKS.with(|m| m.borrow_mut().remove(&uk)) else {
        return Ok(());
    };
    let lk = format!("{}/{app_p}", root.to_text());
    LINKS.with(|m| m.borrow_mut().remove(&lk));
    UNLINKED.with(|m| m.borrow_mut().insert(lk, Unlinked { owner: me, at: time() }));
    if let Some(mut a) = app(&root) {
        a.stats.links = a.stats.links.saturating_sub(1);
        save_app(&a);
    }
    Ok(())
}

fn my_link(me: &Principal, a: &App) -> MyLink {
    let uk = key(me, &a.root);
    let app_p = USER_LINKS.with(|m| m.borrow().get(&uk)).and_then(|t| Principal::from_text(t).ok());
    let link = app_p.and_then(|p| LINKS.with(|m| m.borrow().get(&key(&a.root, &p))));
    let now = time();
    let pending = PENDING.with(|m| m.borrow().get(&uk)).filter(|p| p.expires_at > now).map(|p| pending_view(a, &p));
    let ua = USER_APPS.with(|m| m.borrow().get(&uk)).unwrap_or_default();
    MyLink {
        root: a.root,
        app_name: a.name.clone(),
        symbol: a.symbol.clone(),
        status: a.status().into(),
        app_principal: app_p,
        method: link.as_ref().map(|l| l.method.clone()),
        linked_at: link.as_ref().map(|l| l.linked_at),
        pending,
        cycles_total: ua.cycles_total,
        cashback_units: ua.cashback_units,
    }
}

// ───────────────────────────── Отчёты и кешбэк ─────────────────────────────

/// Отчёт приложения об активности за период (режим посредничества).
///
/// Принимается от канистр приложения (dapps из SNS root) или от доверенных отправителей
/// из условий. Один отчёт на период. Строки неподключённых людей отбрасываются.
/// Кешбэк = циклы × цена цикла × ставка / цена токена; выплачивается из эскроу одной
/// суммой в сейф. Если эскроу не хватает — пропорционально, приложение «не платит».
#[update]
async fn report_activity(root: Principal, period: String, entries: Vec<ActivityEntry>) -> Result<Report, String> {
    let caller = msg_caller();
    require_running()?;
    let a = app(&root).ok_or("Нет такого приложения в каталоге")?;
    let terms = a.terms.clone().ok_or("Приложение не участвует в кешбэке")?;
    if !a.dapps.contains(&caller) && !terms.reporters.contains(&caller) {
        return Err("Отчёт принимается только от канистр приложения".into());
    }
    if !math::valid_period(&period) {
        return Err("Период: 1–20 символов (буквы, цифры, «-», «_», «.»)".into());
    }
    let s = settings();
    if entries.len() > s.max_entries_per_report as usize {
        return Err(format!("Не больше {} строк в отчёте", s.max_entries_per_report));
    }
    let rk = format!("{}/{period}", root.to_text());
    if REPORTS.with(|r| r.borrow().contains_key(&rk)) {
        return Err("Отчёт за этот период уже принят".into());
    }
    let _busy = BusyGuard::new(format!("app:{root}"))?;
    let mut rep = Report { at: time(), entries: entries.len() as u32, status: "processing".into(), ..Default::default() };
    REPORTS.with(|r| r.borrow_mut().insert(rk.clone(), rep.clone()));

    // Только подключённые: principal в приложении → человек. Суммируем по человеку.
    let mut per_owner: BTreeMap<Principal, u64> = BTreeMap::new();
    for e in &entries {
        if let Some(l) = LINKS.with(|m| m.borrow().get(&key(&root, &e.user))) {
            rep.matched += 1;
            let c = per_owner.entry(l.owner).or_default();
            *c = c.saturating_add(e.cycles);
        }
    }
    drop(entries);
    let mut owners = vec![];
    for (owner, cycles) in per_owner {
        match is_verified(owner).await {
            Ok(true) => owners.push((owner, cycles)),
            Ok(false) => {}
            Err(e) => {
                rep.status = "failed".into();
                rep.error = Some(e.clone());
                REPORTS.with(|r| r.borrow_mut().remove(&rk));
                return Err(e);
            }
        }
    }
    rep.verified = owners.len() as u32;
    rep.cycles_matched = owners.iter().map(|(_, c)| *c).fold(0u64, u64::saturating_add);
    let due: Vec<u64> = owners
        .iter()
        .map(|(_, c)| math::cashback_units(*c, s.usd_per_tcycles_micro, terms.rate_bps, terms.token_usd_micro, a.decimals))
        .collect();
    rep.due_units = due.iter().copied().fold(0u64, u64::saturating_add);

    let mut paid = vec![0u64; due.len()];
    if rep.due_units > 0 {
        let ledger = a.ledger.ok_or("У приложения нет леджера")?;
        let escrow = Account { owner: canister_self(), subaccount: Some(escrow_subaccount(&root)) };
        let balance = {
            let _g = CallGuard::new();
            match Call::bounded_wait(ledger, "icrc1_balance_of").with_arg(escrow).await.map(|r| r.candid::<Nat>()) {
                Ok(Ok(n)) => u64::try_from(n.0).unwrap_or(u64::MAX),
                other => {
                    REPORTS.with(|r| r.borrow_mut().remove(&rk));
                    return Err(format!("Леджер приложения недоступен: {other:?}"));
                }
            }
        };
        let available = balance.saturating_sub(a.fee);
        let pay_total = rep.due_units.min(available);
        if pay_total > 0 {
            let arg = TransferArg {
                from_subaccount: Some(escrow_subaccount(&root)),
                to: Account { owner: canister_self(), subaccount: Some(VAULT_SUBACCOUNT) },
                fee: Some(Nat::from(a.fee)),
                created_at_time: Some(time()),
                memo: Some(Memo::from(format!("cashback {period}").into_bytes())),
                amount: Nat::from(pay_total),
            };
            let resp = {
                let _g = CallGuard::new();
                Call::unbounded_wait(ledger, "icrc1_transfer").with_arg(arg).await
            };
            match resp.map(|r| r.candid::<Result<Nat, TransferError>>()) {
                Ok(Ok(Ok(block))) => {
                    rep.block = u64::try_from(block.0).ok();
                    paid = math::pro_rata(&due, pay_total);
                }
                Ok(Ok(Err(e))) => {
                    rep.status = "failed".into();
                    rep.error = Some(format!("Леджер отклонил перевод: {e:?}"));
                }
                Err(e) => {
                    rep.status = "failed".into();
                    rep.error = Some(format!("Леджер недоступен: {e:?}"));
                }
                Ok(Err(e)) => {
                    // Исход неизвестен: не начислять и не разрешать повтор без сверки.
                    rep.status = "unknown".into();
                    rep.error = Some(format!("Исход перевода неизвестен, требуется сверка: {e:?}"));
                }
            }
        }
    }
    if rep.status == "failed" {
        // Ничего не начислено — приложение может прислать отчёт заново.
        REPORTS.with(|r| r.borrow_mut().remove(&rk));
        return Err(rep.error.unwrap_or_default());
    }
    rep.paid_units = paid.iter().copied().fold(0u64, u64::saturating_add);
    let ledger_text = a.ledger.map(|l| l.to_text()).unwrap_or_default();
    for ((owner, cycles), units) in owners.iter().zip(paid.iter()) {
        let uk = key(owner, &root);
        USER_APPS.with(|m| {
            let mut m = m.borrow_mut();
            let mut ua = m.get(&uk).unwrap_or_default();
            ua.cycles_total = ua.cycles_total.saturating_add(*cycles);
            ua.cashback_units = ua.cashback_units.saturating_add(*units);
            ua.periods = ua.periods.saturating_add(1);
            ua.last_period = Some(period.clone());
            m.insert(uk, ua);
        });
        if *units > 0 {
            VAULT.with(|v| {
                let vk = format!("{}/{ledger_text}", owner.to_text());
                let mut v = v.borrow_mut();
                let cur = v.get(&vk).unwrap_or(0);
                v.insert(vk, cur.saturating_add(*units));
            });
        }
    }
    if rep.status == "processing" {
        let st = if rep.due_units == 0 {
            "nothing"
        } else if rep.paid_units == 0 {
            "unpaid"
        } else if rep.paid_units < rep.due_units.saturating_sub(due.len() as u64) {
            "partial"
        } else {
            "paid"
        };
        rep.status = st.into();
    }
    let shortfall = matches!(rep.status.as_str(), "unpaid" | "partial");
    let mut a = app(&root).unwrap_or(a);
    a.stats.reports = a.stats.reports.saturating_add(1);
    a.stats.cycles_total = a.stats.cycles_total.saturating_add(rep.cycles_matched);
    a.stats.due_units = a.stats.due_units.saturating_add(rep.due_units);
    a.stats.paid_units = a.stats.paid_units.saturating_add(rep.paid_units);
    a.stats.last_period = Some(period);
    a.stats.last_shortfall = shortfall;
    save_app(&a);
    REPORTS.with(|r| r.borrow_mut().insert(rk, rep.clone()));
    Ok(rep)
}

// ───────────────────────────── Управление ─────────────────────────────

#[update]
async fn admin_refresh_catalog() -> Result<u32, String> {
    require_owner()?;
    refresh_catalog().await
}

/// Условия участия приложения. `None` — вывести из программы (кешбэк больше не считается).
#[update]
fn owner_set_terms(root: Principal, terms: Option<TermsInput>) -> Result<AppView, String> {
    require_owner()?;
    let mut a = app(&root).ok_or("Нет такого приложения в каталоге")?;
    match terms {
        None => a.terms = None,
        Some(t) => {
            let min = settings().min_rate_bps;
            if t.rate_bps < min || t.rate_bps > 100_000 {
                return Err(format!("Ставка — от {} б.п. до 100 000 б.п.", min));
            }
            if t.reporters.len() > 10 {
                return Err("Не больше 10 отправителей отчётов".into());
            }
            a.terms = Some(Terms { rate_bps: t.rate_bps, token_usd_micro: t.token_usd_micro, reporters: t.reporters, updated_at: time() });
            // Новые условия — новый шанс: статус «не платит» снимается до следующего расчёта.
            a.stats.last_shortfall = false;
        }
    }
    save_app(&a);
    Ok(app_view(&a))
}

#[update]
fn owner_set_settings(s: Settings) -> Result<(), String> {
    require_owner()?;
    if s.min_rate_bps < 2_000 {
        return Err("Минимальная ставка — не ниже 20% (решение 12.12.2026)".into());
    }
    if s.code_ttl_secs < 60 || s.max_entries_per_report == 0 || s.usd_per_tcycles_micro == 0 {
        return Err("Недопустимые значения".into());
    }
    update_config(|c| c.settings = s);
    Ok(())
}

#[update]
fn owner_set_core(core: Option<Principal>) -> Result<(), String> {
    require_owner()?;
    update_config(|c| c.core = core);
    VERIFIED.with(|v| v.borrow_mut().clear());
    Ok(())
}

#[update]
fn owner_set_sns_wasm(p: Principal) -> Result<(), String> {
    require_owner()?;
    update_config(|c| c.sns_wasm = p);
    Ok(())
}

/// Вернуть остаток эскроу приложению, которое вышло из программы (`terms = None`).
/// Только владелец; адрес — казна DAO приложения (указывает владелец по решению DAO).
/// Возврат публично виден в каталоге (`last_return`).
#[update]
async fn owner_return_escrow(root: Principal, to: Account) -> Result<EscrowReturn, String> {
    require_owner()?;
    let a = app(&root).ok_or("Нет такого приложения в каталоге")?;
    if a.terms.is_some() {
        return Err("Сначала выведите приложение из программы".into());
    }
    let ledger = a.ledger.ok_or("У приложения нет леджера")?;
    let _busy = BusyGuard::new(format!("app:{root}"))?;
    let escrow = Account { owner: canister_self(), subaccount: Some(escrow_subaccount(&root)) };
    let balance = {
        let _g = CallGuard::new();
        Call::bounded_wait(ledger, "icrc1_balance_of")
            .with_arg(escrow)
            .await
            .map_err(|e| format!("Леджер недоступен: {e:?}"))?
            .candid::<Nat>()
            .map_err(|e| format!("Ответ леджера не разобран: {e:?}"))?
    };
    let amount = u64::try_from(balance.0).unwrap_or(u64::MAX).saturating_sub(a.fee);
    if amount == 0 {
        return Err("Эскроу пуст".into());
    }
    let arg = TransferArg {
        from_subaccount: Some(escrow_subaccount(&root)),
        to,
        fee: Some(Nat::from(a.fee)),
        created_at_time: Some(time()),
        memo: Some(Memo::from(b"cashback escrow return".to_vec())),
        amount: Nat::from(amount),
    };
    let resp = {
        let _g = CallGuard::new();
        Call::unbounded_wait(ledger, "icrc1_transfer").with_arg(arg).await.map_err(|e| format!("Леджер недоступен: {e:?}"))?
    };
    let block = resp
        .candid::<Result<Nat, TransferError>>()
        .map_err(|e| format!("Исход перевода неизвестен, требуется сверка: {e:?}"))?
        .map_err(|e| format!("Леджер отклонил перевод: {e:?}"))?;
    let r = EscrowReturn { at: time(), to, amount, block: u64::try_from(block.0).unwrap_or(0) };
    let mut a = app(&root).unwrap_or(a);
    a.stats.returned_units = a.stats.returned_units.saturating_add(amount);
    a.stats.last_return = Some(r.clone());
    save_app(&a);
    Ok(r)
}

/// Баланс эскроу приложения (запрос к его леджеру).
#[update]
async fn escrow_balance(root: Principal) -> Result<Nat, String> {
    let a = app(&root).ok_or("Нет такого приложения в каталоге")?;
    let ledger = a.ledger.ok_or("У приложения нет леджера")?;
    let _g = CallGuard::new();
    Call::bounded_wait(ledger, "icrc1_balance_of")
        .with_arg(Account { owner: canister_self(), subaccount: Some(escrow_subaccount(&root)) })
        .await
        .map_err(|e| format!("Леджер недоступен: {e:?}"))?
        .candid::<Nat>()
        .map_err(|e| format!("Ответ леджера не разобран: {e:?}"))
}

// ───────────────────────────── Запросы ─────────────────────────────

#[query]
fn get_catalog() -> Vec<AppView> {
    let mut v: Vec<AppView> = APPS.with(|m| m.borrow().iter().map(|e| app_view(&e.value())).collect());
    v.sort_by_key(|a| a.name.to_lowercase());
    v
}

#[query]
fn my_links() -> Vec<MyLink> {
    let me = msg_caller();
    let roots: BTreeSet<String> = USER_LINKS
        .with(|m| by_prefix(&m.borrow(), &me.to_text()).into_iter().map(|(k, _)| k.rsplit('/').next().unwrap().to_string()).collect::<BTreeSet<_>>())
        .into_iter()
        .chain(PENDING.with(|m| by_prefix(&m.borrow(), &me.to_text()).into_iter().map(|(k, _)| k.rsplit('/').next().unwrap().to_string()).collect::<Vec<_>>()))
        .collect();
    roots
        .into_iter()
        .filter_map(|r| Principal::from_text(r).ok())
        .filter_map(|r| app(&r))
        .map(|a| my_link(&me, &a))
        .collect()
}

#[query]
fn my_cashback() -> Vec<CashbackView> {
    let me = msg_caller();
    let s = settings();
    let rows = USER_APPS.with(|m| by_prefix(&m.borrow(), &me.to_text()));
    rows.into_iter()
        .filter_map(|(k, ua)| {
            let root = Principal::from_text(k.rsplit('/').next()?).ok()?;
            let a = app(&root)?;
            let frozen = a
                .ledger
                .and_then(|l| VAULT.with(|v| v.borrow().get(&format!("{}/{}", me.to_text(), l.to_text()))))
                .unwrap_or(0);
            let price = a.terms.as_ref().map(|t| t.token_usd_micro).unwrap_or(0);
            let value = (frozen as u128 * price as u128 / 10u128.pow(a.decimals as u32)) as u64;
            Some(CashbackView {
                root,
                app_name: a.name.clone(),
                symbol: a.symbol.clone(),
                decimals: a.decimals,
                ledger: a.ledger,
                frozen_units: frozen,
                frozen_text: math::units_text(frozen, a.decimals),
                value_usd_micro: value,
                cycles_total: ua.cycles_total,
                cycles_usd_micro: math::cycles_usd_micro(ua.cycles_total, s.usd_per_tcycles_micro),
                periods: ua.periods,
                last_period: ua.last_period,
            })
        })
        .collect()
}

#[query]
fn get_reports(root: Principal) -> Vec<ReportView> {
    REPORTS.with(|m| {
        by_prefix(&m.borrow(), &root.to_text())
            .into_iter()
            .map(|(k, r)| ReportView { period: k.rsplit('/').next().unwrap_or_default().to_string(), report: r })
            .collect()
    })
}

/// Счёт для перевода сумм-кодов (одинаков для всех токенов).
#[query]
fn get_link_account() -> Account {
    registry_account()
}

/// Эскроу-счёт приложения: сюда DAO приложения переводит бюджет кешбэка.
#[query]
fn get_escrow_account(root: Principal) -> Account {
    Account { owner: canister_self(), subaccount: Some(escrow_subaccount(&root)) }
}

/// Сейф: здесь лежит весь замороженный кешбэк (во всех токенах).
#[query]
fn get_vault_account() -> Account {
    Account { owner: canister_self(), subaccount: Some(VAULT_SUBACCOUNT) }
}

#[query]
fn get_stats() -> StatsView {
    let cfg = config();
    let (apps, joined) = APPS.with(|m| {
        let m = m.borrow();
        (m.len(), m.iter().filter(|e| e.value().terms.is_some()).count() as u64)
    });
    StatsView {
        apps,
        joined,
        links: LINKS.with(|m| m.borrow().len()),
        reports: REPORTS.with(|m| m.borrow().len()),
        catalog_refreshed_at: cfg.catalog_refreshed_at,
        settings: cfg.settings,
        core: cfg.core.or_else(core_id),
        sns_wasm: cfg.sns_wasm,
        owner: cfg.owner,
    }
}

#[query]
fn is_owner() -> bool {
    msg_caller() == config().owner
}

ic_cdk::export_candid!();
