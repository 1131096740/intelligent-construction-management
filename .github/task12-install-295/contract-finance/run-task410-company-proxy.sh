#!/bin/bash
set -euo pipefail
umask 077

[[ $# == 4 || ( $# == 5 && $5 == --host-only ) ]] || exit 64
repo=$(cd "$1" && pwd -P)
prepared=$(cd "$2" && pwd -P)
sha=$3
[[ $sha =~ ^[a-f0-9]{40}$ ]] || exit 65
plan=$(cd "$(dirname "$0")" && pwd -P)
common="$plan/common"
scope=company-proxy-repayment

count=$(node -e '
  const source=require(process.argv[1]);
  if(source.sourceSha!==process.argv[2]||source.migrationCount!==(source.mode==="voucher-354"?354:source.mode==="payment-refund-353"?353:source.mode==="company-history-352"?352:source.mode==="signed-settlement-350"?350:source.mode==="expense-witness-349"?349:source.mode==="expense-witness-346"?346:source.mode==="historical-settlement-334"?334:source.mode==="upward-archive-332"?332:source.mode==="payment-remainder-331"?331:source.mode==="text-direct-330"?330:source.mode==="current-320"?329:295))process.exit(1);
  if(source.migrationCount===332) require(process.argv[3]).assertSource(source,process.argv[2],require(process.argv[4]).final);
  if(source.migrationCount===334) require(process.argv[5]).assertSource(source,require(process.argv[4]).final);
  if(source.migrationCount===346) require(process.argv[6]).assertSource(source,require(process.argv[4]).final);
  if(source.migrationCount===349) require(process.argv[7]).assertSource(source,require(process.argv[4]).final);
  if(source.migrationCount===350) require(process.argv[8]).assertSource(source,require(process.argv[4]).final);
  if(source.migrationCount===354) require(process.argv[11]).assertSource(source,process.argv[2]);
  if(source.migrationCount===353) require(process.argv[10]).assertSource(source,require(process.argv[4]).final);
  if(source.migrationCount===352) require(process.argv[9]).assertSource(source,require(process.argv[4]).final);
  console.log(source.migrationCount);
' "$prepared/source.json" "$sha" "$plan/upward-archive-332-profile.cjs" "$common/multi-witness.cjs" "$plan/historical-settlement-334-profile.cjs" "$plan/expense-witness-346-profile.cjs" "$plan/expense-witness-349-profile.cjs" "$plan/signed-settlement-350-profile.cjs" "$plan/company-history-352-profile.cjs" "$plan/payment-refund-353-profile.cjs" "$plan/voucher-354-profile.cjs")
if [[ $count == 350 || $count == 352 || $count == 353 || $count == 354 ]]; then
  [[ $count != 350 || ${GITHUB_ACTIONS:-} != true ]] || exit 64
  [[ $plan == "$repo/.github/task12-install-295/contract-finance" ]] || exit 65
  selected=signed-settlement-350
  if [[ $count == 352 ]]; then selected=company-history-352; fi
  if [[ $count == 353 ]]; then selected=payment-refund-353; fi
  if [[ $count == 354 ]]; then selected=voucher-354; fi
  cmp -s "$prepared/source.json" <(node "$plan/check-ledger.cjs" "$repo" "$sha" "--$selected") || exit 65
  node - "$plan" "$prepared" "$selected" <<'JS'
const [plan,prepared,selected]=process.argv.slice(2);
require(plan+'/bank/migration-inputs-346.cjs')(prepared+'/prepared/context/workspace/services/api',
  require(prepared+'/source.json'),require(plan+'/'+selected+'-profile.cjs'));
JS
fi
mode_args=()
case $(node -p 'require(process.argv[1]).mode' "$prepared/source.json") in
  current-320) mode_args=(--current-320) ;;
  text-direct-330) mode_args=(--text-direct-330) ;;
  payment-remainder-331) mode_args=(--payment-remainder-331) ;;
  upward-archive-332) mode_args=(--upward-archive-332) ;;
  historical-settlement-334|expense-witness-346|expense-witness-349|signed-settlement-350|company-history-352|payment-refund-353|voucher-354) mode_args=(--historical-settlement-334) ;;
