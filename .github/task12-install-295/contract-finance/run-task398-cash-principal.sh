#!/bin/bash
set -euo pipefail
umask 077

[[ $# == 5 || ( $# == 6 && $6 == --host-only ) ]] || exit 64
repo=$(cd "$1" && pwd -P)
prepared=$(cd "$2" && pwd -P)
sha=$3
[[ $sha =~ ^[a-f0-9]{40}$ ]] || exit 65
plan=$(cd "$(dirname "$0")" && pwd -P)
common="$plan/common"
scope=$5
case "$scope" in cash-handover|principal-return|cash-transfer|project-advance|principal-return-a23) ;; *) exit 64 ;; esac

count=$(node -e '
  const source=require(process.argv[1]);
  const count=source.mode==="voucher-354"?354:source.mode==="payment-refund-353"?353:source.mode==="company-history-352"?352:source.mode==="signed-settlement-350"?350:source.mode==="expense-witness-349"?349:source.mode==="expense-witness-346"?346:source.mode==="historical-settlement-334"?334:source.mode==="upward-archive-332"?332:source.mode==="payment-remainder-331"?331:source.mode==="text-direct-330"?330:source.mode==="current-320"?329:295;
  if(source.sourceSha!==process.argv[2]||source.migrationCount!==count)process.exit(1);
  if(count===332) require(process.argv[3]).assertSource(source,process.argv[2],require(process.argv[4]).final);
  if(count===334) require(process.argv[5]).assertSource(source,require(process.argv[4]).final);
  if(count===346) require(process.argv[6]).assertSource(source,require(process.argv[4]).final);
  if(count===349) require(process.argv[7]).assertSource(source,require(process.argv[4]).final);
  if(count===350) require(process.argv[8]).assertSource(source,require(process.argv[4]).final);
  if(count===354) require(process.argv[11]).assertSource(source,process.argv[2]);
  if(count===353) require(process.argv[10]).assertSource(source,require(process.argv[4]).final);
  if(count===352) require(process.argv[9]).assertSource(source,require(process.argv[4]).final);
  console.log(count);
' "$prepared/source.json" "$sha" "$plan/upward-archive-332-profile.cjs" "$common/multi-witness.cjs" "$plan/historical-settlement-334-profile.cjs" "$plan/expense-witness-346-profile.cjs" "$plan/expense-witness-349-profile.cjs" "$plan/signed-settlement-350-profile.cjs" "$plan/company-history-352-profile.cjs" "$plan/payment-refund-353-profile.cjs" "$plan/voucher-354-profile.cjs")
if [[ $count == 350 || $count == 352 || $count == 353 || $count == 354 ]]; then
  [[ ( $count != 350 || ${GITHUB_ACTIONS:-} != true ) && ( $scope == cash-handover || $scope == principal-return ) ]] || exit 64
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
if [[ $scope == principal-return-a23 ]]; then
  [[ $count == 349 && ${GITHUB_ACTIONS:-} != true ]] || exit 64
  cmp -s "$prepared/source.json" <(node "$plan/check-ledger.cjs" "$repo" "$sha" --expense-witness-349) || exit 65
fi
extended=false
if [[ $scope == cash-transfer || $scope == project-advance ]]; then
  [[ $count == 332 || $count == 346 ]] || exit 64
  extended=true
fi
if (( count >= 346 )); then
  [[ $(git -C "$repo" rev-parse HEAD) == "$sha" ]] || exit 65
  dirty=$(git -C "$repo" status --porcelain --untracked-files=all -- "$plan" .github/task12-install-290)
  [[ -z $dirty ]] || exit 65
  node -e 'require("node:assert/strict").equal(require(process.argv[1]).sourceTree, process.argv[2])' \
    "$prepared/source.json" "$(git -C "$repo" rev-parse "$sha^{tree}")"
fi
if [[ ${6-} == --host-only && $count != 334 && $count != 346 && $count != 349 && $count != 350 && $count != 352 && $count != 353 && $count != 354 ]]; then exit 64; fi

work=$(mktemp -d "${RUNNER_TEMP:-/tmp}/jg-finance-$scope.XXXXXXXX")
candidate="$work/candidate"
if [[ $count == 354 ]]; then
  python3 "$plan/stage-payment-execution.py" "$repo/.github/task12-install-290/payment" "$common" "$candidate" --voucher-354
fi
python3 "$plan/stage-task398-cash-principal.py" \
  "$repo/.github/task12-install-290/standard/fixtures" "$prepared/prepared/context/workspace" "$work" > "$work/overlay-files.txt"
overlay_files=()
while IFS= read -r file; do overlay_files+=("$file"); done < "$work/overlay-files.txt"
[[ ${#overlay_files[@]} == 7 ]] || exit 65
if [[ $extended == true ]]; then
  python3 "$plan/stage-task398-standard.py" \
    "$repo/.github/task12-install-290/standard/fixtures" "$prepared/prepared/context/workspace" "$work/standard" > "$work/standard-files.txt"
  coordinate=services/api/src/database/task16-shared-standard.http.pg.spec.ts
  [[ $(shasum -a 256 "$work/standard/$coordinate" | cut -d' ' -f1) == e70aa4d7364f7232f694881bb96fce88bfa57a89bd24fc6f527b4d85dfa6b901 ]] || exit 65
  install -m 0644 "$work/standard/$coordinate" "$work/$coordinate"
  overlay_files+=("$coordinate")
fi
if (( count >= 330 )); then
  runner="$work/services/api/prisma/run-task398-shared-standard-local.cjs"
  runner_sha() { node -e 'const fs=require("node:fs"),{createHash}=require("node:crypto"); console.log(createHash("sha256").update(fs.readFileSync(process.argv[1])).digest("hex"))' "$runner"; }
  [[ $(runner_sha) == feb96f723d58b7108add5b193c710fc61f1f3280469d7e3766dbfdcf3fdd7b6d ]] || exit 65
  patch --batch --forward --fuzz=0 --silent "$runner" < "$plan/task398-cash-principal-330.patch"
  [[ $(runner_sha) == df3fb0d359512f3a85ebb907b4c7b71fa72034b2c2ed2f5ee4b479c03db1ebbb ]] || exit 65
  if (( count >= 331 )); then
    patch --batch --forward --fuzz=0 --silent "$runner" < "$plan/task398-cash-principal-331.patch"
    [[ $(runner_sha) == 6dacd1f230b28d13a76dc42e510affe8230f4fa8c87339624d1a4993814afb74 ]] || exit 65
  fi
fi
if (( count >= 332 )); then
  patch --batch --forward --fuzz=0 --silent "$runner" < "$plan/task398-cash-principal-332.patch"
  [[ $(runner_sha) == 1d46ecbe7796b613e996fe8652d7147f68147ae6f43adb53c1c37d902f675471 ]] || exit 65
fi

if (( count == 334 || count >= 346 )); then
  patch --batch --forward --fuzz=0 --silent "$runner" < "$plan/task398-cash-principal-334.patch"
  [[ $(runner_sha) == aa1982573cf667ead46a761819f412676458c9f9c45b35db6d3f0f3100266b3e ]] || exit 65
fi
if (( count >= 346 )); then
  patch --batch --forward --fuzz=0 --silent "$runner" < "$plan/task398-cash-principal-346.patch"
  [[ $(runner_sha) == e9c1bcbd831e1a2d29ce2a9d13fe577238bf95549efbd968febb2b20547b757c ]] || exit 65
  if (( count >= 349 )); then
    patch --batch --forward --fuzz=0 --silent "$runner" < "$plan/task398-cash-principal-349.patch"
    [[ $(runner_sha) == c2c17739b6fd52ff369e9d76453dbd30338e52e615da31d3f96650ad092ac626 ]] || exit 65
    if [[ $scope == principal-return-a23 ]]; then
      node "$plan/stage-task409-a23.cjs" "$work" "$prepared/source.json"
    fi
    if (( count >= 350 )); then
      patch --batch --forward --fuzz=0 --silent "$runner" < "$plan/task398-cash-principal-350.patch"
      [[ $(runner_sha) == e9983aa3ada8414818293654ed74c0e73eceb31df1c6af2629a8a24ce9d6712c ]] || exit 65
    fi
    if (( count >= 352 )); then
      patch --batch --forward --fuzz=0 --silent "$runner" < "$plan/task398-cash-principal-352.patch"
      [[ $(runner_sha) == 749d46cfe488a12e57990095d7372368901278e839ef728e54b0508ccf779ee0 ]] || exit 65
    fi
    if (( count == 353 || count == 354 )); then
      patch --batch --forward --fuzz=0 --silent "$runner" < "$plan/task398-cash-principal-353.patch"
      [[ $(runner_sha) == 04302728e969fba06627f735122ac0b413752df1d3aba4479cc6908ff2139842 ]] || exit 65
      if (( count == 354 )); then
        node - "$runner" "$candidate/candidate-ledger-replacements.json" "$plan/voucher-354-profile.cjs" <<'JS'
const fs=require('node:fs'),assert=require('node:assert/strict');
const [file,mapFile,profileFile]=process.argv.slice(2),map=JSON.parse(fs.readFileSync(mapFile,'utf8'));
let text=fs.readFileSync(file,'utf8');
for(const [old,value] of Object.entries(map)) text=text.split(old).join(value);
const changes=[
 ['["cash-handover-353",', '["cash-handover-354",["--cash-handover-real"]],["principal-return-354",["--principal-return-real"]],["cash-handover-353",'],
 ['const exact353=mode===', 'const exact354=mode==="cash-handover-354"||mode==="principal-return-354";\n const exact353=exact354||mode==='],
 ['const count=exact353?353:', 'const count=exact354?354:exact353?353:'],
 ['const refund=exact353?receipt?.paymentRefundForward:undefined;', 'const voucher=exact354?receipt?.voucher354Forward:undefined;\n const refund=exact353?receipt?.paymentRefundForward:undefined;'],
 ['(refund??company??signed??precision??expense??forward)', '(voucher??refund??company??signed??precision??expense??forward)']
];
for(const [before,after] of changes) {assert.ok(text.includes(before),'CASH_354_ANCHOR');text=text.split(before).join(after);}
const anchor=' const signed=exact350?receipt?.signedSettlementForward:undefined;';
assert.equal(text.split(anchor).length,2);
text=text.replace(anchor,` if(exact354&&(voucher?.count!==354||voucher.sameIdentity!==true||voucher.sourceTree!==forward.sourceTree||voucher.ledgerSha256!=="${require(profileFile).prefixes[354]}"||voucher.tails?.length!==1)) throw Error("TASK398_CASH_PRINCIPAL_354_SCOPE");\n`+anchor);
fs.writeFileSync(file,text);
JS
        patch --batch --forward --fuzz=0 --silent "$runner" < "$plan/task398-voucher-owner.patch"
        python3 "$plan/stage-task398-voucher-actors.py" "$work" cash
      fi
    fi
    node --check "$runner"
  fi
fi
if [[ $extended == true ]]; then
  if [[ $count == 346 ]]; then
    patch --batch --forward --fuzz=0 --silent "$runner" < "$plan/task398-cash-transfer-advance-346.patch"
    [[ $(runner_sha) == 5ed0e497c9f2559f82fac84a8b6ff9ac800e7398a8032a556c8a8d2c6b30dc59 ]] || exit 65
  else
    patch --batch --forward --fuzz=0 --silent "$runner" < "$plan/task398-cash-transfer-advance-332.patch"
    [[ $(runner_sha) == 660f0f60e2bf7bcd83f453d35fc1aa78cfa5f84bee827c39bbe42188783a4947 ]] || exit 65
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
if (( count == 354 )); then installer="$candidate/installer.cjs"; fi
if [[ ${6-} == --host-only ]]; then
  if (( count == 354 )); then node --check "$candidate/task398-cash-principal-entry-354.cjs"; fi
  printf '%s\n' "$work"
  exit 0
fi

build=$(cd "$4" && pwd -P)
image=$(cat "$build/image.id")
fingerprint=$(cat "$build/context.sha256")
[[ $image =~ ^sha256:[a-f0-9]{64}$ && $fingerprint =~ ^[a-f0-9]{64}$ ]] || exit 65
[[ $(node "$plan/context-sha.cjs" "$prepared/prepared/context" "$build/Dockerfile" "$prepared/source.json") == "$fingerprint" ]] || exit 65
[[ $(docker image inspect "$image" --format '{{.Id}} {{.Os}}/{{.Architecture}} {{index .Config.Labels "org.jiangkong.contract-finance.source-sha"}} {{index .Config.Labels "org.jiangkong.contract-finance.context-sha256"}}') == "$image linux/amd64 $sha $fingerprint" ]] || exit 65

product="$prepared/prepared/product/intermediate"; entry="$plan/task398-cash-principal-entry.cjs"
if (( count == 354 )); then product="$prepared/prepared/context/workspace"; entry="$candidate/task398-cash-principal-entry-354.cjs"; fi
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
  --mount "type=bind,src=$entry,dst=/qualification/task398-cash-principal-entry.cjs,readonly"
  --mount "type=bind,src=$upward_profile,dst=/qualification/upward-archive-332-profile.cjs,readonly")
if (( count == 334 || count >= 346 )); then
  for file in historical-takeover-333-profile.cjs historical-settlement-334-profile.cjs; do
    source_file="$plan/$file"; if (( count == 354 )) && [[ -f $candidate/$file ]]; then source_file="$candidate/$file"; fi
    args+=(--mount "type=bind,src=$source_file,dst=/qualification/$file,readonly")
  done
fi
args+=(--mount "type=bind,src=$installer,dst=/qualification/installer.cjs,readonly")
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
if [[ $scope == principal-return-a23 ]]; then
  args+=(--mount "type=bind,src=$plan/stage-task409-a23.cjs,dst=/qualification/stage-task409-a23.cjs,readonly")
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
docker run "${args[@]}" --entrypoint node "$image" /qualification/task398-cash-principal-entry.cjs "$scope" > "$work/private.stdout" 2> "$work/private.stderr" || exit_code=$?
tail -n 1 "$work/private.stdout" > "$work/receipt.json"
node -e '
  const row=require(process.argv[1]);
  const count=require(process.argv[3]).migrationCount;
  if(row.purpose!=="TASK398_CASH_PRINCIPAL_EXACT_"+count||row.sourceSha!==process.argv[2])process.exit(1);
  console.log(JSON.stringify(row));
' "$work/receipt.json" "$sha" "$prepared/source.json" || { printf 'TASK398_CASH_PRINCIPAL_295_NO_RECEIPT %s\n' "$work" >&2; exit 1; }
(( exit_code == 0 )) || exit "$exit_code"
node -e '
  const proof=require(process.argv[1]);
  const count=require(process.argv[4]).migrationCount;
  const expected="TASK398_CASH_PRINCIPAL_EXACT_"+count+"_PASSED";
  if(proof.status!==expected||proof.lane!==process.argv[2]||proof.sourceSha!==process.argv[3])process.exit(1);
  if(proof.lane==="principal-return-a23"&&(!proof.a23||proof.a23.passed!==1||
     proof.combinedAfterBusiness?.sameIdentity!==true||proof.expenseWitnessPrecisionCatalogAfterBusiness!==true||
     proof.cleanup!=="POSTMASTER_STOPPED_TMPFS_REMOVED_BY_CONTAINER_EXIT"))process.exit(1);
' "$work/receipt.json" "$scope" "$sha" "$prepared/source.json"
