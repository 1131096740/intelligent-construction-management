#!/bin/bash
set -euo pipefail
umask 077
[[ $# == 1 || ( $# == 2 && ( $2 == --host-only || $2 == --voucher-354 ) ) || ( $# == 3 && $2 == --voucher-354 && $3 == --host-only ) ]] || exit 64
mode=--payment-refund-353
variant=funded-353
if [[ ${2-} == --voucher-354 ]]; then mode=--voucher-354; variant=funded-354; fi
host_only=false
if [[ ${2-} == --host-only || ${3-} == --host-only ]]; then host_only=true; fi
sha=$1
[[ $sha =~ ^[a-f0-9]{40}$ ]] || exit 65
plan=$(cd "$(dirname "$0")" && pwd -P)
root=$(git rev-parse --show-toplevel)
[[ $(git -C "$root" rev-parse HEAD) == "$sha" ]] || exit 65
work=$(mktemp -d "${RUNNER_TEMP:-/tmp}/jg-funded-353.XXXXXXXX")
if [[ $host_only == true ]]; then
  bash "$plan/prepare.sh" "$root" "$sha" "$work/source" "$mode"
  bash "$plan/run-task398-standard.sh" "$root" "$work/source" "$sha" "$work" "$variant" --host-only
  exit 0
fi
source "$plan/local-build-images.sh"
qualification_image_scope "$work"
trap 'qualification_image_exit "$?"' EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
bash "$plan/prepare.sh" "$root" "$sha" "$work/source" "$mode"
bash "$plan/build.sh" "$work/source" "$sha" browser "$work/browser"
bash "$plan/run-task398-standard.sh" "$root" "$work/source" "$sha" "$work/browser" "$variant"
