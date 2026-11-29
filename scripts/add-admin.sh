#!/usr/bin/env bash
# Добавить администратора ядра (выполняет владелец).
#   scripts/add-admin.sh <principal> [local|ic]
set -euo pipefail
cd "$(dirname "$0")/.."
P="${1:?Укажите principal: scripts/add-admin.sh <principal> [env]}"
ENV="${2:-local}"
IDENT="$(icp identity default)"
[[ "$IDENT" == "anonymous" && "$ENV" == "local" ]] && IDENT="time-money-local"
icp canister call time_core owner_add_admin "(principal \"$P\")" -e "$ENV" --identity "$IDENT"
