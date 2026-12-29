//! «Накопление» и пожертвования: ядро + настоящий ICRC-леджер на PocketIC.

use candid::{decode_one, encode_args, encode_one, CandidType, Nat, Principal};
use icrc_ledger_types::icrc1::account::Account;
use icrc_ledger_types::icrc2::approve::{ApproveArgs, ApproveError};
use pocket_ic::{PocketIc, PocketIcBuilder};
use std::time::Duration;
use time_core::types::*;

const HOUR: Duration = Duration::from_secs(3_600);
const TIME: u64 = 100_000_000;
const FEE: u64 = 10_000;
const YEAR_H: u64 = 8_760;

fn owner() -> Principal {
    Principal::self_authenticating(b"owner")
}
fn alice() -> Principal {
    Principal::self_authenticating(b"alice")
}
fn bob() -> Principal {
    Principal::self_authenticating(b"bob")
}

fn wasm(var: &str) -> Vec<u8> {
    let path = std::env::var(var).unwrap_or_else(|_| panic!("{var} не задан — запустите scripts/test.sh"));
    std::fs::read(&path).unwrap_or_else(|e| panic!("не удалось прочитать {path}: {e}"))
}

fn approx(actual: u64, expected: u64, tol: u64) {
    assert!(actual.abs_diff(expected) <= tol, "ожидалось {expected} ± {tol}, получено {actual}");
}

struct Env {
    pic: PocketIc,
    core: Principal,
    ledger: Principal,
}

fn setup_with(core_wasm: Vec<u8>) -> Env {
    let pic = PocketIcBuilder::new().with_application_subnet().build();
    let core = pic.create_canister_with_settings(Some(owner()), None);
    let ledger = pic.create_canister_with_settings(Some(owner()), None);
    for c in [core, ledger] {
        pic.add_cycles(c, 100_000_000_000_000);
    }
    let ledger_init = format!(
        r#"(variant {{ Init = record {{
            token_symbol = "TIME"; token_name = "Time";
            minting_account = record {{ owner = principal "{core}" }};
            transfer_fee = 10_000 : nat; decimals = opt (8 : nat8);
            metadata = vec {{}}; initial_balances = vec {{}};
            archive_options = record {{ num_blocks_to_archive = 1000 : nat64; trigger_threshold = 2000 : nat64; controller_id = principal "{owner}" }};
            feature_flags = opt record {{ icrc2 = true }};
        }} }})"#,
        owner = owner()
    );
    let args = candid_parser::parse_idl_args(&ledger_init).unwrap().to_bytes().unwrap();
    pic.install_canister(ledger, wasm("LEDGER_WASM"), args, Some(owner()));
    let init = Some(InitArgs { owner: Some(owner()), ledger: Some(ledger) });
    pic.install_canister(core, core_wasm, encode_one(init).unwrap(), Some(owner()));
    Env { pic, core, ledger }
}

#[derive(CandidType, candid::Deserialize)]
struct OldStats {
    k_ppm: u64,
    params: Params,
}

