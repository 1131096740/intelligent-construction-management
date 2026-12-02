'use strict';
const assert=require('node:assert/strict');
const {execFileSync}=require('node:child_process');
const {createHash}=require('node:crypto');
const path=require('node:path');
const {ledgerSha256: textDirectLedgerSha256}=require('./text-direct-330-profile.cjs');
const [root,sha,mode]=process.argv.slice(2);
assert.ok(process.argv.length===4||(process.argv.length===5&&['--current-320','--text-direct-330','--payment-remainder-331','--upward-archive-332','--historical-takeover-333','--historical-settlement-334','--expense-witness-345','--expense-witness-346','--expense-witness-349','--signed-settlement-350','--company-history-352','--payment-refund-353','--historical-negative-prefix-354','--voucher-354'].includes(mode)),
  'CONTRACT_FINANCE_HOSTED_LEDGER_MODE');
const textDirect=mode==='--text-direct-330';
const paymentRefund353=mode==='--payment-refund-353' ? require('./payment-refund-353-profile.cjs') : null;
const companyHistory352=mode==='--company-history-352' || paymentRefund353 ? require('./company-history-352-profile.cjs') : null;
const signedSettlement350=mode==='--signed-settlement-350' || companyHistory352 ? require('./signed-settlement-350-profile.cjs') : null;
if (signedSettlement350 && !companyHistory352) assert.notEqual(process.env.GITHUB_ACTIONS,'true','SIGNED_SETTLEMENT_350_LOCAL_ONLY');
const expenseWitness349=mode==='--expense-witness-349' || signedSettlement350 ? require('./expense-witness-349-profile.cjs') : null;
const expenseWitness=expenseWitness349 ?? (mode==='--expense-witness-346' ? require('./expense-witness-346-profile.cjs')
  : mode==='--expense-witness-345' ? require('./expense-witness-345-profile.cjs') : null);
const historicalSettlement=mode==='--historical-settlement-334'||Boolean(expenseWitness);
const historicalTakeover=mode==='--historical-takeover-333'||historicalSettlement;
const historicalTakeoverProfile=require('./historical-takeover-333-profile.cjs');
const historicalSettlementProfile=require('./historical-settlement-334-profile.cjs');
const upwardArchive=mode==='--upward-archive-332'||historicalTakeover;
const paymentRemainder=mode==='--payment-remainder-331'||upwardArchive;
const current320=mode==='--current-320'||textDirect||paymentRemainder;
const paymentRemainderLedgerSha256='0ad8b165cbf5c974596c4da840ab327e438ef84fd1beb3788ef980c8f28dd014';
const upwardArchiveLedgerSha256='b9cd72d795d2ae6d9d61f038c8c89b2391375bc5fdc56337c9dab6d3a18858f4';
assert.match(sha,/^[a-f0-9]{40}$/u);
const git=(...args)=>execFileSync('git',['-C',root,...args],{maxBuffer:16*1024*1024});
assert.equal(git('rev-parse','HEAD').toString().trim(),sha);
const migrationsPath='services/api/prisma/migrations';
const blob=name=>git('show',sha+':'+name);
const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
const ledgerHash=rows=>hash(JSON.stringify(rows));
const ledger=git('ls-tree','-r','--name-only','-z',sha,'--',migrationsPath).toString().split('\0')
  .filter(file=>file.endsWith('/migration.sql'))
  .map(file=>({name:path.basename(path.dirname(file)),sha256:hash(blob(file)),finished:true,rolledBack:false}));
