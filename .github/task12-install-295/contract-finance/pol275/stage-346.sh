#!/bin/bash
set -euo pipefail
[[ ( $# == 2 || ( $# == 3 && ( $3 == 346 || $3 == 349 || $3 == 350 || $3 == 352 || $3 == 353 || $3 == 354 ) ) ) && ( $2 == cold || $2 == warm ) ]] || exit 64
work=$1
lane=$2
count=${3:-346}
mode=expense-witness-$count
if [[ $count == 350 || $count == 352 || $count == 353 ]]; then
  [[ $count != 350 || ${GITHUB_ACTIONS:-} != true ]] || exit 64
  mode=signed-settlement-350
  if [[ $count == 352 ]]; then mode=company-history-352; fi
  if [[ $count == 353 ]]; then mode=payment-refund-353; fi
fi
plan=$(cd "$(dirname "$0")" && pwd -P)
base=$(cd "$plan/.." && pwd -P)
if (( count == 354 )); then
  repo=$(git -C "$base" rev-parse --show-toplevel)
  python3 "$base/stage-payment-execution.py" "$repo/.github/task12-install-290/payment" "$base/common" "$work/candidate" --voucher-354
  cp "$work/candidate/installer.cjs" "$work/installer.cjs"
  if [[ $lane == cold ]]; then
    expected=$(node -p 'require(process.argv[1]).installerSha256' "$base/voucher-354-profile.cjs")
  else
    patch -f -F 0 -s "$work/installer.cjs" "$plan/installer-pol275-354.patch"
    expected=$(node -p 'require(process.argv[1]).warm354InstallerSha256' "$plan/exact-353.cjs")
  fi
  [[ $(shasum -a 256 "$work/installer.cjs" | cut -d ' ' -f1) == "$expected" ]] || exit 65
  node --check "$work/installer.cjs"
  chmod 0644 "$work/installer.cjs"
  exit 0
fi
node "$base/stage-historical-takeover-333.cjs" "$work" historical-settlement-334
git -C "$work" apply --unidiff-zero "$base/expense-witness/installer.patch"
if (( count >= 349 )); then
  git -C "$work" apply --unidiff-zero "$base/expense-witness/installer-349.patch"
fi
if (( count >= 350 )); then
  git -C "$work" apply --unidiff-zero "$base/expense-witness/installer-350.patch"
fi
if (( count >= 352 )); then
  git -C "$work" apply --unidiff-zero "$base/expense-witness/installer-352.patch"
fi
if (( count == 353 )); then
  git -C "$work" apply --unidiff-zero "$base/expense-witness/installer-353.patch"
fi
canonical=$(node -p 'require(process.argv[1]).installerSha256' "$base/$mode-profile.cjs")
[[ $(shasum -a 256 "$work/installer.cjs" | cut -d ' ' -f1) == "$canonical" ]] || exit 65
if [[ $lane == warm ]]; then
  git -C "$work" apply -p0 --unidiff-zero "$plan/installer-pol275.patch"
  git -C "$work" apply -p0 --unidiff-zero "$plan/installer-pol275-346.patch"
  if (( count >= 349 )); then
    git -C "$work" apply -p0 --unidiff-zero "$plan/installer-pol275-349.patch"
  fi
  if (( count >= 350 )); then
    git -C "$work" apply -p0 --unidiff-zero "$plan/installer-pol275-350.patch"
  fi
  if (( count >= 352 )); then
    git -C "$work" apply -p0 --unidiff-zero "$plan/installer-pol275-352.patch"
  fi
  if (( count == 353 )); then
    git -C "$work" apply -p0 --unidiff-zero "$plan/installer-pol275-353.patch"
  fi
  expected=$(node -p 'require(process.argv[1]).warmInstallerSha256' "$plan/exact-$count.cjs")
  [[ $(shasum -a 256 "$work/installer.cjs" | cut -d ' ' -f1) == "$expected" ]] || exit 65
fi
node --check "$work/installer.cjs"
chmod 0644 "$work/installer.cjs"