impl Env {
    fn call<T: CandidType + for<'de> candid::Deserialize<'de>>(&self, who: Principal, method: &str, args: Vec<u8>) -> T {
        let bytes = self.pic.update_call(self.core, who, method, args).unwrap_or_else(|e| panic!("{method}: {e:?}"));
        decode_one(&bytes).unwrap()
    }
    fn query<T: CandidType + for<'de> candid::Deserialize<'de>>(&self, who: Principal, method: &str, args: Vec<u8>) -> T {
        let bytes = self.pic.query_call(self.core, who, method, args).unwrap_or_else(|e| panic!("{method}: {e:?}"));
        decode_one(&bytes).unwrap()
    }
    fn advance(&self, d: Duration) {
        self.pic.advance_time(d);
        self.pic.tick();
    }
    fn human(&self, p: Principal, n: &str) {
        let _: Result<MeView, String> = self.call(p, "register", encode_args(()).unwrap());
        let r: Result<(), String> = self.call(owner(), "admin_verify", encode_args((p, n.to_string())).unwrap());
        r.unwrap();
    }
    fn claim(&self, p: Principal) -> Result<ClaimOk, String> {
        self.call(p, "claim", encode_args(()).unwrap())
    }
    fn me(&self, p: Principal) -> MeView {
        self.query(p, "get_me", encode_args(()).unwrap())
    }
    /// Статистика версии, работающей в сети: в ней нет новых полей ответа, поэтому
    /// читаем только то, что есть в обеих версиях.
    fn old_stats(&self) -> OldStats {
        self.query(owner(), "get_stats", encode_args(()).unwrap())
    }
    fn stats(&self) -> StatsView {
        self.query(owner(), "get_stats", encode_args(()).unwrap())
    }
    fn wallet(&self, p: Principal) -> u64 {
        let bytes = self
            .pic
            .query_call(self.ledger, p, "icrc1_balance_of", encode_one(Account { owner: p, subaccount: None }).unwrap())
            .unwrap();
        let n: Nat = decode_one(&bytes).unwrap();
        n.0.try_into().unwrap()
    }
    fn supply(&self) -> u64 {
        let bytes = self.pic.query_call(self.ledger, owner(), "icrc1_total_supply", encode_args(()).unwrap()).unwrap();
        let n: Nat = decode_one(&bytes).unwrap();
        n.0.try_into().unwrap()
    }
    fn approve(&self, p: Principal, amount: u64) {
        let a = ApproveArgs {
            from_subaccount: None,
            spender: Account { owner: self.core, subaccount: None },
            amount: Nat::from(amount),
            expected_allowance: None,
            expires_at: None,
            fee: None,
            memo: None,
            created_at_time: None,
        };
        let bytes = self.pic.update_call(self.ledger, p, "icrc2_approve", encode_one(a).unwrap()).unwrap();
        let r: Result<Nat, ApproveError> = decode_one(&bytes).unwrap();
        r.unwrap();
    }
    fn open(&self, p: Principal, amount: u64, years: u8) -> Result<SavingView, String> {
        self.call(p, "open_saving", encode_args((amount, years)).unwrap())
    }
}

#[test]
fn donation_share_goes_to_time_bank_and_counts_as_donated() {
    let env = setup_with(wasm("TIME_CORE_WASM"));
    let _: Result<MeView, String> = env.call(alice(), "register", encode_args(()).unwrap());
    // До подтверждения дарить нельзя; больше 100% — нельзя.
    let r: Result<MeView, String> = env.call(alice(), "set_donation", encode_one(250_000u64).unwrap());
    assert!(r.unwrap_err().contains("подтверждения"));
    let r: Result<(), String> = env.call(owner(), "admin_verify", encode_args((alice(), "h-a".to_string())).unwrap());
    r.unwrap();
    let r: Result<MeView, String> = env.call(alice(), "set_donation", encode_one(1_000_001u64).unwrap());
    assert!(r.is_err());

    let me: MeView = {
        let r: Result<MeView, String> = env.call(alice(), "set_donation", encode_one(250_000u64).unwrap());
        r.unwrap()
    };
    assert_eq!(me.donation_ppm, 250_000);
    assert_eq!(me.rate_e8s_per_hour, 60_000_000, "0,8 TIME в час минус 25% пожертвования");
    assert_eq!(env.stats().donors, 1);
    let treasury0 = env.stats().treasury_e8s;

    env.advance(4 * HOUR);
    let ok = env.claim(alice()).unwrap();
    approx(ok.amount_e8s, 4 * 60_000_000, TIME / 1000); // 4 ч × 0,8 × 75%
    let me = env.me(alice());
    approx(me.donated_e8s, 4 * 20_000_000, TIME / 1000); // 4 ч × 0,8 × 25%
    let s = env.stats();
    approx(s.donated_e8s, me.donated_e8s, 0);
    // В банк: 20% генезиса + пожертвование.
    approx(s.treasury_e8s - treasury0, 4 * 20_000_000 + 4 * 20_000_000, TIME / 1000);

    // Выключить пожертвование: число доноров уменьшается, подаренное остаётся.
    let r: Result<MeView, String> = env.call(alice(), "set_donation", encode_one(0u64).unwrap());
    assert_eq!(r.unwrap().rate_e8s_per_hour, 80_000_000);
    assert_eq!(env.stats().donors, 0);
    approx(env.me(alice()).donated_e8s, 4 * 20_000_000, TIME / 1000);
}

