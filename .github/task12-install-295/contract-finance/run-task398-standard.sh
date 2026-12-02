#!/bin/bash
set -euo pipefail
umask 077

[[ $# == 4 || $# == 5 || ( $# == 6 && ( $5 == standard-354 || $5 == funded-354 || $5 == text-direct-354 || $5 == competition-353 || $5 == ledger-loss-353 || $5 == standard-353 || $5 == text-direct-353 || $5 == funded-352 || $5 == funded-353 || $5 == ledger-loss-346 || $5 == competition-346 || $5 == ledger-loss-352 || $5 == competition-352 || $5 == standard-346 || $5 == text-direct-346 || $5 == standard-349 || $5 == text-direct-349 || $5 == standard-352 || $5 == text-direct-352 ) && $6 == --host-only ) ]] || exit 64
variant=${5-}
funded=false
if [[ $variant == funded-352 || $variant == funded-353 || $variant == funded-354 ]]; then funded=true; variant=text-direct-${variant##*-}; fi
case "$variant" in
  ''|standard-354|text-direct-354|competition-353|ledger-loss-353|standard-353|text-direct-353|standard-330|standard-331|standard-332|standard-334|standard-346|text-direct-346|standard-349|text-direct-349|standard-352|text-direct-352|ledger-loss-330|ledger-loss-331|ledger-loss-332|ledger-loss-346|ledger-loss-352|competition-331|competition-332|competition-346|competition-352) ;;
  *) exit 64 ;;
esac
[[ $# == 4 || -n $variant ]] || exit 64
repo=$(cd "$1" && pwd -P)
prepared=$(cd "$2" && pwd -P)
sha=$3
build=$(cd "$4" && pwd -P)
[[ $sha =~ ^[a-f0-9]{40}$ ]] || exit 65
plan=$(cd "$(dirname "$0")" && pwd -P)
common="$plan/common"
scope=task398-standard

count=$(node -e '
  const source=require(process.argv[1]);
  const count=source.mode==="voucher-354"?354:source.mode==="payment-refund-353"?353:source.mode==="company-history-352"?352:source.mode==="expense-witness-349"?349:source.mode==="expense-witness-346"?346:source.mode==="historical-settlement-334"?334:source.mode==="upward-archive-332"?332:source.mode==="payment-remainder-331"?331:source.mode==="text-direct-330"?330:source.mode==="current-320"?329:295;
  if(source.sourceSha!==process.argv[2]||source.migrationCount!==count)process.exit(1);
  if(count===332)require(process.argv[3]).assertSource(source,process.argv[2],require(process.argv[4]).final);
  if(count===334) require(process.argv[5]).assertSource(source,require(process.argv[4]).final);
  if(count===354) require(process.argv[6]+"/voucher-354-profile.cjs").assertSource(source,process.argv[2]);
  if(count>=346 && count!==354) require(process.argv[6]+(count===353?"/payment-refund-353-profile.cjs":count===352?"/company-history-352-profile.cjs":"/expense-witness-"+count+"-profile.cjs")).assertSource(source,require(process.argv[4]).final);
  console.log(count);
' "$prepared/source.json" "$sha" "$plan/upward-archive-332-profile.cjs" "$common/multi-witness.cjs" "$plan/historical-settlement-334-profile.cjs" "$plan")
if [[ $count == 354 && $variant != standard-354 && $variant != text-direct-354 ]]; then exit 64; fi
if [[ $count == 346 && $variant != ledger-loss-346 && $variant != competition-346 && $variant != standard-346 && $variant != text-direct-346 ]]; then exit 64; fi
if [[ $count == 353 && $variant != text-direct-353 && $variant != standard-353 && $variant != competition-353 && $variant != ledger-loss-353 ]]; then exit 64; fi
if [[ $count == 352 && $variant != standard-352 && $variant != text-direct-352 && $variant != ledger-loss-352 && $variant != competition-352 ]]; then exit 64; fi
if [[ $count == 349 && $variant != standard-349 && $variant != text-direct-349 ]]; then exit 64; fi
if [[ $count == 334 && -n $variant && $variant != standard-334 ]]; then exit 64; fi
variant_args=()
purpose=TASK398_STANDARD_EXACT_$count
if [[ -n $variant ]]; then
  [[ ${variant##*-} == "$count" ]] || exit 64
  variant_args=("$variant")
fi
case "$variant" in
  ledger-loss-*) purpose=TASK398_LEDGER_LOSS_EXACT_$count ;;
  competition-*) purpose=TASK398_COMPETITION_EXACT_$count ;;
  text-direct-346|text-direct-349|text-direct-352|text-direct-353|text-direct-354) purpose=TASK425_TEXT_DIRECT_FINANCE_$count ;;
  '') if (( count >= 330 )); then purpose=TASK425_TEXT_DIRECT_FINANCE_$count; fi ;;
esac
if [[ $funded == true ]]; then purpose=TASK400_FUNDED_OWNER_$count; fi
if [[ $variant == standard-354 || $variant == text-direct-354 || $variant == competition-353 || $variant == ledger-loss-353 || $variant == standard-353 || $variant == text-direct-353 || $variant == standard-346 || $variant == text-direct-346 || $variant == standard-349 || $variant == text-direct-349 || $variant == standard-352 || $variant == text-direct-352 || $variant == ledger-loss-352 || $variant == competition-352 ]]; then
  [[ $plan == "$repo/.github/task12-install-295/contract-finance" && $(git -C "$repo" rev-parse HEAD) == "$sha" ]] || exit 65
  [[ -z $(git -C "$repo" status --porcelain --untracked-files=all -- "$plan" "$repo/.github/task12-install-290/standard/fixtures") ]] || exit 65
  cmp -s "$prepared/source.json" <(node "$plan/check-ledger.cjs" "$repo" "$sha" "$(if [[ $count == 354 ]]; then printf %s --voucher-354; elif [[ $count == 353 ]]; then printf %s --payment-refund-353; elif [[ $count == 352 ]]; then printf %s --company-history-352; else printf %s "--expense-witness-$count"; fi)") || exit 65
  node - "$plan/$(if [[ $count == 354 ]]; then printf %s voucher-354; elif [[ $count == 353 ]]; then printf %s payment-refund-353; elif [[ $count == 352 ]]; then printf %s company-history-352; else printf %s "expense-witness-$count"; fi)-profile.cjs" "$prepared/prepared/context/workspace" <<'JS'
const [profile,workspace]=process.argv.slice(2);
require(profile).assertRuntimeBaseline(
  require(workspace+'/services/api/prisma/migration-baseline.cjs'));
JS
fi
if [[ ${6:-} != --host-only ]]; then
  image=$(cat "$build/image.id")
  fingerprint=$(cat "$build/context.sha256")
  [[ $image =~ ^sha256:[a-f0-9]{64}$ && $fingerprint =~ ^[a-f0-9]{64}$ ]] || exit 65
  [[ $(node "$plan/context-sha.cjs" "$prepared/prepared/context" "$build/Dockerfile" "$prepared/source.json") == "$fingerprint" ]] || exit 65
  [[ $(docker image inspect "$image" --format '{{.Id}} {{.Os}}/{{.Architecture}} {{index .Config.Labels "org.jiangkong.contract-finance.source-sha"}} {{index .Config.Labels "org.jiangkong.contract-finance.context-sha256"}}') == "$image linux/amd64 $sha $fingerprint" ]] || exit 65
fi

work=$(mktemp -d "${RUNNER_TEMP:-/tmp}/jg-finance-$scope.XXXXXXXX")
candidate="$work/candidate"
stage_args=()
if (( count == 354 )); then
  python3 "$plan/stage-payment-execution.py" "$repo/.github/task12-install-290/payment" "$common" "$candidate" --voucher-354
  stage_args=(--voucher-354)
fi
python3 "$plan/stage-task398-standard.py" \
  "$repo/.github/task12-install-290/standard/fixtures" "$prepared/prepared/context/workspace" "$work" ${stage_args[@]+"${stage_args[@]}"} > "$work/overlay-files.txt"
overlay_files=()
while IFS= read -r file; do overlay_files+=("$file"); done < "$work/overlay-files.txt"
[[ ${#overlay_files[@]} == 6 ]] || exit 65
if (( count >= 329 )); then
  patch --batch --forward --fuzz=0 --silent "$work/services/api/prisma/run-task398-shared-standard-local.cjs" < "$plan/task398-standard-320.patch"
fi
if (( count >= 330 )); then
  runner="$work/services/api/prisma/run-task398-shared-standard-local.cjs"
  runner_sha() { node -e 'const fs=require("node:fs"),{createHash}=require("node:crypto"); console.log(createHash("sha256").update(fs.readFileSync(process.argv[1])).digest("hex"))' "$runner"; }
  [[ $(runner_sha) == 08bacc09e2870c23bc4e73ff5d6473ae1a64c005d3ed92790713609406369b96 ]] || exit 65
  patch --batch --forward --fuzz=0 --silent "$runner" < "$plan/task398-text-direct-330.patch"
  [[ $(runner_sha) == 2a38871242e820e1164c3a68ca1373795dc05adf14a147500ec981e06a403b97 ]] || exit 65
  if [[ $variant == ledger-loss-* ]]; then
    spec="$work/services/api/src/database/task16-shared-standard.http.pg.spec.ts"
    [[ $(sha256sum "$spec" | cut -d' ' -f1) == e70aa4d7364f7232f694881bb96fce88bfa57a89bd24fc6f527b4d85dfa6b901 ]] || exit 65
    patch --batch --forward --fuzz=0 --silent "$spec" < "$plan/task398-commit-fault-330.patch"
    [[ $(sha256sum "$spec" | cut -d' ' -f1) == 4f374450ef008d745d67807529521d36b1d6a598a60dc5b161804b626b183b78 ]] || exit 65
    patch --batch --forward --fuzz=0 --silent "$runner" < "$plan/task398-ledger-loss-330.patch"
    [[ $(runner_sha) == d21d72c39d6a3baead9ff149607b4cdac607b13ce0c810508997f44c3278c50d ]] || exit 65
    if (( count >= 331 )); then
      patch --batch --forward --fuzz=0 --silent "$runner" < "$plan/task398-ledger-loss-331.patch"
      [[ $(runner_sha) == af42b4c2fb8489cd6560b8dfb2775f4880ed806730e9e00d36073ebd1bb89b29 ]] || exit 65
    fi
    if [[ $count == 332 || $count == 346 || $count == 352 || $count == 353 ]]; then
      patch --batch --forward --fuzz=0 --silent "$runner" < "$plan/task398-ledger-loss-332.patch"
      [[ $(runner_sha) == f999f4eeeecee567a8391c5aa9d46e9102648bb285d6e849af720491c38878db ]] || exit 65
    fi
    if [[ $count == 346 || $count == 352 || $count == 353 ]]; then
      patch --batch --forward --fuzz=0 --silent "$runner" < "$plan/task398-ledger-loss-346.patch"
      [[ $(runner_sha) == 2987bc05d395030c264c4a55def4e6b0e771e851dac47c13935fded0648d9ce2 ]] || exit 65
    fi
    if [[ $count == 352 || $count == 353 ]]; then
      patch --batch --forward --fuzz=0 --silent "$runner" < "$plan/task398-ledger-loss-352.patch"
      [[ $(runner_sha) == c95fda992ce629d1fdf415a4508b46c381da1537f3e3129583ce7d03ce6baa34 ]] || exit 65
      if [[ $count == 353 ]]; then
        patch --batch --forward --fuzz=0 --silent "$runner" < "$plan/task398-ledger-loss-353.patch"
        [[ $(runner_sha) == cfda7af4d2889358aceaacba5f1f8fb928be634904d8ebb8cbe30d68f849c99b ]] || exit 65
      fi
    fi
  elif (( count >= 331 )); then
    patch --batch --forward --fuzz=0 --silent "$runner" < "$plan/task398-standard-331.patch"
    [[ $(runner_sha) == a53edcb4f8dd60c88ee74f784d9eb1e5d04296e2c024a74680f1f38f84e92f33 ]] || exit 65
    if [[ $variant == competition-* ]]; then
      spec="$work/services/api/src/database/task16-shared-standard.http.pg.spec.ts"
      [[ $(sha256sum "$spec" | cut -d' ' -f1) == e70aa4d7364f7232f694881bb96fce88bfa57a89bd24fc6f527b4d85dfa6b901 ]] || exit 65
      patch --batch --forward --fuzz=0 --silent "$runner" < "$plan/task398-competition-runner-331.patch"
      patch --batch --forward --fuzz=0 --silent "$spec" < "$plan/task398-competition-spec-331.patch"
      [[ $(runner_sha) == e5bc00fab58ecac6786b9bc6a8228f6af3906c8a093bedea2a052bcd9a02973b ]] || exit 65
      [[ $(sha256sum "$spec" | cut -d' ' -f1) == 05bfdec5b4e12815b6ca7c3ea9345d44b4c27ab77a52223f62ccbda18187ad1c ]] || exit 65
      if [[ $count == 332 || $count == 346 || $count == 352 || $count == 353 ]]; then
        patch --batch --forward --fuzz=0 --silent "$runner" < "$plan/task398-competition-runner-332.patch"
        [[ $(runner_sha) == 75de360063ce1d7a60abacaf015e2718aab99fc871995bea9e127fe6adeba924 ]] || exit 65
      fi
      if [[ $count == 346 || $count == 352 || $count == 353 ]]; then
        patch --batch --forward --fuzz=0 --silent "$runner" < "$plan/task398-competition-runner-346.patch"
        [[ $(runner_sha) == 4838c88e40550af557caadd31cb1d4a6c6b3ab83fa306bc551dec5a7687c2193 ]] || exit 65
      fi
      if [[ $count == 352 || $count == 353 ]]; then
        patch --batch --forward --fuzz=0 --silent "$runner" < "$plan/task398-competition-352.patch"
        [[ $(runner_sha) == 5544bb7445e1f80cc3a80d7f5df31edda25b2083b4e110db54a3e665183c21a4 ]] || exit 65
      if [[ $count == 353 ]]; then
        patch --batch --forward --fuzz=0 --silent "$runner" < "$plan/task398-competition-353.patch"
        [[ $(runner_sha) == 62e8fea83923c5eaaff35ddfc3b6afc78cbe8fb42045aa984c218f0018f0750b ]] || exit 65
      fi
      fi
    elif (( count >= 332 )); then
      patch --batch --forward --fuzz=0 --silent "$runner" < "$plan/task398-standard-332.patch"
      [[ $(runner_sha) == c6a839367ad8896d95e464a6da9499788338d347f02f21fc76f81bf7500487fc ]] || exit 65
      if (( count >= 334 )); then
        patch --batch --forward --fuzz=0 --silent "$runner" < "$plan/task398-standard-334.patch"
        [[ $(runner_sha) == ca49599d0ff11ab106f211195d3f5c485ce4259d145c538e6c1c38f832535f68 ]] || exit 65
      fi
      if (( count >= 346 )); then
        patch --batch --forward --fuzz=0 --silent "$runner" < "$plan/task398-standard-346.patch"
        [[ $(runner_sha) == fbbe5c4b574daabf90e17ec2cca84f9c0083aaebf5b0dbccb7dc5275e0110a05 ]] || exit 65
      fi
      if (( count >= 349 )); then
        patch --batch --forward --fuzz=0 --silent "$runner" < "$plan/task398-standard-349.patch"
        [[ $(runner_sha) == 41dc4108437b6c6a8f929f4366435e3d103d9ad2193569cada9dc231d2406b51 ]] || exit 65
      fi
      if (( count >= 352 )); then
        patch --batch --forward --fuzz=0 --silent "$runner" < "$plan/task398-standard-352.patch"
        [[ $(runner_sha) == 90827d89e52a47c6a11ab90a2ebe18b3ca2612b2eed185594360f5ee15b823b3 ]] || exit 65
      fi
      if (( count == 353 || count == 354 )); then
        patch --batch --forward --fuzz=0 --silent "$runner" < "$plan/task398-standard-353.patch"
        [[ $(runner_sha) == d78b8c17acb67fff45cf9041029181f9d7b92cdca3b29b156235e763f5e655b9 ]] || exit 65
        if [[ $variant == standard-353 || $count == 354 || $funded == true ]]; then
          patch --batch --forward --fuzz=0 --silent "$runner" < "$plan/task398-standard-mode-353.patch"
          [[ $(runner_sha) == d2bb4b7b0a216db108339622633fa5d897f38c8e62af5460f8560821a66c683c ]] || exit 65
        fi
      fi
      if (( count == 354 )); then
        patch --batch --forward --fuzz=0 --silent "$runner" < "$plan/task398-standard-354.patch"
        patch --batch --forward --fuzz=0 --silent "$runner" < "$plan/task398-voucher-owner.patch"
        voucher_actor_args=()
        if [[ $variant == standard-354 ]]; then voucher_actor_args=("$candidate/installer.cjs"); fi
        python3 "$plan/stage-task398-voucher-actors.py" "$work" standard ${voucher_actor_args[@]+"${voucher_actor_args[@]}"}
        node - "$runner" "$candidate/candidate-ledger-replacements.json" <<'JS'
const fs=require('node:fs');const [file,map]=process.argv.slice(2);let text=fs.readFileSync(file,'utf8');
for(const [before,after] of Object.entries(JSON.parse(fs.readFileSync(map,'utf8')))) text=text.split(before).join(after);
fs.writeFileSync(file,text);
JS
      fi
      if [[ -z $variant || $variant == text-direct-354 || $variant == text-direct-353 || $variant == text-direct-346 || $variant == text-direct-349 || $variant == text-direct-352 ]]; then
        relative=services/api/src/database/task16-text-agreement-payments.http.pg.spec.ts
        spec="$work/$relative"
        cp "$prepared/prepared/context/workspace/$relative" "$spec"
        [[ $(sha256sum "$spec" | cut -d' ' -f1) == a23a5009503b6683aa545c582ff0e511c85768e417d591555d502a1934686b49 ]] || exit 65
        patch --batch --forward --fuzz=0 --silent "$spec" < "$plan/task398-text-direct-spec-332.patch"
        [[ $(sha256sum "$spec" | cut -d' ' -f1) == a019456b916800c5f9d8356b014182aedfdead1d7e93252a745841d8223b274a ]] || exit 65
        if (( count >= 334 )); then
          patch --batch --forward --fuzz=0 --silent "$spec" < "$plan/task398-text-direct-spec-334.patch"
          [[ $(sha256sum "$spec" | cut -d' ' -f1) == d27353b766c05c16fd1e55d139646902188184e5998cab9a3e9e73f77c6cb6d2 ]] || exit 65
        fi
        if (( count >= 346 )); then
          patch --batch --forward --fuzz=0 --silent "$spec" < "$plan/task398-text-direct-spec-346.patch"
          [[ $(sha256sum "$spec" | cut -d' ' -f1) == 7756d9190db9096eca879a059d766695239b93b8b07a1bf067712a3d61477163 ]] || exit 65
        fi
        if (( count >= 349 )); then
          patch --batch --forward --fuzz=0 --silent "$spec" < "$plan/task398-text-direct-spec-349.patch"
          [[ $(sha256sum "$spec" | cut -d' ' -f1) == 957c9e93b5a79fd680bb31eb269ce00ff01ef824b414bba6f436ee83935ba347 ]] || exit 65
        fi
        if (( count >= 352 )); then
          patch --batch --forward --fuzz=0 --silent "$spec" < "$plan/task398-text-direct-spec-352.patch"
          [[ $(sha256sum "$spec" | cut -d' ' -f1) == bae817eac5998e821488367c757e4897c16a26bdad57678ef8d6608ede5bce74 ]] || exit 65
        fi
        if (( count == 353 || count == 354 )); then
          patch --batch --forward --fuzz=0 --silent "$spec" < "$plan/task398-text-direct-spec-353.patch"
          [[ $(sha256sum "$spec" | cut -d' ' -f1) == c238fc6996f42ab02dcc053e537e360c2dfa1e9993dd151c9fafd0b3443401e2 ]] || exit 65
        fi
        if (( count == 354 )); then
          node - "$spec" <<'JS'
const fs=require('node:fs');
const file=process.argv[2];
const text=fs.readFileSync(file,'utf8');
const count='process.env.TASK425_TEXT_FINANCE_353 === "1" ? 353';
if(text.split(count).length!==2)throw Error('TASK425_354_ORIGINAL_LEDGER_ANCHOR');
fs.writeFileSync(file,text.replace(count,'process.env.TASK425_TEXT_FINANCE_353 === "1" ? 354'));
JS
        fi
        chmod 0644 "$spec"
        overlay_files+=("$relative")
      fi
    fi
  fi
fi

entry="$plan/task398-standard-entry.cjs"
if (( count == 354 )); then entry="$candidate/task398-standard-entry-354.cjs"; fi
if [[ $funded == true ]]; then
  sample=services/api/src/database/issue400-funded-correction.http.pg.spec.ts
  cp "$prepared/prepared/context/workspace/$sample" "$work/$sample"
  chmod 0644 "$work/$sample"
  if (( count == 353 || count == 354 )); then
    node - "$work/$sample" "$count" <<'JS'
const fs=require('node:fs'), file=process.argv[2];
const source=fs.readFileSync(file,'utf8');
const before='const expectedCount = 352;';
if(source.split(before).length!==2)throw Error('TASK400_353_CASE_BINDING');
fs.writeFileSync(file,source.replace(before,'const expectedCount = '+process.argv[3]+';'));
JS
  fi
  overlay_files+=("$sample")
  node - "$runner" "$entry" "$work/funded-entry.cjs" "$count" <<'JS'
const fs=require('node:fs');
const [runner,entry,out,count]=process.argv.slice(2);
let text=fs.readFileSync(runner,'utf8');
for (const [before,after] of [
 ['src/database/task16-text-agreement-payments.http.pg.spec.ts','src/database/issue400-funded-correction.http.pg.spec.ts'],
 ['if(textDirectFinance)env.RUN_TASK425_TEXT_FINANCE="1";','if(textDirectFinance)env.RUN_TASK400_FUNDED_CORRECTION="1";'],
 ['records a two-part text agreement payment with original replay, real refund and repayment','corrects an actually funded payment and preserves account facts'],
 ['textDirectReceipt.postgresFailure={denied,...(constraint?{constraint}:{})};',
  'textDirectReceipt.postgresFailure={denied,...(constraint?{constraint}:{}),fundedCapacity:require("./issue400-funded-server-log.cjs")(failed)};']
]) {
 if(text.split(before).length!==2)throw Error('TASK400_HOST_RUNNER_BINDING');
 text=text.replace(before,after);
}
fs.writeFileSync(runner,text);
let source=fs.readFileSync(entry,'utf8');
if(count==='353'||count==='354') {
 const anchor='    assert.deepEqual(receipt.finance,{passed:1,skipped:0});';
 if(source.split(anchor).length!==2)throw Error('TASK400_353_ENTRY_BINDING');
 source=source.replace(anchor,anchor+'\n    assert.equal(receipt.refund353GrantsRestored,true);\n    assert.equal(receipt.refund353GuardsPreserved,true);');
}
const before="}).finally(() => process.stdout.write(JSON.stringify(receipt)+'\\n'));";
const after="}).finally(() => { if (receipt.status === receipt.purpose+'_PASSED') receipt.status='TASK400_FUNDED_OWNER_"+count+"_PASSED'; receipt.purpose='TASK400_FUNDED_OWNER_"+count+"'; process.stdout.write(JSON.stringify(receipt)+'\\n'); });";
if(source.split(before).length!==2)throw Error('TASK400_HOST_ENTRY_BINDING');
fs.writeFileSync(out,source.replace(before,after));
JS
  chmod 0644 "$work/funded-entry.cjs"
  entry="$work/funded-entry.cjs"
fi

args=(--platform linux/amd64 --rm --pull never --network none --read-only --cap-drop ALL
  --security-opt no-new-privileges --user postgres --init --pids-limit 256 --memory 4g
  --tmpfs /tmp:rw,noexec,nosuid,nodev,size=1024m --env HOME=/tmp --env PLAYWRIGHT_BROWSERS_PATH=/opt/jg-playwright
  --mount "type=bind,src=$prepared/prepared/product/predecessor,dst=/qualification/product289,readonly"
  --mount "type=bind,src=$(if (( count == 354 )); then printf %s "$prepared/prepared/context/workspace"; else printf %s "$prepared/prepared/product/intermediate"; fi),dst=/qualification/product,readonly"
  --mount "type=bind,src=$prepared/prepared/context/successor.sql,dst=/qualification/successor.sql,readonly"
  --mount "type=bind,src=$prepared/source.json,dst=/qualification/contract-finance-source.json,readonly"
  --mount "type=bind,src=$prepared/tails/20261119003600_fund_balance_notice_lock/migration.sql,dst=/qualification/terminal.sql,readonly"
  --mount "type=bind,src=$prepared/tails/20261119003700_company_transfer_ordinary_loan_payout_checkpoints/migration.sql,dst=/qualification/payout-terminal.sql,readonly"
  --mount "type=bind,src=$prepared/tails/20261119003800_company_transfer_ordinary_loan_multi_witness/migration.sql,dst=/qualification/multi-witness.sql,readonly"
  --mount "type=bind,src=$entry,dst=/qualification/task398-standard-entry.cjs,readonly"
  --mount "type=bind,src=$plan/upward-archive-332-profile.cjs,dst=/qualification/upward-archive-332-profile.cjs,readonly")
installer="$common/installer.cjs"
if (( count >= 334 )); then
  node "$plan/stage-historical-takeover-333.cjs" "$work" historical-settlement-334
  installer="$work/installer.cjs"
  if (( count >= 346 )); then
    git -C "$work" apply --unidiff-zero "$plan/expense-witness/installer.patch"
    expected_installer=$(node -p 'require(process.argv[1]).installerSha256' "$plan/expense-witness-346-profile.cjs")
    [[ $(sha256sum "$installer" | cut -d' ' -f1) == "$expected_installer" ]] || exit 65
    if (( count >= 349 )); then
      git -C "$work" apply --unidiff-zero "$plan/expense-witness/installer-349.patch"
      expected_installer=$(node -p 'require(process.argv[1]).installerSha256' "$plan/expense-witness-349-profile.cjs")
      [[ $(sha256sum "$installer" | cut -d' ' -f1) == "$expected_installer" ]] || exit 65
      for file in expense-witness-349-profile.cjs payment-execution-349.cjs; do
        args+=(--mount "type=bind,src=$plan/$file,dst=/qualification/$file,readonly")
      done
    fi
    if (( count >= 352 )); then
      git -C "$work" apply --unidiff-zero "$plan/expense-witness/installer-350.patch"
      [[ $(sha256sum "$installer" | cut -d' ' -f1) == $(node -p 'require(process.argv[1]).installerSha256' "$plan/signed-settlement-350-profile.cjs") ]] || exit 65
      git -C "$work" apply --unidiff-zero "$plan/expense-witness/installer-352.patch"
      expected_installer=$(node -p 'require(process.argv[1]).installerSha256' "$plan/company-history-352-profile.cjs")
      [[ $(sha256sum "$installer" | cut -d' ' -f1) == "$expected_installer" ]] || exit 65
      if (( count == 353 || count == 354 )); then
        git -C "$work" apply --unidiff-zero "$plan/expense-witness/installer-353.patch"
        [[ $(sha256sum "$installer" | cut -d' ' -f1) == $(node -p 'require(process.argv[1]).installerSha256' "$plan/payment-refund-353-profile.cjs") ]] || exit 65
        args+=(--mount "type=bind,src=$plan/payment-refund-353-profile.cjs,dst=/qualification/payment-refund-353-profile.cjs,readonly")
      fi
      for file in company-history-352-profile.cjs signed-settlement-350-profile.cjs payment-execution-352.cjs; do
        args+=(--mount "type=bind,src=$plan/$file,dst=/qualification/$file,readonly")
      done
    fi
    if (( count == 354 )); then installer="$candidate/installer.cjs"; fi
    if [[ $variant == standard-354 ]]; then installer="$candidate/task398-voucher-installer.cjs"; fi
    chmod 0644 "$installer"
    if [[ ${6:-} == --host-only ]]; then
      if [[ $variant == standard-354 || $variant == text-direct-354 || $variant == competition-353 || $variant == ledger-loss-353 || $variant == standard-353 || $variant == text-direct-353 || $variant == standard-346 || $variant == text-direct-346 || $variant == standard-349 || $variant == text-direct-349 || $variant == standard-352 || $variant == text-direct-352 || $variant == ledger-loss-352 || $variant == competition-352 ]]; then
        node --check "$runner"
        node --check "$installer"
        node --check "$entry"
        printf '%s_HOST_READY sha=%s material=%s\n' "$purpose" "$sha" "$work"
        exit 0
      fi
      printf '%s\n' "$work"
      exit 0
    fi
    printf '%s\n' "$work"
    for file in expense-witness-345-profile.cjs expense-witness-346-profile.cjs expense-witness-prefixes.json; do
      args+=(--mount "type=bind,src=$plan/$file,dst=/qualification/$file,readonly")
    done
  fi
  for file in historical-takeover-333-profile.cjs historical-settlement-334-profile.cjs; do
    args+=(--mount "type=bind,src=$plan/$file,dst=/qualification/$file,readonly")
  done
fi
if (( count == 354 )); then
  for i in "${!args[@]}"; do
    for file in upward-archive-332-profile.cjs historical-takeover-333-profile.cjs historical-settlement-334-profile.cjs expense-witness-345-profile.cjs expense-witness-346-profile.cjs expense-witness-prefixes.json expense-witness-349-profile.cjs payment-execution-349.cjs signed-settlement-350-profile.cjs company-history-352-profile.cjs payment-execution-352.cjs payment-refund-353-profile.cjs; do
      old_mount="type=bind,src=$plan/$file,dst=/qualification/$file,readonly"
      if [[ ${args[$i]} == "$old_mount" && -f $candidate/$file ]]; then args[$i]="type=bind,src=$candidate/$file,dst=/qualification/$file,readonly"; fi
    done
  done
  for file in payment-execution-350.cjs payment-execution-353.cjs finance-adjacent-payment-353.cjs; do
    source_file="$plan/$file"; if [[ -f $candidate/$file ]]; then source_file="$candidate/$file"; fi
    args+=(--mount "type=bind,src=$source_file,dst=/qualification/$file,readonly")
  done
  args+=(--mount "type=bind,src=$plan/issue-ordered/post-business-checks.cjs,dst=/qualification/issue-ordered/post-business-checks.cjs,readonly")
  args+=(--mount "type=bind,src=$candidate/voucher-354-profile.cjs,dst=/qualification/voucher-354-profile.cjs,readonly"
    --mount "type=bind,src=$candidate/payment-execution-354.cjs,dst=/qualification/payment-execution-354.cjs,readonly")
fi
args+=(--mount "type=bind,src=$installer,dst=/qualification/installer.cjs,readonly")
for file in install-only292.cjs checkout.cjs successor.cjs scope.json tree-proof.json   terminal.cjs terminal.json payout-terminal.cjs multi-witness.cjs multi-witness-diagnostic.cjs owner-observation.cjs; do
  source_file="$common/$file"
  if (( count == 354 )) && [[ $file == terminal.cjs || $file == terminal.json || $file == payout-terminal.cjs || $file == multi-witness.cjs ]]; then source_file="$candidate/$file"; fi
  args+=(--mount "type=bind,src=$source_file,dst=/qualification/$file,readonly")
done
for file in "${overlay_files[@]}"; do
  args+=(--mount "type=bind,src=$work/$file,dst=/qualification/workspace/$file,readonly")
done

# The local 354 postmaster uses only its own container loopback and tmpfs.
if [[ $count != 354 || ${GITHUB_ACTIONS:-} == true ]]; then
  [[ -z $(docker ps -q) ]] || exit 65
  if pgrep -x postgres >/dev/null; then exit 65; fi
fi
exit_code=0
docker run "${args[@]}" --entrypoint node "$image" /qualification/task398-standard-entry.cjs ${variant_args[@]+"${variant_args[@]}"} > "$work/private.stdout" 2> "$work/private.stderr" || exit_code=$?
if [[ ! -s $work/private.stdout ]]; then
  if grep -Fq 'Duplicate mount point:' "$work/private.stderr"; then
    printf '%s_DUPLICATE_DOCKER_MOUNT\n' "$purpose" >&2
  fi
  printf '%s_NO_RECEIPT container_exit=%s %s\n' "$purpose" "$exit_code" "$work" >&2
  exit 1
fi
tail -n 1 "$work/private.stdout" > "$work/receipt.json"
node -e '
  const row=require(process.argv[1]);
  const purpose=process.argv[3];
  if(row.purpose!==purpose||row.sourceSha!==process.argv[2])process.exit(1);
  console.log(JSON.stringify(row));
' "$work/receipt.json" "$sha" "$purpose" || { printf 'TASK398_STANDARD_295_NO_RECEIPT %s\n' "$work" >&2; exit 1; }
(( exit_code == 0 )) || exit "$exit_code"
node -e '
  const proof=require(process.argv[1]);
  const expected=process.argv[3]+"_PASSED";
  if(proof.status!==expected||proof.sourceSha!==process.argv[2])process.exit(1);
' "$work/receipt.json" "$sha" "$purpose"
