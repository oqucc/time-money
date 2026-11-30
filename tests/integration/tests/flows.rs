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
/// Скорость «на руки» при цене на цели: потолок 0,8 TIME в час (решение 30.11.2026).
const RATE: u64 = TIME * 8 / 10;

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
    assert_eq!(me.rate_e8s_per_hour, RATE);

    env.advance(2 * HOUR);
    let me = env.me(alice());
    approx(me.accrued_e8s, 2 * RATE, TIME / 100);
    assert_eq!(me.claimable_e8s, 0, "до верификации получить нельзя");

    let err = env.claim(alice()).unwrap_err();
    assert!(err.contains("верификации"), "{err}");

    env.verify(alice(), "human-1").unwrap();
    let ok = env.claim(alice()).unwrap();
    approx(ok.amount_e8s, 2 * RATE, TIME / 100);
    assert_eq!(env.balance(alice()), ok.amount_e8s, "баланс в леджере = выпущенному");

    // Повторный claim сразу — почти нечего получать (только секунды).
    env.advance(HOUR);
    let ok2 = env.claim(alice()).unwrap();
    approx(ok2.amount_e8s, RATE, TIME / 100);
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
    approx(me.accrued_e8s, 30 * 24 * RATE, TIME / 100);
    assert_eq!(me.rate_e8s_per_hour, 0, "после 30 дней без верификации начисление стоит");

    env.verify(alice(), "human-1").unwrap();
    env.advance(HOUR);
    let ok = env.claim(alice()).unwrap();
    // 30 дней до лимита + 1 час после верификации; 15 дней разрыва сгорели.
    approx(ok.amount_e8s, 30 * 24 * RATE + RATE, TIME / 100);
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

    // Допустимый скачок — 100%: +90% проходит, +150% без force отклоняется, с force — проходит.
    env.upsert_country("BB", 285_000, 1_000_000, false).unwrap();
    assert!(env.upsert_country("AA", 350_000, 1_000_000, false).unwrap_err().contains("превышает"));
    env.upsert_country("AA", 350_000, 1_000_000, true).unwrap();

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
    assert_eq!(r.k_after_ppm, 800_000, "старт — на потолке 0,8");

    // Меньше 4 стран — безопасный режим.
    env.upsert_country("AA", 300_000, 1_000_000, false).unwrap();
    env.upsert_country("BB", 300_000, 1_000_000, false).unwrap();
    env.upsert_country("CC", 300_000, 1_000_000, false).unwrap();
    let _: Result<(), String> = env.update(owner(), "admin_set_market_price", encode_args((200_000u64,)).unwrap());
    let r: Result<TickReport, String> = env.update(owner(), "admin_regulator_tick", encode_args(()).unwrap());
    assert!(matches!(r.unwrap().status, RegulatorStatus::SafeMode(m) if m.contains('4')));

    env.upsert_country("DD", 300_000, 1_000_000, false).unwrap();
    // Цель T = 300 / 730 ≈ 0.411 USD; рынок 0.20 USD → d ≈ −51.3% → k = 0,8 · 0,487 ≈ 39%.
    // Шаг не ограничен: k сразу встаёт на нужное значение.
    let r: Result<TickReport, String> = env.update(owner(), "admin_regulator_tick", encode_args(()).unwrap());
    let r = r.unwrap();
    assert_eq!(r.status, RegulatorStatus::Active);
    let target = 300_000_000u64 / 730;
    let expected_k = 800_000 * (1_000_000 - (target - 200_000) * 1_000_000 / target) / 1_000_000;
    approx(r.k_after_ppm, expected_k, 100);

    // Час при k ≈ 0,39: пользователю ≈ 0,39 TIME, казне остальное.
    let _ = env.claim(alice()); // обнулить накопленное (может быть «нечего получать»)
    let treasury_before = env.stats().treasury_e8s;
    env.advance(HOUR);
    let ok = env.claim(alice()).unwrap();
    approx(ok.amount_e8s, expected_k * TIME / 1_000_000, TIME / 1000);
    approx(env.stats().treasury_e8s - treasury_before, (1_000_000 - expected_k) * TIME / 1_000_000, TIME / 1000);

    // Таймер раз в час не делает шаг раньше суточного интервала.
    let _: Result<(), String> = env.update(owner(), "admin_set_market_price", encode_args((500_000u64,)).unwrap());
    env.advance(3 * HOUR);
    let k: Vec<KPoint> = env.query(owner(), "get_k_history", encode_args((10u32,)).unwrap());
    approx(k.last().unwrap().k_ppm, expected_k, 100);
    // Через сутки цена выше цели → таймер поднимает k сразу до потолка 0,8.
    env.advance(DAY);
    env.advance(HOUR);
    let k: Vec<KPoint> = env.query(owner(), "get_k_history", encode_args((10u32,)).unwrap());
    assert_eq!(k.last().unwrap().k_ppm, 800_000, "потолок скорости 0,8");
}