#[test]
fn saving_burns_now_and_pays_back_with_bonus_over_the_term() {
    let env = setup_with(wasm("TIME_CORE_WASM"));
    env.human(alice(), "h-a");
    env.human(bob(), "h-b");
    // Накопить: 20 ч у Алисы (16 TIME) и 30 ч у Боба — казна получает свои 20%.
    env.advance(20 * HOUR);
    env.claim(alice()).unwrap();
    env.claim(bob()).unwrap();
    assert_eq!(env.wallet(alice()), 16 * TIME);
    let treasury0 = env.stats().treasury_e8s;
    assert!(treasury0 >= 8 * TIME, "казна: 20% от 2 × 20 ч");

    // Расчёт: 10 TIME на 1 год при k = 0,8 → бонус 10 · (1/20) · 20% = 0,1 TIME.
    let q: Result<SavingPreview, String> = env.query(alice(), "preview_saving", encode_args((10 * TIME, 1u8)).unwrap());
    let q = q.unwrap();
    assert_eq!(q.bonus_e8s, TIME / 10);
    assert_eq!(q.total_e8s, 10 * TIME + TIME / 10);
    assert_eq!(q.rate_e8s_per_hour, (10 * TIME + TIME / 10) / YEAR_H);
    assert!(q.limited_by.is_none());
    // Неверный срок (0 и больше 20 лет) и слишком маленькая сумма.
    for bad in [0u8, 21u8] {
        let r: Result<SavingPreview, String> = env.query(alice(), "preview_saving", encode_args((10 * TIME, bad)).unwrap());
        assert!(r.unwrap_err().contains("от 1 до 20"));
    }
    let r: Result<SavingPreview, String> = env.query(alice(), "preview_saving", encode_args((1_000u64, 1u8)).unwrap());
    assert!(r.is_err());

    // Без разрешения кошелька вложить нельзя.
    assert!(env.open(alice(), 10 * TIME, 1).unwrap_err().contains("не разрешил"));
    env.approve(alice(), 10 * TIME);
    let supply0 = env.supply();
    let sv = env.open(alice(), 10 * TIME, 1).unwrap();
    assert_eq!(sv.saving.principal_e8s, 10 * TIME);
    assert_eq!(sv.saving.bonus_e8s, TIME / 10);
    // Сумма сожжена: ушла из кошелька и из обращения.
    assert_eq!(env.wallet(alice()), 16 * TIME - 10 * TIME - FEE);
    assert_eq!(env.supply(), supply0 - 10 * TIME);
    let s = env.stats();
    assert_eq!(s.savings_outstanding_e8s, 10 * TIME + TIME / 10);
    assert!(s.treasury_e8s <= treasury0 - TIME / 10 + 2 * TIME / 100, "бонус зарезервирован из казны");

    // Скорость выросла: 0,8 + 10,1 / 8760 TIME в час.
    let me = env.me(alice());
    assert_eq!(me.savings_rate_e8s_per_hour, (10 * TIME + TIME / 10) / YEAR_H);
    assert_eq!(me.rate_e8s_per_hour, 80_000_000 + (10 * TIME + TIME / 10) / YEAR_H);

    // Через 1000 часов: генезис + 1000/8760 вклада.
    env.advance(1_000 * HOUR);
    let ok = env.claim(alice()).unwrap();
    let drip_1000 = (10 * TIME + TIME / 10) as u128 * 1_000 / YEAR_H as u128;
    approx(ok.amount_e8s, 1_000 * 80_000_000 + drip_1000 as u64, TIME / 100);

    // После срока выплачено всё, до последнего e8s; вклад закрыт.
    env.advance(8_000 * HOUR);
    env.claim(alice()).unwrap();
    let me = env.me(alice());
    assert!(me.savings.is_empty(), "вклад полностью выплачен");
    assert_eq!(env.stats().savings_outstanding_e8s, 0);
}

