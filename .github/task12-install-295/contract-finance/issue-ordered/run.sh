#!/bin/bash
set -euo pipefail
umask 077

[[ $# == 5 || ( $# == 6 && $6 == --host-only ) ]] || exit 64
scope=$5
if [[ $scope == *_350 && ${GITHUB_ACTIONS:-} == true ]]; then exit 64; fi
repo=$(cd "$1" && pwd -P)
prepared=$(cd "$2" && pwd -P)
sha=$3
[[ $sha =~ ^[a-f0-9]{40}$ && $(git -C "$repo" rev-parse HEAD) == "$sha" ]] || exit 65
plan=$(cd "$(dirname "$0")" && pwd -P)
base="$plan/.."
common="$base/common"
[[ -z $(git -C "$repo" status --porcelain --untracked-files=all -- "$plan") ]] || exit 65
mode=$(node - "$prepared/source.json" "$sha" "$(git -C "$repo" rev-parse "$sha^{tree}")" "$base" "$scope" <<'JS'
const assert=require('node:assert/strict');
const [file,sha,tree,base,scope]=process.argv.slice(2),source=require(file);
const profile=require(base+'/issue-ordered/profiles.cjs').profileFor(scope);
assert.equal(source.sourceSha,sha);
assert.equal(source.sourceTree,tree);
const ledgerFiles={
  'historical-settlement-334':'historical-settlement-334-profile.cjs',
  'expense-witness-346':'expense-witness-346-profile.cjs',
  'expense-witness-349':'expense-witness-349-profile.cjs',
  'signed-settlement-350':'signed-settlement-350-profile.cjs',
  'company-history-352':'company-history-352-profile.cjs',
  'payment-refund-353':'payment-refund-353-profile.cjs',
  'voucher-354':'voucher-354-profile.cjs'
};
assert.ok(Object.hasOwn(ledgerFiles,source.mode),'ISSUE_ORDERED_MIGRATION_SCOPE');
const ledger=require(base+'/'+ledgerFiles[source.mode]);
const voucher=source.mode==='voucher-354';
const payment=source.mode==='payment-refund-353'||voucher;
const company=source.mode==='company-history-352';
const signed=source.mode==='signed-settlement-350';
const precision=source.mode==='expense-witness-349';
const combined=payment||company||signed||precision||source.mode==='expense-witness-346';
assert.equal(combined,Boolean(profile.requiredMigrationCount),'ISSUE_ORDERED_MIGRATION_SCOPE');
assert.equal(precision,profile.requiredMigrationCount===349,'ISSUE_ORDERED_PRECISION_SCOPE');
assert.equal(signed,profile.requiredMigrationCount===350,'ISSUE_ORDERED_SIGNED_SCOPE');
assert.equal(company,profile.requiredMigrationCount===352,'ISSUE_ORDERED_COMPANY_SCOPE');
assert.equal(payment,profile.requiredMigrationCount===353,'ISSUE_ORDERED_PAYMENT_SCOPE');
if(voucher) ledger.assertSource(source,sha); else ledger.assertSource(source,require(base+'/common/multi-witness.cjs').final);
if(profile.requiredMigrationCount){
  const required=source.tails[profile.requiredMigrationCount-296];
  assert.equal(required?.name,profile.requiredTerminalMigration);
  assert.equal(required?.sha256,profile.requiredTerminalMigrationSha256);
}
console.log(source.mode);
JS
)
if [[ $mode == voucher-354 ]]; then
  case "$scope" in
    issue400_353|issue403_353|issue404_353|issue426_a01_353|issue405_353|issue411_353|issue413_353|issue414_353|issue416_handover_353|issue416_his_353|issue420_353|issue421_353|issue421b_353|issue422_353|issue418_recognized_dedup_353|issue418_signed_operating_353|issue418_paired_funds_353|issue418_cash_attribution_353|issue418_source_unique_353|issue418_guard_353|issue418_contract_drilldown_353) ;;
    *) exit 65 ;;
  esac
