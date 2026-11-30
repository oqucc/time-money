//! Интеграционные тесты ядра на PocketIC с настоящим ICRC-леджером DFINITY.
//!
//! Перед запуском: `scripts/test.sh` (собирает wasm, скачивает леджер, задаёт
//! переменные TIME_CORE_WASM, LEDGER_WASM, POCKET_IC_BIN).

use candid::{decode_one, encode_args, encode_one, CandidType, Nat, Principal};
use icrc_ledger_types::icrc1::account::Account;
use pocket_ic::{PocketIc, PocketIcBuilder};
use std::time::Duration;
use time_core::types::*;
use time_core::Role;

const HOUR: Duration = Duration::from_secs(3_600);
const DAY: Duration = Duration::from_secs(86_400);
const TIME: u64 = 100_000_000;

fn owner() -> Principal {
    Principal::self_authenticating(b"owner")
}
fn alice() -> Principal {
    Principal::self_authenticating(b"alice")
}
fn bob() -> Principal {
    Principal::self_authenticating(b"bob")
}

struct Env {
    pic: PocketIc,
    core: Principal,
    ledger: Principal,
}

fn wasm(var: &str) -> Vec<u8> {
    let path = std::env::var(var).unwrap_or_else(|_| panic!("{var} не задан — запустите scripts/test.sh"));
    std::fs::read(&path).unwrap_or_else(|e| panic!("не удалось прочитать {path}: {e}"))
}

fn setup() -> Env {
    let pic = PocketIcBuilder::new().with_application_subnet().build();
    let core = pic.create_canister_with_settings(Some(owner()), None);
    pic.add_cycles(core, 100_000_000_000_000);
    let ledger = pic.create_canister_with_settings(Some(owner()), None);
    pic.add_cycles(ledger, 100_000_000_000_000);

    // Леджер: minting account — канистра ядра.
    let ledger_init = format!(
        r#"(variant {{ Init = record {{
            token_symbol = "TIME";
            token_name = "Time";
            minting_account = record {{ owner = principal "{core}" }};
            transfer_fee = 10_000 : nat;
            decimals = opt (8 : nat8);
            metadata = vec {{}};
            initial_balances = vec {{}};
            archive_options = record {{
                num_blocks_to_archive = 1000 : nat64;
                trigger_threshold = 2000 : nat64;
                controller_id = principal "{owner}";
            }};
            feature_flags = opt record {{ icrc2 = true }};
        }} }})"#,
        core = core,
        owner = owner()
    );
    let args = candid_parser::parse_idl_args(&ledger_init).expect("ledger args").to_bytes().unwrap();
    pic.install_canister(ledger, wasm("LEDGER_WASM"), args, Some(owner()));

    let init = Some(InitArgs { owner: Some(owner()), ledger: Some(ledger) });
    pic.install_canister(core, wasm("TIME_CORE_WASM"), encode_one(init).unwrap(), Some(owner()));
    Env { pic, core, ledger }
}