#[test]
fn saving_bonus_is_limited_by_treasury_reserve_and_donation_applies_to_payout() {
    let env = setup_with(wasm("TIME_CORE_WASM"));
    env.human(alice(), "h-a");
    env.advance(10 * HOUR);
    env.claim(alice()).unwrap(); // казна ≈ 2 TIME
    // Очень большая сумма на 16 лет: бонус 16/20 · 20% = 16% больше резерва казны.
    let q: Result<SavingPreview, String> = env.query(alice(), "preview_saving", encode_args((1_000 * TIME, 16u8)).unwrap());
    let q = q.unwrap();
    assert_eq!(q.bonus_nominal_e8s, 160 * TIME);
    assert!(q.bonus_e8s <= env.stats().treasury_e8s);
    assert!(q.limited_by.unwrap().contains("резервом"));

    // Пожертвование распространяется и на выплаты «Накопления».
    env.approve(alice(), 5 * TIME);
    env.open(alice(), 5 * TIME, 1).unwrap();
    let r: Result<MeView, String> = env.call(alice(), "set_donation", encode_one(1_000_000u64).unwrap());
    let me = r.unwrap();
    assert_eq!(me.rate_e8s_per_hour, 0, "дарит всё");
    let donated0 = me.donated_e8s;
    env.advance(100 * HOUR);
    let me = env.me(alice());
    let drip = me.savings_rate_e8s_per_hour * 100;
    approx(me.donated_e8s - donated0, 100 * 80_000_000 + drip, TIME / 100);
    // Не подтверждённым «Накопление» недоступно.
    let _: Result<MeView, String> = env.call(bob(), "register", encode_args(()).unwrap());
    assert!(env.open(bob(), TIME, 1).unwrap_err().contains("подтверждения"));
}

/// Обновление работающей канистры (версия, работающая в сети, → эта; коммит — в ci.yml):
/// открытое «Накопление» сохраняется целиком, начисленное — тоже, а скорость остаётся
/// в границах и после обновления, и после шага регулятора. Ожидания для «старой» версии
/// соответствуют коммиту cf781d9; при его смене в ci.yml их нужно сверить.
#[test]
fn migration_from_previous_version_keeps_savings_and_speed() {
    let Ok(old) = std::env::var("OLD_TIME_CORE_WASM") else {
        eprintln!("OLD_TIME_CORE_WASM не задан — тест миграции пропущен");
        return;
    };
    let env = setup_with(std::fs::read(old).unwrap());
    env.human(alice(), "h-a");
    env.advance(20 * HOUR);
    env.claim(alice()).unwrap();
    // 16 лет → 16/20 банковской доли → 10 TIME · 20% · 0,8 = 1,6 TIME бонуса.
    env.approve(alice(), 10 * TIME);
    let sv = env.open(alice(), 10 * TIME, 16).unwrap();
    assert_eq!(sv.saving.bonus_e8s, 16 * TIME / 10);
    // Новый потолок 70% применяется к скорости сразу.
    let mut p = env.old_stats().params;
    p.k_max_ppm = 700_000;
    let r: Result<(), String> = env.call(owner(), "owner_set_params", encode_one(p).unwrap());
    r.unwrap();
    assert_eq!(env.old_stats().k_ppm, 700_000, "потолок применяется сразу");
    env.advance(10 * HOUR);
    let before = env.me(alice());

    env.pic.stop_canister(env.core, Some(owner())).unwrap();
    env.pic
        .upgrade_canister(env.core, wasm("TIME_CORE_WASM"), encode_one(None::<InitArgs>).unwrap(), Some(owner()))
        .unwrap();
    env.pic.start_canister(env.core, Some(owner())).unwrap();

    let after = env.me(alice());
    approx(after.accrued_e8s, before.accrued_e8s, TIME / 100);
    assert_eq!(after.savings.len(), 1, "вклад сохранился");
    let s0 = &after.savings[0].saving;
    assert_eq!((s0.years, s0.principal_e8s, s0.bonus_e8s), (16, 10 * TIME, 16 * TIME / 10), "старые условия вклада не меняются");
    let s = env.stats();
    assert_eq!(s.params.k_max_ppm, 700_000);
    assert_eq!(s.k_ppm, 700_000, "обновление не меняет скорость");
    assert_eq!(s.savings_terms.len(), 20);
    // Шаг регулятора (здесь — безопасный режим) держит скорость в границах.
    let t: Result<TickReport, String> = env.call(owner(), "admin_regulator_tick", encode_args(()).unwrap());
    assert_eq!(t.unwrap().k_after_ppm, 700_000);
    assert_eq!(env.stats().k_ppm, 700_000);
}

