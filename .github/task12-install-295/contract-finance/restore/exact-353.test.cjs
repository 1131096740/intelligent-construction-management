'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {test}=require('node:test');
const exact=require('./exact-353.cjs');
const refund=require('../payment-refund-353-profile.cjs');
const previous=require('../company-history-352-profile.cjs');
const root=path.resolve(__dirname,'../../../../services/api/prisma/migrations');
const ledger=fs.readdirSync(root,{withFileTypes:true}).filter(x=>x.isDirectory()).map(x=>x.name).sort().map(name=>({name,sha256:exact.hash(fs.readFileSync(path.join(root,name,'migration.sql'))),finished:true,rolledBack:false}));
const source={migrationCount:353,ledgerSha256:refund.ledgerSha256,sourceTree:'a'.repeat(40),predecessor:{migrationCount:295},
  predecessor334:{migrationCount:334,ledgerSha256:require('../historical-settlement-334-profile.cjs').ledgerSha256},
  predecessor346:{migrationCount:346,ledgerSha256:require('../expense-witness-346-profile.cjs').ledgerSha256},
  predecessor349:{migrationCount:349,ledgerSha256:require('../expense-witness-349-profile.cjs').ledgerSha256},
  predecessor350:{migrationCount:350,ledgerSha256:require('../signed-settlement-350-profile.cjs').ledgerSha256},
  predecessor352:{migrationCount:352,ledgerSha256:previous.ledgerSha256},tails:ledger.slice(295)};
