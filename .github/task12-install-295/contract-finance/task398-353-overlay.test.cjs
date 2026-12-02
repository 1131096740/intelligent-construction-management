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
const history=mkdtempSync(path.join(tmpdir(),'jg-task398-history-'));
const archive=execFileSync('git',['-C',root,'archive','37da07d23d38f55ab7395d0ca7667cba4fa7524d'],{maxBuffer:128*1024*1024});
execFileSync('tar',['-xf','-','-C',history],{input:archive});

const branches = {
  standard: { runner: ['task398-standard-331','task398-standard-332','task398-standard-334','task398-standard-346','task398-standard-349','task398-standard-352','task398-standard-353','task398-standard-mode-353'], hash:'d2bb4b7b0a216db108339622633fa5d897f38c8e62af5460f8560821a66c683c' },
  competition: { runner: ['task398-standard-331','task398-competition-runner-331','task398-competition-runner-332','task398-competition-runner-346','task398-competition-352','task398-competition-353'], spec:['task398-competition-spec-331'], hash:'62e8fea83923c5eaaff35ddfc3b6afc78cbe8fb42045aa984c218f0018f0750b' },
  'ledger-loss': { runner:['task398-ledger-loss-330','task398-ledger-loss-331','task398-ledger-loss-332','task398-ledger-loss-346','task398-ledger-loss-352','task398-ledger-loss-353'], spec:['task398-commit-fault-330'], hash:'cfda7af4d2889358aceaacba5f1f8fb928be634904d8ebb8cbe30d68f849c99b' }
};
for (const [mode, branch] of Object.entries(branches)) test(`${mode} retains its 352 fixture chain and admits the 353 overlay`,async()=>{
  const dir=mkdtempSync(path.join(tmpdir(),'jg-task398-353-overlay-'));
  execFileSync('python3',[path.join(__dirname,'stage-task398-standard.py'),fixture,history,dir]);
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
    const start=text.indexOf(' let businessFailed=false,postCheckFailed=false;');
    const end=text.indexOf(' return catalog;',start)+' return catalog;'.length;
    assert.ok(start>=0 && end>start);
    const run=new Function('scope', `with(scope) { return (async()=>{ let catalog; let refundAmountGranted=false; ${text.slice(start,end)} })(); }`);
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
 assert.match(source,/\$variant == standard-353 \|\| \$count == 354 \|\| \$funded == true/);
 assert.match(source,/assert[.]equal\(receipt[.]refund353GuardsPreserved,true\)/);
 assert.match(source,/assert[.]equal\(receipt[.]refund353GrantsRestored,true\)/);
 const guard=readFileSync(path.join(__dirname,'task398-standard-mode-353.patch'),'utf8');
 assert.match(guard,/guards353Before[.]functions\?\.[\s\S]*length!==3/);
 assert.match(guard,/JSON[.]stringify\(guardsAfter\)!==JSON[.]stringify\(guards353Before\)/);
});

test('354 fixture retains candidate restored-copy and protected owned-voucher paths',()=>{
 const dir=mkdtempSync(path.join(tmpdir(),'jg-task398-354-overlay-'));
 execFileSync('python3',[path.join(__dirname,'stage-task398-standard.py'),fixture,root,dir,'--voucher-354']);
 const spec=readFileSync(path.join(dir,specPath),'utf8');
 for(const anchor of ['TASK398_RESTORED_COPY','validTask398Database(ownerUrl,runId)',
   'TASK398_OWNED_281_VOUCHER_ATTACH_PROVED','TASK398_OWNED_282_VOUCHER_READ_PROVED',
   'releaseOwned281VoucherCheck(owner,final.id,file.id)','voucher-race.png']) assert.ok(spec.includes(anchor),anchor);
});