fi
if [[ $mode == signed-settlement-350 || $mode == company-history-352 || $mode == payment-refund-353 || $mode == voucher-354 ]]; then
  [[ $plan == "$repo/.github/task12-install-295/contract-finance/issue-ordered" ]] || exit 65
  cmp -s "$prepared/source.json" <(node "$base/check-ledger.cjs" "$repo" "$sha" "--$mode") || exit 65
  node - "$prepared" "$base" <<'JS'
const [prepared,base]=process.argv.slice(2);
require(base+'/'+require(prepared+'/source.json').mode+'-profile.cjs').assertRuntimeBaseline(
  require(prepared+'/prepared/context/workspace/services/api/prisma/migration-baseline.cjs'));
JS
fi
profile=$(node -e '
const scope = process.argv[2];
const { file, sourceDigest, fixtureDigest, fixturePatch = scope + ".fixture.patch", fixtureGenerator } = require(process.argv[1]).profileFor(scope);
console.log([file, sourceDigest, ...(fixtureDigest ? [fixtureDigest, fixturePatch, fixtureGenerator ?? "-"] : [])].join(" "));
' "$plan/profiles.cjs" "$scope") || exit 64
work=$(mktemp -d "${RUNNER_TEMP:-/tmp}/jg-$scope-334.XXXXXXXX")
read -r file source_digest fixture_digest fixture_patch fixture_generator <<< "$profile"
spec=services/api/$file
source_spec="$prepared/prepared/context/workspace/$spec"
[[ $(sha256sum "$source_spec" | cut -d' ' -f1) == "$source_digest" ]] || exit 65
if [[ -n $fixture_digest ]]; then
  if [[ ${fixture_generator:--} != - ]]; then
    [[ ( $mode == company-history-352 || $mode == payment-refund-353 || $mode == voucher-354 ) && ( $fixture_generator == issue411 || $fixture_generator == issue435 || $fixture_generator == issue426-legacy ) ]] || exit 65
    if [[ $fixture_generator == issue426-legacy ]]; then
      [[ $mode == payment-refund-353 ]] || exit 65
      python3 "$base/forward-352/build-426-legacy-projection-fixture.py" "$sha" "$work/fixture.ts"
    else
      python3 "$base/forward-352/build-435-fixture.py" "$sha" "$work/fixture.ts" "$fixture_generator"
    fi
  else
    install -m 0644 "$source_spec" "$work/fixture.ts"
    git -C "$work" apply --unidiff-zero "$plan/$fixture_patch"
  fi
  [[ $(sha256sum "$work/fixture.ts" | cut -d' ' -f1) == "$fixture_digest" ]] || exit 65
  if [[ $mode == voucher-354 && $scope == issue416_his_353 ]]; then
    node - "$work/fixture.ts" "$prepared/source.json" <<'JS'
const fs=require('node:fs'),assert=require('node:assert/strict');
const [file,sourceFile]=process.argv.slice(2),source=require(sourceFile);
const terminal=source.tails[354-296];
assert.match(terminal.name,/^[a-z0-9_]+$/u);
assert.match(terminal.sha256,/^[a-f0-9]{64}$/u);
let fixture=fs.readFileSync(file,'utf8');
const before='AND (SELECT count(*) = 353';
assert.equal(fixture.split(before).length,2);
fixture=fixture.replace(before,`AND (SELECT count(*) = 354\n        AND count(*) FILTER (WHERE migration_name = '${terminal.name}' AND checksum = '${terminal.sha256}') = 1`);
// The 354 copy uses separate administrator and database-owner identities.
const bootstrapOwner="current_user::regrole::oid = 10 AND EXISTS(\n        SELECT FROM pg_database WHERE datname = current_database() AND datdba = 10";
assert.equal(fixture.split(bootstrapOwner).length,2);
fixture=fixture.replace(bootstrapOwner,"current_user::regrole::oid <> 10 AND EXISTS(\n        SELECT FROM pg_database d JOIN pg_roles r ON r.oid=d.datdba WHERE d.datname=current_database() AND r.oid=current_user::regrole::oid AND NOT r.rolsuper");
fs.writeFileSync(file,fixture);
JS
  fi
  if [[ $mode == expense-witness-* || $mode == signed-settlement-350 || $mode == company-history-352 || $mode == payment-refund-353 || $mode == voucher-354 ]]; then chmod 0644 "$work/fixture.ts"; fi
fi
if [[ $mode == voucher-354 ]]; then
  mkdir "$work/candidate"
  python3 "$base/stage-payment-execution.py" "$repo/.github/task12-install-290/payment" "$common" "$work/candidate" --voucher-354
  node --check "$work/candidate/issue-ordered-entry-354.cjs"
else
node "$base/stage-historical-takeover-333.cjs" "$work" historical-settlement-334
if [[ $mode == expense-witness-346 || $mode == expense-witness-349 || $mode == signed-settlement-350 || $mode == company-history-352 || $mode == payment-refund-353 ]]; then
  git -C "$work" apply --unidiff-zero "$base/expense-witness/installer.patch"
  expected=$(node -e 'console.log(require(process.argv[1]).installerSha256)' "$base/expense-witness-346-profile.cjs")
  [[ $(sha256sum "$work/installer.cjs" | cut -d' ' -f1) == "$expected" ]] || exit 65
  if [[ $mode == expense-witness-349 || $mode == signed-settlement-350 || $mode == company-history-352 || $mode == payment-refund-353 ]]; then
    git -C "$work" apply --unidiff-zero "$base/expense-witness/installer-349.patch"
    expected=$(node -p 'require(process.argv[1]).installerSha256' "$base/expense-witness-349-profile.cjs")
    [[ $(sha256sum "$work/installer.cjs" | cut -d' ' -f1) == "$expected" ]] || exit 65
  fi
  if [[ $mode == signed-settlement-350 || $mode == company-history-352 || $mode == payment-refund-353 ]]; then
    git -C "$work" apply --unidiff-zero "$base/expense-witness/installer-350.patch"
    expected=$(node -p 'require(process.argv[1]).installerSha256' "$base/signed-settlement-350-profile.cjs")
    [[ $(sha256sum "$work/installer.cjs" | cut -d' ' -f1) == "$expected" ]] || exit 65
  fi
  if [[ $mode == company-history-352 || $mode == payment-refund-353 ]]; then
    git -C "$work" apply --unidiff-zero "$base/expense-witness/installer-352.patch"
    expected=$(node -p 'require(process.argv[1]).installerSha256' "$base/company-history-352-profile.cjs")
    [[ $(sha256sum "$work/installer.cjs" | cut -d' ' -f1) == "$expected" ]] || exit 65
  fi
  if [[ $mode == payment-refund-353 ]]; then
    git -C "$work" apply --unidiff-zero "$base/expense-witness/installer-353.patch"
    expected=$(node -p 'require(process.argv[1]).installerSha256' "$base/payment-refund-353-profile.cjs")
    [[ $(sha256sum "$work/installer.cjs" | cut -d' ' -f1) == "$expected" ]] || exit 65
  fi
  # git apply recreates the bind source under umask 077.
  chmod 0644 "$work/installer.cjs"
fi
fi
printf '%s\n' "$work"
if [[ ${6-} == --host-only ]]; then exit 0; fi

build=$(cd "$4" && pwd -P)
image=$(cat "$build/image.id")
fingerprint=$(cat "$build/context.sha256")
[[ $image =~ ^sha256:[a-f0-9]{64}$ && $fingerprint =~ ^[a-f0-9]{64}$ ]] || exit 65
[[ $(node "$base/context-sha.cjs" "$prepared/prepared/context" "$build/Dockerfile" "$prepared/source.json") == "$fingerprint" ]] || exit 65
[[ $(docker image inspect "$image" --format '{{.Id}} {{.Os}}/{{.Architecture}} {{index .Config.Labels "org.jiangkong.contract-finance.source-sha"}} {{index .Config.Labels "org.jiangkong.contract-finance.context-sha256"}}') == "$image linux/amd64 $sha $fingerprint" ]] || exit 65

product="$prepared/prepared/product/intermediate"; installer="$work/installer.cjs"; entry="$plan/entry.cjs"
if [[ $mode == voucher-354 ]]; then product="$prepared/prepared/context/workspace"; installer="$work/candidate/installer.cjs"; entry="$work/candidate/issue-ordered-entry-354.cjs"; fi
args=(--platform linux/amd64 --rm --pull never --network none --read-only --cap-drop ALL
  --security-opt no-new-privileges --user postgres --init --pids-limit 256 --memory 4g
  --tmpfs /tmp:rw,noexec,nosuid,nodev,size=1024m --env HOME=/tmp
  --mount "type=bind,src=$prepared/prepared/product/predecessor,dst=/qualification/product289,readonly"
  --mount "type=bind,src=$product,dst=/qualification/product,readonly"
  --mount "type=bind,src=$prepared/prepared/context/successor.sql,dst=/qualification/successor.sql,readonly"
  --mount "type=bind,src=$prepared/source.json,dst=/qualification/contract-finance-source.json,readonly"
  --mount "type=bind,src=$prepared/tails/20261119003600_fund_balance_notice_lock/migration.sql,dst=/qualification/terminal.sql,readonly"
  --mount "type=bind,src=$prepared/tails/20261119003700_company_transfer_ordinary_loan_payout_checkpoints/migration.sql,dst=/qualification/payout-terminal.sql,readonly"
  --mount "type=bind,src=$prepared/tails/20261119003800_company_transfer_ordinary_loan_multi_witness/migration.sql,dst=/qualification/multi-witness.sql,readonly"
  --mount "type=bind,src=$installer,dst=/qualification/installer.cjs,readonly"
  --mount "type=bind,src=$entry,dst=/qualification/issue-ordered-entry.cjs,readonly"
  --mount "type=bind,src=$plan/profiles.cjs,dst=/qualification/issue-ordered-profiles.cjs,readonly"
  --mount "type=bind,src=$plan/post-business-checks.cjs,dst=/qualification/post-business-checks.cjs,readonly")
if [[ -n $fixture_digest ]]; then
  args+=(--mount "type=bind,src=$work/fixture.ts,dst=/qualification/workspace/$spec,readonly")
fi
for file in historical-takeover-333-profile.cjs historical-settlement-334-profile.cjs upward-archive-332-profile.cjs; do
  source_file="$base/$file"; if [[ $mode == voucher-354 ]]; then source_file="$work/candidate/$file"; fi
  args+=(--mount "type=bind,src=$source_file,dst=/qualification/$file,readonly")
done
if [[ $mode == expense-witness-346 || $mode == expense-witness-349 || $mode == signed-settlement-350 || $mode == company-history-352 || $mode == payment-refund-353 || $mode == voucher-354 ]]; then
  for file in expense-witness-345-profile.cjs expense-witness-346-profile.cjs expense-witness-prefixes.json; do
    source_file="$base/$file"; if [[ $mode == voucher-354 ]]; then source_file="$work/candidate/$file"; fi
    args+=(--mount "type=bind,src=$source_file,dst=/qualification/$file,readonly")
  done
fi
if [[ $mode == expense-witness-349 || $mode == signed-settlement-350 || $mode == company-history-352 || $mode == payment-refund-353 || $mode == voucher-354 ]]; then
  source_file="$base/expense-witness-349-profile.cjs"; if [[ $mode == voucher-354 ]]; then source_file="$work/candidate/expense-witness-349-profile.cjs"; fi
  args+=(--mount "type=bind,src=$source_file,dst=/qualification/expense-witness-349-profile.cjs,readonly")
fi
if [[ $mode == signed-settlement-350 || $mode == company-history-352 || $mode == payment-refund-353 || $mode == voucher-354 ]]; then
  source_file="$base/signed-settlement-350-profile.cjs"; if [[ $mode == voucher-354 ]]; then source_file="$work/candidate/signed-settlement-350-profile.cjs"; fi
  args+=(--mount "type=bind,src=$source_file,dst=/qualification/signed-settlement-350-profile.cjs,readonly")
fi
if [[ $mode == company-history-352 || $mode == payment-refund-353 || $mode == voucher-354 ]]; then
  source_file="$base/company-history-352-profile.cjs"; if [[ $mode == voucher-354 ]]; then source_file="$work/candidate/company-history-352-profile.cjs"; fi
  args+=(--mount "type=bind,src=$source_file,dst=/qualification/company-history-352-profile.cjs,readonly")
fi
if [[ $mode == payment-refund-353 || $mode == voucher-354 ]]; then
  source_file="$base/payment-refund-353-profile.cjs"; if [[ $mode == voucher-354 ]]; then source_file="$work/candidate/payment-refund-353-profile.cjs"; fi
  args+=(--mount "type=bind,src=$source_file,dst=/qualification/payment-refund-353-profile.cjs,readonly")
fi
if [[ $mode == voucher-354 ]]; then args+=(--mount "type=bind,src=$work/candidate/voucher-354-profile.cjs,dst=/qualification/voucher-354-profile.cjs,readonly"); fi
if [[ $scope == issue426_company_refund_353 || $scope == issue426_company_refund_diagnostic_353 || $scope == issue426_legacy_projection_353 ]]; then
  args+=(--mount "type=bind,src=$plan/issue426-company-read-acl.cjs,dst=/qualification/issue426-company-read-acl.cjs,readonly"
    --mount "type=bind,src=$plan/issue426-company-read-acl.json,dst=/qualification/issue426-company-read-acl.json,readonly")
fi
if [[ $scope == issue426_company_refund_diagnostic_353 ]]; then
  for file in issue426-acl-diagnostic.cjs issue426-acl-diagnostic-db.cjs issue426-diagnostic-read-groups.json; do
    args+=(--mount "type=bind,src=$plan/$file,dst=/qualification/$file,readonly")
  done
fi
for file in install-only292.cjs checkout.cjs successor.cjs scope.json tree-proof.json terminal.cjs terminal.json payout-terminal.cjs multi-witness.cjs multi-witness-diagnostic.cjs owner-observation.cjs; do
  source_file="$common/$file"
  if [[ $mode == voucher-354 && ( $file == terminal.cjs || $file == terminal.json || $file == payout-terminal.cjs || $file == multi-witness.cjs ) ]]; then source_file="$work/candidate/$file"; fi
  args+=(--mount "type=bind,src=$source_file,dst=/qualification/$file,readonly")
done
[[ -z $(docker ps -q) ]] || exit 65
if pgrep -x postgres >/dev/null; then exit 65; fi
status=0
docker run "${args[@]}" --entrypoint node "$image" /qualification/issue-ordered-entry.cjs "$scope" >"$work/receipt.json" 2>"$work/private.stderr" || status=$?
[[ ! -s "$work/receipt.json" ]] || cat "$work/receipt.json"
if [[ ( $mode == expense-witness-* || $mode == signed-settlement-350 || $mode == company-history-352 || $mode == payment-refund-353 ) && $status != 0 && ! -s "$work/receipt.json" ]]; then
  printf 'ISSUE_ORDERED_%s_NO_RECEIPT scope=%s exit=%s\n' "${mode##*-}" "$scope" "$status" >&2
fi
(( status == 0 )) || exit "$status"
node - "$work/receipt.json" "$sha" "$scope" "$prepared/source.json" <<'JS'
const assert=require('node:assert/strict'),[file,sha,scope,sourcePath]=process.argv.slice(2);
const receipt=require(file),source=require(sourcePath);
assert.equal(receipt.sourceSha,sha);
assert.equal(receipt.status,scope.toUpperCase()+'_ORIGINAL_'+source.migrationCount+'_PASSED');
assert.equal(receipt.combinedAfterBusiness.ledgerSha256,source.ledgerSha256);
assert.equal(receipt.suite.complete,true);
JS