/// Сроки «Накопления» — любые от 1 до 20 лет; доля банковской части = срок / 20.
/// Таблица сроков больше не настраивается.
#[test]
fn saving_terms_are_one_to_twenty_years_linear() {
    let env = setup_with(wasm("TIME_CORE_WASM"));
    env.human(alice(), "h-a");
    env.advance(100 * HOUR);
    env.claim(alice()).unwrap(); // казна ≈ 20 TIME — хватит на бонусы ниже
    let s = env.stats();
    assert_eq!(s.savings_terms.len(), 20);
    for (i, t) in s.savings_terms.iter().enumerate() {
        assert_eq!(t.years as usize, i + 1);
        assert_eq!(t.share_ppm, (i as u64 + 1) * 50_000, "срок {} лет → {}/20", i + 1, i + 1);
    }
    // 10 TIME при k = 0,8: 1 год → 0,1 TIME (1%), 7 лет → 0,7 (7%), 20 лет → 2 TIME (все 20%).
    for (years, bonus) in [(1u8, TIME / 10), (7, 7 * TIME / 10), (20, 2 * TIME)] {
        let q: Result<SavingPreview, String> = env.query(alice(), "preview_saving", encode_args((10 * TIME, years)).unwrap());
        let q = q.unwrap();
        assert_eq!(q.bonus_nominal_e8s, bonus, "срок {years}");
        assert!(q.limited_by.is_none(), "срок {years}: {:?}", q.limited_by);
    }
    // Бонус за каждый год одинаков: скорость бонуса не зависит от срока.
    let rate = |y: u8| {
        let q: Result<SavingPreview, String> = env.query(alice(), "preview_saving", encode_args((10 * TIME, y)).unwrap());
        let q = q.unwrap();
        q.bonus_e8s as u128 * 1_000 / y as u128
    };
    assert_eq!(rate(1), rate(20));
    // Ручная таблица отключена.
    let r: Result<(), String> = env.call(owner(), "owner_set_savings_terms", encode_one(Vec::<SavingsTerm>::new()).unwrap());
    assert!(r.unwrap_err().contains("автоматически"));
}