test('353 recovery binds every migration and the original 352 prefix',()=>{
  exact.assertMigrationBytes(root,source);
  for(const i of [349,350,351,352]){const altered=structuredClone(ledger);altered[i].sha256='0'.repeat(64);assert.throws(()=>exact.assertLedger(altered,source));}
  assert.throws(()=>exact.assertLedger(ledger.slice(0,352),source));
});
test('353 recovery requires same-instance forward proof, including predecessor',()=>{
  const proof=(count,start,digest)=>({count,ledgerSha256:digest,sameIdentity:true,sourceTree:source.sourceTree,tails:source.tails.slice(start-295,count-295).map(({name,sha256})=>({name,sha256}))});
  const receipt={forward320:{count:334,ledgerSha256:source.predecessor334.ledgerSha256,sameIdentity:true,sameBaseB7:true,sourceTree:source.sourceTree,tails:source.tails.slice(0,39).map(({name,sha256})=>({name,sha256}))},expenseWitnessForward:proof(346,334,source.predecessor346.ledgerSha256),expenseWitnessPrecisionForward:proof(349,346,source.predecessor349.ledgerSha256),signedSettlementForward:proof(350,349,source.predecessor350.ledgerSha256),companyHistoryForward:proof(352,350,source.predecessor352.ledgerSha256),paymentRefundForward:proof(353,352,source.ledgerSha256)};
  assert.equal(exact.forward(receipt,source,{assertFinanceInstallation(){}}).count,353);
  for(const key of ['companyHistoryForward','paymentRefundForward']){const bad=structuredClone(receipt);bad[key].sameIdentity=false;assert.throws(()=>exact.forward(bad,source,{assertFinanceInstallation(){}}));}
});
test('353 recovery rejects missing, disabled or altered refund guards',()=>{
  const names=['jg_payment_execution_refund_guard','jg_payment_refund_effective_capacity_v1','jg_payment_correction_refund_capacity'];
  const readers=['jg_read_payment_refund_capacity_v1','jg_read_payment_projection_corrections_v1','jg_find_payment_projection_correction_executions_v1'];
  const source={functions:names.map(name=>({name,definer:true,digest:'a'.repeat(64)})),triggers:names.map(name=>({function:name,enabled:'O',definition:'CREATE TRIGGER '+name})),readers:readers.map(name=>({name,definer:true,digest:'b'.repeat(64),publicExecute:false,acl:[['jg_task01_owner','jg_task01_owner','EXECUTE',false]]}))};
  exact.assertRestoredRefundGuards(source,structuredClone(source));
  for(const change of [x=>x.functions.pop(),x=>{x.triggers[0].enabled='D';},x=>{x.triggers[0].definition='ALTERED';},x=>{x.functions[0].digest='b'.repeat(64);},x=>{x.readers[0].publicExecute=true;}]){
    const altered=structuredClone(source);change(altered);assert.throws(()=>exact.assertRestoredRefundGuards(source,altered));
  }
});
test('353 restore installer retains its original 295 lease wrapper',()=>{
  const {execFileSync}=require('node:child_process');const {tmpdir}=require('node:os');
  const dir=fs.mkdtempSync(path.join(tmpdir(),'jg-backup353-host-'));const plan=path.join(__dirname,'..');const installer=path.join(dir,'installer.cjs');
  execFileSync(process.execPath,[path.join(plan,'stage-historical-takeover-333.cjs'),dir,'historical-settlement-334']);
  for(const file of ['installer.patch','installer-349.patch','installer-350.patch','installer-352.patch','installer-353.patch']) execFileSync('git',['apply','--unidiff-zero',path.join(plan,'expense-witness',file)],{cwd:dir});
  assert.equal(exact.hash(fs.readFileSync(installer)),refund.installerSha256);
  fs.appendFileSync(installer,fs.readFileSync(path.join(__dirname,'installer-353-tail.cjs')));
  assert.equal(exact.hash(fs.readFileSync(installer)),exact.installerSha256);
  const text=fs.readFileSync(installer,'utf8');assert.match(text,/withCombinedPaymentRefund353ForRestore/);assert.match(text,/exactMultiWitness295,true,\{\.\.\.readForward320\(material,refund\.count\),prepare295\}/);
});
test('353 reader ACL proof must retain non-PUBLIC grants and grant options',()=>{
 const names=['jg_payment_execution_refund_guard','jg_payment_refund_effective_capacity_v1','jg_payment_correction_refund_capacity'];
 const readers=['jg_read_payment_refund_capacity_v1','jg_read_payment_projection_corrections_v1','jg_find_payment_projection_correction_executions_v1'];
 const source={functions:names.map(name=>({name,definer:true,digest:'a'.repeat(64)})),triggers:names.map(name=>({function:name,enabled:'O',definition:'CREATE TRIGGER '+name})),readers:readers.map(name=>({name,definer:true,digest:'b'.repeat(64),publicExecute:false,acl:[['jg_task01_owner','jg_task01_owner','EXECUTE',false]]}))};
 assert.doesNotThrow(()=>exact.assertRestoredRefundGuards(source,structuredClone(source)));
 const missing=structuredClone(source);delete missing.readers[0].acl;
 assert.throws(()=>exact.assertRestoredRefundGuards(missing,missing));
 const altered=structuredClone(source);altered.readers[0].acl.push(['jg_task01_runtime','jg_task01_owner','EXECUTE',true]);
 assert.throws(()=>exact.assertRestoredRefundGuards(source,altered));
});

test('353 restore captures original upward archive proof for source and restored catalogs',()=>{
  const text=fs.readFileSync(path.join(__dirname,'restore.cjs'),'utf8');
  const match=text.match(/const upwardArchiveProof=(\[[0-9,]+\]\.includes\(forward320\?\.count\)\?readUpwardArchive332\(source\):undefined);/);
  assert.ok(match);
  const evaluate=new Function('forward320','readUpwardArchive332','source',`return ${match[1]}`);
  const sentinel={}; assert.equal(evaluate({count:353},()=>sentinel,{}),sentinel);
  assert.equal(evaluate({count:331},()=>sentinel,{}),undefined);
  assert.match(text,/assert\.deepEqual\(readUpwardArchive332\(restoreDb\),upwardArchiveProof\)/);
  assert.match(text,/assert\.deepEqual\(readUpwardArchive332\(source\),upwardArchiveProof\)/);
});