test('354 task398 entry requires the candidate installation receipt',()=>{
 const dir=mkdtempSync(path.join(tmpdir(),'jg-task398-354-entry-'));
 execFileSync('python3',[path.join(__dirname,'stage-payment-execution.py'),
  path.join(root,'.github/task12-install-290/payment'),path.join(__dirname,'common'),dir,'--voucher-354']);
 const entry=path.join(dir,'task398-standard-entry-354.cjs');
 execFileSync(process.execPath,['--check',entry]);
 const text=readFileSync(entry,'utf8');
 assert.match(text,/if\(voucher\) require\('\.\/voucher-354-profile\.cjs'\)\.assertInstallation\(receipt,source\)/);
 assert.match(text,/withPaymentRefund353\(context,receipt,require\('\.\/payment-refund-353-profile\.cjs'\)/);
});

test('354 standard runner preserves refund guards and binds candidate identity and ledger',()=>{
 const dir=mkdtempSync(path.join(tmpdir(),'jg-task398-354-runner-'));
 execFileSync('python3',[path.join(__dirname,'stage-task398-standard.py'),fixture,root,dir,'--voucher-354']);
 const runner=path.join(dir,runnerPath);
 for(const name of ['task398-standard-320','task398-text-direct-330',...branches.standard.runner,'task398-standard-354'])
  execFileSync('patch',['--batch','--forward','--fuzz=0','--silent',runner],{input:readFileSync(path.join(__dirname,name+'.patch'))});
 execFileSync(process.execPath,['--check',runner]);
 const text=readFileSync(runner,'utf8');
 for(const value of ['standard-354','text-direct-354','receipt.voucher354Forward','prefixes[354]',
  'refund353GrantsRestored','refund353GuardsPreserved','refund353AmountColumnRestored']) assert.ok(text.includes(value),value);
});

test('354 browser runners retain the original 353 fixtures and receipt checks',()=>{
 for(const lane of ['partial','completion']){
  const dir=mkdtempSync(path.join(tmpdir(),`jg-browser-${lane}-354-`));
  const plan=path.join(__dirname,`browser-${lane}`);
  execFileSync('python3',[path.join(plan,`stage-${lane}.py`),root,root,dir,'--payment-refund-353']);
  const runner=path.join(dir,runnerPath),entry=path.join(dir,'entry.cjs');
  require('node:fs').copyFileSync(path.join(plan,`task398-${lane}-entry.cjs`),entry);
  for(const [file,name] of [[runner,`${lane}354.patch`],[entry,`${lane}354-entry.patch`]])
   execFileSync('patch',['--batch','--forward','--fuzz=0','--silent',file],{input:readFileSync(path.join(plan,name))});
  for(const file of [runner,entry])execFileSync(process.execPath,['--check',file]);
  const body=readFileSync(runner,'utf8'),outer=readFileSync(entry,'utf8');
  for(const value of ['voucher354Forward','refund353GrantsRestored','refund353GuardsPreserved','354'])assert.ok(body.includes(value),value);
  assert.match(outer,/voucher-354-profile[.]cjs'\)[.]assertInstallation\(receipt,source\)/);
 }
});

test('354 restore installer retains the predecessor preparation lease',()=>{
 const dir=mkdtempSync(path.join(tmpdir(),'jg-restore-354-installer-'));
 execFileSync('python3',[path.join(__dirname,'stage-payment-execution.py'),
  path.join(root,'.github/task12-install-290/payment'),path.join(__dirname,'common'),dir,'--voucher-354']);
 const installer=readFileSync(path.join(dir,'restore-installer.cjs'),'utf8');
 const start=installer.indexOf('module.exports.withCombinedVoucher354ForRestore =');
 assert.ok(start>0);
 const tail=installer.slice(start);
 const api={exports:{}},calls=[];
 const build=new Function('module','need','require','withCombinedOrdinaryLoan','exactMultiWitness295','readForward320',tail);
 build(api,(condition)=>assert.ok(condition),()=>({assertSource:(material,sha)=>assert.equal(material.sourceSha,sha)}),(...args)=>{calls.push(args);return 'ok';},{baseline:true},(material,count)=>({material,count}));
 const prepare=()=>{},consume=()=>{},material={sourceSha:'a'.repeat(40)};
 assert.equal(api.exports.withCombinedVoucher354ForRestore({},prepare,consume,material),'ok');
 assert.equal(calls.length,1);assert.equal(calls[0][3],true);assert.equal(calls[0][4].count,354);assert.equal(calls[0][4].prepare295,prepare);
 assert.throws(()=>api.exports.withCombinedVoucher354ForRestore({},null,consume,material));
});

test('354 acceptance stages original bank and core entries with candidate receipts',()=>{
 const dir=mkdtempSync(path.join(tmpdir(),'jg-finance-354-entries-'));
 execFileSync('python3',[path.join(__dirname,'stage-payment-execution.py'),path.join(root,'.github/task12-install-290/payment'),path.join(__dirname,'common'),dir,'--voucher-354']);
 for(const name of ['named-bank354.cjs','core-payment-entry-354.cjs','restore-run354.cjs']){
  const file=path.join(dir,name);execFileSync(process.execPath,['--check',file]);const text=readFileSync(file,'utf8');
  assert.match(text,/voucher-354-profile[.]cjs/);assert.match(text,/withCombinedVoucher354/);
 }
 const bank=readFileSync(path.join(dir,'named-bank354.cjs'),'utf8');
 assert.match(bank,/original[.]passed,12/);assert.match(bank,/refund353GuardsPreserved/);assert.match(bank,/withPaymentRefund353\(context,receipt/);
 const restore=readFileSync(path.join(dir,'restore-run354.cjs'),'utf8');
 assert.match(restore,/prepareBackup295/);assert.match(restore,/runBackup320/);assert.match(restore,/refundGuardCatalogMatched/);assert.match(restore,/withPaymentRefund353\(context,receipt/);
});
