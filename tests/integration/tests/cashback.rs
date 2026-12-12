//! Интеграционные тесты кешбэка («Активность = ценность») на PocketIC:
//! настоящий ICRC-леджер и индекс index-ng DFINITY для токена приложения, ядро time_core
//! (проверка «подтверждённый человек»), заглушка SNS и демонстрационное приложение
//! со счётчиком activity_meter.
//!
//! Перед запуском: `scripts/test.sh` (собирает wasm, скачивает леджер и индекс).

use candid::{decode_one, encode_args, encode_one, CandidType, Nat, Principal};
use cashback::types::*;
use icrc_ledger_types::icrc1::account::Account;
use icrc_ledger_types::icrc1::transfer::{TransferArg, TransferError};
use pocket_ic::{PocketIc, PocketIcBuilder};
use std::time::Duration;

const TOKEN: u64 = 100_000_000;
const FEE: u64 = 10_000;

fn owner() -> Principal {
    Principal::self_authenticating(b"owner")
}
fn alice() -> Principal {
    Principal::self_authenticating(b"alice")
}
fn bob() -> Principal {
    Principal::self_authenticating(b"bob")
}
fn carol() -> Principal {
    Principal::self_authenticating(b"carol")
}
/// Те же люди в приложении: Internet Identity выдаёт на другом сайте другой principal.
fn alice_app() -> Principal {
    Principal::self_authenticating(b"alice@app")
}
fn bob_app() -> Principal {
    Principal::self_authenticating(b"bob@app")
}
fn carol_app() -> Principal {
    Principal::self_authenticating(b"carol@app")
}
fn dao() -> Principal {
    Principal::self_authenticating(b"sns-treasury")
}

fn wasm(var: &str) -> Vec<u8> {
    let path = std::env::var(var).unwrap_or_else(|_| panic!("{var} не задан — запустите scripts/test.sh"));
    std::fs::read(&path).unwrap_or_else(|e| panic!("не удалось прочитать {path}: {e}"))
}

struct Env {
    pic: PocketIc,
    core: Principal,
    reg: Principal,
    sns1: Principal,
    sns2: Principal,
    ledger: Principal,
    demo: Principal,
}

fn args(idl: &str) -> Vec<u8> {
    candid_parser::parse_idl_args(idl).unwrap_or_else(|e| panic!("{idl}: {e}")).to_bytes().unwrap()
}

fn ledger_init(minter: Principal, symbol: &str, decimals: u8, balances: &[(Principal, u64)]) -> Vec<u8> {
    let bal: String = balances
        .iter()
        .map(|(p, v)| format!("record {{ record {{ owner = principal \"{p}\" }}; {v} : nat }};"))
        .collect();
    args(&format!(
        r#"(variant {{ Init = record {{
            token_symbol = "{symbol}";
            token_name = "Token {symbol}";
            minting_account = record {{ owner = principal "{minter}" }};
            transfer_fee = {FEE} : nat;
            decimals = opt ({decimals} : nat8);
            metadata = vec {{}};
            initial_balances = vec {{ {bal} }};
            archive_options = record {{
                num_blocks_to_archive = 1000 : nat64;
                trigger_threshold = 2000 : nat64;
                controller_id = principal "{minter}";
            }};
            feature_flags = opt record {{ icrc2 = true }};
        }} }})"#
    ))
}

