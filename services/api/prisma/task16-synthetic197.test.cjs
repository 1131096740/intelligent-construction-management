'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {createSynthetic197}=require('./task16-synthetic197.cjs');
test('synthetic fixture rejects unqualified source before creating resources',async()=>{
  await assert.rejects(()=>createSynthetic197({source:{},outputDir:'/nonexistent'}),/FROZEN_PREFIX203_SOURCE/);
});
test('synthetic proof binds all materials and source',()=>{
 const fs=require('node:fs'),path=require('node:path'),{runInThisContext}=require('node:vm');
 const filename=path.join(__dirname,'task16-backup-acl-baseline.cjs'),m={exports:{}};
 runInThisContext(`(function(require,module,__dirname){${fs.readFileSync(filename,'utf8').replace('return Object.freeze({createSynthetic197,inspectSynthetic197,takeTarget,closeUnclaimed});','return Object.freeze({createSynthetic197,inspectSynthetic197,takeTarget,closeUnclaimed,seed:(proof,record)=>proofs.set(proof,record)});')}\nmodule.exports={...module.exports,seed:syntheticFixture.seed};})`,{filename})(require,m,__dirname);
 const proof={},tuple={dumpSha256:'a'.repeat(64),globalsSha256:'b'.repeat(64),catalogSha256:'c'.repeat(64),sourceSha:'d'.repeat(40)};
 m.exports.seed(proof,tuple);const inspected=m.exports.inspectSynthetic197(proof,tuple);assert.deepEqual(inspected,tuple);
 assert.throws(()=>{inspected.dumpSha256='0'.repeat(64);},TypeError);
 assert.throws(()=>m.exports.inspectSynthetic197(proof,{...tuple,dumpSha256:'0'.repeat(64)}),/PROOF/);
 assert.throws(()=>m.exports.inspectSynthetic197({},tuple),/PROOF/);
 for(const key of Object.keys(tuple))assert.throws(()=>m.exports.inspectSynthetic197(proof,{...tuple,[key]:'0'.repeat(tuple[key].length)}),/PROOF/);
});
test('expense retained preimages accept only fixed lanes and exact original seed inputs',async()=>{
 const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),{createHash}=require('node:crypto'),{runInThisContext}=require('node:vm');
 const filename=path.join(__dirname,'task16-backup-acl-baseline.cjs'),module={exports:{}},root=path.join(__dirname,'migrations');
 const rows=fs.readdirSync(root).filter(n=>/^\d{14}_/u.test(n)).sort().slice(0,197).map(name=>({name,sha256:createHash('sha256').update(fs.readFileSync(path.join(root,name,'migration.sql'))).digest('hex'),finished:true,rolledBack:false}));
 const fakeRequire=name=>name==='./task16-frozen-prefix203.cjs'?{assertReleaseSource:()=>true}:name==='node:child_process'?{spawnSync:()=>({status:1})}:require(name);
 runInThisContext(`(function(require,module,__dirname){${fs.readFileSync(filename,'utf8')}\n})`,{filename})(fakeRequire,module,__dirname);
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'jg-retained-preflight-'));fs.chmodSync(dir,0o700);
 try{const input={source:{profile:{ledger:rows}},outputDir:dir,image:'sha256:'+'a'.repeat(64)};
  await assert.rejects(()=>module.exports.createSynthetic197({...input,expenseLane:'other'}),/SYNTHETIC_197_INPUT/u);
  for(const expenseLane of ['execution','finance','receipt'])await assert.rejects(()=>module.exports.createSynthetic197({...input,expenseLane}),/SYNTHETIC_197_ISOLATED_COMMAND/u);
  const changed=rows.map(x=>({...x}));changed[110].sha256='0'.repeat(64);await assert.rejects(()=>module.exports.createSynthetic197({...input,source:{profile:{ledger:changed}},expenseLane:'execution'}),/SYNTHETIC_197_RETAINED_SOURCE/u);
 }finally{fs.rmSync(dir,{recursive:true,force:true});}
});
test('retained synthetic target transfers only once and preserves cleanup on failed stop',()=>{
 const fs=require('node:fs'),path=require('node:path'),{runInThisContext}=require('node:vm');
 const filename=path.join(__dirname,'task16-backup-acl-baseline.cjs'),m={exports:{}};
 const code=fs.readFileSync(filename,'utf8').replace('return Object.freeze({createSynthetic197,inspectSynthetic197,takeTarget,closeUnclaimed});','return Object.freeze({createSynthetic197,inspectSynthetic197,takeTarget,closeUnclaimed,seed:(proof,record)=>proofs.set(proof,record)});');
 let fail=true;const fakeRequire=name=>name==='node:child_process'?{spawnSync:()=>({status:fail?1:0})}:require(name);
 runInThisContext(`(function(require,module,__dirname){${code}\nmodule.exports={...module.exports,testFixture:syntheticFixture};})`,{filename})(fakeRequire,m,__dirname);
 const proof={},record={expenseLane:'execution',cid:'fixture',docker:'docker',env:{},image:'image',initial:{}};m.exports.testFixture.seed(proof,record);
 assert.throws(()=>m.exports.closeSynthetic197(proof),/CLEANUP_UNKNOWN/);fail=false;m.exports.closeSynthetic197(proof);
 const next={};m.exports.testFixture.seed(next,{...record,cid:'fixture'});assert.equal(m.exports.testFixture.takeTarget(next).cid,'fixture');assert.throws(()=>m.exports.testFixture.takeTarget(next),/PROOF/);
});