esac
if (( count >= 346 )); then
  [[ $(git -C "$repo" rev-parse HEAD) == "$sha" ]] || exit 65
  dirty=$(git -C "$repo" status --porcelain --untracked-files=all -- "$plan" .github/task12-install-290)
  [[ -z $dirty ]] || exit 65
  node -e 'require("node:assert/strict").equal(require(process.argv[1]).sourceTree, process.argv[2])' \
    "$prepared/source.json" "$(git -C "$repo" rev-parse "$sha^{tree}")"
fi
if [[ ${5-} == --host-only && $count != 334 && $count != 346 && $count != 349 && $count != 350 && $count != 352 && $count != 353 && $count != 354 ]]; then exit 64; fi

work=$(mktemp -d "${RUNNER_TEMP:-/tmp}/jg-finance-$scope.XXXXXXXX")
candidate="$work/candidate"
if [[ $count == 354 ]]; then
  python3 "$plan/stage-payment-execution.py" "$repo/.github/task12-install-290/payment" "$common" "$candidate" --voucher-354
fi
python3 "$plan/stage-task410.py" \
  "$repo/.github/task12-install-290/standard/fixtures" "$prepared/prepared/context/workspace" "$work" \
  ${mode_args[@]+"${mode_args[@]}"} > "$work/overlay-files.txt"