fn setup() -> Env {
    let pic = PocketIcBuilder::new().with_application_subnet().build();
    let new = |pic: &PocketIc| {
        let c = pic.create_canister_with_settings(Some(owner()), None);
        pic.add_cycles(c, 100_000_000_000_000);
        c
    };
    let core = new(&pic);
    let reg = new(&pic);
    let sns1 = new(&pic);
    let sns2 = new(&pic);
    let ledger = new(&pic);
    let index = new(&pic);
    let ledger2 = new(&pic);
    let demo = new(&pic);

    // Ядро: только для проверки «подтверждённый человек».
    // (Типы ядра не подключаем: два крейта-канистры в одном тесте конфликтуют при линковке.)
    let init = args(&format!("(opt record {{ owner = opt principal \"{}\"; ledger = opt principal \"{ledger}\" }})", owner()));
    pic.install_canister(core, wasm("TIME_CORE_WASM"), init, Some(owner()));

    // Токен приложения 1 (8 знаков) с индексом; токен приложения 2 — 2 знака, без индекса.
    let balances = [(alice_app(), 10 * TOKEN), (bob_app(), 10 * TOKEN), (dao(), 1_000 * TOKEN), (demo, 10 * TOKEN)];
    pic.install_canister(ledger, wasm("LEDGER_WASM"), ledger_init(owner(), "APP", 8, &balances), Some(owner()));
    pic.install_canister(ledger2, wasm("LEDGER_WASM"), ledger_init(owner(), "TWO", 2, &[]), Some(owner()));
    pic.install_canister(
        index,
        wasm("INDEX_WASM"),
        args(&format!(
            "(opt variant {{ Init = record {{ ledger_id = principal \"{ledger}\"; retrieve_blocks_from_ledger_interval_seconds = opt (1 : nat64) }} }})"
        )),
        Some(owner()),
    );

    // Заглушки SNS: sns1 — ещё и SNS-W (список всех SNS).
    let dep = |root: Principal, index: Option<Principal>, ledger: Principal| DeployedSns {
        root_canister_id: Some(root),
        governance_canister_id: Some(root),
        index_canister_id: index,
        swap_canister_id: None,
        ledger_canister_id: Some(ledger),
    };
    let deployed = vec![dep(sns1, Some(index), ledger), dep(sns2, None, ledger2)];
    #[derive(CandidType)]
    struct MockInit {
        deployed: Vec<DeployedSns>,
        canisters: ListSnsCanistersResponse,
        metadata: GetMetadataResponse,
    }
    let mock = |root: Principal, ledger: Principal, index: Option<Principal>, dapps: &[Principal], name: &str| {
        encode_one(MockInit {
            deployed: deployed.clone(),
            canisters: ListSnsCanistersResponse {
                root: Some(root),
                swap: None,
                ledger: Some(ledger),
                index,
                governance: Some(root),
                dapps: dapps.to_vec(),
                archives: vec![],
            },
            metadata: GetMetadataResponse {
                url: Some(format!("https://{name}.example")),
                logo: Some("data:image/png;base64,AAAA".into()),
                name: Some(name.into()),
                description: Some(format!("Приложение {name}")),
            },
        })
        .unwrap()
    };
    pic.install_canister(sns1, wasm("MOCK_SNS_WASM"), mock(sns1, ledger, Some(index), &[demo], "Swapper"), Some(owner()));
    pic.install_canister(sns2, wasm("MOCK_SNS_WASM"), mock(sns2, ledger2, None, &[], "Chatter"), Some(owner()));

    let init = Some(InitArgs { owner: Some(owner()), core: Some(core), sns_wasm: Some(sns1) });
    pic.install_canister(reg, wasm("CASHBACK_WASM"), encode_one(init).unwrap(), Some(owner()));

    pic.install_canister(
        demo,
        wasm("DEMO_APP_WASM"),
        args(&format!(
            "(record {{ owner = principal \"{}\"; registry = principal \"{reg}\"; sns_root = principal \"{sns1}\"; ledger = principal \"{ledger}\" }})",
            owner()
        )),
        Some(owner()),
    );
    Env { pic, core, reg, sns1, sns2, ledger, demo }
}

