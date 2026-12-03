#!/bin/bash
# Rehearse the approved online database copy on the 354 candidate.
set -euo pipefail
umask 077

if [[ $# != 4 || ${GITHUB_ACTIONS:-} == true ]]; then
  echo 'Usage: bash rehearse-release-database.sh SHA ABSOLUTE_DUMP ABSOLUTE_GLOBALS ABSOLUTE_CATALOG' >&2
  exit 64
fi
candidate=$1
shift
root=$(cd "$(dirname "$0")/../.." && pwd -P)
[[ $candidate =~ ^[a-f0-9]{40}$ && $(git -C "$root" rev-parse HEAD) == "$candidate" ]] || exit 65
for material in "$@"; do
  [[ $material == /* && -f $material && ! -L $material ]] || exit 66
done
work=$(mktemp -d "${TMPDIR:-/tmp}/jg-real-copy-build.XXXXXXXX")
checkout="$work/candidate"
plan="$checkout/.github/task12-install-295/contract-finance"
source "$root/.github/task12-install-295/contract-finance/local-build-images.sh"
qualification_image_scope "$work"
coordinator=

cleanup() {
  local status=$? ids cid attempt receipt=
  trap - EXIT
  if [[ -n $coordinator ]]; then
    kill -TERM "$coordinator" 2>/dev/null || true
  fi
  if [[ -s $work/build/image.id ]]; then
    # The image and its container carry this invocation's unique build label.
    local filter="label=org.jiangkong.local-run=$JG_QUALIFICATION_LOCAL_RUN"
    if ids=$(docker ps -aq --no-trunc --filter "$filter"); then
      while IFS= read -r cid; do
        [[ -z $cid ]] || docker stop "$cid" >/dev/null 2>&1 || true
      done <<< "$ids"
    else
      status=1
    fi
    for attempt in {1..25}; do
      ids=$(docker ps -aq --no-trunc --filter "$filter") || { status=1; break; }
      [[ -n $ids ]] || break
      sleep 0.2
    done
    if [[ -n $ids ]]; then
      echo 'Isolated database cleanup unconfirmed.' >&2
      status=1
    fi
  fi
  if [[ -n $coordinator ]]; then wait "$coordinator" 2>/dev/null || true; fi
  qualification_image_cleanup || status=1
  if [[ $status == 0 ]]; then
    receipt=$(cat "$work/result.json") && [[ -n $receipt ]] || status=1
  fi
  # Only this invocation creates or uses the temporary build context.
  python3 -c 'import shutil,sys; shutil.rmtree(sys.argv[1])' "$work" || status=1
  if [[ $status == 0 ]]; then printf '%s\n' "$receipt"; fi
  exit "$status"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

git init -q "$checkout"
git -C "$checkout" fetch -q --no-tags "$root" "$candidate"
git -C "$checkout" checkout -q --detach FETCH_HEAD
bash "$plan/prepare.sh" "$checkout" "$candidate" "$work/source" --voucher-354 >&2
bash "$plan/build.sh" "$work/source" "$candidate" rehearsal "$work/build" >&2
image=$(cat "$work/build/image.id")
# Resolve only the Linux dependencies built by the pinned image. Git checks
# every tracked source file in the mounted checkout against the candidate.
for project in . services/api packages/shared-domain; do
  ln -s "/qualification/workspace/$project/node_modules" "$checkout/$project/node_modules"
done
printf '%s\n' '/node_modules' '/services/api/node_modules' '/packages/shared-domain/node_modules' >> "$checkout/.git/info/exclude"

reader_binding=$(node "$checkout/services/api/prisma/task16-backup-acl-baseline.cjs" --match-online-backup-role "$2")
docker run -i --rm --pull never --platform linux/amd64 --network none --read-only \
  --cap-drop ALL --cap-add CHOWN --cap-add DAC_OVERRIDE --cap-add SETUID --cap-add SETGID \
  --security-opt no-new-privileges --user 0:0 \
  --tmpfs /tmp:rw,nosuid,nodev,size=2g,mode=1777 --tmpfs /var/run/postgresql:rw,nosuid,nodev,mode=0700 \
  --mount "type=bind,src=$checkout,dst=/candidate,readonly" \
  --mount "type=bind,src=$1,dst=/run/jg-peer-copy-input/database.dump,readonly" \
  --mount "type=bind,src=$2,dst=/run/jg-peer-copy-input/globals.sql,readonly" \
  --mount "type=bind,src=$3,dst=/run/jg-peer-copy-input/catalog.json,readonly" \
  --entrypoint node "$image" /candidate/services/api/prisma/task16-production-archive-supervisor.cjs \
  --rehearse-peer-copy "$candidate" < <(printf '%s\n' "$reader_binding") > "$work/result.json" &
coordinator=$!
unset reader_binding
result=0
wait "$coordinator" || result=$?
coordinator=
exit "$result"
