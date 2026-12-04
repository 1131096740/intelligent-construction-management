'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {spawnSync}=require('node:child_process');
const scripts=['prepare.sh','run-bank-restore.sh','run-remaining-cleanup.sh','run-remaining-owner.sh','run-remaining-direct-capacity.sh','run-file-binding-catalog.sh','run-profile.sh','run-remaining-wage.sh','run-remaining-historical-wage.sh','run-historical-financial.sh'];
function run(bankFails,mode='--payment-refund-353',options=['--host-only']){
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'jg-remain-orchestration-'));
 const trace=path.join(dir,'trace');
 fs.copyFileSync(path.join(__dirname,'run-remaining.sh'),path.join(dir,'run-remaining.sh'));
 for(const file of [...scripts,'build.sh'])fs.writeFileSync(path.join(dir,file),`#!/bin/bash\nprintf '%s\\n' '${file}|'"$*" >> "$TRACE"\n${file==='run-bank-restore.sh'?'[[ ${BANK_FAIL:-0} != 1 ]] || exit 64':''}\n`);
 fs.writeFileSync(path.join(dir,'local-build-images.sh'),'qualification_image_scope() { :; }\nqualification_image_exit() { exit "$1"; }\n');
 const result=spawnSync('bash',[path.join(dir,'run-remaining.sh'),'a'.repeat(40),mode,...options],{cwd:__dirname,encoding:'utf8',env:{...process.env,TRACE:trace,BANK_FAIL:bankFails?'1':'0',RUNNER_TEMP:dir}});
 const rows=fs.existsSync(trace)
   ? fs.readFileSync(trace,'utf8').trim().split('\n').map(row=>row.replaceAll(dir,'<tmp>').replace(/jg-remaining-dynamic\.[A-Za-z0-9]+/gu,'jg-remaining-dynamic.RUN'))
   : [];
 return {result,rows};
}
test('353 requires bank capability before other shards',()=>{
 const {result,rows}=run(true);
 assert.equal(result.status,65); assert.match(result.stderr,/REMAINING_353_BANK_HOST_PRECHECK_FAILED/);
 assert.deepEqual(rows.map(row=>row.split('|')[0]),['prepare.sh','run-bank-restore.sh']);
});
test('354 propagates its candidate to all original lanes and keeps bank precheck',()=>{
 const {result,rows}=run(false,'--voucher-354');assert.equal(result.status,0,result.stderr);
 assert.equal(rows.filter(row=>row.startsWith('run-remaining-owner.sh|')).length,13);
 assert.equal(rows.filter(row=>row.startsWith('run-bank-restore.sh|')).length,1);
 assert.ok(rows.every(row=>row.includes('--voucher-354')));
 assert.equal(run(true,'--voucher-354').result.status,65);
});
test('353 keeps all original shards and runs the bank host check once',()=>{
 const {result,rows}=run(false); assert.equal(result.status,0,result.stderr);
 const files=rows.map(row=>row.split('|')[0]);
 for(const name of scripts.filter(s=>s!=='run-remaining-owner.sh')) assert.equal(files.filter(f=>f===name).length,1,name);
 const owner=rows.filter(row=>row.startsWith('run-remaining-owner.sh|'));
 assert.equal(owner.length,13);
 for(const lane of ['project-funding','takeover-task1','spot-material','takeover-correction','file-binding-manifest','generic-batch','operating-ledger','pol215','affiliate-subject','business-definition','participant-history','payable-settlement','fund-movement'])
   assert.ok(owner.some(row=>row.includes(' '+lane+' --payment-refund-353 --host-only')),lane);
 assert.ok(rows.every(row=>row.includes('--payment-refund-353')), 'mode is propagated');
});
test('354 core and ledger keep the ordered original commands and their common admission',()=>{
 for(const options of [[],['--host-only']]){
   const full=run(false,'--voucher-354',options);
   const core=run(false,'--voucher-354',['--shard=core',...options]);
   const ledger=run(false,'--voucher-354',['--shard=ledger',...options]);
   for(const {result} of [full,core,ledger]) assert.equal(result.status,0,result.stderr);
   const setupCount=options.length ? 2 : 3;
   const profileIndex=full.rows.findIndex(row=>row.startsWith('run-profile.sh|'));
   assert.ok(profileIndex>=setupCount);
   assert.deepEqual(core.rows,full.rows.slice(0,profileIndex+1));
   assert.deepEqual(ledger.rows,[...full.rows.slice(0,setupCount),...full.rows.slice(profileIndex+1)]);
   for(const shard of ['core','ledger']){
     const rejected=run(true,'--voucher-354',[`--shard=${shard}`,...options]);
     assert.equal(rejected.result.status,65);
     assert.deepEqual(rejected.rows,full.rows.slice(0,2));
   }
 }
});
test('remaining runner rejects unknown shards and sharding outside 354 before setup',()=>{
 for(const [mode,shard] of [['--voucher-354','unknown'],['--payment-refund-353','core']]){
   const {result,rows}=run(false,mode,[`--shard=${shard}`,'--host-only']);
   assert.equal(result.status,64);
   assert.deepEqual(rows,[]);
 }
});
test('354 retained material exposes both original retained modes',()=>{
 const work=fs.mkdtempSync(path.join(os.tmpdir(),'jg-remain-retained-'));
 const repo=path.resolve(__dirname,'../../..');
 const script='set -euo pipefail\nplan=$1\nrepo=$2\nwork=$3\ncommon=$plan/common\nargs=()\nsource "$plan/remaining-installer-mounts.sh"\nappend_remaining_installer voucher-354 retained\nnode - "$work/installer.cjs" <<\'NODE\'\nconst m=require(process.argv[2]); if(typeof m.withCombined354RetainedCleanup!=="function"||typeof m.withCombined354MultiWitnessForProfile!=="function") process.exit(1);\nNODE';
 const result=spawnSync('bash',['-c',script,'test',__dirname,repo,work],{encoding:'utf8'});
 assert.equal(result.status,0,result.stderr);
});
test('wage runners recognize only a matching 354 source',()=>{
 for(const name of ['run-remaining-wage.sh','run-remaining-historical-wage.sh']){
  const text=fs.readFileSync(path.join(__dirname,name),'utf8');
  const source=text.match(/count=\$\(node -e '\n([\s\S]*?)\n' "\$prepared\/source\.json"/u);
  assert.ok(source,name);
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'jg-wage-source-'));
  const file=path.join(dir,'source.json'),sha='a'.repeat(40);
  fs.writeFileSync(file,JSON.stringify({sourceSha:sha,mode:'voucher-354',migrationCount:354}));
  const run=()=>spawnSync(process.execPath,['-e',source[1],file,sha,'unused','unused','unused'],{encoding:'utf8'});
  const accepted=run();assert.equal(accepted.status,0,name);assert.equal(accepted.stdout.trim(),'354');
  fs.writeFileSync(file,JSON.stringify({sourceSha:sha,mode:'voucher-354',migrationCount:353}));
  assert.notEqual(run().status,0,name);
 }
});
