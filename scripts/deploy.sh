#!/usr/bin/env bash
# Деплой всех канистр.
#
#   scripts/deploy.sh            — локальная сеть (по умолчанию)
#   scripts/deploy.sh ic         — основная сеть (нужна именованная identity с циклами)
#
# Порядок: создать канистры → установить леджер с minting account = time_core →
# развернуть всё (icp передаёт ID канистр друг другу через переменные окружения).
#
# Владелец ядра — identity, которой выполняется деплой. Анонимная identity не годится:
# локально скрипт создаёт отдельную identity `time-money-local`, не меняя вашу identity
# по умолчанию.
set -euo pipefail
cd "$(dirname "$0")/.."

ENV="${1:-local}"
source scripts/ledger-version.sh

IDENT="$(icp identity default)"
if [[ "$IDENT" == "anonymous" ]]; then
  if [[ "$ENV" != "local" ]]; then
    echo "Для основной сети нужна именованная identity: icp identity new <name> && icp identity default <name>" >&2
    exit 1
  fi
  IDENT="time-money-local"
  if ! icp identity list 2>&1 | grep -qw "$IDENT"; then
    echo "→ Создаю локальную identity $IDENT (только для локальной сети)"
    icp identity new "$IDENT" --storage plaintext >/dev/null
  fi
fi
ICP=(--identity "$IDENT")

if [[ "$ENV" == "local" ]]; then
  icp network status -e local >/dev/null 2>&1 || icp network start -d
fi

id_of() { icp canister status "$1" -e "$ENV" --id-only 2>/dev/null || true; }

for c in time_core ledger game_pineapple cashback frontend; do
  if [[ -z "$(id_of "$c")" ]]; then
    echo "→ Создаю канистру $c"
    icp canister create "$c" -e "$ENV" -q "${ICP[@]}"
  fi
done

CORE="$(id_of time_core)"
ME="$(icp identity principal "${ICP[@]}")"
echo "→ Владелец: ${IDENT} (${ME})"

# Леджер: первая установка — с Init-аргументами, дальше — upgrade_args из icp.yaml.
if ! icp canister status ledger -e "$ENV" "${ICP[@]}" 2>/dev/null | grep -qi "module hash: 0x"; then
  echo "→ Устанавливаю ICRC-леджер (${LEDGER_RELEASE}), minting account = time_core ${CORE}"
  ARGS_FILE="$(mktemp)"
  cat >"$ARGS_FILE" <<EOF
(variant { Init = record {
  token_symbol = "TIME";
  token_name = "Time";
  minting_account = record { owner = principal "${CORE}" };
  transfer_fee = 10_000 : nat;
  decimals = opt (8 : nat8);
  metadata = vec {};
  initial_balances = vec {};
  archive_options = record {
    num_blocks_to_archive = 10_000 : nat64;
    trigger_threshold = 20_000 : nat64;
    controller_id = principal "${ME}";
  };
  feature_flags = opt record { icrc2 = true };
}})
EOF
  icp deploy ledger -e "$ENV" --args-file "$ARGS_FILE" --yes "${ICP[@]}"
  rm -f "$ARGS_FILE"
fi

echo "→ Деплой всех канистр"
icp deploy -e "$ENV" --yes "${ICP[@]}"

echo
if [[ "$ENV" == "local" ]]; then
  echo "Приложение: http://frontend.local.localhost:8000"
  echo "Сделать себя администратором (principal виден в шапке после входа):"
  echo "  scripts/add-admin.sh <principal>"
fi
