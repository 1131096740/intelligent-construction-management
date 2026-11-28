#!/bin/bash
set -euo pipefail
umask 077
# mode, exact candidate, PostgreSQL manifest and digest, document manifest and digest,
# LibreOffice wrapper and digest, historical archive admission and digest.
[[ $# == 10 && ( $1 == verify || $1 == run ) ]] || exit 64
mode=$1
sha=$2
[[ $sha =~ ^[a-f0-9]{40}$ && $4 =~ ^[a-f0-9]{64}$ && $6 =~ ^[a-f0-9]{64}$ && $8 =~ ^[a-f0-9]{64}$ && ${10} =~ ^[a-f0-9]{64}$ ]] || exit 65
[[ $(uname -s) == Darwin && $(uname -m) == arm64 ]] || exit 65
plan=$(cd "$(dirname "$0")" && pwd -P)
root=$(git rev-parse --show-toplevel)
[[ $plan == "$root/.github/task12-install-295/contract-finance" ]] || exit 65
[[ $(git -C "$root" rev-parse HEAD) == "$sha" && -z $(git -C "$root" status --porcelain --untracked-files=all) ]] || exit 65
work=$(mktemp -d "${RUNNER_TEMP:-/tmp}/jg-sealed-chain-353.XXXXXXXX")
bash "$plan/prepare.sh" "$root" "$sha" "$work/source" --payment-refund-353
output=$(bash "$plan/run-task398-standard.sh" "$root" "$work/source" "$sha" "$work" text-direct-353 --host-only)
printf '%s\n' "$output"
[[ $output =~ ^TASK425_TEXT_DIRECT_FINANCE_353_HOST_READY\ sha=$sha\ material=(/[^[:space:]]+)$ ]] || exit 65
staged="${BASH_REMATCH[1]}/services/api/prisma/run-task398-shared-standard-local.cjs"
[[ -f $staged && ! -L $staged ]] || exit 65
# The driver validates the staged runner, its fixtures, every supplied material
# hash, archive admission, and exact migration ledger before opening PostgreSQL.
# Compile the application from this clean candidate before the driver inspects dist.
pnpm --filter @jiangkong/api exec prisma generate
pnpm --filter @jiangkong/api build
TASK426_TASK398_STAGED="$staged" node "$root/services/api/prisma/run-seal-retirement-329-native.cjs" \
  "$mode" "$sha" "$3" "$4" "$5" "$6" "$7" "$8" "$9" "${10}" \
  --payment-remainder-331 --approval-archive-a08-chain-353
