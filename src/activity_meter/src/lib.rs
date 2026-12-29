//! Счётчик активности для канистр приложений — участников кешбэка TIME.
//!
//! Приложение встраивает библиотеку и в конце каждого update-вызова пользователя
//! вызывает [`Meter::charge_current`]. Счётчик хранит **только** число циклов на
//! principal — никакого содержания действий (решение 12.12.2026: «минимум данных»).
//! Раз в период приложение отправляет счётчики в реестр кешбэка TIME
//! ([`report`]) и обнуляет их.
//!
//! ```ignore
//! #[update]
//! fn swap(args: SwapArgs) -> SwapResult {
//!     let r = do_swap(args);
//!     METER.with(|m| m.borrow_mut().charge_current(msg_caller(), &CostModel::default()));
//!     r
//! }
//! ```
//!
//! Что считается: базовая плата за сообщение, приём входящего сообщения (база + байты),
//! выполненные инструкции (счётчик контекста вызова, включая части до `await`).
//! Что не считается: хранение и фоновые таймеры — они не делятся по пользователям.

use candid::{CandidType, Principal};
use ic_stable_structures::{Memory, StableBTreeMap};
use serde::Deserialize;

/// Тарифы подсети в циклах. По умолчанию — 13-узловая подсеть (docs.internetcomputer.org,
/// «Cycle costs», 2026): база 5 000 000, 1 цикл за инструкцию, приём сообщения
/// 1 200 000 + 2 000 за байт.
#[derive(CandidType, Deserialize, Clone, Debug, PartialEq)]
pub struct CostModel {
    pub update_base: u64,
    /// Циклов за 1000 инструкций.
    pub per_kilo_instructions: u64,
    pub ingress_base: u64,
    pub ingress_per_byte: u64,
}

impl Default for CostModel {
    fn default() -> Self {
        CostModel { update_base: 5_000_000, per_kilo_instructions: 1_000, ingress_base: 1_200_000, ingress_per_byte: 2_000 }
    }
}

impl CostModel {
    /// Для 34-узловой подсети тарифы выше в 34/13 раза.
    pub fn scaled(&self, nodes: u64) -> Self {
        let f = |v: u64| v.saturating_mul(nodes) / 13;
        CostModel {
            update_base: f(self.update_base),
            per_kilo_instructions: f(self.per_kilo_instructions),
            ingress_base: f(self.ingress_base),
            ingress_per_byte: f(self.ingress_per_byte),
        }
    }

    /// Стоимость сообщения: `instructions` выполнено, `ingress_bytes` — размер аргумента
    /// (0, если вызов пришёл от другой канистры: тогда приём оплачивает отправитель).
    pub fn cycles(&self, instructions: u64, ingress_bytes: u64) -> u64 {
        let ingress = if ingress_bytes > 0 {
            self.ingress_base.saturating_add(self.ingress_per_byte.saturating_mul(ingress_bytes))
        } else {
            0
        };
        self.update_base
            .saturating_add(ingress)
            .saturating_add(instructions.saturating_mul(self.per_kilo_instructions) / 1_000)
    }
}

/// Счётчик циклов на principal в stable memory приложения.
pub struct Meter<M: Memory> {
    map: StableBTreeMap<Vec<u8>, u64, M>,
}

impl<M: Memory> Meter<M> {
    pub fn init(memory: M) -> Self {
        Meter { map: StableBTreeMap::init(memory) }
    }

    /// Добавить циклы пользователю. Анонимные вызовы не учитываются.
    pub fn charge(&mut self, user: Principal, cycles: u64) {
        if user == Principal::anonymous() || cycles == 0 {
            return;
        }
        let k = user.as_slice().to_vec();
        let cur = self.map.get(&k).unwrap_or(0);
        self.map.insert(k, cur.saturating_add(cycles));
    }

    /// Измерить текущее сообщение и добавить пользователю. Вызывать в конце update-метода.
    /// Возвращает учтённые циклы.
    pub fn charge_current(&mut self, user: Principal, model: &CostModel) -> u64 {
        let instructions = ic_cdk::api::performance_counter(1);
        let caller_is_user = ic_cdk::api::msg_caller() == user;
        let bytes = if caller_is_user { ic_cdk::api::msg_arg_data().len() as u64 } else { 0 };
        let c = model.cycles(instructions, bytes);
        self.charge(user, c);
        c
    }

    pub fn pending(&self, user: Principal) -> u64 {
        self.map.get(&user.as_slice().to_vec()).unwrap_or(0)
    }

    pub fn len(&self) -> u64 {
        self.map.len()
    }

    pub fn is_empty(&self) -> bool {
        self.map.is_empty()
    }

    /// Забрать все счётчики (для отчёта) и обнулить.
    pub fn take_all(&mut self) -> Vec<ActivityEntry> {
        let all: Vec<ActivityEntry> = self
            .map
            .iter()
            .map(|e| ActivityEntry { user: Principal::from_slice(e.key()), cycles: e.value() })
            .collect();
        for e in &all {
            self.map.remove(&e.user.as_slice().to_vec());
        }
        all
    }

    /// Вернуть счётчики, если отчёт не удалось отправить.
    pub fn restore(&mut self, entries: &[ActivityEntry]) {
        for e in entries {
            self.charge(e.user, e.cycles);
        }
    }
}

/// Строка отчёта — та же, что `ActivityEntry` реестра кешбэка.
#[derive(CandidType, Deserialize, Clone, Debug, PartialEq)]
pub struct ActivityEntry {
    pub user: Principal,
    pub cycles: u64,
}

/// Отправить отчёт за период в реестр кешбэка TIME (`report_activity`).
/// Вызывающая канистра должна быть канистрой приложения в SNS root или
/// доверенным отправителем из условий приложения.
pub async fn report(registry: Principal, sns_root: Principal, period: String, entries: Vec<ActivityEntry>) -> Result<(), String> {
    let resp = ic_cdk::call::Call::unbounded_wait(registry, "report_activity")
        .with_args(&(sns_root, period, entries))
        .await
        .map_err(|e| format!("Реестр недоступен: {e:?}"))?;
    resp.candid::<Result<candid::Reserved, String>>().map_err(|e| format!("Ответ реестра не разобран: {e:?}"))?.map(|_| ())
}

#[cfg(test)]
mod tests {
    use super::*;
    use ic_stable_structures::DefaultMemoryImpl;

    #[test]
    fn cost_model() {
        let m = CostModel::default();
        assert_eq!(m.cycles(0, 0), 5_000_000);
        assert_eq!(m.cycles(1_000_000, 100), 5_000_000 + 1_200_000 + 200_000 + 1_000_000);
        assert_eq!(m.scaled(34).update_base, 13_076_923);
    }

    #[test]
    fn meter_take_and_restore() {
        let mut m = Meter::init(DefaultMemoryImpl::default());
        let a = Principal::self_authenticating(b"a");
        m.charge(a, 10);
        m.charge(a, 5);
        m.charge(Principal::anonymous(), 99);
        assert_eq!(m.pending(a), 15);
        let all = m.take_all();
        assert_eq!(all, vec![ActivityEntry { user: a, cycles: 15 }]);
        assert!(m.is_empty());
        m.restore(&all);
        assert_eq!(m.pending(a), 15);
    }
}