impl Env {
    fn update<T: CandidType + for<'de> candid::Deserialize<'de>>(
        &self,
        sender: Principal,
        method: &str,
        args: Vec<u8>,
    ) -> T {
        let bytes = self.pic.update_call(self.core, sender, method, args).unwrap_or_else(|e| panic!("{method}: {e:?}"));
        decode_one(&bytes).unwrap()
    }
    fn query<T: CandidType + for<'de> candid::Deserialize<'de>>(
        &self,
        sender: Principal,
        method: &str,
        args: Vec<u8>,
    ) -> T {
        let bytes = self.pic.query_call(self.core, sender, method, args).unwrap_or_else(|e| panic!("{method}: {e:?}"));
        decode_one(&bytes).unwrap()
    }
    fn me(&self, p: Principal) -> MeView {
        self.query(p, "get_me", encode_args(()).unwrap())
    }
    fn stats(&self) -> StatsView {
        self.query(owner(), "get_stats", encode_args(()).unwrap())
    }
    fn register(&self, p: Principal) -> MeView {
        let r: Result<MeView, String> = self.update(p, "register", encode_args(()).unwrap());
        r.unwrap()
    }
    fn verify(&self, p: Principal, nullifier: &str) -> Result<(), String> {
        self.update(owner(), "admin_verify", encode_args((p, nullifier.to_string())).unwrap())
    }
    fn claim(&self, p: Principal) -> Result<ClaimOk, String> {
        self.update(p, "claim", encode_args(()).unwrap())
    }
    fn advance(&self, d: Duration) {
        self.pic.advance_time(d);
        self.pic.tick();
    }
    fn balance(&self, p: Principal) -> u64 {
        let acc = Account { owner: p, subaccount: None };
        let bytes = self.pic.query_call(self.ledger, p, "icrc1_balance_of", encode_one(acc).unwrap()).unwrap();
        let n: Nat = decode_one(&bytes).unwrap();
        n.0.try_into().unwrap()
    }
    fn upsert_country(&self, code: &str, basket_milli: u64, fx_micro: u64, force: bool) -> Result<CountryView, String> {
        let input = CountryInput {
            code: code.into(),
            name: format!("Страна {code}"),
            currency: "USD".into(),
            basket_local_milli: basket_milli,
            local_per_usd_micro: fx_micro,
            period: "2026-10".into(),
            source_url: "https://example.org/report.pdf".into(),
            source_sha256: String::new(),
        };
        self.update(owner(), "oracle_upsert_country", encode_args((input, force)).unwrap())
    }
}

fn approx(actual: u64, expected: u64, tolerance: u64) {
    assert!(
        actual.abs_diff(expected) <= tolerance,
        "ожидалось {expected} ± {tolerance}, получено {actual}"
    );
}

#[test]
fn full_flow_register_accrue_verify_claim() {
    let env = setup();
    let me = env.register(alice());
    assert!(me.registered && !me.verified);
    assert_eq!(me.rate_e8s_per_hour, TIME);

    env.advance(2 * HOUR);
    let me = env.me(alice());
    approx(me.accrued_e8s, 2 * TIME, TIME / 100);
    assert_eq!(me.claimable_e8s, 0, "до верификации получить нельзя");

    let err = env.claim(alice()).unwrap_err();
    assert!(err.contains("верификации"), "{err}");

    env.verify(alice(), "human-1").unwrap();
    let ok = env.claim(alice()).unwrap();
    approx(ok.amount_e8s, 2 * TIME, TIME / 100);
    assert_eq!(env.balance(alice()), ok.amount_e8s, "баланс в леджере = выпущенному");

    // Повторный claim сразу — почти нечего получать (только секунды).
    env.advance(HOUR);
    let ok2 = env.claim(alice()).unwrap();
    approx(ok2.amount_e8s, TIME, TIME / 100);
    let s = env.stats();
    assert_eq!(s.minted_e8s, ok.amount_e8s + ok2.amount_e8s);
    assert_eq!(s.in_flight_e8s, 0);
    assert_eq!(s.verified, 1);
}

#[test]
fn preverification_accrual_capped_at_30_days() {
    let env = setup();
    env.register(alice());
    env.advance(45 * DAY);
    let me = env.me(alice());
    approx(me.accrued_e8s, 30 * 24 * TIME, TIME / 100);
    assert_eq!(me.rate_e8s_per_hour, 0, "после 30 дней без верификации начисление стоит");

    env.verify(alice(), "human-1").unwrap();
    env.advance(HOUR);
    let ok = env.claim(alice()).unwrap();
    // 30 дней до лимита + 1 час после верификации; 15 дней разрыва сгорели.
    approx(ok.amount_e8s, 30 * 24 * TIME + TIME, TIME / 100);
}