impl Env {
    fn upd<T: CandidType + for<'de> candid::Deserialize<'de>>(&self, c: Principal, from: Principal, m: &str, a: Vec<u8>) -> T {
        let bytes = self.pic.update_call(c, from, m, a).unwrap_or_else(|e| panic!("{m}: {e:?}"));
        decode_one(&bytes).unwrap()
    }
    fn qry<T: CandidType + for<'de> candid::Deserialize<'de>>(&self, c: Principal, from: Principal, m: &str, a: Vec<u8>) -> T {
        let bytes = self.pic.query_call(c, from, m, a).unwrap_or_else(|e| panic!("{m}: {e:?}"));
        decode_one(&bytes).unwrap()
    }
    fn verify(&self, p: Principal, n: &str) {
        let r: Result<candid::Reserved, String> = self.upd(self.core, p, "register", encode_args(()).unwrap());
        r.unwrap();
        let r: Result<(), String> = self.upd(self.core, owner(), "admin_verify", encode_args((p, n.to_string())).unwrap());
        r.unwrap();
    }
    fn catalog(&self) -> Vec<AppView> {
        self.qry(self.reg, alice(), "get_catalog", encode_args(()).unwrap())
    }
    fn app(&self, root: Principal) -> AppView {
        self.catalog().into_iter().find(|a| a.root == root).unwrap()
    }
    fn link_start(&self, who: Principal, root: Principal) -> Result<LinkStart, String> {
        self.upd(self.reg, who, "link_start", encode_one(root).unwrap())
    }
    fn link_check(&self, who: Principal, root: Principal) -> Result<MyLink, String> {
        self.upd(self.reg, who, "link_check", encode_one(root).unwrap())
    }
    fn links(&self, who: Principal) -> Vec<MyLink> {
        self.qry(self.reg, who, "my_links", encode_args(()).unwrap())
    }
    fn cashback(&self, who: Principal) -> Vec<CashbackView> {
        self.qry(self.reg, who, "my_cashback", encode_args(()).unwrap())
    }
    fn transfer(&self, from: Principal, to: Account, amount: u64) -> Result<Nat, TransferError> {
        let arg = TransferArg { from_subaccount: None, to, fee: None, created_at_time: None, memo: None, amount: Nat::from(amount) };
        self.upd(self.ledger, from, "icrc1_transfer", encode_one(arg).unwrap())
    }
    fn balance(&self, acc: Account) -> u64 {
        let n: Nat = self.qry(self.ledger, owner(), "icrc1_balance_of", encode_one(acc).unwrap());
        n.0.try_into().unwrap()
    }
    /// Дать индексу забрать новые блоки леджера.
    fn sync_index(&self) {
        for _ in 0..4 {
            self.pic.advance_time(Duration::from_secs(2));
            self.pic.tick();
        }
    }
    fn act(&self, who: Principal, n: u32) -> u64 {
        self.upd(self.demo, who, "act", encode_one(n).unwrap())
    }
    fn report(&self, period: &str) -> Result<u32, String> {
        self.upd(self.demo, owner(), "report", encode_one(period.to_string()).unwrap())
    }
    fn reports(&self, root: Principal) -> Vec<ReportView> {
        self.qry(self.reg, owner(), "get_reports", encode_one(root).unwrap())
    }
    fn set_terms(&self, root: Principal, rate_bps: u32, token_usd_micro: u64) -> Result<AppView, String> {
        let t = Some(TermsInput { rate_bps, token_usd_micro, reporters: vec![] });
        self.upd(self.reg, owner(), "owner_set_terms", encode_args((root, t)).unwrap())
    }
    fn link_account(&self) -> Account {
        self.qry(self.reg, owner(), "get_link_account", encode_args(()).unwrap())
    }
    fn escrow(&self, root: Principal) -> Account {
        self.qry(self.reg, owner(), "get_escrow_account", encode_one(root).unwrap())
    }
    fn vault(&self) -> Account {
        self.qry(self.reg, owner(), "get_vault_account", encode_args(()).unwrap())
    }
    /// Привязать способом «код-сумма»: человек `who`, перевод с аккаунта `from` в приложении.
    fn link_by_transfer(&self, who: Principal, from: Principal) -> Result<MyLink, String> {
        let s = self.link_start(who, self.sns1)?;
        self.transfer(from, s.to, s.amount.unwrap()).unwrap();
        self.sync_index();
        self.pic.advance_time(Duration::from_secs(6));
        self.link_check(who, self.sns1)
    }
}

#[test]
fn catalog_from_sns_chain() {
    let e = setup();
    let n: Result<u32, String> = e.upd(e.reg, owner(), "admin_refresh_catalog", encode_args(()).unwrap());
    assert_eq!(n.unwrap(), 2);
    let r: Result<u32, String> = e.upd(e.reg, alice(), "admin_refresh_catalog", encode_args(()).unwrap());
    assert!(r.is_err(), "обновлять каталог может только владелец");

    let c = e.catalog();
    assert_eq!(c.len(), 2);
    let a1 = e.app(e.sns1);
    assert_eq!(a1.name, "Swapper");
    assert_eq!(a1.symbol, "APP");
    assert_eq!(a1.decimals, 8);
    assert_eq!(a1.url, "https://Swapper.example");
    assert_eq!(a1.status, "not_joined");
    assert!(a1.transfer_link, "есть индекс и 8 знаков — «код-сумма» доступна");
    let a2 = e.app(e.sns2);
    assert_eq!(a2.decimals, 2);
    assert!(!a2.transfer_link, "нет индекса и мало знаков — только окно приложения");
}

