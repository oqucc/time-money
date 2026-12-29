# Версия официального ICRC-леджера DFINITY (единый источник для тестов и деплоя).
# Хеш сверен с SHA256SUMS релиза: https://github.com/dfinity/ic/releases/tag/ledger-suite-icrc-2026-03-09
LEDGER_RELEASE="ledger-suite-icrc-2026-03-09"
LEDGER_URL="https://github.com/dfinity/ic/releases/download/${LEDGER_RELEASE}/ic-icrc1-ledger.wasm.gz"
LEDGER_SHA256="354dd6ecfdc72b5409805b31dea22c9db11df6e14095a5a68924eb63535e6d8a"
# Индекс-канистра того же релиза (index-ng) — для тестов кешбэка (привязка «код-сумма»).
INDEX_URL="https://github.com/dfinity/ic/releases/download/${LEDGER_RELEASE}/ic-icrc1-index-ng.wasm.gz"
INDEX_SHA256="dab6808d0dfc06e5e88336d0c3d3e45e5448c6e36c2a781f3e9e09bd450f528c"