#[test]
fn one_human_one_account_and_access_control() {
    let env = setup();
    env.register(alice());
    env.register(bob());
    env.verify(alice(), "human-1").unwrap();
    let err = env.verify(bob(), "human-1").unwrap_err();
    assert!(err.contains("другом аккаунте"), "{err}");
    assert!(env.verify(alice(), "human-2").unwrap_err().contains("Уже"));

    // Отзыв и повторное подтверждение ТОГО ЖЕ аккаунта тем же идентификатором — можно.
    let _: Result<(), String> = env.update(owner(), "admin_revoke_verification", encode_args((alice(),)).unwrap());
    assert!(!env.me(alice()).verified);
    env.verify(alice(), "human-1").unwrap();
    assert!(env.me(alice()).verified);
    // А чужой аккаунт этим идентификатором по-прежнему не подтвердить, даже после отзыва.
    let _: Result<(), String> = env.update(owner(), "admin_revoke_verification", encode_args((alice(),)).unwrap());
    assert!(env.verify(bob(), "human-1").unwrap_err().contains("другом аккаунте"));
    env.verify(alice(), "human-1").unwrap();

    // Анонимный вызов отклоняется guard'ом.
    let anon = env.pic.update_call(env.core, Principal::anonymous(), "register", encode_args(()).unwrap());
    assert!(anon.is_err());
    // Не-админ не может верифицировать.
    let r = env.pic.update_call(env.core, bob(), "admin_verify", encode_args((bob(), "x".to_string())).unwrap());
    assert!(r.is_err());
    // Роли.
    let role: Role = env.query(owner(), "my_role", encode_args(()).unwrap());
    assert!(role.is_owner && role.is_admin);
    let role: Role = env.query(bob(), "my_role", encode_args(()).unwrap());
    assert!(!role.is_owner && !role.is_admin);
}

#[test]
fn oracle_median_sma_and_jump_protection() {
    let env = setup();
    // 140 USD и 150 USD (курс 1:1 для простоты).
    env.upsert_country("AA", 140_000, 1_000_000, false).unwrap();
    env.upsert_country("BB", 150_000, 1_000_000, false).unwrap();
    let o: OracleView = env.query(owner(), "get_oracle", encode_args(()).unwrap());
    assert_eq!(o.median_now_usd_micro, Some(145_000_000));
    assert_eq!(o.sma_usd_micro, Some(145_000_000));
    assert_eq!(o.target_price_usd_micro, Some(145_000_000 / 730));

    // Скачок +50% без force отклоняется, с force — проходит.
    assert!(env.upsert_country("AA", 210_000, 1_000_000, false).unwrap_err().contains("превышает"));
    env.upsert_country("AA", 210_000, 1_000_000, true).unwrap();

    // Некорректные данные.
    assert!(env.upsert_country("aa", 1, 1, false).is_err());
    assert!(env.upsert_country("CC", 0, 1, false).is_err());
}

#[test]
fn regulator_safe_mode_then_lowers_k_and_feeds_treasury() {
    let env = setup();
    env.register(alice());
    env.verify(alice(), "human-1").unwrap();

    // Нет данных → безопасный режим, k не меняется.
    let r: Result<TickReport, String> = env.update(owner(), "admin_regulator_tick", encode_args(()).unwrap());
    let r = r.unwrap();
    assert!(matches!(r.status, RegulatorStatus::SafeMode(_)));
    assert_eq!(r.k_after_ppm, 1_000_000);

    env.upsert_country("AA", 300_000, 1_000_000, false).unwrap();
    env.upsert_country("BB", 300_000, 1_000_000, false).unwrap();
    // Цель ≈ 0.41 USD; рынок 0.20 USD — сильно ниже.
    let _: Result<(), String> = env.update(owner(), "admin_set_market_price", encode_args((200_000u64,)).unwrap());
    let r: Result<TickReport, String> = env.update(owner(), "admin_regulator_tick", encode_args(()).unwrap());
    let r = r.unwrap();
    assert_eq!(r.status, RegulatorStatus::Active);
    assert_eq!(r.k_after_ppm, 980_000, "шаг ограничен 2%");

    // Час при k = 0.98: пользователю 0.98 TIME, казне 0.02 TIME.
    let _ = env.claim(alice()); // обнулить накопленное (может быть «нечего получать»)
    let treasury_before = env.stats().treasury_e8s;
    env.advance(HOUR);
    let ok = env.claim(alice()).unwrap();
    approx(ok.amount_e8s, 98 * TIME / 100, TIME / 1000);
    approx(env.stats().treasury_e8s - treasury_before, 2 * TIME / 100, TIME / 1000);

    // Таймер раз в час не делает шаг раньше суточного интервала — k не меняется.
    env.advance(3 * HOUR);
    let k: Vec<KPoint> = env.query(owner(), "get_k_history", encode_args((10u32,)).unwrap());
    assert_eq!(k.last().unwrap().k_ppm, 980_000);
    // А через сутки таймер сам делает следующий шаг.
    env.advance(DAY);
    env.advance(HOUR);
    let k: Vec<KPoint> = env.query(owner(), "get_k_history", encode_args((10u32,)).unwrap());
    assert_eq!(k.last().unwrap().k_ppm, 960_000, "суточный шаг регулятора по таймеру");
}

