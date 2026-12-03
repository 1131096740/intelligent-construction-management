'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {test}=require('node:test');
const exact=require('./exact-353.cjs');
const refund=require('../payment-refund-353-profile.cjs');
const previous=require('../company-history-352-profile.cjs');
const {execFileSync}=require('node:child_process');
const {tmpdir}=require('node:os');
const repository=path.resolve(__dirname,'../../../..');
const history=fs.mkdtempSync(path.join(tmpdir(),'jg-exact353-history-'));
const archived=execFileSync('git',['-C',repository,'archive','37da07d23d38f55ab7395d0ca7667cba4fa7524d','services/api/prisma/migrations'],{maxBuffer:32*1024*1024});
execFileSync('tar',['-xf','-','-C',history],{input:archived});
const root=path.join(history,'services/api/prisma/migrations');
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

test('354 exact recovery requires the complete ledger and same-identity forward receipt',()=>{
 const {createHash}=require('node:crypto');
 const api=require('./exact-353.cjs');
 const hash=rows=>createHash('sha256').update(JSON.stringify(rows)).digest('hex');
 const ledger=Array.from({length:354},(_,i)=>({name:`m${String(i).padStart(3,'0')}`,sha256:'a'.repeat(64),finished:true,rolledBack:false}));
 const source={sourceSha:'b'.repeat(40),sourceTree:'c'.repeat(40),ledger,ledgerSha256:hash(ledger),predecessor353:{ledgerSha256:hash(ledger.slice(0,353))},tails:ledger.slice(295)};
 const profile={count:354,assertSource:(row,sha)=>assert.equal(row.sourceSha,sha),assertPrefix:(count,rows)=>{assert.equal(count,354);assert.deepEqual(rows,ledger);}};
 for(const n of [334,346,349,350,352])source['predecessor'+n]={migrationCount:n,ledgerSha256:hash(ledger.slice(0,n))};
 const exact=api.candidate354(profile);exact.assertLedger(ledger,source);
 const receipt={forward320:{sameBaseB7:true},paymentRefundForward:{count:353,ledgerSha256:source.predecessor353.ledgerSha256,sameIdentity:true,sourceTree:source.sourceTree,tails:[{name:ledger[352].name,sha256:ledger[352].sha256}]},voucher354Forward:{count:354,ledgerSha256:source.ledgerSha256,sameIdentity:true,sourceTree:source.sourceTree,tails:[{name:ledger.at(-1).name,sha256:ledger.at(-1).sha256}]}};
 for(const [field,end,start] of [['expenseWitnessForward',346,334],['expenseWitnessPrecisionForward',349,346],['signedSettlementForward',350,349],['companyHistoryForward',352,350]]) receipt[field]={count:end,ledgerSha256:source['predecessor'+end].ledgerSha256,sameIdentity:true,sourceTree:source.sourceTree,tails:ledger.slice(start,end).map(({name,sha256})=>({name,sha256}))};
 const historical={assertFinanceInstallation:()=>{}};
 assert.equal(exact.forward(receipt,source,historical).sameBaseB7,true);
 for(const field of ['expenseWitnessForward','expenseWitnessPrecisionForward','signedSettlementForward','companyHistoryForward']) {const bad=structuredClone(receipt);bad[field].sameIdentity=false;assert.throws(()=>exact.forward(bad,source,historical));}
 assert.throws(()=>exact.assertLedger(ledger.slice(0,-1),source));
 assert.throws(()=>exact.forward({...receipt,voucher354Forward:{...receipt.voucher354Forward,sameIdentity:false}},source,historical));
 assert.throws(()=>exact.forward({...receipt,forward320:{sameBaseB7:false}},source,historical));
});

test('354 recovery binds the actual candidate migration bytes',()=>{
 const candidateRoot=path.resolve(__dirname,'../../../../services/api/prisma/migrations');
 const profile=require('../voucher-354-profile.cjs');
 const ledger=fs.readdirSync(candidateRoot,{withFileTypes:true}).filter(row=>row.isDirectory()).map(row=>row.name).sort().map(name=>({name,sha256:exact.hash(fs.readFileSync(path.join(candidateRoot,name,'migration.sql'))),finished:true,rolledBack:false}));
 const source={mode:'voucher-354',sourceSha:'a'.repeat(40),sourceTree:'b'.repeat(40),migrationCount:354,ledgerSha256:profile.prefixes[354],verifiedUnchangedPrefixCount:203,historicalBaseCommit:'37da07d23d38f55ab7395d0ca7667cba4fa7524d',historicalBaseLedgerSha256:'c04b6e42e85d05c541085b39707c69c180098138978723da479d0e7e1c2fd520',ledger,
  predecessor:{migrationCount:295,ledgerSha256:profile.prefixes[295],tails:ledger.slice(292,295)},tails:ledger.slice(295)};
 for(const n of [330,331,332,333,334,346,349,350,352,353])source['predecessor'+n]={migrationCount:n,ledgerSha256:profile.prefixes[n]};
 const candidate=exact.candidate354(profile);candidate.assertMigrationBytes(candidateRoot,source);
 const altered=structuredClone(ledger);altered[280].sha256='0'.repeat(64);assert.throws(()=>candidate.assertLedger(altered,source));
});

test('354 restored archive function pins come from the fixed candidate migration bodies',()=>{
 const profile=require('../voucher-354-profile.cjs'),pins=exact.candidate354(profile).upwardPostimages;
 const sql=fs.readFileSync(path.join(repository,'services/api/prisma/migrations/20261130010000_registered_payment_voucher_runtime_v2/migration.sql'),'utf8');
 for(const [name,digest] of Object.entries(pins)) {
  const escaped=name.replace(/[.*+?^${}()|[\]\\]/g,'\\$&');
  const matches=[...sql.matchAll(new RegExp(`CREATE OR REPLACE FUNCTION public\\.${escaped}\\(\\)[\\s\\S]*?AS \\$function\\$([\\s\\S]*?)\\$function\\$`,'g'))];
  assert.equal(matches.length,1);assert.equal(exact.hash(matches[0][1]),digest);
 }
});