test('expense recovery preserves the original rolled-back ledger entry and rejects a changed migration',()=>{
 const path=require('node:path');
 const root=path.resolve(__dirname,'../../../.github/task12-install-290/expense/recovery');
 for(const [lane,index,name,digest] of [
  ['execution',110,'20260728140000_project_expense_execution_idempotency','b18cb2fe11c734bf144bff12181c4179a0c30089cd517361f53c601bce9cd7fe'],
  ['finance',111,'20260728150000_project_expense_finance_idempotency','3455616a471743268c4bf0ab7ef7ce06ba57d880d5033f90dcd4c25f0d2fe7e5']]){
  const recovery=require(path.join(root,`task12-expense-${lane}-recovery.cjs`));
  const completed=Array.from({length:197},(_,i)=>({name:`fixture_${i}`,sha256:'a'.repeat(64),finished:true,rolledBack:false}));
  completed[index]={name,sha256:digest,finished:true,rolledBack:false};
  const expected=recovery.expectedLedger(completed,197);
  assert.equal(expected.length,198);
  assert.deepEqual(expected[index],{name,sha256:digest,finished:false,rolledBack:true});
  assert.deepEqual(expected[index+1],completed[index]);
  assert.doesNotThrow(()=>recovery.assertLedger(expected,completed,197));
  assert.throws(()=>recovery.assertLedger(expected.filter(row=>!row.rolledBack),completed,197),/LEDGER/u);
  const altered=completed.map(row=>({...row}));altered[index].sha256='0'.repeat(64);
  assert.throws(()=>recovery.expectedLedger(altered,197),/LEDGER_SOURCE/u);
 }
});
test('expense recovery rejects fabricated or unbound evidence before inspecting a target',async()=>{
 const {verifySyntheticExpenseRecovery}=require('./task16-backup-acl-baseline.cjs');
 await assert.rejects(()=>verifySyntheticExpenseRecovery({}, {}, 'execution', 'a'.repeat(40)),/RECOVERY_PROOF/u);
});
test('recovery capability is bound and can be consumed only once',async()=>{
 const fs=require('node:fs'),path=require('node:path'),{runInThisContext}=require('node:vm');
 const filename=path.join(__dirname,'task16-backup-acl-baseline.cjs'),m={exports:{}};
 let code=fs.readFileSync(filename,'utf8');
 const start=code.indexOf('async function checkSyntheticRecoveryLedger('),end=code.indexOf('async function issueSyntheticExpenseRecoveryProof(',start);
 assert.ok(start>=0&&end>start);
 code=code.slice(0,start)+'async function checkSyntheticRecoveryLedger(b,i,s,r){if(!r||s.candidateSha!==r.sourceSha)throw Error("invalid fixture");}\n'+code.slice(end);
 code+='\nmodule.exports={...module.exports,seedRecovery:(b,r)=>syntheticRecovery.set(b,r)};';
 runInThisContext(`(function(require,module,__dirname){${code}\n})`,{filename})(require,m,__dirname);
 const baseline={},identity={},source={candidateSha:'a'.repeat(40)};
 m.exports.seedRecovery(baseline,{lane:'execution',sourceSha:source.candidateSha});
 const token=await m.exports.issueSyntheticExpenseRecoveryProof(baseline,identity,source);
 assert.equal(await m.exports.consumeSyntheticExpenseRecoveryProof(token,baseline,identity,source),'execution');
 await assert.rejects(()=>m.exports.consumeSyntheticExpenseRecoveryProof(token,baseline,identity,source),/RECOVERY_PROOF/u);
 await assert.rejects(()=>m.exports.issueSyntheticExpenseRecoveryProof(baseline,identity,source),/RECOVERY_PROOF/u);
});