#[test]
fn linking_by_transfer_and_window() {
    let e = setup();
    let _: Result<u32, String> = e.upd(e.reg, owner(), "admin_refresh_catalog", encode_args(()).unwrap());

    // Неподтверждённый человек не может подключать приложения.
    let r = e.link_start(alice(), e.sns1);
    assert!(r.unwrap_err().contains("подтверждённых"));
    e.verify(alice(), "n-alice");
    e.verify(bob(), "n-bob");

    // Код: сумма от 0,0001 до 0,001 токена на счёт реестра; повторный вызов — тот же код.
    let s = e.link_start(alice(), e.sns1).unwrap();
    let amount = s.amount.unwrap();
    assert!((10_000..100_000).contains(&amount), "сумма-код {amount}");
    assert_eq!(s.to, e.link_account());
    assert_eq!(e.link_start(alice(), e.sns1).unwrap().amount, Some(amount));
    assert!(!s.window_code.is_empty());

    // Неверная сумма — не засчитывается.
    e.transfer(alice_app(), s.to, amount + 1).unwrap();
    e.sync_index();
    let r = e.link_check(alice(), e.sns1);
    assert!(r.unwrap_err().contains("пока не виден"));

    // Повторная проверка сразу — отклоняется (защита от спама).
    let r = e.link_check(alice(), e.sns1);
    assert!(r.unwrap_err().contains("подождите"));

    // Верная сумма с личного аккаунта в приложении → привязка.
    e.transfer(alice_app(), s.to, amount).unwrap();
    e.sync_index();
    e.pic.advance_time(Duration::from_secs(6));
    let l = e.link_check(alice(), e.sns1).unwrap();
    assert_eq!(l.app_principal, Some(alice_app()));
    assert_eq!(l.method.as_deref(), Some("transfer"));
    assert!(l.pending.is_none());
    assert_eq!(e.links(alice()).len(), 1);
    assert_eq!(e.app(e.sns1).links, 1);
    // Сумма-код осталась на счёте реестра («Операционные расходы»).
    assert!(e.balance(e.link_account()) >= amount);

    // Тот же аккаунт приложения нельзя подключить другому человеку.
    let r = e.link_by_transfer(bob(), alice_app());
    assert!(r.unwrap_err().contains("другим человеком"));

    // Перевод со счёта канистры приложения (кастодиальный кошелёк) — не личный аккаунт.
    let s = e.link_start(bob(), e.sns1).unwrap();
    let r: Result<Nat, String> = e.upd(e.demo, owner(), "send", encode_args((s.to, Nat::from(s.amount.unwrap()))).unwrap());
    r.unwrap();
    e.sync_index();
    e.pic.advance_time(Duration::from_secs(6));
    let r = e.link_check(bob(), e.sns1);
    assert!(r.unwrap_err().contains("канистры приложения"));

    // Способ «окно приложения»: страница приложения вызывает реестр от имени bob_app.
    let s = e.link_start(bob(), e.sns1).unwrap();
    let r: Result<String, String> = e.upd(e.reg, bob_app(), "link_with_code", encode_one(s.window_code.clone()).unwrap());
    assert_eq!(r.unwrap(), "Swapper");
    let l = e.links(bob()).into_iter().find(|l| l.root == e.sns1).unwrap();
    assert_eq!(l.app_principal, Some(bob_app()));
    assert_eq!(l.method.as_deref(), Some("window"));
    // Код окна одноразовый.
    let r: Result<String, String> = e.upd(e.reg, carol_app(), "link_with_code", encode_one(s.window_code).unwrap());
    assert!(r.is_err());

    // Приложение без индекса: только окно.
    let s = e.link_start(alice(), e.sns2).unwrap();
    assert!(s.amount.is_none());
    let r = e.link_check(alice(), e.sns2);
    assert!(r.unwrap_err().contains("окно"));

    // Истёкший код: через 31 минуту не принимается.
    e.pic.advance_time(Duration::from_secs(31 * 60));
    e.pic.tick();
    let r: Result<String, String> = e.upd(e.reg, alice_app(), "link_with_code", encode_one(s.window_code).unwrap());
    assert!(r.unwrap_err().contains("истёк"));

    // Отвязка: пауза перед привязкой этого аккаунта к другому человеку.
    let r: Result<(), String> = e.upd(e.reg, alice(), "unlink", encode_one(e.sns1).unwrap());
    r.unwrap();
    assert!(e.links(alice()).iter().all(|l| l.root != e.sns1));
    e.verify(carol(), "n-carol");
    let s = e.link_start(carol(), e.sns1).unwrap();
    let r: Result<String, String> = e.upd(e.reg, alice_app(), "link_with_code", encode_one(s.window_code).unwrap());
    assert!(r.unwrap_err().contains("недавно отключён"));
    // А сам владелец может подключить его снова.
    let s = e.link_start(alice(), e.sns1).unwrap();
    let r: Result<String, String> = e.upd(e.reg, alice_app(), "link_with_code", encode_one(s.window_code).unwrap());
    r.unwrap();
}