#[test]
fn owner_sets_params_with_validation() {
    let env = setup();
    let mut p = env.stats().params;
    assert_eq!((p.k_min_ppm, p.k_max_ppm, p.max_step_ppm, p.min_countries, p.max_basket_jump_ppm), (10_000, 800_000, 1_000_000, 4, 1_000_000));
    p.min_countries = 5;
    p.k_min_ppm = 20_000;
    let r: Result<(), String> = env.update(owner(), "owner_set_params", encode_one(p.clone()).unwrap());
    r.unwrap();
    assert_eq!(env.stats().params, p);
    // Не владелец не может менять параметры.
    assert!(env.pic.update_call(env.core, alice(), "owner_set_params", encode_one(p.clone()).unwrap()).is_err()
        || {
            let r: Result<(), String> = env.update(alice(), "owner_set_params", encode_one(p.clone()).unwrap());
            r.is_err()
        });
    // Некорректные значения отклоняются.
    let mut bad = p.clone();
    bad.k_min_ppm = 999_000; // больше максимума
    let r: Result<(), String> = env.update(owner(), "owner_set_params", encode_one(bad).unwrap());
    assert!(r.is_err());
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

    // Обновление как при настоящей выкладке: остановить (канистра дожидается ответов
    // на свои исходящие вызовы, например к XRC), обновить тем же кодом, запустить.
    env.pic.stop_canister(env.core, Some(owner())).expect("stop");
    env.pic
        .upgrade_canister(env.core, wasm("TIME_CORE_WASM"), encode_one(None::<InitArgs>).unwrap(), Some(owner()))
        .expect("upgrade");
    env.pic.start_canister(env.core, Some(owner())).expect("start");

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

// ───────────────────────────── Курсы валют (XRC) ─────────────────────────────

fn install_mock_xrc(env: &Env) -> Principal {
    let xrc = env.pic.create_canister_with_settings(Some(owner()), None);
    env.pic.add_cycles(xrc, 10_000_000_000_000);
    env.pic.install_canister(xrc, wasm("MOCK_XRC_WASM"), encode_args(()).unwrap(), Some(owner()));
    let r: Result<(), String> = env.update(owner(), "owner_set_xrc", encode_one(Some(xrc)).unwrap());
    r.unwrap();
    xrc
}

fn refresh_fx(env: &Env, who: Principal, currencies: &[&str]) -> Result<Vec<FxResult>, String> {
    let list: Vec<String> = currencies.iter().map(|c| c.to_string()).collect();
    env.update(who, "admin_refresh_fx", encode_one(list).unwrap())
}

fn country_input(code: &str, currency: &str, basket_milli: u64, fx_micro: u64) -> CountryInput {
    CountryInput {
        code: code.into(),
        name: format!("Страна {code}"),
        currency: currency.into(),
        basket_local_milli: basket_milli,
        local_per_usd_micro: fx_micro,
        period: "2026-11".into(),
        source_url: String::new(),
        source_sha256: String::new(),
    }
}

#[test]
fn fx_from_exchange_rate_canister() {
    let env = setup();
    let xrc = install_mock_xrc(&env);

    // Не администратор не может тратить циклы канистры на XRC.
    let denied = env.pic.update_call(env.core, alice(), "admin_refresh_fx", encode_one(vec!["MXN".to_string()]).unwrap());
    assert!(denied.is_err(), "обновление курсов доступно только администратору");

    // Без курса и без ручного значения страну сохранить нельзя.
    let r: Result<CountryView, String> =
        env.update(owner(), "oracle_upsert_country", encode_args((country_input("MX", "MXN", 2_594_390, 0), false)).unwrap());
    assert!(r.unwrap_err().contains("Обновить курсы"));

    // MXN — сразу; BRL — через откат на вчерашние форекс-данные; XXX — неизвестна.
    let res = refresh_fx(&env, owner(), &["mxn", "BRL", "XXX", "USD", "MXN"]).unwrap();
    assert_eq!(res.len(), 3, "дубликаты и USD отброшены");
    let by = |c: &str| res.iter().find(|r| r.currency == c).unwrap().clone();
    assert_eq!(by("MXN").rate.unwrap().local_per_usd_micro, 19_659_800);
    assert_eq!(by("MXN").rate.unwrap().sources, 7);
    assert_eq!(by("BRL").rate.unwrap().local_per_usd_micro, 5_868_000);
    assert!(by("XXX").error.unwrap().contains("вручную"));

    // Курс подставляется канистрой: присланный администратором игнорируется.
    let r: Result<CountryView, String> = env.update(
        owner(),
        "oracle_upsert_country",
        encode_args((country_input("MX", "MXN", 2_594_390, 1_000_000), false)).unwrap(),
    );
    let view = r.unwrap();
    assert_eq!(view.country.local_per_usd_micro, 19_659_800);
    approx(view.basket_usd_micro, 131_964_000, 1_000); // 2594.39 / 19.6598 ≈ $131.96

    // Валюта, которой нет в XRC: принимается ручной курс.
    let r: Result<CountryView, String> = env.update(
        owner(),
        "oracle_upsert_country",
        encode_args((country_input("XX", "XXX", 100_000, 2_000_000), false)).unwrap(),
    );
    assert_eq!(r.unwrap().basket_usd_micro, 50_000_000);

    // Частые нажатия не сжигают циклы.
    assert!(refresh_fx(&env, owner(), &["MXN"]).unwrap_err().contains("меньше минуты"));

    // Новый курс применяется к уже сохранённой стране без пометки «корзина обновлена».
    let before: OracleView = env.query(owner(), "get_oracle", encode_args(()).unwrap());
    let mx_before = before.countries.iter().find(|c| c.country.code == "MX").unwrap().country.clone();
    env.pic.update_call(xrc, owner(), "set_rate", encode_args(("MXN".to_string(), 20_000_000_000u64)).unwrap()).unwrap();
    env.advance(Duration::from_secs(61));
    refresh_fx(&env, owner(), &["MXN"]).unwrap();
    let after: OracleView = env.query(owner(), "get_oracle", encode_args(()).unwrap());
    let mx = after.countries.iter().find(|c| c.country.code == "MX").unwrap();
    assert_eq!(mx.country.local_per_usd_micro, 20_000_000);
    assert_eq!(mx.country.updated_at, mx_before.updated_at);
    approx(mx.basket_usd_micro, 129_719_500, 1_000);

    let rates: Vec<FxRate> = env.query(owner(), "get_fx_rates", encode_args(()).unwrap());
    assert_eq!(rates.len(), 2);
}

#[test]
fn fx_refreshes_daily_by_timer() {
    let env = setup();
    let xrc = install_mock_xrc(&env);
    refresh_fx(&env, owner(), &["TRY"]).unwrap();
    let r: Result<CountryView, String> =
        env.update(owner(), "oracle_upsert_country", encode_args((country_input("TR", "TRY", 9_506_000, 0), false)).unwrap());
    approx(r.unwrap().basket_usd_micro, 188_350_000, 100_000);

    env.pic.update_call(xrc, owner(), "set_rate", encode_args(("TRY".to_string(), 51_000_000_000u64)).unwrap()).unwrap();
    // Через сутки таймер (раз в час) сам обновляет курсы валют сохранённых стран.
    for _ in 0..25 {
        env.advance(HOUR);
    }
    for _ in 0..20 {
        env.pic.tick();
    }
    let rates: Vec<FxRate> = env.query(owner(), "get_fx_rates", encode_args(()).unwrap());
    assert_eq!(rates[0].local_per_usd_micro, 51_000_000);
    let oracle: OracleView = env.query(owner(), "get_oracle", encode_args(()).unwrap());
    assert_eq!(oracle.countries[0].country.local_per_usd_micro, 51_000_000);
}

#[test]
fn upgrade_is_refused_while_outgoing_calls_are_pending() {
    let env = setup();
    install_mock_xrc(&env);
    // Запрос курсов отправлен, но ответ XRC ещё не пришёл.
    let msg = env
        .pic
        .submit_call(env.core, owner(), "admin_refresh_fx", encode_one(vec!["MXN".to_string()]).unwrap())
        .unwrap();
    env.pic.tick();
    let r = env.pic.upgrade_canister(env.core, wasm("TIME_CORE_WASM"), encode_one(None::<InitArgs>).unwrap(), Some(owner()));
    assert!(r.is_err(), "обновление во время исходящего вызова должно отклоняться");

    // Ответ пришёл — обновление проходит, курс сохранён.
    let res = env.pic.await_call(msg).unwrap();
    let res: Result<Vec<FxResult>, String> = decode_one(&res).unwrap();
    assert!(res.unwrap()[0].rate.is_some());
    env.pic
        .upgrade_canister(env.core, wasm("TIME_CORE_WASM"), encode_one(None::<InitArgs>).unwrap(), Some(owner()))
        .expect("upgrade после завершения вызовов");
    let rates: Vec<FxRate> = env.query(owner(), "get_fx_rates", encode_args(()).unwrap());
    assert_eq!(rates.len(), 1);
}
