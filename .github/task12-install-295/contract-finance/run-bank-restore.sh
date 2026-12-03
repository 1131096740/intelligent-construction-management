#!/bin/bash
set -euo pipefail
umask 077
if [[ ${5-} == --signed-settlement-350 || ${5-} == --company-history-352 || ${5-} == --payment-refund-353 || ${5-} == --voucher-354 ]]; then
  [[ ${5-} != --signed-settlement-350 || ${GITHUB_ACTIONS:-} != true ]] || exit 64
  case "$4:$#" in
    bank:5|restore:6) ;;
    bank:6) [[ $6 == --host-only ]] || exit 64 ;;
    restore:7) [[ $7 == --host-only ]] || exit 64 ;;
    *) exit 64 ;;
  esac
else
[[ $# == 4 || ( $# == 5 && $4 == bank && ( $5 == --current-320 || $5 == --text-direct-330 || $5 == --payment-remainder-331 || $5 == --upward-archive-332 || $5 == --historical-settlement-334 || $5 == --expense-witness-34[69] ) ) ||
  ( $# == 6 && $4 == bank && ( $5 == --historical-settlement-334 || $5 == --expense-witness-34[69] ) && $6 == --host-only ) ||
  ( $# == 6 && $4 == restore && ( $5 == --current-320 || $5 == --text-direct-330 || $5 == --payment-remainder-331 || $5 == --upward-archive-332 || $5 == --historical-settlement-334 || $5 == --expense-witness-34[69] ) ) ||
  ( $# == 7 && $4 == restore && ( $5 == --text-direct-330 || $5 == --payment-remainder-331 || $5 == --upward-archive-332 || $5 == --historical-settlement-334 || $5 == --expense-witness-34[69] ) && $7 == --host-only ) ]] || exit 64
fi

prepared=$(cd "$1" && pwd -P)
sha=$2
lane=$4
mode=${5-}
precision_bank=false
if [[ $lane == bank && ( $mode == --expense-witness-34[69] || $mode == --signed-settlement-350 || $mode == --company-history-352 || $mode == --payment-refund-353 || $mode == --voucher-354 ) ]]; then
  precision_bank=true
fi
precision_restore=false
if [[ $lane == restore && ( $mode == --expense-witness-34[69] || $mode == --signed-settlement-350 || $mode == --company-history-352 || $mode == --payment-refund-353 || $mode == --voucher-354 ) ]]; then
  precision_restore=true
fi
bank_args=()
if [[ $lane == bank && -n $mode ]]; then bank_args=("$mode"); fi
restore_args=()
restore_source=()
if [[ $lane == restore && -n $mode ]]; then
  current_prepared=$(cd "$6" && pwd -P)
  restore_args=("$mode")
  restore_source=("$current_prepared/source.json")
fi
plan=$(cd "$(dirname "$0")" && pwd -P)
case "$lane" in
  bank) pids=128; memory=1g; entry=named-bank-ci.cjs;;
  restore) pids=256; memory=4g; entry=run.cjs;;
  *) exit 64;;
esac
[[ $sha =~ ^[a-f0-9]{40}$ ]] || exit 65
node - "$prepared/source.json" "$sha" "$plan" ${bank_args[@]+"${bank_args[@]}"} <<'JS'
const [source,sha,plan,mode]=process.argv.slice(2);
const candidate=require(source),m=require(plan+'/common/multi-witness.cjs');
if(candidate.sourceSha!==sha)process.exit(65);
if(['--expense-witness-346','--expense-witness-349','--signed-settlement-350','--company-history-352','--payment-refund-353','--voucher-354'].includes(mode)) {
  require(plan+'/'+mode.slice(2)+'-profile.cjs').assertSource(candidate,mode==='--voucher-354'?sha:m.final);
} else if(mode==='--historical-settlement-334') {
  require(plan+'/historical-settlement-334-profile.cjs').assertSource(candidate,m.final);
} else if(mode==='--upward-archive-332') {
  require(plan+'/upward-archive-332-profile.cjs').assertSource(candidate,sha,m.final);
} else if(mode==='--payment-remainder-331') {
  require(plan+'/payment-remainder-331-profile.cjs').assertSource(candidate,sha,m.final);
} else if(mode==='--text-direct-330') {
  require(plan+'/text-direct-330-profile.cjs').assertSource(candidate,sha,m.final);
} else if(mode==='--current-320') {
  if(candidate.mode!=='current-320'||candidate.migrationCount!==329||candidate.predecessor?.migrationCount!==295||
      candidate.predecessor.ledgerSha256!==m.final||candidate.tails.length!==34||
      typeof candidate.sourceTree!=='string'||!/^[0-9a-f]{40}$/u.test(candidate.sourceTree)||
      candidate.ledgerSha256!=='3e88a4a2ad3ebb128572fafd29f08a816bada6d61795ce35c6c8a4b73ba08bd2')process.exit(65);
} else if(candidate.migrationCount!==295||candidate.ledgerSha256!==m.final) process.exit(65);
JS
if [[ $precision_bank == true ]]; then
  repo=$(git -C "$plan" rev-parse --show-toplevel)
  [[ $(git -C "$repo" rev-parse HEAD) == "$sha" ]] || exit 65
  [[ -z $(git -C "$repo" status --porcelain --untracked-files=all -- "$plan") ]] || exit 65
  node "$plan/check-ledger.cjs" "$repo" "$sha" "$mode" | cmp -s "$prepared/source.json" - || exit 65
  api="$prepared/prepared/context/workspace/services/api"
  git -C "$repo" show "$sha:services/api/prisma/migration-baseline.cjs" | cmp -s "$api/prisma/migration-baseline.cjs" - || exit 65
  node - "$plan" "$api" "$prepared/source.json" "${mode#--}" <<'JS'
const [plan,api,source,mode]=process.argv.slice(2);
require(plan+'/bank/migration-inputs-346.cjs')(api,require(source),require(plan+'/'+mode+'-profile.cjs'));
JS
fi
if [[ $precision_restore == true ]]; then
  repo=$(git -C "$plan" rev-parse --show-toplevel)
  current_sha=$(git -C "$repo" rev-parse HEAD)
  [[ -z $(git -C "$repo" status --porcelain --untracked-files=all -- "$plan") ]] || exit 65
  node "$plan/check-ledger.cjs" "$repo" "$current_sha" "$mode" | cmp -s "$current_prepared/source.json" - || exit 65
  node - "$plan" "$prepared/source.json" "$current_prepared" "${mode#--}" <<'JS'
const [plan,oldFile,prepared,mode]=process.argv.slice(2);
const assert=require('node:assert/strict');
const count=mode.split('-').at(-1);
const exact=count==='354'?require(plan+'/restore/exact-353.cjs').candidate354(require(plan+'/voucher-354-profile.cjs')):require(plan+'/restore/exact-'+count+'.cjs');
const old=require(oldFile),current=require(prepared+'/source.json');
assert.equal(old.sourceSha,exact.fixtureSha,'BACKUP'+count+'_PREDECESSOR_SHA');
assert.equal(exact.hash(require('node:fs').readFileSync(oldFile)),exact.fixtureSourceSha256,'BACKUP'+count+'_PREDECESSOR_BYTES');
const profile=require(plan+'/'+mode+'-profile.cjs');
profile.assertSource(current,count==='354'?current.sourceSha:old.ledgerSha256);
const prisma=prepared+'/prepared/context/workspace/services/api/prisma';
if (count==='350'||count==='352'||count==='353'||count==='354') profile.assertRuntimeBaseline(require(prisma+'/migration-baseline.cjs'));
exact.assertMigrationBytes(prisma+'/migrations',current);
JS
elif [[ $lane == restore && ( $mode == --text-direct-330 || $mode == --payment-remainder-331 || $mode == --upward-archive-332 || $mode == --historical-settlement-334 ) ]]; then
  node - "$prepared/source.json" "$current_prepared/source.json" "$plan" "$mode" <<'JS'
const [oldFile,currentFile,plan,mode]=process.argv.slice(2);
const assert=require('node:assert/strict');
const old=require(oldFile),current=require(currentFile);
assert.equal(current.mode,mode.slice(2));
const profile=require(plan+'/'+current.mode+'-profile.cjs');
if(mode==='--historical-settlement-334') {
  assert.equal(old.sourceSha,'a187dc73a133114e1cfbbc891a4aec923abe2545');
  profile.assertSource(current,old.ledgerSha256);
} else profile.assertSource(current,current.sourceSha,old.ledgerSha256);
assert.notEqual(old.sourceSha,current.sourceSha);
const install={
  'text-direct-330':'withCombined330ContractPaymentForRestore',
  'payment-remainder-331':'withCombined331PaymentRemainderForRestore',
  'upward-archive-332':'withCombined332UpwardArchiveForRestore'
}[current.mode];
if (mode !== '--historical-settlement-334') assert.equal(typeof require(plan+'/common/installer.cjs')[install],'function');
JS
fi
if [[ ${7-} != --host-only && ${6-} != --host-only ]]; then
  image_dir=$(cd "$3" && pwd -P)
  image=$(cat "$image_dir/image.id")
  context_sha=$(cat "$image_dir/context.sha256")
  [[ $image =~ ^sha256:[a-f0-9]{64}$ && $context_sha =~ ^[a-f0-9]{64}$ ]] || exit 65
  if [[ $mode == --text-direct-330 || $mode == --payment-remainder-331 || $mode == --upward-archive-332 || $mode == --historical-settlement-334 || $precision_bank == true || $precision_restore == true ]]; then
    [[ $(node "$plan/context-sha.cjs" "$prepared/prepared/context" "$image_dir/Dockerfile" "$prepared/source.json") == "$context_sha" ]] || exit 65
  fi
  [[ $(docker image inspect "$image" --format '{{.Id}} {{.Os}}/{{.Architecture}} {{index .Config.Labels "org.jiangkong.contract-finance.source-sha"}} {{index .Config.Labels "org.jiangkong.contract-finance.context-sha256"}}') == "$image linux/amd64 $sha $context_sha" ]] || exit 65
  [[ -z $(docker ps -q) ]] || exit 65
  if pgrep -x postgres >/dev/null; then exit 65; fi
fi
out=$(mktemp -d "${RUNNER_TEMP:-/tmp}/jg-contract-finance-$lane.XXXXXXXX")
printf '%s\n' "$out"
overlay="$out/overlay"
candidate="$out/candidate"
if [[ $mode == --voucher-354 ]]; then
  repo=$(git -C "$plan" rev-parse --show-toplevel)
  python3 "$plan/stage-payment-execution.py" "$repo/.github/task12-install-290/payment" "$plan/common" "$candidate" --voucher-354
fi
stage_args=(${bank_args[@]+"${bank_args[@]}"})
if [[ $mode == --voucher-354 ]]; then
  if [[ $lane == bank ]]; then stage_args=(--voucher-354 "$sha"); else stage_args=(--voucher-354 "$current_sha"); fi
fi
python3 "$plan/stage-overlays.py" "$prepared/prepared/context/workspace" "$overlay" "$lane" ${stage_args[@]+"${stage_args[@]}"}
if [[ $mode == --voucher-354 ]]; then
  if [[ $lane == bank ]]; then
    node - "$plan/bank/staging-353.json" "$overlay/bank/execution-files.json" "$out/bank-staging-354.json" <<'JS'
const fs=require('node:fs'),crypto=require('node:crypto');const [base,file,out]=process.argv.slice(2),row=JSON.parse(fs.readFileSync(base));
row['bank/execution-files.json'].sha256=crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');fs.writeFileSync(out,JSON.stringify(row));
JS
    chmod 0644 "$out/bank-staging-354.json"
  else
    mkdir -p "$out/restore354"
    node - "$plan/restore" "$out/restore354" "$candidate/candidate-ledger-replacements.json" <<'JS'
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const [src,dst,mapfile]=process.argv.slice(2),map=JSON.parse(fs.readFileSync(mapfile));
const once=(text,before,after)=>{
  assert.equal(text.split(before).length,2);
  return text.replace(before,()=>after);
};
for(const name of ['backup-fixture.cjs','restore.cjs','approval-round-catalog.cjs','text-direct-330.cjs','forward-320-inventory.json','combined294-source.json']) {
  let text=fs.readFileSync(path.join(src,name),'utf8');
  for(const [a,b] of Object.entries(map)) text=text.split(a).join(b);
  if(name==='backup-fixture.cjs') {
    text=once(text,'current_user::regrole::oid=10',
      'current_user::regrole::oid=(SELECT datdba FROM pg_database WHERE datname=current_database()) AND current_user::regrole::oid<>10');
    text=once(text,'await correction(context,receipt);','await context.withCorrectionMarker(()=>correction(context,receipt));');
  }
  if(name==='approval-round-catalog.cjs') {
    text=once(text,"const scope=require('./scope.json');",
      "const scope=require('./scope.json');\nconst {prefixes}=require('./voucher-354-profile.cjs');");
    text=text.replaceAll('scope.expectedLedgerSha256','prefixes[292]');
    text=once(text,'db.datdba=10','db.datdba=current_user::regrole::oid AND db.datdba<>10');
  }
  if(name==='text-direct-330.cjs') {
    const owner='(SELECT datdba FROM pg_database WHERE datname=current_database())';
    text=once(text,'c.relowner=10','c.relowner='+owner);
    text=once(text,'p.proowner=10','p.proowner='+owner);
  }
  if(name==='restore.cjs') {
    text=once(text,'c.relowner=10','c.relowner=current_user::regrole::oid');
    const {orderedFundCatalogs,multiWitnessCatalogForOwner}=require(path.join(src,'../issue-ordered/post-business-checks.cjs'));
    const ownerPlaceholder='4294967295';
    const owner='(SELECT datdba FROM pg_catalog.pg_database WHERE datname=current_database())';
    const {balance,notice,payout}=orderedFundCatalogs(ownerPlaceholder);
    for(const [check,sql] of [['notice',notice],['payout',payout],['multi',multiWitnessCatalogForOwner(ownerPlaceholder)]]) {
      text=once(text,check+'.catalogSql',JSON.stringify(sql.replaceAll(ownerPlaceholder,owner)));
    }
    text=once(text,'{scope,exactCatalog,catalogSql}','{scope,exactCatalog}');
    text=once(text,'sql(owner,restoreDb,catalogSql)',
      'sql(owner,restoreDb,'+JSON.stringify(balance.replaceAll(ownerPlaceholder,owner))+')');
    text=once(text,`sql(owner,source,\`CREATE DATABASE \${restoreDb} OWNER \${owner} TEMPLATE template0 ENCODING 'UTF8' LC_COLLATE 'C' LC_CTYPE 'C';\`);`,
      'await context.createRestoreDatabase();');
    text=once(text,"invoke(owner,restoreDb,'pg_restore',[...options,'--section='+section,file],undefined,undefined,label);",
      'await context.restoreSchema(section,file);');
    text=once(text,"    const options=['--dbname',restoreDb,'--exit-on-error','--single-transaction'];\n",'');
  }
  fs.writeFileSync(path.join(dst,name),text);
}
JS
    chmod 0644 "$out/restore354/"{backup-fixture.cjs,restore.cjs,approval-round-catalog.cjs,text-direct-330.cjs,forward-320-inventory.json,combined294-source.json}
    # Docker cannot create the historical fixture mountpoint inside a read-only Prisma bind.
    restore_prisma="$out/restore-prisma"
    cp -a "$current_prepared/prepared/context/workspace/services/api/prisma" "$restore_prisma"
    chmod 0755 "$restore_prisma"
    for fixture in contract-bank-runtime-fixture.cjs run-task398-shared-standard-local.cjs task398-owned-280-business-read-baseline.json; do
      install -m 0644 "$overlay/restore/correction/services/api/prisma/$fixture" "$restore_prisma/$fixture"
    done
    install -m 0644 "$candidate/task16-backup-acl-named-fixture.cjs" "$restore_prisma/task16-backup-acl-baseline.cjs"
    node - "$restore_prisma/run-task398-shared-standard-local.cjs" "$candidate/voucher-354-profile.cjs" <<'JS'
const fs=require('node:fs');
const [file,profile]=process.argv.slice(2);
const {prefixes}=require(profile);
let runner=fs.readFileSync(file,'utf8');
function replace(before,after,count=1) {
  if(runner.split(before).length!==count+1)throw Error('BACKUP354_CORRECTION_RUNNER_ANCHOR');
  runner=runner.replaceAll(before,after);
}
replace('readback.ownerOid!=="10"','readback.ownerOid!==receipt.databaseIdentity.ownerOid||readback.ownerOid==="10"');
replace('b0d398a46c4c6a3209e1448ddd415938ea95425c3d823f1f8a77d81dde396f2d',prefixes[295]);
replace('p.proowner=10','p.proowner=current_user::regrole::oid',4);
replace('grantee=10 AND grantor=10','grantee=p.proowner AND grantor=p.proowner',2);
replace("acldefault('f',10)","acldefault('f',p.proowner)",2);
replace('AND a.grantor=10 AND a.privilege_type=', 'AND a.grantor=p.proowner AND a.privilege_type=');
const clearingTables=['Coverage','DecisionSeal','DefinitionReversal','Item','Resolution','ResolutionLine','Revision']
  .map(name=>JSON.stringify('ClearingReconciliation'+name)).join(',');
replace('const excludedReadTables=[','const excludedReadTables=['+clearingTables+',');
const routes=' const roleUrls={jg_task01_owner:context.ownerUrl,jg_task01_runtime:context.runtimeUrl,jg_task01_observer:context.observerUrl};';
replace(routes,` const runtimeEndpoint=new URL(context.runtimeUrl);
 runtimeEndpoint.searchParams.set("application_name","jg398_runtime");
`+routes.replace('jg_task01_runtime:context.runtimeUrl','jg_task01_runtime:runtimeEndpoint.href'));
replace("   ALTER DATABASE ${database} SET jg.task398_run_id='${short}';\n   ALTER ROLE jg_task01_runtime SET application_name='jg398_runtime';\n",'');
for(const [variable,signature] of [
  ['capacity','public.jg_registered_fund_transfer_capacity(text)'],
  ['successor','public.jg_public_cash_held_transfer_successor(text,text,text)'],
]) {
  const line=` DECLARE ${variable} oid := to_regprocedure('${signature}');\n BEGIN\n`;
  replace(line,line+`   REVOKE EXECUTE ON FUNCTION ${signature} FROM PUBLIC RESTRICT;\n`);
}
fs.writeFileSync(file,runner);
JS
  fi
fi
installer="$plan/common/installer.cjs"
if [[ $mode == --historical-settlement-334 || $precision_bank == true || $precision_restore == true ]]; then
  installer_mode=historical-settlement-334
  if [[ $lane == restore && $precision_restore != true ]]; then installer_mode+=-restore; fi
  node "$plan/stage-historical-takeover-333.cjs" "$out" "$installer_mode"
  installer="$out/installer.cjs"
fi
if [[ $precision_bank == true || $precision_restore == true ]]; then
  git -C "$out" apply --unidiff-zero "$plan/expense-witness/installer.patch"
  if [[ $mode == --expense-witness-349 || $mode == --signed-settlement-350 || $mode == --company-history-352 || $mode == --payment-refund-353 || $mode == --voucher-354 ]]; then
    git -C "$out" apply --unidiff-zero "$plan/expense-witness/installer-349.patch"
  fi
  if [[ $mode == --signed-settlement-350 || $mode == --company-history-352 || $mode == --payment-refund-353 || $mode == --voucher-354 ]]; then
    git -C "$out" apply --unidiff-zero "$plan/expense-witness/installer-350.patch"
  fi
  if [[ $mode == --company-history-352 || $mode == --payment-refund-353 || $mode == --voucher-354 ]]; then
    git -C "$out" apply --unidiff-zero "$plan/expense-witness/installer-352.patch"
  fi
  if [[ $mode == --payment-refund-353 || $mode == --voucher-354 ]]; then
    git -C "$out" apply --unidiff-zero "$plan/expense-witness/installer-353.patch"
  fi
  chmod 0644 "$installer"
  if [[ $mode == --voucher-354 ]]; then installer="$candidate/installer.cjs"; fi
  node - "$plan/${mode#--}-profile.cjs" "$installer" <<'JS'
const [profile,installer]=process.argv.slice(2);
const bytes=require('node:fs').readFileSync(installer);
require('node:assert/strict').equal(require('node:crypto').createHash('sha256').update(bytes).digest('hex'),
  require(profile).installerSha256,'BANK_346_INSTALLER_SHA');
JS
  if [[ $mode == --voucher-354 && $lane == bank ]]; then
    installer="$candidate/bank-installer.cjs"
  fi
fi
if [[ $precision_restore == true ]]; then
  count=${mode##*-}
  if [[ $count == 354 ]]; then installer="$candidate/restore-installer.cjs"; else cat "$plan/restore/installer-$count-tail.cjs" >> "$installer"; fi
  node - "$plan/restore/exact-$(if [[ $count == 354 ]]; then printf 353; else printf %s "$count"; fi).cjs" "$installer" "$count" "$plan/voucher-354-profile.cjs" <<'JS'
const [module,installer,count,profile]=process.argv.slice(2);
const exact=require(module);const {hash,installerSha256}=count==='354'?exact.candidate354(require(profile)):exact;
require('node:assert/strict').equal(hash(require('node:fs').readFileSync(installer)),installerSha256,'BACKUP346_INSTALLER_SHA');
JS
fi
if [[ $lane == bank && ${6-} == --host-only ]]; then
  count=334
  if [[ $precision_bank == true ]]; then count="${mode##*-}"; fi
  printf 'BANK_%s_HOST_READY sha=%s\n' "$count" "$sha"
  exit 0
fi
if [[ ${7-} == --host-only ]]; then
  node - "$out" "$prepared/source.json" "$current_prepared/source.json" "$plan" "$installer" <<'JS'
const [out,oldFile,currentFile,plan,installer]=process.argv.slice(2);
const {readFileSync,writeFileSync}=require('node:fs');
const {createHash}=require('node:crypto');
const hash=file=>createHash('sha256').update(readFileSync(file)).digest('hex');
const old=require(oldFile),current=require(currentFile);
const profile=current.mode+'-profile.cjs';
const receipt={status:'BACKUP'+current.migrationCount+'_HOST_INPUTS_VERIFIED',candidateSha:current.sourceSha,candidateTree:current.sourceTree,
  migrationCount:current.migrationCount,ledgerSha256:current.ledgerSha256,
  ...(current.mode==='upward-archive-332'?{predecessor331:current.predecessor331}:{}),
  ...(current.mode==='historical-settlement-334'?{
    predecessor332:current.predecessor332,predecessor333:current.predecessor333,installerSha256:hash(installer)
  }:{}),
  ...(['expense-witness-346','expense-witness-349','signed-settlement-350','company-history-352','payment-refund-353','voucher-354'].includes(current.mode)?{
    ...(current.predecessor346?{predecessor346:current.predecessor346}:{}),
    ...(current.predecessor349?{predecessor349:current.predecessor349}:{}),
    predecessor334:current.predecessor334,installerSha256:hash(installer),
    canonicalInstallerSha256:require(plan+'/'+profile).installerSha256,
    exactRestoreSha256:hash(plan+'/restore/exact-'+(current.migrationCount===354?353:current.migrationCount)+'.cjs')
  }:{}),
  fixturePredecessorSha:old.sourceSha,fixturePredecessorSourceSha256:hash(oldFile),candidateSourceSha256:hash(currentFile),
  appInputsSha256:hash(out+'/overlay/restore/app-inputs.json'),
  relocatedLoanSha256:hash(out+'/overlay/restore/loan-relocated-manifest.json'),
  wrappers:Object.fromEntries(['run.sh','run-bank-restore.sh','common/installer.cjs',profile,'restore/run.cjs',
    'restore/backup-fixture.cjs','restore/restore.cjs','restore/cleanup-failures.cjs','restore/restore-profile.cjs','restore/settlement-history.cjs',
    'restore/text-direct-330.cjs','restore/extract-receipt.cjs'].map(relative=>[relative,hash(plan+'/'+relative)])),
  database:'NOT_STARTED'};
const file=out+'/host-restore-receipt.json';
writeFileSync(file,JSON.stringify(receipt,null,2)+'\n',{flag:'wx',mode:0o600});
console.log(JSON.stringify({receipt:file,sha256:hash(file),...receipt}));
JS
  exit 0
fi

mounts=()
bank_env=()
readonly_mount(){
  [[ ( -f $1 || -d $1 ) && ! -L $1 ]] || exit 65
  mounts+=(--mount "type=bind,src=$1,dst=$2,readonly")
}
mount_tree(){
  local directory=$1 target=$2 replacement_installer=${3-} file
  while IFS= read -r -d '' file; do
    if [[ -n $replacement_installer && $file == "$directory/installer.cjs" ]]; then
      readonly_mount "$replacement_installer" "$target/installer.cjs"
    else
      relative=${file#"$directory/"}
      if [[ $mode == --voucher-354 && $lane == restore && $directory == "$overlay/restore/correction" && $relative == services/api/prisma/* ]]; then continue; fi
      if [[ $mode == --voucher-354 && -f $candidate/$relative ]]; then file="$candidate/$relative"; fi
      readonly_mount "$file" "$target/$relative"
    fi
  done < <(find "$directory" -type f -print0)
}
readonly_mount "$prepared/prepared/product/predecessor" /qualification/product289
product="$prepared/prepared/product/intermediate"
installer_inputs="$prepared"
if [[ $mode == --voucher-354 ]]; then
  if [[ $lane == restore ]]; then installer_inputs="$current_prepared"; fi
  product="$installer_inputs/prepared/context/workspace"
  readonly_mount "$installer_inputs/source.json" /qualification/contract-finance-source.json
  if [[ $lane == bank ]]; then
    readonly_mount "$candidate/task16-backup-acl-named-fixture.cjs" /qualification/workspace/services/api/prisma/task16-backup-acl-baseline.cjs
  fi
fi
readonly_mount "$product" /qualification/product
readonly_mount "$prepared/prepared/product/successor.sql" /qualification/successor.sql
readonly_mount "$prepared/source.json" /qualification/hosted-source.json
readonly_mount "$installer_inputs/tails/20261119003600_fund_balance_notice_lock/migration.sql" /qualification/terminal.sql
readonly_mount "$installer_inputs/tails/20261119003700_company_transfer_ordinary_loan_payout_checkpoints/migration.sql" /qualification/payout-terminal.sql
readonly_mount "$installer_inputs/tails/20261119003800_company_transfer_ordinary_loan_multi_witness/migration.sql" /qualification/multi-witness.sql
mount_tree "$plan/common" /qualification "$installer"
if [[ $lane == bank ]]; then
  for file in named-bank-ci.cjs original-titles.json failure-projection.cjs; do
    source_file="$plan/bank/$file"; if [[ $mode == --voucher-354 && $file == named-bank-ci.cjs ]]; then source_file="$candidate/named-bank354.cjs"; fi
    readonly_mount "$source_file" "/qualification/$file"
  done
  if [[ $precision_bank == true ]]; then
    for profile in historical-takeover-333-profile.cjs historical-settlement-334-profile.cjs upward-archive-332-profile.cjs expense-witness-345-profile.cjs expense-witness-346-profile.cjs expense-witness-prefixes.json; do
      source_file="$plan/$profile"; if [[ $mode == --voucher-354 && -f $candidate/$profile ]]; then source_file="$candidate/$profile"; fi
      readonly_mount "$source_file" "/qualification/$profile"
    done
    bank_env=(--env "JG_BANK_SOURCE_SHA=$sha")
    count="${mode##*-}"
    if [[ $count == 349 || $count == 350 || $count == 352 || $count == 353 || $count == 354 ]]; then
      source_file="$plan/expense-witness-349-profile.cjs"; if [[ $mode == --voucher-354 ]]; then source_file="$candidate/expense-witness-349-profile.cjs"; fi
      readonly_mount "$source_file" /qualification/expense-witness-349-profile.cjs
    fi
    if [[ $count == 350 || $count == 352 || $count == 353 || $count == 354 ]]; then
      source_file="$plan/signed-settlement-350-profile.cjs"; if [[ $mode == --voucher-354 ]]; then source_file="$candidate/signed-settlement-350-profile.cjs"; fi
      readonly_mount "$source_file" /qualification/signed-settlement-350-profile.cjs
    fi
    if [[ $count == 352 || $count == 353 || $count == 354 ]]; then
      source_file="$plan/company-history-352-profile.cjs"; if [[ $mode == --voucher-354 ]]; then source_file="$candidate/company-history-352-profile.cjs"; fi
      readonly_mount "$source_file" /qualification/company-history-352-profile.cjs
    fi
    if [[ $count == 353 || $count == 354 ]]; then
      source_file="$plan/payment-refund-353-profile.cjs"; if [[ $mode == --voucher-354 ]]; then source_file="$candidate/payment-refund-353-profile.cjs"; fi
      readonly_mount "$source_file" /qualification/payment-refund-353-profile.cjs
      readonly_mount "$plan/bank/refund-353-guard.cjs" /qualification/refund-353-guard.cjs
      for exact in 346 349 350 352 353; do readonly_mount "$plan/restore/exact-$exact.cjs" "/qualification/exact-$exact.cjs"; done
    fi
    if [[ $count == 354 ]]; then readonly_mount "$out/bank-staging-354.json" /qualification/bank-staging-354.json; else readonly_mount "$plan/bank/staging-$count.json" "/qualification/bank-staging-$count.json"; fi
    readonly_mount "$plan/bank/migration-inputs-346.cjs" /qualification/migration-inputs-346.cjs
  elif [[ $mode == --historical-settlement-334 ]]; then
    for profile in historical-takeover-333-profile.cjs historical-settlement-334-profile.cjs upward-archive-332-profile.cjs; do
      source_file="$plan/$profile"; if [[ $mode == --voucher-354 && -f $candidate/$profile ]]; then source_file="$candidate/$profile"; fi
      readonly_mount "$source_file" "/qualification/$profile"
    done
    readonly_mount "$plan/bank/staging-334.json" /qualification/bank-staging-334.json
  elif [[ $mode == --upward-archive-332 ]]; then
    readonly_mount "$plan/upward-archive-332-profile.cjs" /qualification/upward-archive-332-profile.cjs
    readonly_mount "$plan/bank/staging-332.json" /qualification/bank-staging-332.json
  elif [[ $mode == --payment-remainder-331 ]]; then
    readonly_mount "$plan/payment-remainder-331-profile.cjs" /qualification/payment-remainder-331-profile.cjs
    readonly_mount "$plan/bank/staging-331.json" /qualification/bank-staging-331.json
  elif [[ $mode == --text-direct-330 ]]; then
    readonly_mount "$plan/text-direct-330-profile.cjs" /qualification/text-direct-330-profile.cjs
    readonly_mount "$plan/bank/staging-330.json" /qualification/bank-staging-330.json
  fi
  if [[ $mode == --voucher-354 ]]; then
    readonly_mount "$candidate/voucher-354-profile.cjs" /qualification/voucher-354-profile.cjs
    readonly_mount "$plan/finance-adjacent-payment-353.cjs" /qualification/finance-adjacent-payment-353.cjs
    readonly_mount "$plan/issue-ordered/post-business-checks.cjs" /qualification/issue-ordered/post-business-checks.cjs
  fi
  readonly_mount "$overlay/bank/execution-files.json" /qualification/execution-files.json
  mount_tree "$overlay/bank/overlay" /qualification/workspace
else
  for file in run.cjs backup-fixture.cjs settlement-history.cjs restore.cjs cleanup-failures.cjs archive-contract.cjs restore-profile.cjs forward-320-inventory.json restore-diagnostic.cjs named-data.cjs text-direct-330.cjs technical-relations.json backup-original.sql business-readback.cjs approval-round-catalog.cjs controlled-correction.cjs verify-behavior.cjs combined294-source.json; do
    source_file="$plan/restore/$file"
    if [[ $mode == --voucher-354 ]]; then
      if [[ $file == run.cjs ]]; then source_file="$candidate/restore-run354.cjs";
      elif [[ -f $out/restore354/$file ]]; then source_file="$out/restore354/$file"; fi
    fi
    readonly_mount "$source_file" "/qualification/$file"
  done
  predecessor294="$plan/restore/combined294-source.json"
  if [[ $mode == --voucher-354 ]]; then predecessor294="$out/restore354/combined294-source.json"; fi
  node - "$out/committed-admission.json" "$sha" "$predecessor294" "$mode" "$prepared/source.json" ${restore_source[@]+"${restore_source[@]}"} <<'JS'
const [file,head,source,mode,predecessorSource,currentSource]=process.argv.slice(2);
const {ledgerSha256:ledger294}=require(source);
const fs=require('node:fs');
const hash=file=>require('node:crypto').createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const predecessorSourceSha256=['--text-direct-330','--payment-remainder-331','--upward-archive-332','--historical-settlement-334','--expense-witness-346','--expense-witness-349','--signed-settlement-350','--company-history-352','--payment-refund-353','--voucher-354'].includes(mode)
  ? hash(predecessorSource)
  : undefined;
const current=['--expense-witness-346','--expense-witness-349','--signed-settlement-350','--company-history-352','--payment-refund-353','--voucher-354'].includes(mode)?{currentSha:require(currentSource).sourceSha,currentSourceSha256:hash(currentSource)}:{};
fs.writeFileSync(file,JSON.stringify({status:'FINANCE294_COMMITTED_MIGRATION_INPUTS_ADMITTED_OFFLINE',head,ledger294,predecessorSourceSha256,...current}),
  {flag:'wx',mode:0o644});
JS
  chmod 0644 "$out/committed-admission.json"
  readonly_mount "$out/committed-admission.json" /qualification/committed-admission.json
  case "$mode" in
    --expense-witness-346|--expense-witness-349|--signed-settlement-350|--company-history-352|--payment-refund-353|--voucher-354)
      for profile in historical-takeover-333-profile.cjs historical-settlement-334-profile.cjs upward-archive-332-profile.cjs expense-witness-345-profile.cjs expense-witness-346-profile.cjs expense-witness-prefixes.json; do
        source_file="$plan/$profile"; if [[ $mode == --voucher-354 && -f $candidate/$profile ]]; then source_file="$candidate/$profile"; fi
      readonly_mount "$source_file" "/qualification/$profile"
      done
      readonly_mount "$plan/restore/exact-346.cjs" /qualification/exact-346.cjs
      if [[ $mode == --expense-witness-349 || $mode == --signed-settlement-350 || $mode == --company-history-352 || $mode == --payment-refund-353 || $mode == --voucher-354 ]]; then
        readonly_mount "$plan/restore/exact-349.cjs" /qualification/exact-349.cjs
        source_file="$plan/expense-witness-349-profile.cjs"; if [[ $mode == --voucher-354 ]]; then source_file="$candidate/expense-witness-349-profile.cjs"; fi
      readonly_mount "$source_file" /qualification/expense-witness-349-profile.cjs
      fi
      if [[ $mode == --signed-settlement-350 || $mode == --company-history-352 || $mode == --payment-refund-353 || $mode == --voucher-354 ]]; then
        readonly_mount "$plan/restore/exact-350.cjs" /qualification/exact-350.cjs
        source_file="$plan/signed-settlement-350-profile.cjs"; if [[ $mode == --voucher-354 ]]; then source_file="$candidate/signed-settlement-350-profile.cjs"; fi
      readonly_mount "$source_file" /qualification/signed-settlement-350-profile.cjs
      fi
      if [[ $mode == --company-history-352 || $mode == --payment-refund-353 || $mode == --voucher-354 ]]; then
        readonly_mount "$plan/restore/exact-352.cjs" /qualification/exact-352.cjs
        source_file="$plan/company-history-352-profile.cjs"; if [[ $mode == --voucher-354 ]]; then source_file="$candidate/company-history-352-profile.cjs"; fi
      readonly_mount "$source_file" /qualification/company-history-352-profile.cjs
      fi
      if [[ $mode == --payment-refund-353 || $mode == --voucher-354 ]]; then
        readonly_mount "$plan/restore/exact-353.cjs" /qualification/exact-353.cjs
        source_file="$plan/payment-refund-353-profile.cjs"; if [[ $mode == --voucher-354 ]]; then source_file="$candidate/payment-refund-353-profile.cjs"; fi
      readonly_mount "$source_file" /qualification/payment-refund-353-profile.cjs
      fi
      ;;
    --historical-settlement-334)
      for profile in historical-takeover-333-profile.cjs historical-settlement-334-profile.cjs upward-archive-332-profile.cjs; do
        source_file="$plan/$profile"; if [[ $mode == --voucher-354 && -f $candidate/$profile ]]; then source_file="$candidate/$profile"; fi
      readonly_mount "$source_file" "/qualification/$profile"
      done
      ;;
    --text-direct-330) readonly_mount "$plan/text-direct-330-profile.cjs" /qualification/text-direct-330-profile.cjs ;;
    --payment-remainder-331) readonly_mount "$plan/payment-remainder-331-profile.cjs" /qualification/payment-remainder-331-profile.cjs ;;
    --upward-archive-332) readonly_mount "$plan/upward-archive-332-profile.cjs" /qualification/upward-archive-332-profile.cjs ;;
  esac
  if [[ $mode == --voucher-354 ]]; then
    if [[ ${GITHUB_ACTIONS:-} == true && $(uname -s) == Linux ]]; then
      # Docker on Linux preserves the runner's UID on the bind mount.
      # The archive reader accepts regular files owned by root or the database fixture user.
      archive_catalog="$restore_prisma/task16-current259-access.json"
      previous_uid=$(stat -c %u -- "$archive_catalog")
      sudo -n find -P "$restore_prisma" -type f -exec chown -h 0:0 -- {} +
      [[ $(stat -c %u -- "$archive_catalog") == 0 ]]
      printf 'BACKUP354_PRISMA_FILE_OWNER %s->0\n' "$previous_uid" >&2
    fi
    readonly_mount "$restore_prisma" /qualification/workspace/services/api/prisma
    readonly_mount "$current_prepared/prepared/context/historical292" /qualification/historical292
    readonly_mount "$candidate/voucher-354-profile.cjs" /qualification/voucher-354-profile.cjs
    readonly_mount "$plan/finance-adjacent-payment-353.cjs" /qualification/finance-adjacent-payment-353.cjs
    readonly_mount "$plan/issue-ordered/post-business-checks.cjs" /qualification/issue-ordered/post-business-checks.cjs
    grants="$restore_prisma/payment-financial-runtime-grants.sql"
    node - "$grants" "$candidate/payment-refund-353-profile.cjs" <<'JS'
const fs=require('node:fs'),crypto=require('node:crypto'),assert=require('node:assert/strict');const [file,profile]=process.argv.slice(2);
assert.equal(crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex'),require(profile).grantsSha256,'BACKUP354_GRANT_SOURCE');
JS
  fi
  if [[ -n $mode ]]; then
    readonly_mount "$current_prepared/source.json" /qualification/current320-source.json
    readonly_mount "$current_prepared/prepared/context/workspace/services/api/prisma/migrations" /qualification/current320/migrations
  fi
  readonly_mount "$overlay/restore/app-inputs.json" /qualification/app-inputs.json
  readonly_mount "$overlay/restore/loan-relocated-manifest.json" /qualification/loan-relocated-manifest.json
  readonly_mount "$overlay/restore/named-roles" /qualification/named-roles
  mount_tree "$overlay/restore/correction" /qualification/workspace
  mount_tree "$overlay/restore/loan" /qualification/loan-workspace
fi

run(){
  docker run --platform linux/amd64 --rm --pull never --network none --read-only --cap-drop ALL \
    --security-opt no-new-privileges --user postgres --init --pids-limit "$pids" --memory "$memory" \
    --tmpfs /tmp:rw,noexec,nosuid,nodev,size=512m "${mounts[@]}" ${bank_env[@]+"${bank_env[@]}"} \
    --entrypoint node "$image" "/qualification/$entry" "$@"
}
capture(){
  local mode=$1 status=0 proof_status=0
  shift
  run ${bank_args[@]+"${bank_args[@]}"} ${restore_args[@]+"${restore_args[@]}"} "$@" > "$out/$mode.stdout" 2> "$out/$mode.stderr" || status=$?
  if [[ $lane == restore ]]; then
    BANK354_MATERIAL="${candidate:-}" node "$plan/restore/extract-receipt.cjs" "--$mode" "$out/$mode.stdout" "$out/$mode.json" "$status" "$out/committed-admission.json" ${restore_source[@]+"${restore_source[@]}"} || proof_status=$?
  else
    node - "$out/$mode.stdout" "$out/$mode.json" "$mode" "$sha" ${bank_args[@]+"${bank_args[@]}"} <<'JS' || proof_status=$?
const [file,receipt,mode,sha,sourceMode]=process.argv.slice(2);
const r=JSON.parse(require('node:fs').readFileSync(file,'utf8').trimEnd().split('\n').at(-1));
const count=sourceMode==='--voucher-354'?354:sourceMode==='--payment-refund-353'?353:sourceMode==='--company-history-352'?352:sourceMode==='--signed-settlement-350'?350:sourceMode==='--expense-witness-349'?349:sourceMode==='--expense-witness-346'?346:sourceMode==='--historical-settlement-334'?334:sourceMode==='--upward-archive-332'?332:sourceMode==='--payment-remainder-331'?331:sourceMode==='--text-direct-330'?330:sourceMode==='--current-320'?329:295;
const result=mode==='preflight'?'DIAGNOSTIC_NO_DATABASE_PREFLIGHT_PASSED':'ORIGINAL_FULL_12_PASSED';
const expected='BANK_'+count+'_'+result;
require('node:fs').writeFileSync(receipt,JSON.stringify(r,null,2)+'\n',{flag:'wx',mode:0o600});
if(r.candidateSha!==sha||r.status!==expected)process.exit(1);
JS
  fi
  if (( status != 0 || proof_status != 0 )) && [[ -s $out/$mode.json ]]; then
    node - "$out/$mode.json" >&2 <<'JS' || true
const {failure, forwardFailedLedger, namedBank, consumerFailure}=require(process.argv[2]);
const result={};
for (const field of ['stage','code','sqlstate','prismaCode']) {
  if (typeof failure?.[field]==='string' && /^[A-Z0-9_]{1,96}$/.test(failure[field])) {
    result[field]=failure[field];
  }
}
if (Array.isArray(namedBank?.failures?.failed)) {
  result.bank=namedBank.failures;
}
if (typeof consumerFailure?.code==='string' && /^[A-Z0-9_]{1,96}$/.test(consumerFailure.code)) result.consumerCode=consumerFailure.code;
if (result.stage==='VOUCHER_354_ARCHIVE' && Array.isArray(failure.frames)) {
  result.frames=failure.frames.slice(0,4).filter(row=>Array.isArray(row)&&row.length===3
    && /^[a-z0-9-]+\.cjs$/u.test(row[0]) && Number.isSafeInteger(row[1]) && Number.isSafeInteger(row[2]));
}
if (result.stage==='INSTALL_320_CONTRACT_DETAIL_READERS' && Array.isArray(forwardFailedLedger)) {
  const migrations=forwardFailedLedger.filter(row=>row?.finished===false && row.rolledBack===false &&
    typeof row.name==='string' && /^\d{14}_[a-z0-9_]{1,100}$/u.test(row.name))
    .map(({name, sqlstate})=>typeof sqlstate==='string' && /^[A-Z0-9]{5}$/u.test(sqlstate)?{name,sqlstate}:{name});
  if (migrations.length) result.migrations=migrations;
}
if (Object.keys(result).length) {
  process.stderr.write('CONTRACT_FINANCE_FAILURE_RECEIPT '+JSON.stringify(result)+'\n');
}
JS
  fi
  if (( status != 0 )); then
    printf 'CONTRACT_FINANCE_CONTAINER_FAILED lane=%s phase=%s status=%d\n' "$lane" "$mode" "$status" >&2
    # Node can fail before a receipt exists. Print the error class only.
    grep -m1 -oE "code: '(EACCES|EPERM|ENOENT|MODULE_NOT_FOUND)'|read-only file system|duplicate mount point|no space left on device" "$out/$mode.stderr" >&2 || true
    return "$status"
  fi
  return "$proof_status"
}
capture preflight --preflight
case "$lane" in
  bank) hypothesis='原 12 个具名银行场景在最终 SHA 上均通过，双归还见证和角色按原契约清理。';;
  restore) hypothesis='具名角色在同一独占集群恢复完整业务数据并撤回临时权限，保留四类历史读回。';;
esac
printf '%s\n' "$hypothesis" > "$out/hypothesis.txt"
capture once
