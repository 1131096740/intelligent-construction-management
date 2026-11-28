'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { mkdtempSync, readFileSync } = require('node:fs');
const { tmpdir } = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const root = path.resolve(__dirname, '../../..');
const fixture = path.join(root, '.github/task12-install-290/standard/fixtures');
const runnerPath = 'services/api/prisma/run-task398-shared-standard-local.cjs';
const specPath = 'services/api/src/database/task16-shared-standard.http.pg.spec.ts';
const branches = {
  standard: { runner: ['task398-standard-331','task398-standard-332','task398-standard-334','task398-standard-346','task398-standard-349','task398-standard-352','task398-standard-353','task398-standard-mode-353'], hash:'4847fe17494c318f43b7d8ea0c74cc1bc2e270748371fd5d6ff1cbc8cca29fbc' },
  competition: { runner: ['task398-standard-331','task398-competition-runner-331','task398-competition-runner-332','task398-competition-runner-346','task398-competition-352','task398-competition-353'], spec:['task398-competition-spec-331'], hash:'62e8fea83923c5eaaff35ddfc3b6afc78cbe8fb42045aa984c218f0018f0750b' },
  'ledger-loss': { runner:['task398-ledger-loss-330','task398-ledger-loss-331','task398-ledger-loss-332','task398-ledger-loss-346','task398-ledger-loss-352','task398-ledger-loss-353'], spec:['task398-commit-fault-330'], hash:'cfda7af4d2889358aceaacba5f1f8fb928be634904d8ebb8cbe30d68f849c99b' }
};
for (const [mode, branch] of Object.entries(branches)) test(`${mode} retains its 352 fixture chain and admits the 353 overlay`,async()=>{
  const dir=mkdtempSync(path.join(tmpdir(),'jg-task398-353-overlay-'));
  execFileSync('python3',[path.join(__dirname,'stage-task398-standard.py'),fixture,root,dir]);
  const runner=path.join(dir,runnerPath), spec=path.join(dir,specPath);
  const apply=(file,patch)=>execFileSync('patch',['--batch','--forward','--fuzz=0','--silent',file],{input:readFileSync(path.join(__dirname,patch+'.patch'))});
  for (const name of ['task398-standard-320','task398-text-direct-330',...branch.runner]) apply(runner,name);
  for (const name of branch.spec??[]) apply(spec,name);
  assert.equal(crypto.createHash('sha256').update(readFileSync(runner)).digest('hex'),branch.hash);
  execFileSync(process.execPath,['--check',runner]);
  const text=readFileSync(runner,'utf8');
  assert.match(text,new RegExp(mode+'-353'));
  assert.match(text,/refund353GrantsRestored/);
  assert.match(text,/refund353GuardsPreserved/);
  if (mode === 'standard') {
    const start=text.indexOf(' let catalog;\n let businessFailed=false,postCheckFailed=false;');
    const end=text.indexOf(' return catalog;',start)+' return catalog;'.length;
    assert.ok(start>=0 && end>start);
    const run=new Function('scope', `with(scope) { return (async()=>{ ${text.slice(start,end)} })(); }`);
    for (const businessFails of [true,false]) {
      const receipt={}; let cleaned=false;
      const scope={receipt,mode:'standard-353',guards353Before:{stable:true},guard353Sql:'GUARD',
        sql:async(_role,query)=>query==='GUARD'?JSON.stringify({stable:false}):'true',
        closeOwned280CashProfile:async()=>{cleaned=true;throw Error('CLEANUP_FAILURE');},
        runBusiness:async()=>{if(businessFails)throw Error('BUSINESS_FAILURE');return {};},
        options:{},candidate:'',short:'',storage:'',url:'',env:{},readPostgresLog:null,
        context:{},standard:true,standard320:false,standard295:false,textDirect:false,
        protectedExec:null,fences:null};
      await assert.rejects(run(scope),{message:businessFails?'BUSINESS_FAILURE':'TASK398_REFUND353_GUARD_CHANGED'});
      assert.equal(cleaned,true);
      assert.equal(receipt.refund353PostCheckFailed,true);
      assert.equal(receipt.refund353CleanupFailed,true);
      assert.equal(Boolean(receipt.refund353BusinessFailed),businessFails);
    }
  }
});

test('funded 353 stages the same protected runner and requires its guard evidence',()=>{
 const source=readFileSync(path.join(__dirname,'run-task398-standard.sh'),'utf8');
 assert.match(source,/\$variant == standard-353 \|\| \$funded == true/);
 assert.match(source,/assert[.]equal\(receipt[.]refund353GuardsPreserved,true\)/);
 assert.match(source,/assert[.]equal\(receipt[.]refund353GrantsRestored,true\)/);
 const guard=readFileSync(path.join(__dirname,'task398-standard-mode-353.patch'),'utf8');
 assert.match(guard,/guards353Before[.]functions\?\.[\s\S]*length!==3/);
 assert.match(guard,/JSON[.]stringify\(guardsAfter\)!==JSON[.]stringify\(guards353Before\)/);
});
