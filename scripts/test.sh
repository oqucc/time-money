#!/usr/bin/env bash
# Сборка и все тесты: unit (математика) + интеграционные (PocketIC + настоящий леджер).
#
# Переменные (необязательные):
#   POCKET_IC_BIN — путь к pocket-ic server (версия 16.x). По умолчанию ищется в PATH.
set -euo pipefail
cd "$(dirname "$0")/.."

source scripts/ledger-version.sh
mkdir -p target/downloads
LEDGER_GZ="target/downloads/ic-icrc1-ledger-${LEDGER_RELEASE}.wasm.gz"
if [[ ! -f "$LEDGER_GZ" ]]; then
  echo "→ Скачиваю ICRC-леджер ${LEDGER_RELEASE}"
  curl -fsSL -o "$LEDGER_GZ" "$LEDGER_URL"
fi
echo "${LEDGER_SHA256}  ${LEDGER_GZ}" | sha256sum -c --quiet

echo "→ Unit-тесты"
cargo test -p time_core -p ofc -p game_pineapple

echo "→ Сборка wasm"
cargo build -p time_core -p game_pineapple -p mock_xrc --release --target wasm32-unknown-unknown

export TIME_CORE_WASM="$PWD/target/wasm32-unknown-unknown/release/time_core.wasm"
export GAME_WASM="$PWD/target/wasm32-unknown-unknown/release/game_pineapple.wasm"
export MOCK_XRC_WASM="$PWD/target/wasm32-unknown-unknown/release/mock_xrc.wasm"
export LEDGER_WASM="$PWD/$LEDGER_GZ"
export POCKET_IC_BIN="${POCKET_IC_BIN:-$(command -v pocket-ic || true)}"
if [[ -z "$POCKET_IC_BIN" ]]; then
  echo "pocket-ic не найден: задайте POCKET_IC_BIN" >&2
  exit 1
fi

echo "→ Интеграционные тесты (PocketIC)"
cargo test -p integration-tests -- --test-threads=4
