# The named suites use the same 354 installer and mobile runtime as the finance shard.
# The seven named overlays and their original browser proof are staged by prepare-named295.py.
named_voucher354_sandbox() {
  local prepared=$1 generated=$2 build=$3 sha=$4 plan=$5 mode=$6
  local base="$plan/../contract-finance" candidate="$generated/candidate354" ctx="$generated/context"
  local fingerprint file memory=4g
  if [[ $mode == pol114 ]]; then memory=6g; fi
  image=$(cat "$build/image.id")
  fingerprint=$(cat "$build/context.sha256")
  [[ $(node "$base/context-sha.cjs" "$prepared/prepared/context" "$build/Dockerfile" "$prepared/source.json") == "$fingerprint" ]]
  [[ $(docker image inspect "$image" --format '{{.Id}} {{.Os}}/{{.Architecture}} {{index .Config.Labels "org.jiangkong.contract-finance.source-sha"}} {{index .Config.Labels "org.jiangkong.contract-finance.context-sha256"}}') == "$image linux/amd64 $sha $fingerprint" ]]
  sandbox=(--platform linux/amd64 --rm --pull never --network none --read-only --cap-drop ALL
    --security-opt no-new-privileges --user postgres --init --pids-limit 256 --memory "$memory"
    --tmpfs /tmp:rw,noexec,nosuid,nodev,size=1024m --env HOME=/tmp
    --env "JG_NAMED_CANDIDATE_SHA=$sha"
    --mount "type=bind,src=$prepared/prepared/product/predecessor,dst=/qualification/product289,readonly"
    --mount "type=bind,src=$prepared/prepared/context/workspace,dst=/qualification/product,readonly"
    --mount "type=bind,src=$prepared/prepared/context/successor.sql,dst=/qualification/successor.sql,readonly"
    --mount "type=bind,src=$ctx/workspace/scripts,dst=/qualification/workspace/scripts,readonly")
  for file in checkout.cjs install-only292.cjs successor.cjs scope.json tree-proof.json multi-witness-diagnostic.cjs owner-observation.cjs; do
    sandbox+=(--mount "type=bind,src=$base/common/$file,dst=/qualification/$file,readonly")
  done
  for file in upward-archive-332-profile.cjs installer.cjs; do
    sandbox+=(--mount "type=bind,src=$candidate/$file,dst=/qualification/$file,readonly")
  done
  for file in install-only.cjs named-business.cjs named295-tail.cjs named353-qualification.cjs stage-named-browser.cjs browser-evidence.cjs task12-pol109-stage-browser.cjs pol113-progress.cjs pol114-pdf-worker.cjs preflight-layout-dist.cjs \
    voucher-354-profile.cjs contract-finance-source.json candidate-admission.json workspace.sha256 \
    historical-takeover-333-profile.cjs historical-settlement-334-profile.cjs expense-witness-345-profile.cjs expense-witness-346-profile.cjs expense-witness-349-profile.cjs expense-witness-prefixes.json signed-settlement-350-profile.cjs company-history-352-profile.cjs payment-refund-353-profile.cjs \
    terminal.cjs terminal.json payout-terminal.cjs multi-witness.cjs terminal.sql payout-terminal.sql multi-witness.sql; do
    sandbox+=(--mount "type=bind,src=$ctx/$file,dst=/qualification/$file,readonly")
  done
  for file in $(node -p 'Object.keys(require(process.argv[1]).workspace).join(" ")' "$plan/pins.json") services/api/prisma/signed-change-qualification.cjs apps/web-admin/e2e/pol113-project-profile-real.e2e.ts; do
    sandbox+=(--mount "type=bind,src=$ctx/workspace/$file,dst=/qualification/workspace/$file,readonly")
  done
}
