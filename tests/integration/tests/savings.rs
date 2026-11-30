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

    // Расчёт: 10 TIME на 1 год при k = 0,8 → бонус 10 · 10% · 20% = 0,2 TIME.
    let q: Result<SavingPreview, String> = env.query(alice(), "preview_saving", encode_args((10 * TIME, 1u8)).unwrap());
    let q = q.unwrap();
    assert_eq!(q.bonus_e8s, TIME / 5);
    assert_eq!(q.total_e8s, 10 * TIME + TIME / 5);
    assert_eq!(q.rate_e8s_per_hour, (10 * TIME + TIME / 5) / YEAR_H);
    assert!(q.limited_by.is_none());
    // Неверный срок и слишком маленькая сумма.
    let r: Result<SavingPreview, String> = env.query(alice(), "preview_saving", encode_args((10 * TIME, 3u8)).unwrap());
    assert!(r.is_err());
    let r: Result<SavingPreview, String> = env.query(alice(), "preview_saving", encode_args((1_000u64, 1u8)).unwrap());
    assert!(r.is_err());

    // Без разрешения кошелька вложить нельзя.
    assert!(env.open(alice(), 10 * TIME, 1).unwrap_err().contains("не разрешил"));
    env.approve(alice(), 10 * TIME);
    let supply0 = env.supply();
    let sv = env.open(alice(), 10 * TIME, 1).unwrap();
    assert_eq!(sv.saving.principal_e8s, 10 * TIME);
    assert_eq!(sv.saving.bonus_e8s, TIME / 5);
    // Сумма сожжена: ушла из кошелька и из обращения.
    assert_eq!(env.wallet(alice()), 16 * TIME - 10 * TIME - FEE);
    assert_eq!(env.supply(), supply0 - 10 * TIME);
    let s = env.stats();
    assert_eq!(s.savings_outstanding_e8s, 10 * TIME + TIME / 5);
    assert!(s.treasury_e8s <= treasury0 - TIME / 5 + 2 * TIME / 100, "бонус зарезервирован из казны");

    // Скорость выросла: 0,8 + 10,2 / 8760 TIME в час.
    let me = env.me(alice());
    assert_eq!(me.savings_rate_e8s_per_hour, (10 * TIME + TIME / 5) / YEAR_H);
    assert_eq!(me.rate_e8s_per_hour, 80_000_000 + (10 * TIME + TIME / 5) / YEAR_H);

    // Через 1000 часов: генезис + 1000/8760 вклада.
    env.advance(1_000 * HOUR);
    let ok = env.claim(alice()).unwrap();
    let drip_1000 = (10 * TIME + TIME / 5) as u128 * 1_000 / YEAR_H as u128;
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
    // Очень большая сумма на 16 лет: бонус по таблице 20% больше резерва казны.
    let q: Result<SavingPreview, String> = env.query(alice(), "preview_saving", encode_args((1_000 * TIME, 16u8)).unwrap());
    let q = q.unwrap();
    assert_eq!(q.bonus_nominal_e8s, 200 * TIME);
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

/// Обновление работающей канистры (схема 2 → 3): потолок 0,99 → 0,8, скорость
/// выше потолка снижается сразу, начисленное до обновления сохраняется.
#[test]
fn migration_from_previous_version_lowers_ceiling_and_keeps_balances() {
    let Ok(old) = std::env::var("OLD_TIME_CORE_WASM") else {
        eprintln!("OLD_TIME_CORE_WASM не задан — тест миграции пропущен");
        return;
    };
    let env = setup_with(std::fs::read(old).unwrap());
    // Старая версия отвечает без новых полей — читаем только нужное.
    #[derive(CandidType, candid::Deserialize)]
    struct OldMe {
        accrued_e8s: u64,
    }
    let _: Result<candid::Reserved, String> = env.call(alice(), "register", encode_args(()).unwrap());
    let r: Result<(), String> = env.call(owner(), "admin_verify", encode_args((alice(), "h-a".to_string())).unwrap());
    r.unwrap();
    env.advance(10 * HOUR);
    let before: OldMe = env.query(alice(), "get_me", encode_args(()).unwrap());
    assert!(before.accrued_e8s >= 9 * TIME, "старая версия: до 0,99–1 TIME в час");
    env.pic.stop_canister(env.core, Some(owner())).unwrap();
    env.pic
        .upgrade_canister(env.core, wasm("TIME_CORE_WASM"), encode_one(None::<InitArgs>).unwrap(), Some(owner()))
        .unwrap();
    env.pic.start_canister(env.core, Some(owner())).unwrap();
    let s = env.stats();
    assert_eq!(s.params.k_max_ppm, 800_000);
    assert_eq!(s.k_ppm, 800_000);
    assert_eq!(s.params.savings_terms.len(), 5);
    let after = env.me(alice());
    approx(after.accrued_e8s, before.accrued_e8s, TIME / 100);
    assert_eq!(after.rate_e8s_per_hour, 80_000_000);
    env.advance(HOUR);
    approx(env.claim(alice()).unwrap().amount_e8s, before.accrued_e8s + 80_000_000, TIME / 100);
}
