//! Демонстрационное SNS-приложение для тестов кешбэка.
//! - `act(n)` — «полезное действие» пользователя; стоимость сообщения учитывается счётчиком.
//! - `report(period)` — отправить счётчики в реестр кешбэка и обнулить.
//! - `send(to, amount)` — перевод со счёта самой канистры (проверка: реестр не должен
//!   принимать такую привязку — это не личный аккаунт человека).

use activity_meter::{CostModel, Meter};
use candid::{CandidType, Deserialize, Nat, Principal};
use ic_cdk::api::msg_caller;
use ic_stable_structures::memory_manager::{MemoryId, MemoryManager, VirtualMemory};
use ic_stable_structures::DefaultMemoryImpl;
use icrc_ledger_types::icrc1::account::Account;
use icrc_ledger_types::icrc1::transfer::{TransferArg, TransferError};
use std::cell::RefCell;

#[derive(CandidType, Deserialize, Clone)]
struct DemoInit {
    owner: Principal,
    registry: Principal,
    sns_root: Principal,
    ledger: Principal,
}

thread_local! {
    static MM: RefCell<MemoryManager<DefaultMemoryImpl>> =
        RefCell::new(MemoryManager::init(DefaultMemoryImpl::default()));
    static METER: RefCell<Meter<VirtualMemory<DefaultMemoryImpl>>> =
        RefCell::new(Meter::init(MM.with(|m| m.borrow().get(MemoryId::new(0)))));
    static CFG: RefCell<Option<DemoInit>> = const { RefCell::new(None) };
}

fn cfg() -> DemoInit {
    CFG.with(|c| c.borrow().clone().unwrap())
}

#[ic_cdk::init]
fn init(a: DemoInit) {
    CFG.with(|c| *c.borrow_mut() = Some(a));
}

/// Действие пользователя: `n` раундов вычислений. Возвращает учтённые циклы.
#[ic_cdk::update]
fn act(n: u32) -> u64 {
    let mut x: u64 = 0x9E37_79B9_7F4A_7C15;
    for i in 0..n.min(1_000_000) as u64 {
        x = x.rotate_left(7) ^ i.wrapping_mul(0xBF58_476D_1CE4_E5B9);
    }
    std::hint::black_box(x);
    METER.with(|m| m.borrow_mut().charge_current(msg_caller(), &CostModel::default()))
}

#[ic_cdk::query]
fn pending(p: Principal) -> u64 {
    METER.with(|m| m.borrow().pending(p))
}

#[ic_cdk::update]
async fn report(period: String) -> Result<u32, String> {
    let c = cfg();
    if msg_caller() != c.owner {
        return Err("Только владелец".into());
    }
    let entries = METER.with(|m| m.borrow_mut().take_all());
    let n = entries.len() as u32;
    match activity_meter::report(c.registry, c.sns_root, period, entries.clone()).await {
        Ok(()) => Ok(n),
        Err(e) => {
            METER.with(|m| m.borrow_mut().restore(&entries));
            Err(e)
        }
    }
}

#[ic_cdk::update]
async fn send(to: Account, amount: Nat) -> Result<Nat, String> {
    let c = cfg();
    if msg_caller() != c.owner {
        return Err("Только владелец".into());
    }
    let arg = TransferArg { from_subaccount: None, to, fee: None, created_at_time: None, memo: None, amount };
    ic_cdk::call::Call::unbounded_wait(c.ledger, "icrc1_transfer")
        .with_arg(arg)
        .await
        .map_err(|e| format!("{e:?}"))?
        .candid::<Result<Nat, TransferError>>()
        .map_err(|e| format!("{e:?}"))?
        .map_err(|e| format!("{e:?}"))
}