const digest=ledgerHash(ledger);
if(mode==='--historical-negative-prefix-354'||mode==='--voucher-354'){
  const base='37da07d23d38f55ab7395d0ca7667cba4fa7524d';
  git('merge-base','--is-ancestor',base,sha);
  const reference=git('ls-tree','-r','--name-only','-z',base,'--',migrationsPath).toString().split('\0').filter(file=>file.endsWith('/migration.sql'))
   .map(file=>({name:path.basename(path.dirname(file)),sha256:hash(git('show',base+':'+file)),finished:true,rolledBack:false}));
  const original=require('./payment-refund-353-profile.cjs');assert.equal(reference.length,353,'HISTORICAL_PREFIX_BASE');
  assert.equal(ledgerHash(reference),original.ledgerSha256,'HISTORICAL_PREFIX_BASE');
  const candidate=require('./voucher-354-profile.cjs');
  candidate.assertPrefix(354,ledger);
  const manifest=JSON.parse(blob('services/api/prisma/database-dynamic-gate-manifest.json')).migrationBaseline;
  assert.equal(manifest.expectedDirectoryCount,354,'HISTORICAL_PREFIX_CANDIDATE');
  assert.equal(manifest.terminalMigration,ledger[353].name,'HISTORICAL_PREFIX_CANDIDATE');
  assert.equal(manifest.terminalMigrationChecksum,ledger[353].sha256,'HISTORICAL_PREFIX_CANDIDATE');
  const changes=JSON.parse(blob('services/api/prisma/production-install-changes.json'));
  assert.equal(changes.baseCommit,base,'HISTORICAL_PREFIX_CHANGES');assert.ok(Array.isArray(changes.migrations),'HISTORICAL_PREFIX_CHANGES');
  const records=new Map(changes.migrations.map(row=>[row.migration,row]));assert.equal(records.size,changes.migrations.length,'HISTORICAL_PREFIX_CHANGES');
  const differences=[];for(let i=0;i<353;i++){
   assert.equal(ledger[i].name,reference[i].name,'HISTORICAL_PREFIX_ORDER');
   if(ledger[i].sha256!==reference[i].sha256){const entry=records.get(ledger[i].name);assert.ok(i>=203&&entry&&entry.baseSha256===reference[i].sha256&&entry.candidateSha256===ledger[i].sha256,'HISTORICAL_PREFIX_CHANGES');differences.push(ledger[i].name);}
  }
  assert.equal(differences.length,records.size,'HISTORICAL_PREFIX_CHANGES');assert.equal(ledgerHash(ledger.slice(0,203)),ledgerHash(reference.slice(0,203)),'HISTORICAL_PREFIX_203');
  const result={mode:mode.slice(2),sourceSha:sha,sourceTree:git('rev-parse',sha+'^{tree}').toString().trim(),migrationCount:354,ledgerSha256:digest,
   historicalBaseCommit:base,historicalBaseLedgerSha256:original.ledgerSha256,verifiedUnchangedPrefixCount:203,
   ...(mode==='--historical-negative-prefix-354'?{scope:'HISTORICAL_NEGATIVE_PRE_203_ONLY'}:{}),
   predecessor:mode==='--voucher-354'?{migrationCount:295,ledgerSha256:ledgerHash(ledger.slice(0,295)),tails:ledger.slice(292,295)}:{tails:ledger.slice(292,295)},
   tails:ledger.slice(295,mode==='--voucher-354'?354:353),...(mode==='--voucher-354'?{ledger,
    ...Object.fromEntries([330,331,332,333,334,346,349,350,352,353].map(n=>['predecessor'+n,{migrationCount:n,ledgerSha256:ledgerHash(ledger.slice(0,n))}]))}:{})};
  if(mode==='--voucher-354') candidate.assertSource(result,sha);
  require('node:fs').writeFileSync(1, JSON.stringify(result)+'\n');
  process.exit(0);
}
const predecessor295Sha256='b0d398a46c4c6a3209e1448ddd415938ea95425c3d823f1f8a77d81dde396f2d';
if(current320) {
  assert.equal(ledger.length,paymentRefund353?.count ?? companyHistory352?.count ?? signedSettlement350?.count ?? (expenseWitness?expenseWitness.count:historicalSettlement?334:historicalTakeover?333:upwardArchive?332:paymentRemainder?331:textDirect?330:329),'CONTRACT_FINANCE_CURRENT_320_LEDGER_COUNT');
  assert.equal(ledgerHash(ledger.slice(0,295)),predecessor295Sha256,'CONTRACT_FINANCE_CURRENT_320_PREDECESSOR');
  assert.equal(ledgerHash(ledger.slice(0,329)),'3e88a4a2ad3ebb128572fafd29f08a816bada6d61795ce35c6c8a4b73ba08bd2',
    'CONTRACT_FINANCE_CURRENT_320_LEDGER_DIGEST');
  if(textDirect||paymentRemainder) assert.equal(ledgerHash(ledger.slice(0,330)),textDirectLedgerSha256,
    'CONTRACT_FINANCE_TEXT_DIRECT_330_LEDGER_DIGEST');
  if(paymentRemainder) assert.equal(ledgerHash(ledger.slice(0,331)),paymentRemainderLedgerSha256,
    'CONTRACT_FINANCE_PAYMENT_REMAINDER_331_LEDGER_DIGEST');
  if(upwardArchive) assert.equal(ledgerHash(ledger.slice(0,332)),upwardArchiveLedgerSha256,
    'CONTRACT_FINANCE_UPWARD_ARCHIVE_332_LEDGER_DIGEST');
  if(historicalTakeover) assert.equal(ledgerHash(ledger.slice(0,333)),historicalTakeoverProfile.ledgerSha256,
    'CONTRACT_FINANCE_HISTORICAL_TAKEOVER_333_LEDGER_DIGEST');
  if(historicalSettlement) assert.equal(ledgerHash(ledger.slice(0,334)),historicalSettlementProfile.ledgerSha256,
    'CONTRACT_FINANCE_HISTORICAL_SETTLEMENT_334_LEDGER_DIGEST');
  if(expenseWitness) {
    const profile=paymentRefund353 ?? companyHistory352 ?? signedSettlement350 ?? expenseWitness;
    for(let size=335;size<=profile.count;size++) profile.assertPrefix(size,ledgerHash(ledger.slice(0,size)));
  }
} else {
  assert.ok(ledger.length===294||ledger.length===295,'CONTRACT_FINANCE_HOSTED_LEDGER_COUNT');
}
assert.equal(ledgerHash(ledger.slice(0,292)),'739451e0ff81740db53707acc013709436a746a2b019f99059c6375a5039a775');
assert.equal(ledgerHash(ledger.slice(0,294)),'1b66e6c98907b9c06d64ad2294e203a877157fcb0ca463b4989657ea1d86396d');
if(ledger.length===295) {
  assert.equal(digest,predecessor295Sha256);
}
const {migrationBaseline}=JSON.parse(blob('services/api/prisma/database-dynamic-gate-manifest.json'));
const admittedCount=migrationBaseline.expectedDirectoryCount;
assert.ok(admittedCount===ledger.length || (expenseWitness?.count===346 && admittedCount===334) ||
  (signedSettlement350 && admittedCount===expenseWitness349.count),
  'CONTRACT_FINANCE_RELEASE_SCOPE');
