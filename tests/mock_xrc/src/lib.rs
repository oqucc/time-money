//! Заглушка XRC: тот же интерфейс `get_exchange_rate`, курсы задаются тестом.
//! BRL нарочно отвечает ForexInvalidTimestamp на запрос без даты — проверяем
//! откат ядра на вчерашние форекс-данные.

use candid::{CandidType, Deserialize};
use std::cell::RefCell;
use std::collections::BTreeMap;

#[derive(CandidType, Deserialize, Clone)]
enum AssetClass {
    Cryptocurrency,
    FiatCurrency,
}
#[derive(CandidType, Deserialize, Clone)]
struct Asset {
    symbol: String,
    class: AssetClass,
}
#[derive(CandidType, Deserialize)]
struct GetExchangeRateRequest {
    base_asset: Asset,
    quote_asset: Asset,
    timestamp: Option<u64>,
}
#[derive(CandidType, Deserialize)]
struct ExchangeRateMetadata {
    decimals: u32,
    base_asset_num_received_rates: u64,
    base_asset_num_queried_sources: u64,
    quote_asset_num_received_rates: u64,
    quote_asset_num_queried_sources: u64,
    standard_deviation: u64,
    forex_timestamp: Option<u64>,
}
#[derive(CandidType, Deserialize)]
struct ExchangeRate {
    base_asset: Asset,
    quote_asset: Asset,
    timestamp: u64,
    rate: u64,
    metadata: ExchangeRateMetadata,
}
#[derive(CandidType, Deserialize)]
struct OtherError {
    code: u32,
    description: String,
}
#[allow(dead_code)]
#[derive(CandidType, Deserialize)]
enum ExchangeRateError {
    AnonymousPrincipalNotAllowed,
    Pending,
    CryptoBaseAssetNotFound,
    CryptoQuoteAssetNotFound,
    StablecoinRateNotFound,
    StablecoinRateTooFewRates,
    StablecoinRateZeroRate,
    ForexInvalidTimestamp,
    ForexBaseAssetNotFound,
    ForexQuoteAssetNotFound,
    ForexAssetsNotFound,
    RateLimited,
    NotEnoughCycles,
    FailedToAcceptCycles,
    InconsistentRatesReceived,
    Other(OtherError),
}

thread_local! {
    static RATES: RefCell<BTreeMap<String, u64>> = RefCell::new(BTreeMap::from([
        ("MXN".to_string(), 19_659_800_000),
        ("BRL".to_string(), 5_868_000_000),
        ("TRY".to_string(), 50_470_000_000),
    ]));
    static CALLS: RefCell<u64> = const { RefCell::new(0) };
}

#[ic_cdk::update]
async fn get_exchange_rate(req: GetExchangeRateRequest) -> Result<ExchangeRate, ExchangeRateError> {
    CALLS.with(|c| *c.borrow_mut() += 1);
    if ic_cdk::api::msg_cycles_available() < 1_000_000_000 {
        return Err(ExchangeRateError::NotEnoughCycles);
    }
    ic_cdk::api::msg_cycles_accept(20_000_000);
    // Как настоящий XRC, отвечаем не мгновенно: несколько раундов консенсуса.
    for _ in 0..3 {
        let _ = ic_cdk::management_canister::raw_rand().await;
    }
    let sym = req.quote_asset.symbol.clone();
    if sym == "BRL" && req.timestamp.is_none() {
        return Err(ExchangeRateError::ForexInvalidTimestamp);
    }
    let rate = RATES.with(|r| r.borrow().get(&sym).copied()).ok_or(ExchangeRateError::ForexQuoteAssetNotFound)?;
    let ts = req.timestamp.unwrap_or(ic_cdk::api::time() / 1_000_000_000);
    Ok(ExchangeRate {
        base_asset: req.base_asset,
        quote_asset: req.quote_asset,
        timestamp: ts,
        rate,
        metadata: ExchangeRateMetadata {
            decimals: 9,
            base_asset_num_received_rates: 1,
            base_asset_num_queried_sources: 1,
            quote_asset_num_received_rates: 7,
            quote_asset_num_queried_sources: 9,
            standard_deviation: 0,
            forex_timestamp: Some(ts / 86_400 * 86_400),
        },
    })
}

#[ic_cdk::update]
fn set_rate(symbol: String, rate: u64) {
    RATES.with(|r| r.borrow_mut().insert(symbol, rate));
}

#[ic_cdk::query]
fn calls() -> u64 {
    CALLS.with(|c| *c.borrow())
}