overlay_files=()
while IFS= read -r file; do overlay_files+=("$file"); done < "$work/overlay-files.txt"
[[ ${#overlay_files[@]} == 9 ]] || exit 65

if (( count >= 346 )); then
  runner="$work/services/api/prisma/run-task398-shared-standard-local.cjs"
  support="$work/services/api/src/database/task410-owned-test-database.ts"
  patch --batch --forward --fuzz=0 --silent "$runner" < "$plan/task410-runner-346.patch"
  [[ $(sha256sum "$runner" | cut -d' ' -f1) == 4e1e78d46d5216ffeacd687d811406812370d319fc63be0f0f14a848b9145af0 ]] || exit 65
  patch --batch --forward --fuzz=0 --silent "$support" < "$plan/task410-support-346.patch"
  [[ $(sha256sum "$support" | cut -d' ' -f1) == 7acab0f94ff522aba999ae7a2fb3378b90140c46699b10588068b58eecf448e0 ]] || exit 65
  spec="$work/services/api/src/database/company-proxy-repayment.http.pg.spec.ts"
  patch --batch --forward --fuzz=0 --silent "$spec" < "$plan/task410-signed-competition-346.patch"
  [[ $(sha256sum "$spec" | cut -d' ' -f1) == ce26a99c9e966f67a4d09c669c488b86f394f1d2998b2eac119d98ada70b1c32 ]] || exit 65
  if (( count >= 349 )); then
    patch --batch --forward --fuzz=0 --silent "$runner" < "$plan/task410-runner-349.patch"
    [[ $(sha256sum "$runner" | cut -d' ' -f1) == a63260e7e9af23e658ff1f62a8e1a5d175b318eee6592e8f47f8c359760c61fa ]] || exit 65
    patch --batch --forward --fuzz=0 --silent "$support" < "$plan/task410-support-349.patch"
    [[ $(sha256sum "$support" | cut -d' ' -f1) == e877f9efd6e1d6090be1eeefad3096f969806839d5d664115b1272f84f8efe1e ]] || exit 65
    if (( count >= 350 )); then
      patch --batch --forward --fuzz=0 --silent "$runner" < "$plan/task410-runner-350.patch"
      [[ $(sha256sum "$runner" | cut -d' ' -f1) == d97aa2775f7f03b28b4dedfbca19d5ea433150d4405eb35e7d0d5f5f8b7f4c48 ]] || exit 65
      patch --batch --forward --fuzz=0 --silent "$support" < "$plan/task410-support-350.patch"
      [[ $(sha256sum "$support" | cut -d' ' -f1) == d9ed92296768c1f7ccd263fc12175f7f4ee89b42bdf3a3498823aa20211a2710 ]] || exit 65
    fi
    if (( count >= 352 )); then
      patch --batch --forward --fuzz=0 --silent "$runner" < "$plan/task410-runner-352.patch"
      [[ $(sha256sum "$runner" | cut -d' ' -f1) == f86a9b38102b12076eba79ed83d967dc21cdc3d65266834a78916938f0a712f6 ]] || exit 65
      patch --batch --forward --fuzz=0 --silent "$support" < "$plan/task410-support-352.patch"
      [[ $(sha256sum "$support" | cut -d' ' -f1) == 844f317fa137a0720fa4163558b66734db30455aea8af1a65cdb21fa16a5d832 ]] || exit 65
    fi
    if (( count == 353 || count == 354 )); then
      patch --batch --forward --fuzz=0 --silent "$runner" < "$plan/task410-runner-353.patch"
      [[ $(sha256sum "$runner" | cut -d' ' -f1) == 8191773ceb1251b40b680fbd6f77575bdf0ff990a9310b4e848f68b2af67c807 ]] || exit 65
      patch --batch --forward --fuzz=0 --silent "$support" < "$plan/task410-support-353.patch"
      [[ $(sha256sum "$support" | cut -d' ' -f1) == 2a32550e318afe8f22cf0001cdc5928e7d0e342da18e440d28a078de9eead316 ]] || exit 65
      if (( count == 354 )); then
        node - "$runner" "$support" "$candidate/candidate-ledger-replacements.json" "$plan/voucher-354-profile.cjs" <<'JS'
const fs=require('node:fs'),assert=require('node:assert/strict');
const [runner,support,mapFile,profileFile]=process.argv.slice(2),map=JSON.parse(fs.readFileSync(mapFile,'utf8')),profile=require(profileFile);
let text=fs.readFileSync(runner,'utf8');
for(const [old,value] of Object.entries(map)) text=text.split(old).join(value);
const changes=[
 ['["company-proxy-repayment-353",', '["company-proxy-repayment-354",["--company-proxy-repayment-real"]],["company-proxy-repayment-353",'],
 ['const exact353=mode===', 'const exact354=mode==="company-proxy-repayment-354";\n const exact353=exact354||mode==='],
 ['const count=exact353?353:', 'const count=exact354?354:exact353?353:'],
 ['const refund=exact353?receipt?.paymentRefundForward:undefined;', 'const voucher=exact354?receipt?.voucher354Forward:undefined;\n const refund=exact353?receipt?.paymentRefundForward:undefined;'],
 ['(refund??company??signed??precision??expense)', '(voucher??refund??company??signed??precision??expense)'],
 ['(refund??company??signed??precision??expense??forward)', '(voucher??refund??company??signed??precision??expense??forward)'],
 ['352,353].includes(ownedMigrationBaseline?.expectedDirectoryCount)', '352,353,354].includes(ownedMigrationBaseline?.expectedDirectoryCount)'],
 ['if(ownedMigrationBaseline?.expectedDirectoryCount===353)env.TASK410_OWNED_PAYMENT_REFUND_353', 'if(ownedMigrationBaseline?.expectedDirectoryCount===353||ownedMigrationBaseline?.expectedDirectoryCount===354)env.TASK410_OWNED_PAYMENT_REFUND_353']
];
for(const [before,after] of changes){assert.ok(text.includes(before),'TASK410_354_RUNNER_ANCHOR');text=text.split(before).join(after);}
const anchor=' const signed=exact350?receipt?.signedSettlementForward:undefined;';assert.equal(text.split(anchor).length,2);
text=text.replace(anchor,` if(exact354&&(voucher?.count!==354||voucher.sameIdentity!==true||voucher.sourceTree!==forward.sourceTree||voucher.ledgerSha256!=="${profile.prefixes[354]}"||voucher.tails?.length!==1)) throw Error("TASK410_COMPANY_PROXY_354_SCOPE");\n`+anchor);
fs.writeFileSync(runner,text);
let fixture=fs.readFileSync(support,'utf8');
for(const [before,after] of [['paymentRefund ? 353 :','paymentRefund ? 354 :'],['paymentRefund ? "20261129022000_payment_refund_effective_execution"','paymentRefund ? "'+profile.terminal.name+'"'],['paymentRefund ? "e56d7eca798345e8eae4b05a888b370e4b050389177d52b27aec64d5ce7d564a"','paymentRefund ? "'+profile.terminal.sha256+'"']]) {assert.equal(fixture.split(before).length,2,'TASK410_354_SUPPORT_ANCHOR');fixture=fixture.replace(before,after);}
const oldOwner='r.oid = 10 AND r.rolsuper';
assert.equal(fixture.split(oldOwner).length,2,'TASK410_354_OWNER_ANCHOR');
fixture=fixture.replace(oldOwner,"r.oid = current_user::regrole::oid AND r.rolcanlogin AND NOT (r.rolsuper OR r.rolcreatedb OR r.rolcreaterole OR r.rolreplication OR r.rolbypassrls) AND system_user = 'scram-sha-256:' || current_user");
fs.writeFileSync(support,fixture);
JS
        patch --batch --forward --fuzz=0 --silent "$runner" < "$plan/task398-voucher-owner.patch"
        python3 "$plan/stage-task398-voucher-actors.py" "$work" company
      fi
    fi
    node --check "$runner"
  fi
fi

installer="$common/installer.cjs"
if (( count == 334 || ( count >= 346 && count != 354 ) )); then
  node "$plan/stage-historical-takeover-333.cjs" "$work" historical-settlement-334
  installer="$work/installer.cjs"
fi
if (( count >= 346 && count != 354 )); then
  git -C "$work" apply --unidiff-zero "$plan/expense-witness/installer.patch"
  expected=$(node -p 'require(process.argv[1]).installerSha256' "$plan/expense-witness-346-profile.cjs")
  [[ $(sha256sum "$installer" | cut -d' ' -f1) == "$expected" ]] || exit 65
  if (( count >= 349 )); then
    git -C "$work" apply --unidiff-zero "$plan/expense-witness/installer-349.patch"
    expected=$(node -p 'require(process.argv[1]).installerSha256' "$plan/expense-witness-349-profile.cjs")
    [[ $(sha256sum "$installer" | cut -d' ' -f1) == "$expected" ]] || exit 65
  fi
  if (( count >= 350 )); then
    git -C "$work" apply --unidiff-zero "$plan/expense-witness/installer-350.patch"
    expected=$(node -p 'require(process.argv[1]).installerSha256' "$plan/signed-settlement-350-profile.cjs")
    [[ $(sha256sum "$installer" | cut -d' ' -f1) == "$expected" ]] || exit 65
  fi
  if (( count >= 352 )); then
    git -C "$work" apply --unidiff-zero "$plan/expense-witness/installer-352.patch"
    [[ $(sha256sum "$installer" | cut -d' ' -f1) == ff94f00f81a0610558e405d0c7dbf17536c4db663276f12fe31fd336777ee98c ]] || exit 65
  fi
  if (( count == 353 )); then
    git -C "$work" apply --unidiff-zero "$plan/expense-witness/installer-353.patch"
    [[ $(sha256sum "$installer" | cut -d' ' -f1) == $(node -p 'require(process.argv[1]).installerSha256' "$plan/payment-refund-353-profile.cjs") ]] || exit 65
  fi
  chmod 0644 "$installer"
fi
if (( count == 354 )); then installer="$candidate/installer.cjs"; node --check "$candidate/task410-entry-354.cjs"; fi
if [[ ${5-} == --host-only ]]; then
  printf '%s\n' "$work"
  exit 0
fi

build=$(cd "$4" && pwd -P)
image=$(cat "$build/image.id")
fingerprint=$(cat "$build/context.sha256")
[[ $image =~ ^sha256:[a-f0-9]{64}$ && $fingerprint =~ ^[a-f0-9]{64}$ ]] || exit 65
[[ $(node "$plan/context-sha.cjs" "$prepared/prepared/context" "$build/Dockerfile" "$prepared/source.json") == "$fingerprint" ]] || exit 65
[[ $(docker image inspect "$image" --format '{{.Id}} {{.Os}}/{{.Architecture}} {{index .Config.Labels "org.jiangkong.contract-finance.source-sha"}} {{index .Config.Labels "org.jiangkong.contract-finance.context-sha256"}}') == "$image linux/amd64 $sha $fingerprint" ]] || exit 65



product="$prepared/prepared/product/intermediate"; entry="$plan/task410-entry.cjs"
if (( count == 354 )); then product="$prepared/prepared/context/workspace"; entry="$candidate/task410-entry-354.cjs"; fi
upward_profile="$plan/upward-archive-332-profile.cjs"
if (( count == 354 )); then upward_profile="$candidate/upward-archive-332-profile.cjs"; fi
args=(--platform linux/amd64 --rm --pull never --network none --read-only --cap-drop ALL
  --security-opt no-new-privileges --user postgres --init --pids-limit 256 --memory 4g
  --tmpfs /tmp:rw,noexec,nosuid,nodev,size=1024m --env HOME=/tmp --env PLAYWRIGHT_BROWSERS_PATH=/opt/jg-playwright
  --mount "type=bind,src=$prepared/prepared/product/predecessor,dst=/qualification/product289,readonly"
  --mount "type=bind,src=$product,dst=/qualification/product,readonly"
  --mount "type=bind,src=$prepared/prepared/context/successor.sql,dst=/qualification/successor.sql,readonly"
  --mount "type=bind,src=$prepared/source.json,dst=/qualification/contract-finance-source.json,readonly"
  --mount "type=bind,src=$prepared/tails/20261119003600_fund_balance_notice_lock/migration.sql,dst=/qualification/terminal.sql,readonly"
  --mount "type=bind,src=$prepared/tails/20261119003700_company_transfer_ordinary_loan_payout_checkpoints/migration.sql,dst=/qualification/payout-terminal.sql,readonly"
  --mount "type=bind,src=$prepared/tails/20261119003800_company_transfer_ordinary_loan_multi_witness/migration.sql,dst=/qualification/multi-witness.sql,readonly"
  --mount "type=bind,src=$entry,dst=/qualification/task410-entry.cjs,readonly"
  --mount "type=bind,src=$upward_profile,dst=/qualification/upward-archive-332-profile.cjs,readonly")
args+=(--mount "type=bind,src=$installer,dst=/qualification/installer.cjs,readonly")
if (( count == 334 || count >= 346 )); then
  for file in historical-takeover-333-profile.cjs historical-settlement-334-profile.cjs; do
    source_file="$plan/$file"; if (( count == 354 )) && [[ -f $candidate/$file ]]; then source_file="$candidate/$file"; fi
    args+=(--mount "type=bind,src=$source_file,dst=/qualification/$file,readonly")
  done
fi
if (( count >= 346 )); then
  for file in expense-witness-345-profile.cjs expense-witness-346-profile.cjs expense-witness-prefixes.json; do
    source_file="$plan/$file"; if (( count == 354 )) && [[ -f $candidate/$file ]]; then source_file="$candidate/$file"; fi
    args+=(--mount "type=bind,src=$source_file,dst=/qualification/$file,readonly")
  done
fi
if (( count >= 349 )); then
  source_file="$plan/expense-witness-349-profile.cjs"; if (( count == 354 )); then source_file="$candidate/expense-witness-349-profile.cjs"; fi
  args+=(--mount "type=bind,src=$source_file,dst=/qualification/expense-witness-349-profile.cjs,readonly")
fi
if (( count >= 350 )); then
  for file in signed-settlement-350-profile.cjs payment-execution-350.cjs; do
    source_file="$plan/$file"; if (( count == 354 )) && [[ -f $candidate/$file ]]; then source_file="$candidate/$file"; fi
    args+=(--mount "type=bind,src=$source_file,dst=/qualification/$file,readonly")
  done
fi
if (( count >= 352 )); then
  for file in company-history-352-profile.cjs payment-execution-352.cjs; do
    source_file="$plan/$file"; if (( count == 354 )) && [[ -f $candidate/$file ]]; then source_file="$candidate/$file"; fi
    args+=(--mount "type=bind,src=$source_file,dst=/qualification/$file,readonly")
  done
fi
if (( count == 353 || count == 354 )); then
  for file in payment-refund-353-profile.cjs payment-execution-353.cjs finance-adjacent-payment-353.cjs; do
    source_file="$plan/$file"; if (( count == 354 )) && [[ -f $candidate/$file ]]; then source_file="$candidate/$file"; fi
    args+=(--mount "type=bind,src=$source_file,dst=/qualification/$file,readonly")
  done
  args+=(--mount "type=bind,src=$plan/issue-ordered/post-business-checks.cjs,dst=/qualification/issue-ordered/post-business-checks.cjs,readonly")
fi
for file in install-only292.cjs checkout.cjs successor.cjs scope.json tree-proof.json   terminal.cjs terminal.json payout-terminal.cjs multi-witness.cjs multi-witness-diagnostic.cjs owner-observation.cjs; do
  source_file="$common/$file"
  if (( count == 354 )) && [[ $file == terminal.cjs || $file == terminal.json || $file == payout-terminal.cjs || $file == multi-witness.cjs ]]; then source_file="$candidate/$file"; fi
  args+=(--mount "type=bind,src=$source_file,dst=/qualification/$file,readonly")
done
if (( count == 354 )); then
  args+=(--mount "type=bind,src=$candidate/voucher-354-profile.cjs,dst=/qualification/voucher-354-profile.cjs,readonly"
    --mount "type=bind,src=$candidate/payment-execution-354.cjs,dst=/qualification/payment-execution-354.cjs,readonly")
fi
for file in "${overlay_files[@]}"; do
  args+=(--mount "type=bind,src=$work/$file,dst=/qualification/workspace/$file,readonly")
done

# The local 354 postmaster uses only its own container loopback and tmpfs.
if [[ $count != 354 || ${GITHUB_ACTIONS:-} == true ]]; then
  [[ -z $(docker ps -q) ]] || exit 65
  if pgrep -x postgres >/dev/null; then exit 65; fi
fi
exit_code=0
docker run "${args[@]}" --entrypoint node "$image" /qualification/task410-entry.cjs "$scope" > "$work/private.stdout" 2> "$work/private.stderr" || exit_code=$?
tail -n 1 "$work/private.stdout" > "$work/receipt.json"
node -e '
  const row=require(process.argv[1]);
  const count=require(process.argv[3]).migrationCount;
  if(row.purpose!=="TASK410_COMPANY_PROXY_EXACT_"+count||row.sourceSha!==process.argv[2])process.exit(1);
  console.log(JSON.stringify(row));
' "$work/receipt.json" "$sha" "$prepared/source.json" || { printf 'TASK410_COMPANY_PROXY_295_NO_RECEIPT %s\n' "$work" >&2; exit 1; }
(( exit_code == 0 )) || exit "$exit_code"
node -e '
  const proof=require(process.argv[1]);
  const count=require(process.argv[4]).migrationCount;
  const expected="TASK410_COMPANY_PROXY_EXACT_"+count+"_PASSED";
  if(proof.status!==expected||proof.lane!==process.argv[2]||proof.sourceSha!==process.argv[3])process.exit(1);
' "$work/receipt.json" "$scope" "$sha" "$prepared/source.json"