/// Бонус ограничен запасом банка: казна / время в обороте. Даже если всё время в обороте
/// вложат на 20 лет одновременно, банк выплатит всем — и запас после вкладов не падает.
#[test]
fn saving_bonus_is_capped_by_bank_reserve_over_circulation() {
    let env = setup_with(wasm("TIME_CORE_WASM"));
    env.human(alice(), "h-a");
    env.human(bob(), "h-b");
    env.advance(20 * HOUR);
    env.claim(alice()).unwrap(); // 16 TIME у Алисы, казна +4
    env.claim(bob()).unwrap(); // 16 TIME у Боба, казна +4
    let s = env.stats();
    assert_eq!(s.circulating_e8s, 32 * TIME);
    approx(s.treasury_e8s, 8 * TIME, TIME / 100);
    approx(s.savings_bank_cap_ppm, 250_000, 1_000);
    assert_eq!(s.savings_bank_share_ppm, 200_000, "при k = 0,8 запас 25% не мешает: доля банка 20%");

    // Цена TIME упала: скорость 20% → доля банка в генезисе 80%, но запас банка лишь ~25%.
    let mut p = s.params;
    p.k_min_ppm = 10_000;
    p.k_max_ppm = 200_000;
    let r: Result<(), String> = env.call(owner(), "owner_set_params", encode_one(p).unwrap());
    r.unwrap();
    let s = env.stats();
    assert_eq!(s.k_ppm, 200_000);
    assert_eq!(s.savings_bank_share_ppm, s.savings_bank_cap_ppm, "бонус ограничен запасом");
    let cap = s.savings_bank_cap_ppm;

    let q: Result<SavingPreview, String> = env.query(alice(), "preview_saving", encode_args((10 * TIME, 20u8)).unwrap());
    let q = q.unwrap();
    assert_eq!(q.bonus_nominal_e8s, 8 * TIME, "без ограничения было бы 80%");
    assert_eq!(q.bonus_e8s, 10 * TIME * cap / 1_000_000);
    assert!(q.limited_by.unwrap().contains("запасом банка"));

    // Оба вкладывают всё на 20 лет: банку хватает на обоих, запас не падает.
    for who in [alice(), bob()] {
        let amount = env.wallet(who) - FEE;
        env.approve(who, amount);
        let before = env.stats();
        let sv = env.open(who, amount, 20).unwrap();
        assert!(sv.saving.bonus_e8s <= before.treasury_e8s);
        let after = env.stats();
        assert!(after.savings_bank_cap_ppm + 1 >= before.savings_bank_cap_ppm, "запас банка не тает");
    }
    let s = env.stats();
    assert!(s.savings_bonus_e8s <= 8 * TIME + TIME / 100, "бонусы не больше казны");
}

/// Новый потолок скорости применяется сразу и держится даже в безопасном режиме
/// (здесь: нет рыночной цены и корзины — регулятор не может посчитать k).
#[test]
fn speed_ceiling_applies_at_once_and_holds_in_safe_mode() {
    let env = setup_with(wasm("TIME_CORE_WASM"));
    env.human(alice(), "h-a");
    assert_eq!(env.stats().k_ppm, 800_000);
    let mut p = env.stats().params;
    p.k_max_ppm = 700_000;
    let r: Result<(), String> = env.call(owner(), "owner_set_params", encode_one(p.clone()).unwrap());
    r.unwrap();
    assert_eq!(env.stats().k_ppm, 700_000, "потолок 70% — сразу");
    assert_eq!(env.me(alice()).rate_e8s_per_hour, 70_000_000);
    // Шаг регулятора в безопасном режиме не возвращает 80%.
    let t: Result<TickReport, String> = env.call(owner(), "admin_regulator_tick", encode_args(()).unwrap());
    let t = t.unwrap();
    assert!(matches!(t.status, RegulatorStatus::SafeMode(_)));
    assert_eq!(t.k_after_ppm, 700_000);
    // Минимум выше текущей скорости — скорость поднимается до минимума.
    p.k_min_ppm = 750_000;
    p.k_max_ppm = 900_000;
    let r: Result<(), String> = env.call(owner(), "owner_set_params", encode_one(p).unwrap());
    r.unwrap();
    assert_eq!(env.stats().k_ppm, 750_000);
    // Начисление учитывает смену скорости с момента изменения.
    env.advance(10 * HOUR);
    approx(env.me(alice()).accrued_e8s, 10 * 75_000_000, TIME / 100);
}