#[test]
fn activity_report_pays_cashback_into_frozen_vault() {
    let e = setup();
    let _: Result<u32, String> = e.upd(e.reg, owner(), "admin_refresh_catalog", encode_args(()).unwrap());
    e.verify(alice(), "n-alice");
    e.verify(bob(), "n-bob");
    e.link_by_transfer(alice(), alice_app()).unwrap();
    let s = e.link_start(bob(), e.sns1).unwrap();
    let r: Result<String, String> = e.upd(e.reg, bob_app(), "link_with_code", encode_one(s.window_code).unwrap());
    r.unwrap();

    // Условия: ставка не ниже 20%.
    assert!(e.set_terms(e.sns1, 1_999, 500_000).unwrap_err().contains("от 2000"));
    // Цена токена 0,0001 $, ставка 25% — чтобы кешбэк был заметен в единицах токена.
    let v = e.set_terms(e.sns1, 2_500, 100).unwrap();
    assert_eq!(v.status, "joined");

    // Отчёт принимается только от канистр приложения.
    let r: Result<Report, String> =
        e.upd(e.reg, alice(), "report_activity", encode_args((e.sns1, "x".to_string(), Vec::<ActivityEntry>::new())).unwrap());
    assert!(r.unwrap_err().contains("канистр приложения"));

    // Бюджет кешбэка: DAO приложения переводит токены на эскроу-субсчёт.
    let escrow = e.escrow(e.sns1);
    e.transfer(dao(), escrow, TOKEN).unwrap();

    // Активность: alice — больше, bob — меньше, carol не подключена.
    let mut ca = 0;
    for _ in 0..3 {
        ca += e.act(alice_app(), 300_000);
    }
    let cb = e.act(bob_app(), 100_000);
    let cc = e.act(carol_app(), 100_000);
    assert!(ca > cb && cb > 5_000_000 && cc > 0, "циклы: alice {ca}, bob {cb}, carol {cc}");
    let pending: u64 = e.qry(e.demo, owner(), "pending", encode_one(alice_app()).unwrap());
    assert_eq!(pending, ca);

    assert_eq!(e.report("2026-12").unwrap(), 3);
    let rep = e.reports(e.sns1).into_iter().find(|r| r.period == "2026-12").unwrap().report;
    assert_eq!(rep.status, "paid");
    assert_eq!(rep.entries, 3);
    assert_eq!(rep.matched, 2, "carol не подключена — её строка отброшена");
    assert_eq!(rep.verified, 2);
    assert_eq!(rep.cycles_matched, ca + cb);
    assert_eq!(rep.paid_units, rep.due_units);

    let expect = |c: u64| cashback::math::cashback_units(c, 1_350_000, 2_500, 100, 8);
    let alice_cb = e.cashback(alice());
    assert_eq!(alice_cb.len(), 1);
    assert_eq!(alice_cb[0].frozen_units, expect(ca));
    assert_eq!(alice_cb[0].cycles_total, ca);
    assert_eq!(alice_cb[0].symbol, "APP");
    let bob_cb = e.cashback(bob());
    assert_eq!(bob_cb[0].frozen_units, expect(cb));
    assert!(e.cashback(carol()).is_empty());

    // Деньги: в сейфе ровно сумма замороженных кешбэков, из эскроу ушло столько же + комиссия.
    assert_eq!(e.balance(e.vault()), expect(ca) + expect(cb));
    assert_eq!(e.balance(escrow), TOKEN - expect(ca) - expect(cb) - FEE);
    assert_eq!(e.app(e.sns1).status, "paying");

    // Повторный отчёт за тот же период — отклонён (счётчики приложения не теряются).
    e.act(alice_app(), 100_000);
    assert!(e.report("2026-12").unwrap_err().contains("уже принят"));
    let pending: u64 = e.qry(e.demo, owner(), "pending", encode_one(alice_app()).unwrap());
    assert!(pending > 0);

    // Неподтверждённым кешбэк не начисляется (кэш проверки — 10 минут).
    let r: Result<(), String> = e.upd(e.core, owner(), "admin_revoke_verification", encode_one(bob()).unwrap());
    r.unwrap();
    e.pic.advance_time(Duration::from_secs(11 * 60));
    e.act(bob_app(), 100_000);
    e.report("2026-12-b").unwrap();
    let rep = e.reports(e.sns1).into_iter().find(|r| r.period == "2026-12-b").unwrap().report;
    assert_eq!(rep.matched, 2);
    assert_eq!(rep.verified, 1);
    assert_eq!(e.cashback(bob())[0].frozen_units, expect(cb), "у bob без изменений");

    // Эскроу не хватает → выплата пропорционально, приложение «не платит».
    let left = e.balance(escrow);
    e.set_terms(e.sns1, 2_500, 1).unwrap(); // цена токена 0,000001 $ — долг огромный
    e.act(alice_app(), 300_000);
    e.report("2027-01").unwrap();
    let rep = e.reports(e.sns1).into_iter().find(|r| r.period == "2027-01").unwrap().report;
    assert_eq!(rep.status, "partial");
    assert!(rep.paid_units < rep.due_units);
    assert_eq!(rep.paid_units, left - FEE);
    assert_eq!(e.balance(escrow), 0);
    assert_eq!(e.app(e.sns1).status, "unpaid");
    // Сейф по-прежнему точно равен сумме кешбэков людей.
    let total: u64 = [alice(), bob()].iter().flat_map(|p| e.cashback(*p)).map(|c| c.frozen_units).sum();
    assert_eq!(e.balance(e.vault()), total);

    // Выход из программы: остаток эскроу возвращается казне DAO (только владельцем).
    e.transfer(dao(), escrow, TOKEN).unwrap();
    let to = Account { owner: dao(), subaccount: None };
    let r: Result<EscrowReturn, String> = e.upd(e.reg, owner(), "owner_return_escrow", encode_args((e.sns1, to)).unwrap());
    assert!(r.unwrap_err().contains("выведите"), "пока приложение в программе — нельзя");
    let r: Result<AppView, String> = e.upd(e.reg, owner(), "owner_set_terms", encode_args((e.sns1, Option::<TermsInput>::None)).unwrap());
    assert_eq!(r.unwrap().status, "not_joined");
    let r: Result<EscrowReturn, String> = e.upd(e.reg, alice(), "owner_return_escrow", encode_args((e.sns1, to)).unwrap());
    assert!(r.is_err(), "только владелец");
    let dao_before = e.balance(to);
    let r: Result<EscrowReturn, String> = e.upd(e.reg, owner(), "owner_return_escrow", encode_args((e.sns1, to)).unwrap());
    assert_eq!(r.unwrap().amount, TOKEN - FEE);
    assert_eq!(e.balance(to), dao_before + TOKEN - FEE);
    assert_eq!(e.balance(escrow), 0);
    assert_eq!(e.app(e.sns1).last_return.unwrap().amount, TOKEN - FEE);
    // Сейф не тронут.
    assert_eq!(e.balance(e.vault()), total);

    // Отвязка не трогает замороженный кешбэк.
    let r: Result<(), String> = e.upd(e.reg, alice(), "unlink", encode_one(e.sns1).unwrap());
    r.unwrap();
    assert!(e.cashback(alice())[0].frozen_units > 0);

    // Обновление канистры: связи, кешбэк и отчёты сохраняются.
    let before = (e.cashback(alice()), e.links(bob()).len(), e.reports(e.sns1).len());
    e.pic
        .upgrade_canister(e.reg, wasm("CASHBACK_WASM"), encode_one(Option::<InitArgs>::None).unwrap(), Some(owner()))
        .unwrap();
    assert_eq!(e.cashback(alice())[0].frozen_units, before.0[0].frozen_units);
    assert_eq!(e.links(bob()).len(), before.1);
    assert_eq!(e.reports(e.sns1).len(), before.2);
    let _ = e.sns2;
}