const terminal=ledger[admittedCount-1];
assert.equal(migrationBaseline.terminalMigration,terminal.name);
assert.equal(migrationBaseline.terminalMigrationChecksum,terminal.sha256);
if (current320) {
  const source = {
    mode:mode.slice(2),sourceSha:sha,sourceTree:git('rev-parse',sha+'^{tree}').toString().trim(),
    migrationCount:ledger.length,ledgerSha256:digest,
    predecessor:{migrationCount:295,ledgerSha256:predecessor295Sha256,tails:ledger.slice(292,295)},
    ...(paymentRemainder?{predecessor330:{migrationCount:330,ledgerSha256:textDirectLedgerSha256}}:{}),
    ...(upwardArchive?{predecessor331:{migrationCount:331,ledgerSha256:paymentRemainderLedgerSha256}}:{}),
    ...(historicalTakeover?{predecessor332:{migrationCount:332,ledgerSha256:upwardArchiveLedgerSha256}}:{}),
    ...(historicalSettlement?{predecessor333:{migrationCount:333,ledgerSha256:historicalTakeoverProfile.ledgerSha256}}:{}),
    ...(expenseWitness?{predecessor334:{migrationCount:334,ledgerSha256:historicalSettlementProfile.ledgerSha256}}:{}),
    ...(expenseWitness349?{predecessor346:{migrationCount:346,ledgerSha256:ledgerHash(ledger.slice(0,346))}}:{}),
    ...(signedSettlement350?{predecessor349:{migrationCount:349,ledgerSha256:ledgerHash(ledger.slice(0,349))}}:{}),
    ...(paymentRefund353?{predecessor352:{migrationCount:352,ledgerSha256:ledgerHash(ledger.slice(0,352))}}:{}),
    ...(companyHistory352?{predecessor350:{migrationCount:350,ledgerSha256:ledgerHash(ledger.slice(0,350))}}:{}),
    tails:ledger.slice(295)
  };
  if (expenseWitness349) (paymentRefund353 ?? companyHistory352 ?? signedSettlement350 ?? expenseWitness349).assertSource(source, predecessor295Sha256);
  console.log(JSON.stringify(source));
} else {
  console.log(JSON.stringify({sourceSha:sha,migrationCount:ledger.length,ledgerSha256:digest,tails:ledger.slice(292)}));
}
