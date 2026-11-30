//! Интеграционные тесты игры «Ананас»: ядро + настоящий ICRC-леджер + игра на PocketIC.
//!
//! Запуск: `scripts/test.sh` (задаёт TIME_CORE_WASM, LEDGER_WASM, GAME_WASM, POCKET_IC_BIN).

use candid::{decode_one, encode_args, encode_one, CandidType, Nat, Principal};
use game_pineapple::types::*;
use icrc_ledger_types::icrc1::account::Account;
use icrc_ledger_types::icrc1::transfer::{TransferArg, TransferError};
use icrc_ledger_types::icrc2::approve::{ApproveArgs, ApproveError};
use ofc::{Board, Card};
use pocket_ic::{PocketIc, PocketIcBuilder};
use std::time::Duration;

// Типы ядра — локальные копии: обе канистры в одном бинарнике конфликтуют по
// системным символам (canister_init и т.п.). Candid сверяет их по полям.
#[derive(CandidType)]
struct CoreInit {
    owner: Option<Principal>,
    ledger: Option<Principal>,
}
#[derive(CandidType, candid::Deserialize, Debug, PartialEq, Clone)]
struct OpexSpend {
    id: u64,
    at: u64,
    to_owner: Principal,
    to_subaccount: Option<Vec<u8>>,
    amount_e8s: u64,
    purpose: String,
    block_index: u64,
    by: Principal,
}
const OPEX_SUBACCOUNT: [u8; 32] = {
    let mut s = [0u8; 32];
    s[0] = b'O';
    s[1] = b'P';
    s[2] = b'E';
    s[3] = b'X';
    s
};

const HOUR: Duration = Duration::from_secs(3_600);
const TIME: u64 = 100_000_000;
const FEE: u64 = 10_000; // комиссия леджера
const STAKE: u64 = 1_000_000; // 0,01 TIME за очко
const BUYIN: u64 = 200 * STAKE; // 2 TIME
const HAND_FEE: u64 = 100_000; // 0,001 TIME с игрока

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

fn wasm(var: &str) -> Vec<u8> {
    let path = std::env::var(var).unwrap_or_else(|_| panic!("{var} не задан — запустите scripts/test.sh"));
    std::fs::read(&path).unwrap_or_else(|e| panic!("не удалось прочитать {path}: {e}"))
}

struct Env {
    pic: PocketIc,
    core: Principal,
    ledger: Principal,
    game: Principal,
}

