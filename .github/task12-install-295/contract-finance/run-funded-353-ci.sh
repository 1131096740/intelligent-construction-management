#!/bin/bash
set -euo pipefail
umask 077
[[ $# == 1 || ( $# == 2 && $2 == --host-only ) ]] || exit 64
sha=$1
[[ $sha =~ ^[a-f0-9]{40}$ ]] || exit 65
plan=$(cd "$(dirname "$0")" && pwd -P)
root=$(git rev-parse --show-toplevel)
[[ $(git -C "$root" rev-parse HEAD) == "$sha" ]] || exit 65
work=$(mktemp -d "${RUNNER_TEMP:-/tmp}/jg-funded-353.XXXXXXXX")
if [[ ${2-} == --host-only ]]; then
  bash "$plan/prepare.sh" "$root" "$sha" "$work/source" --payment-refund-353
  bash "$plan/run-task398-standard.sh" "$root" "$work/source" "$sha" "$work" funded-353 --host-only
  exit 0
fi
source "$plan/local-build-images.sh"
qualification_image_scope "$work"
trap 'qualification_image_exit "$?"' EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
bash "$plan/prepare.sh" "$root" "$sha" "$work/source" --payment-refund-353
bash "$plan/build.sh" "$work/source" "$sha" browser "$work/browser"
bash "$plan/run-task398-standard.sh" "$root" "$work/source" "$sha" "$work/browser" funded-353
