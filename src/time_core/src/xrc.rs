//! Курсы валют из Exchange Rate Canister (XRC) DFINITY.
//!
//! XRC — системная канистра на подсети uzr34. Для фиатных пар она раз в сутки
//! собирает курсы у нескольких центробанков/форекс-провайдеров через HTTPS outcalls
//! и отдаёт медиану. Мы спрашиваем пару USD → местная валюта и получаем
//! «единиц местной валюты за 1 USD».
//!
//! Типы описаны здесь вручную и только с нужными полями: Candid допускает чтение
//! записи с лишними полями, так что расширение ответа XRC нас не сломает.

use candid::{CandidType, Deserialize, Principal};
use ic_cdk::call::Call;

/// ID XRC в mainnet.
pub const XRC_MAINNET: &str = "uf6dk-hyaaa-aaaaq-qaaaq-cai";
/// XRC требует приложить 1B циклов к запросу; неиспользованное возвращается.
pub const XRC_CYCLES: u128 = 1_000_000_000;

#[derive(CandidType, Deserialize, Clone, Debug)]
pub enum AssetClass {
    Cryptocurrency,
    FiatCurrency,
}

#[derive(CandidType, Deserialize, Clone, Debug)]
pub struct Asset {
    pub symbol: String,
    pub class: AssetClass,
}

#[derive(CandidType, Deserialize, Clone, Debug)]
pub struct GetExchangeRateRequest {
    pub base_asset: Asset,
    pub quote_asset: Asset,
    pub timestamp: Option<u64>,
}

#[derive(CandidType, Deserialize, Clone, Debug)]
pub struct ExchangeRateMetadata {
    pub decimals: u32,
    pub quote_asset_num_received_rates: u64,
    pub forex_timestamp: Option<u64>,
}

#[derive(CandidType, Deserialize, Clone, Debug)]
pub struct ExchangeRate {
    pub timestamp: u64,
    pub rate: u64,
    pub metadata: ExchangeRateMetadata,
}

#[derive(CandidType, Deserialize, Clone, Debug)]
pub struct OtherError {
    pub code: u32,
    pub description: String,
}

#[derive(CandidType, Deserialize, Clone, Debug)]
pub enum ExchangeRateError {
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

/// Курс, приведённый к нашему формату.
pub struct Quote {
    pub local_per_usd_micro: u64,
    pub forex_timestamp: Option<u64>,
    pub sources: u64,
}

fn fiat(symbol: &str) -> Asset {
    Asset { symbol: symbol.to_string(), class: AssetClass::FiatCurrency }
}

/// rate × 10^-decimals → × 10^6. None — если ноль или переполнение.
pub fn to_micro(rate: u64, decimals: u32) -> Option<u64> {
    let v = if decimals >= 6 {
        rate as u128 / 10u128.checked_pow(decimals - 6)?
    } else {
        rate as u128 * 10u128.pow(6 - decimals)
    };
    u64::try_from(v).ok().filter(|v| *v > 0)
}

async fn call_once(xrc: Principal, currency: &str, timestamp: Option<u64>) -> Result<ExchangeRate, ExchangeRateError> {
    let req = GetExchangeRateRequest { base_asset: fiat("USD"), quote_asset: fiat(currency), timestamp };
    // bounded wait: если XRC не ответит, вызов завершится сам и не повесит
    // апгрейд нашей канистры. Денег здесь нет — потеря ответа безвредна.
    let resp = Call::bounded_wait(xrc, "get_exchange_rate")
        .with_arg(req)
        .with_cycles(XRC_CYCLES)
        .await
        .map_err(|e| ExchangeRateError::Other(OtherError { code: 0, description: format!("XRC недоступен: {e:?}") }))?;
    resp.candid::<Result<ExchangeRate, ExchangeRateError>>()
        .map_err(|e| ExchangeRateError::Other(OtherError { code: 0, description: format!("Ответ XRC не разобран: {e:?}") }))?
}

/// Курс «валюты за 1 USD». Форекс-данные за сегодня могут ещё не появиться —
/// тогда берём вчерашние.
pub async fn fetch(xrc: Principal, currency: &str, now_ns: u64) -> Result<Quote, String> {
    let rate = match call_once(xrc, currency, None).await {
        Err(ExchangeRateError::ForexInvalidTimestamp) | Err(ExchangeRateError::Pending) => {
            let day = 86_400;
            let yesterday = (now_ns / 1_000_000_000 / day).saturating_sub(1) * day;
            call_once(xrc, currency, Some(yesterday)).await
        }
        other => other,
    };
    let rate = rate.map_err(|e| match e {
        ExchangeRateError::ForexQuoteAssetNotFound | ExchangeRateError::ForexAssetsNotFound => {
            format!("XRC не знает валюту {currency}: введите курс вручную")
        }
        ExchangeRateError::Other(o) => o.description,
        other => format!("XRC: {other:?}"),
    })?;
    let micro = to_micro(rate.rate, rate.metadata.decimals).ok_or("XRC вернул нулевой курс")?;
    Ok(Quote {
        local_per_usd_micro: micro,
        forex_timestamp: rate.metadata.forex_timestamp,
        sources: rate.metadata.quote_asset_num_received_rates,
    })
}

#[cfg(test)]
mod tests {
    use super::to_micro;

    #[test]
    fn scaling() {
        assert_eq!(to_micro(19_659_800_000, 9), Some(19_659_800));
        assert_eq!(to_micro(1_605, 0), Some(1_605_000_000));
        assert_eq!(to_micro(5, 9), None); // меньше микроединицы
        assert_eq!(to_micro(1, 40), None);
    }
}