fn setup() -> Env {
    let pic = PocketIcBuilder::new().with_application_subnet().build();
    let core = pic.create_canister_with_settings(Some(owner()), None);
    let ledger = pic.create_canister_with_settings(Some(owner()), None);
    let game = pic.create_canister_with_settings(Some(owner()), None);
    for c in [core, ledger, game] {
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
    let init = Some(CoreInit { owner: Some(owner()), ledger: Some(ledger) });
    pic.install_canister(core, wasm("TIME_CORE_WASM"), encode_one(init).unwrap(), Some(owner()));
    let ginit = Some(InitArgs { owner: Some(owner()), ledger: Some(ledger), core: Some(core) });
    pic.install_canister(game, wasm("GAME_WASM"), encode_one(ginit).unwrap(), Some(owner()));
    Env { pic, core, ledger, game }
}

impl Env {
    fn call<T: CandidType + for<'de> candid::Deserialize<'de>>(&self, canister: Principal, who: Principal, method: &str, args: Vec<u8>) -> T {
        let bytes = self.pic.update_call(canister, who, method, args).unwrap_or_else(|e| panic!("{method}: {e:?}"));
        decode_one(&bytes).unwrap()
    }
    fn query<T: CandidType + for<'de> candid::Deserialize<'de>>(&self, canister: Principal, who: Principal, method: &str, args: Vec<u8>) -> T {
        let bytes = self.pic.query_call(canister, who, method, args).unwrap_or_else(|e| panic!("{method}: {e:?}"));
        decode_one(&bytes).unwrap()
    }
    fn advance(&self, d: Duration) {
        self.pic.advance_time(d);
        for _ in 0..4 {
            self.pic.tick();
        }
    }
    /// Человек: регистрация, подтверждение, накопить `hours` TIME, получить их.
    fn human(&self, p: Principal, nullifier: &str, hours: u32) {
        let _: Result<candid::Reserved, String> = self.call(self.core, p, "register", encode_args(()).unwrap());
        let r: Result<(), String> = self.call(self.core, owner(), "admin_verify", encode_args((p, nullifier.to_string())).unwrap());
        r.unwrap();
        self.pic.advance_time(HOUR * hours);
        let r: Result<candid::Reserved, String> = self.call(self.core, p, "claim", encode_args(()).unwrap());
        r.unwrap();
    }
    fn wallet(&self, p: Principal) -> u64 {
        self.account_balance(Account { owner: p, subaccount: None })
    }
    fn account_balance(&self, a: Account) -> u64 {
        let n: Nat = self.query(self.ledger, a.owner, "icrc1_balance_of", encode_one(a).unwrap());
        n.0.try_into().unwrap()
    }
    fn deposit(&self, p: Principal, amount: u64) -> Result<u64, String> {
        let approve = ApproveArgs {
            from_subaccount: None,
            spender: Account { owner: self.game, subaccount: None },
            amount: Nat::from(amount + FEE),
            expected_allowance: None,
            expires_at: None,
            fee: None,
            memo: None,
            created_at_time: None,
        };
        let r: Result<Nat, ApproveError> = self.call(self.ledger, p, "icrc2_approve", encode_one(approve).unwrap());
        r.unwrap();
        self.call(self.game, p, "deposit", encode_one(amount).unwrap())
    }
    fn lobby(&self, p: Principal) -> LobbyView {
        self.query(self.game, p, "get_lobby", encode_args(()).unwrap())
    }
    fn table(&self, p: Principal) -> Option<TableView> {
        self.query(self.game, p, "get_my_table", encode_args(()).unwrap())
    }
    fn join(&self, p: Principal) -> Result<TableView, String> {
        self.call(self.game, p, "join_queue", encode_one(STAKE).unwrap())
    }
    fn stats(&self) -> GameStats {
        self.query(self.game, owner(), "get_game_stats", encode_args(()).unwrap())
    }
    /// Сыграть свои карты: разложить снизу вверх (как автоход), лишнюю — в сброс.
    fn play_my_cards(&self, p: Principal) -> bool {
        let Some(t) = self.table(p) else { return false };
        let me = t.my_seat.unwrap() as usize;
        let seat = t.seats[me].clone().unwrap();
        if seat.pending.is_empty() {
            return false;
        }
        let board = board_of(&seat.board);
        let hand: Vec<Card> = seat.pending.iter().map(|&c| Card(c)).collect();
        let (pl, ds) = ofc::auto_move(&board, &hand, t.discard_now as usize);
        let placements: Vec<Placement> = pl
            .iter()
            .map(|(c, r)| Placement {
                card: c.0,
                row: match r {
                    ofc::Row::Top => RowArg::Top,
                    ofc::Row::Middle => RowArg::Middle,
                    ofc::Row::Bottom => RowArg::Bottom,
                },
            })
            .collect();
        let discards: Vec<u8> = ds.iter().map(|c| c.0).collect();
        let r: Result<TableView, String> = self.call(self.game, p, "play", encode_args((placements, discards)).unwrap());
        r.unwrap();
        true
    }
    /// Доиграть текущую раздачу ходами обоих игроков; вернуть её запись.
    fn play_hand(&self, a: Principal, b: Principal) -> HandRecord {
        let start = self.table(a).unwrap().hand_id.expect("раздача идёт");
        for _ in 0..40 {
            let moved = self.play_my_cards(a) | self.play_my_cards(b);
            self.pic.tick();
            if let Some(t) = self.table(a) {
                if t.hand_id != Some(start) {
                    let rec = t.last_hand.expect("итог раздачи");
                    assert_eq!(rec.id, start);
                    return rec;
                }
            } else {
                let r: Option<HandRecord> = self.query(self.game, a, "get_hand", encode_one(start).unwrap());
                return r.expect("итог раздачи");
            }
            if !moved {
                self.pic.tick();
            }
        }
        panic!("раздача не завершилась");
    }
    /// Деньги игры сходятся с леджером.
    fn assert_money_invariant(&self) {
        let s = self.stats();
        let held = self.account_balance(Account { owner: self.game, subaccount: None });
        assert_eq!(
            held,
            s.balances_e8s + s.stacks_e8s + s.totals.fees_pending_e8s,
            "баланс игры в леджере = балансы игроков + стеки + неотправленная плата"
        );
    }
}

fn board_of(v: &BoardView) -> Board {
    let c = |x: &Vec<u8>| x.iter().map(|&i| Card(i)).collect();
    Board { top: c(&v.top), middle: c(&v.middle), bottom: c(&v.bottom) }
}

/// Повторить раздачу по опубликованным семенам и сверить с картами на столе.
fn verify_deals(rec: &HandRecord) {
    let mut dealt: Vec<Card> = vec![];
    for d in &rec.deals {
        assert_eq!(d.dealt_before as usize, dealt.len(), "порядок сдач");
        let seed: [u8; 32] = d.seed.clone().try_into().unwrap();
        let cards = ofc::deal::draw(&seed, &dealt, d.cards.len());
        assert_eq!(cards.iter().map(|c| c.0).collect::<Vec<_>>(), d.cards, "карты совпадают с семенем");
        dealt.extend(cards);
    }
    for seat in 0..2 {
        let b = board_of(&rec.boards[seat]);
        let mut used: Vec<u8> = b.all_cards().map(|c| c.0).chain(rec.discards[seat].iter().copied()).collect();
        used.sort();
        let mut got: Vec<u8> = rec.deals.iter().filter(|d| d.seat as usize == seat).flat_map(|d| d.cards.clone()).collect();
        got.sort();
        assert_eq!(used, got, "игрок разложил и сбросил ровно сданные ему карты");
    }
}

#[test]
fn full_game_fee_goes_to_time_bank() {
    let env = setup();
    env.human(alice(), "h-a", 10);
    env.human(bob(), "h-b", 10);
    assert_eq!(env.wallet(alice()), 8 * TIME, "10 часов при скорости 0,8");

    // Пополнение: кошелёк −(5 + две комиссии леджера: разрешение и списание), игровой баланс +5.
    assert_eq!(env.deposit(alice(), 5 * TIME).unwrap(), 5 * TIME);
    assert_eq!(env.deposit(bob(), 5 * TIME).unwrap(), 5 * TIME);
    assert_eq!(env.wallet(alice()), 3 * TIME - 2 * FEE);
    env.assert_money_invariant();

    // Очередь: Алиса ждёт, Боб садится — раздача начинается сразу.
    let t = env.join(alice()).unwrap();
    assert_eq!(t.status, "Waiting");
    assert!(env.join(alice()).unwrap_err().contains("уже за столом"));
    let t = env.join(bob()).unwrap();
    assert_eq!(t.status, "Playing");
    assert_eq!(env.lobby(alice()).balance_e8s, 5 * TIME - BUYIN);

    // Видимость: свои карты видны, чужие — только числом.
    let ta = env.table(alice()).unwrap();
    let opp = ta.seats[1 - ta.my_seat.unwrap() as usize].clone().unwrap();
    assert!(opp.pending.is_empty(), "чужие карты на руке не видны");

    let rec = env.play_hand(alice(), bob());
    verify_deals(&rec);
    assert_eq!(rec.fee_per_player_e8s, HAND_FEE);
    let total_stacks: u64 = env.table(alice()).unwrap().seats.iter().flatten().map(|s| s.stack_e8s).sum();
    assert_eq!(total_stacks, 2 * BUYIN - 2 * HAND_FEE, "игра с нулевой суммой, минус плата");
    assert_eq!(rec.transfer_e8s.unsigned_abs(), (rec.points.unsigned_abs() as u64 * STAKE).min(BUYIN - HAND_FEE));
    env.assert_money_invariant();

    // Встать между раздачами (во время раздачи — после неё).
    let r: Result<(), String> = env.call(env.game, alice(), "leave_table", encode_args(()).unwrap());
    r.unwrap();
    if env.table(alice()).is_some() {
        env.play_hand(alice(), bob());
    }
    assert!(env.table(alice()).is_none() && env.table(bob()).is_none(), "стол закрыт");
    env.assert_money_invariant();

    // Плата → банк времени, счёт «Операционные расходы» ядра.
    let opex: Account = env.query(env.core, owner(), "get_opex_account", encode_args(()).unwrap());
    assert_eq!(opex, Account { owner: env.core, subaccount: Some(OPEX_SUBACCOUNT) });
    let hands = env.stats().totals.hands;
    let collected = env.stats().totals.fees_collected_e8s;
    assert_eq!(collected, hands * 2 * HAND_FEE);
    let f: Result<Forward, String> = env.call(env.game, owner(), "owner_forward_fees", encode_args(()).unwrap());
    let f = f.unwrap();
    assert_eq!(f.amount_e8s, collected - FEE);
    assert_eq!(env.account_balance(opex), collected - FEE);
    let s = env.stats();
    assert_eq!((s.totals.fees_pending_e8s, s.totals.fees_forwarded_e8s), (0, collected - FEE));
    assert_eq!(s.days.last().unwrap().hands, hands);
    env.assert_money_invariant();
    // Не владелец не может переслать плату или менять настройки.
    let r: Result<Forward, String> = env.call(env.game, alice(), "owner_forward_fees", encode_args(()).unwrap());
    assert!(r.is_err());

    // Расход из «Операционных расходов»: только владелец, запись в журнале.
    let to = Account { owner: carol(), subaccount: None };
    let r = env.pic.update_call(env.core, alice(), "owner_opex_pay", encode_args((to, 50_000u64, "тест".to_string())).unwrap());
    assert!(r.is_err(), "платить из операционных расходов может только владелец");
    let r: Result<OpexSpend, String> =
        env.call(env.core, owner(), "owner_opex_pay", encode_args((to, 50_000u64, "Циклы для игры".to_string())).unwrap());
    let spend = r.unwrap();
    assert_eq!(env.wallet(carol()), 50_000);
    assert_eq!(env.account_balance(opex), collected - FEE - 50_000 - FEE);
    let j: Vec<OpexSpend> = env.query(env.core, owner(), "get_opex_journal", encode_args((0u64, 10u64)).unwrap());
    assert_eq!(j, vec![spend]);

    // Вывод: на кошелёк приходит сумма минус комиссия леджера.
    let bal = env.lobby(alice()).balance_e8s;
    let before = env.wallet(alice());
    let r: Result<u64, String> = env.call(env.game, alice(), "withdraw", encode_one(bal).unwrap());
    assert_eq!(r.unwrap(), 0);
    assert_eq!(env.wallet(alice()), before + bal - FEE);
    let r: Result<u64, String> = env.call(env.game, alice(), "withdraw", encode_one(TIME).unwrap());
    assert!(r.is_err(), "нельзя вывести больше баланса");
    env.assert_money_invariant();
}

#[test]
fn unverified_cannot_sit_and_deposit_needs_approval() {
    let env = setup();
    env.human(alice(), "h-a", 10);
    // У Кэрол есть TIME (перевод от Алисы), но она не подтверждена.
    let r: Result<Nat, TransferError> = env.call(
        env.ledger,
        alice(),
        "icrc1_transfer",
        encode_one(TransferArg {
            from_subaccount: None,
            to: Account { owner: carol(), subaccount: None },
            amount: Nat::from(4 * TIME),
            fee: None,
            memo: None,
            created_at_time: None,
        })
        .unwrap(),
    );
    r.unwrap();
    let r: Result<u64, String> = env.call(env.game, carol(), "deposit", encode_one(TIME).unwrap());
    assert!(r.unwrap_err().contains("не разрешил"), "без approve списать нельзя");
    env.deposit(carol(), 3 * TIME).unwrap();
    assert!(env.join(carol()).unwrap_err().contains("подтверждённые"));
    // Анонимно играть нельзя.
    let r: Result<TableView, String> = env.call(env.game, Principal::anonymous(), "join_queue", encode_one(STAKE).unwrap());
    assert!(r.is_err());
    // Мало денег на бай-ин.
    env.deposit(alice(), TIME).unwrap();
    assert!(env.join(alice()).unwrap_err().contains("нужно 2 TIME"));
}

#[test]
fn timeouts_auto_play_and_absent_player_leaves() {
    let env = setup();
    env.human(alice(), "h-a", 10);
    env.human(bob(), "h-b", 10);
    env.deposit(alice(), 5 * TIME).unwrap();
    env.deposit(bob(), 5 * TIME).unwrap();
    env.join(alice()).unwrap();
    env.join(bob()).unwrap();
    // Никто не ходит: каждый ход делается автоматически по истечении времени.
    // После 3 пропусков подряд игрок встаёт; стол закрывается после раздачи.
    for _ in 0..40 {
        if env.table(alice()).is_none() {
            break;
        }
        env.advance(Duration::from_secs(95));
    }
    assert!(env.table(alice()).is_none(), "стол закрыт после пропусков");
    let s = env.stats();
    assert_eq!(s.totals.hands, 1);
    assert_eq!(s.stacks_e8s, 0);
    env.assert_money_invariant();
}

#[test]
fn private_table_and_upgrade_mid_hand() {
    let env = setup();
    env.human(alice(), "h-a", 10);
    env.human(bob(), "h-b", 10);
    env.deposit(alice(), 5 * TIME).unwrap();
    env.deposit(bob(), 5 * TIME).unwrap();
    let r: Result<TableView, String> = env.call(env.game, alice(), "create_private", encode_one(STAKE).unwrap());
    let code = r.unwrap().private_code.unwrap();
    assert_eq!(code.len(), 6);
    let r: Result<TableView, String> = env.call(env.game, bob(), "join_private", encode_one("WRONG1".to_string()).unwrap());
    assert!(r.is_err());
    let r: Result<TableView, String> = env.call(env.game, bob(), "join_private", encode_one(code.to_lowercase()).unwrap());
    assert_eq!(r.unwrap().status, "Playing");

    // Один ход, затем обновление посреди раздачи (как при выкладке: стоп → обновить → старт).
    assert!(env.play_my_cards(alice()) || env.play_my_cards(bob()));
    env.pic.tick();
    let before = env.table(alice()).unwrap();
    env.pic.stop_canister(env.game, Some(owner())).unwrap();
    env.pic.upgrade_canister(env.game, wasm("GAME_WASM"), encode_one(None::<InitArgs>).unwrap(), Some(owner())).unwrap();
    env.pic.start_canister(env.game, Some(owner())).unwrap();
    let after = env.table(alice()).unwrap();
    assert_eq!(before.hand_id, after.hand_id);
    assert_eq!(
        before.seats.iter().flatten().map(|s| s.cards_placed).collect::<Vec<_>>(),
        after.seats.iter().flatten().map(|s| s.cards_placed).collect::<Vec<_>>()
    );
    // Раздача доигрывается после обновления.
    let rec = env.play_hand(alice(), bob());
    verify_deals(&rec);
    // Таймеры восстановлены: без ходов следующая раздача доходит до автоходов.
    env.advance(Duration::from_secs(120));
    let t = env.table(alice()).expect("стол открыт");
    assert!(t.seats.iter().flatten().any(|s| s.missed > 0) || t.hand_id.is_some());
    env.assert_money_invariant();
}

#[test]
fn owner_settings_have_hard_fee_cap() {
    let env = setup();
    let mut s = env.stats().settings;
    s.fee_per_player_e8s = MAX_FEE_PER_PLAYER_E8S + 1;
    let r: Result<(), String> = env.call(env.game, owner(), "owner_set_settings", encode_one(s.clone()).unwrap());
    assert!(r.unwrap_err().contains("Плата не может быть больше"));
    s.fee_per_player_e8s = 200_000;
    let r: Result<(), String> = env.call(env.game, alice(), "owner_set_settings", encode_one(s.clone()).unwrap());
    assert!(r.is_err());
    let r: Result<(), String> = env.call(env.game, owner(), "owner_set_settings", encode_one(s.clone()).unwrap());
    r.unwrap();
    assert_eq!(env.stats().settings.fee_per_player_e8s, 200_000);
}

#[test]
fn fees_forwarded_daily_and_old_hands_pruned() {
    let env = setup();
    env.human(alice(), "h-a", 10);
    env.human(bob(), "h-b", 10);
    env.deposit(alice(), 5 * TIME).unwrap();
    env.deposit(bob(), 5 * TIME).unwrap();
    let mut s = env.stats().settings;
    assert_eq!((s.forward_interval_secs, s.history_days), (86_400, 90));
    s.forward_min_e8s = 100_000;
    let r: Result<(), String> = env.call(env.game, owner(), "owner_set_settings", encode_one(s).unwrap());
    r.unwrap();

    let session = |env: &Env| {
        env.join(alice()).unwrap();
        env.join(bob()).unwrap();
        env.play_hand(alice(), bob());
        let r: Result<(), String> = env.call(env.game, alice(), "leave_table", encode_args(()).unwrap());
        r.unwrap();
        if env.table(alice()).is_some() {
            env.play_hand(alice(), bob());
        }
        assert!(env.table(alice()).is_none());
    };

    // Первая пересылка — на ближайшем часовом обслуживании.
    session(&env);
    env.advance(2 * HOUR);
    assert_eq!(env.stats().totals.forwards, 1);
    // Следующая — не раньше чем через сутки, даже если плата накопилась.
    session(&env);
    env.advance(2 * HOUR);
    let t = env.stats().totals;
    assert_eq!(t.forwards, 1);
    assert!(t.fees_pending_e8s > 0);
    env.advance(23 * HOUR);
    assert_eq!(env.stats().totals.forwards, 2);
    env.assert_money_invariant();

    // Раздачи старше 90 дней удаляются вместе с историей игроков.
    let mine: Vec<HandRecord> = env.query(env.game, alice(), "get_my_hands", encode_args((0u64, 50u64)).unwrap());
    assert!(!mine.is_empty());
    env.advance(Duration::from_secs(91 * 86_400));
    let first: Option<HandRecord> = env.query(env.game, alice(), "get_hand", encode_one(0u64).unwrap());
    assert!(first.is_none(), "старая раздача удалена");
    let mine: Vec<HandRecord> = env.query(env.game, alice(), "get_my_hands", encode_args((0u64, 50u64)).unwrap());
    assert!(mine.is_empty());
    assert_eq!(env.stats().totals.hands_pruned, env.stats().totals.hands);
}
