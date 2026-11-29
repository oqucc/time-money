#!/usr/bin/env bash
# Демо-данные для ЛОКАЛЬНОЙ сети: две корзины, рыночная цена, шаг регулятора.
#
# Корзины взяты из реальных отчётов за октябрь 2026, но КУРСЫ ВАЛЮТ — условные,
# только для демонстрации. Перед реальным запуском внесите актуальные данные.
set -euo pipefail
cd "$(dirname "$0")/.."
IDENT="$(icp identity default)"
[[ "$IDENT" == "anonymous" ]] && IDENT="time-money-local"
call() { icp canister call time_core "$@" -e local --identity "$IDENT"; }

# Мексика: INEGI, линия крайней бедности (продуктовая корзина), город, октябрь 2026 — 2 590,51 MXN.
call oracle_upsert_country '(record {
  code = "MX"; name = "Мексика"; currency = "MXN";
  basket_local_milli = 2_590_510 : nat64;
  local_per_usd_micro = 18_500_000 : nat64;
  period = "2026-10";
  source_url = "https://www.inegi.org.mx/contenidos/saladeprensa/boletines/2026/lp/lp2026_11.pdf";
  source_sha256 = "";
}, false)'

# Бразилия: DIEESE/Conab, корзина продуктов, Сан-Паулу, октябрь 2026 — 951,37 BRL.
call oracle_upsert_country '(record {
  code = "BR"; name = "Бразилия"; currency = "BRL";
  basket_local_milli = 951_370 : nat64;
  local_per_usd_micro = 5_400_000 : nat64;
  period = "2026-10";
  source_url = "https://www.dieese.org.br/analisecestabasica/2026/202610cestabasica.pdf";
  source_sha256 = "";
}, false)'

# Рыночная цена ниже цели → регулятор снизит скорость на один шаг.
call admin_set_market_price '(150_000 : nat64)'
call admin_regulator_tick '()'