#[test]
fn upgrade_preserves_all_state() {
    let env = setup();
    env.register(alice());
    env.register(bob());
    env.verify(alice(), "human-1").unwrap();
    env.advance(3 * HOUR);
    env.claim(alice()).unwrap();
    env.upsert_country("AA", 140_000, 1_000_000, false).unwrap();
    env.upsert_country("BB", 150_000, 1_000_000, false).unwrap();
    let _: Result<(), String> = env.update(owner(), "admin_set_market_price", encode_args((100_000u64,)).unwrap());
    let _: Result<TickReport, String> = env.update(owner(), "admin_regulator_tick", encode_args(()).unwrap());
    env.advance(HOUR);

    let before_alice = env.me(alice());
    let before_bob = env.me(bob());
    let before_stats = env.stats();
    let before_oracle: OracleView = env.query(owner(), "get_oracle", encode_args(()).unwrap());

    // Обновление тем же кодом без аргументов (как при обычном деплое новой версии).
    env.pic
        .upgrade_canister(env.core, wasm("TIME_CORE_WASM"), encode_one(None::<InitArgs>).unwrap(), Some(owner()))
        .expect("upgrade");

    let after_alice = env.me(alice());
    let after_bob = env.me(bob());
    let after_stats = env.stats();
    let after_oracle: OracleView = env.query(owner(), "get_oracle", encode_args(()).unwrap());

    assert_eq!(before_alice.claimed_e8s, after_alice.claimed_e8s);
    assert_eq!(before_alice.verified_at, after_alice.verified_at);
    approx(after_alice.accrued_e8s, before_alice.accrued_e8s, TIME / 100);
    assert_eq!(before_bob.registered_at, after_bob.registered_at);
    assert_eq!(before_stats.users, after_stats.users);
    assert_eq!(before_stats.verified, after_stats.verified);
    assert_eq!(before_stats.minted_e8s, after_stats.minted_e8s);
    assert_eq!(before_stats.treasury_e8s, after_stats.treasury_e8s);
    assert_eq!(before_stats.k_ppm, after_stats.k_ppm);
    assert_eq!(before_stats.market.price_usd_micro, after_stats.market.price_usd_micro);
    assert_eq!(before_oracle.countries.len(), after_oracle.countries.len());
    assert_eq!(before_oracle.history, after_oracle.history);
    let role: Role = env.query(owner(), "my_role", encode_args(()).unwrap());
    assert!(role.is_owner, "владелец сохранился после обновления");

    // Канистра продолжает работать после обновления.
    env.advance(HOUR);
    assert!(env.claim(alice()).is_ok());
}

#[test]
fn anonymous_owner_is_rejected_at_install() {
    let pic = PocketIcBuilder::new().with_application_subnet().build();
    let core = pic.create_canister_with_settings(Some(owner()), None);
    pic.add_cycles(core, 100_000_000_000_000);
    let ok = Some(InitArgs { owner: Some(owner()), ledger: None });
    pic.install_canister(core, wasm("TIME_CORE_WASM"), encode_one(ok).unwrap(), Some(owner()));
    let anon = Some(InitArgs { owner: Some(Principal::anonymous()), ledger: None });
    let r = pic.reinstall_canister(core, wasm("TIME_CORE_WASM"), encode_one(anon).unwrap(), Some(owner()));
    assert!(r.is_err(), "установка с анонимным владельцем должна падать");
}
