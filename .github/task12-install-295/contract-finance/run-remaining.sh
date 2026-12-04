#!/bin/bash
set -euo pipefail
umask 077

shard=all
if [[ ${3-} == --shard=* ]]; then
  [[ ${2-} == --voucher-354 ]] || exit 64
  shard=${3#--shard=}
  [[ $shard == core || $shard == ledger ]] || exit 64
  set -- "$1" "$2" "${@:4}"
fi

signed_350=false
case $#:${2-}:${3-} in
  2:--signed-settlement-350:|3:--signed-settlement-350:--host-only|2:--company-history-352:|3:--company-history-352:--host-only|2:--payment-refund-353:|3:--payment-refund-353:--host-only|2:--voucher-354:|3:--voucher-354:--host-only)
    [[ ${2-} != --signed-settlement-350 || ${GITHUB_ACTIONS:-} != true ]] || exit 64
    signed_350=true ;;
  *)
    [[ $# == 1 || ( $# == 2 && ( $2 == --current-320 || $2 == --text-direct-330 || $2 == --payment-remainder-331 || $2 == --upward-archive-332 || $2 == --historical-settlement-334 || $2 == --expense-witness-34[69] ) ) ||
      ( $# == 3 && $2 == --expense-witness-34[69] && $3 == --host-only ) ]] || exit 64 ;;
esac
sha=$1
root=$(git rev-parse --show-toplevel)
plan=$(cd "$(dirname "$0")" && pwd -P)
work=$(mktemp -d "${RUNNER_TEMP:-/tmp}/jg-remaining-dynamic.XXXXXXXX")
if [[ ${3-} != --host-only ]]; then
  source "$plan/local-build-images.sh"
  qualification_image_scope "$work"
  trap 'qualification_image_exit "$?"' EXIT
  trap 'exit 130' INT
  trap 'exit 143' TERM
fi

mode_args=()
if (( $# >= 2 )); then mode_args=("$2"); fi
bash "$plan/prepare.sh" "$root" "$sha" "$work/source" ${mode_args[@]+"${mode_args[@]}"}
if [[ ${2-} == --payment-refund-353 || ${2-} == --voucher-354 ]]; then
  if ! bash "$plan/run-bank-restore.sh" "$work/source" "$sha" --host-only bank "$2" --host-only; then
    printf '%s\n' 'REMAINING_353_BANK_HOST_PRECHECK_FAILED' >&2
    exit 65
  fi
fi
build="$work/browser"
host_args=()
if [[ ${3-} == --host-only ]]; then
  host_args=(--host-only)
  build="$work"
else
  bash "$plan/build.sh" "$work/source" "$sha" browser "$build"
fi
args=("$root" "$work/source" "$sha" "$build")
expense_args=()
if [[ ${2:-} == --expense-witness-34[69] || $signed_350 == true ]]; then
  expense_args=("$2" ${host_args[@]+"${host_args[@]}"})
fi

if [[ $shard != ledger ]]; then
  bash "$plan/run-remaining-cleanup.sh" "${args[@]}" ${expense_args[@]+"${expense_args[@]}"}
  for lane in project-funding takeover-task1; do
    bash "$plan/run-remaining-owner.sh" "${args[@]}" "$lane" "${@:2}"
  done
  if [[ ( ${2-} != --payment-refund-353 && ${2-} != --voucher-354 ) || ${3-} != --host-only ]]; then
    bash "$plan/run-bank-restore.sh" "$work/source" "$sha" "$build" bank "${@:2}"
  fi
  bash "$plan/run-remaining-owner.sh" "${args[@]}" spot-material "${@:2}"
  bash "$plan/run-remaining-direct-capacity.sh" "${args[@]}" ${expense_args[@]+"${expense_args[@]}"}
  for lane in takeover-correction file-binding-manifest; do
    bash "$plan/run-remaining-owner.sh" "${args[@]}" "$lane" "${@:2}"
  done
  if [[ ${2:-} == --expense-witness-34[69] || $signed_350 == true ]]; then
    bash "$plan/run-file-binding-catalog.sh" "${args[@]}" "${expense_args[@]}"
  fi
  bash "$plan/run-profile.sh" "${args[@]}" ${expense_args[@]+"${expense_args[@]}"}
fi
[[ $shard != core ]] || exit 0

for lane in generic-batch operating-ledger pol215 affiliate-subject business-definition participant-history payable-settlement; do
  bash "$plan/run-remaining-owner.sh" "${args[@]}" "$lane" "${@:2}"
done
bash "$plan/run-remaining-wage.sh" "${args[@]}" ${expense_args[@]+"${expense_args[@]}"}
bash "$plan/run-remaining-historical-wage.sh" "${args[@]}" ${expense_args[@]+"${expense_args[@]}"}
bash "$plan/run-historical-financial.sh" "${args[@]}" ${expense_args[@]+"${expense_args[@]}"}
bash "$plan/run-remaining-owner.sh" "${args[@]}" fund-movement "${@:2}"
