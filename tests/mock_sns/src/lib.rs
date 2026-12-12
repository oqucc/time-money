//! Заглушка SNS: одна канистра играет роли SNS-W (`list_deployed_snses`), root
//! (`list_sns_canisters`) и governance (`get_metadata`). Ответы задаёт тест через init.
//! Типы — подмножества настоящих; в ответах есть лишние поля, как у настоящих канистр
//! (проверяем, что реестр их спокойно отбрасывает).

use candid::{CandidType, Deserialize, Principal};
use std::cell::RefCell;

#[derive(CandidType, Deserialize, Clone, Default)]
struct Empty {}

#[derive(CandidType, Deserialize, Clone)]
struct DeployedSns {
    root_canister_id: Option<Principal>,
    governance_canister_id: Option<Principal>,
    index_canister_id: Option<Principal>,
    swap_canister_id: Option<Principal>,
    ledger_canister_id: Option<Principal>,
}

#[derive(CandidType, Deserialize, Clone)]
struct ListDeployedSnsesResponse {
    instances: Vec<DeployedSns>,
}

#[derive(CandidType, Deserialize, Clone)]
struct ListSnsCanistersResponse {
    root: Option<Principal>,
    swap: Option<Principal>,
    ledger: Option<Principal>,
    index: Option<Principal>,
    governance: Option<Principal>,
    dapps: Vec<Principal>,
    archives: Vec<Principal>,
    /// Лишнее поле (в настоящем root есть `extensions`).
    extensions: Option<Vec<Principal>>,
}

#[derive(CandidType, Deserialize, Clone)]
struct GetMetadataResponse {
    url: Option<String>,
    logo: Option<String>,
    name: Option<String>,
    description: Option<String>,
}

#[derive(CandidType, Deserialize, Clone)]
struct MockInit {
    deployed: Vec<DeployedSns>,
    canisters: ListSnsCanistersResponse,
    metadata: GetMetadataResponse,
}

thread_local! {
    static STATE: RefCell<Option<MockInit>> = const { RefCell::new(None) };
}

#[ic_cdk::init]
fn init(a: MockInit) {
    STATE.with(|s| *s.borrow_mut() = Some(a));
}

#[ic_cdk::update]
fn set_state(a: MockInit) {
    STATE.with(|s| *s.borrow_mut() = Some(a));
}

#[ic_cdk::query]
fn list_deployed_snses(_: Empty) -> ListDeployedSnsesResponse {
    STATE.with(|s| ListDeployedSnsesResponse { instances: s.borrow().as_ref().unwrap().deployed.clone() })
}

#[ic_cdk::query]
fn list_sns_canisters(_: Empty) -> ListSnsCanistersResponse {
    STATE.with(|s| s.borrow().as_ref().unwrap().canisters.clone())
}

#[ic_cdk::query]
fn get_metadata(_: Empty) -> GetMetadataResponse {
    STATE.with(|s| s.borrow().as_ref().unwrap().metadata.clone())
}
