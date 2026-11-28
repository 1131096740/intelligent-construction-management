'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {spawnSync}=require('node:child_process');
const scripts=['prepare.sh','run-bank-restore.sh','run-remaining-cleanup.sh','run-remaining-owner.sh','run-remaining-direct-capacity.sh','run-file-binding-catalog.sh','run-profile.sh','run-remaining-wage.sh','run-remaining-historical-wage.sh','run-historical-financial.sh'];
function run(bankFails){
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'jg-remain-orchestration-'));
 const trace=path.join(dir,'trace');
 fs.copyFileSync(path.join(__dirname,'run-remaining.sh'),path.join(dir,'run-remaining.sh'));
 for(const file of scripts)fs.writeFileSync(path.join(dir,file),`#!/bin/bash\nprintf '%s\\n' '${file}|'"$*" >> "$TRACE"\n${file==='run-bank-restore.sh'?'[[ ${BANK_FAIL:-0} != 1 ]] || exit 64':''}\n`);
 const result=spawnSync('bash',[path.join(dir,'run-remaining.sh'),'a'.repeat(40),'--payment-refund-353','--host-only'],{cwd:__dirname,encoding:'utf8',env:{...process.env,TRACE:trace,BANK_FAIL:bankFails?'1':'0',RUNNER_TEMP:dir}});
 const rows=fs.readFileSync(trace,'utf8').trim().split('\n');
 return {result,rows};
}
test('353 requires bank capability before other shards',()=>{
 const {result,rows}=run(true);
 assert.equal(result.status,65); assert.match(result.stderr,/REMAINING_353_BANK_HOST_PRECHECK_FAILED/);
 assert.deepEqual(rows.map(row=>row.split('|')[0]),['prepare.sh','run-bank-restore.sh']);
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
