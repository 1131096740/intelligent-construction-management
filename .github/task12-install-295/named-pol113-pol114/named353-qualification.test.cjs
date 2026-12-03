'use strict';
const {test}=require('node:test');const assert=require('node:assert/strict');const {createHash}=require('node:crypto');
const {qualify}=require('./named353-qualification.cjs');
const bytes=Buffer.from('\\getenv runtime_role OPERATING_LEDGER_RUNTIME_ROLE\nSELECT 1;');
const digest=createHash('sha256').update(bytes).digest('hex');
function fixture({guardChanged=false,grantFails=false}={}){
 const commands=[],receipt={};let granted=false,guardReads=0;
 const guard={functions:[1,2,3],triggers:['jg_payment_execution_refund_guard','jg_payment_refund_effective_capacity_v1','jg_payment_correction_refund_capacity'].map(name=>({function:name,enabled:'O'}))};
 const context={database:'pol113',sql:async q=>{commands.push(q);if(q.startsWith('SELECT json_build_object')){guardReads++;return {stdout:JSON.stringify(guardChanged&&guardReads>1?{...guard,functions:[1]}:guard)}}if(q.startsWith('\\set')){if(grantFails)throw Error('grant');granted=true;}if(q.startsWith('REVOKE EXECUTE'))granted=false;if(q.startsWith('SELECT count(*) FROM pg_proc'))return {stdout:granted?'3':'0'};if(q.startsWith('SELECT count(*) FROM pg_roles'))return {stdout:'0'};return {stdout:''};}};
 return {context,receipt,commands,grantBytes:bytes,expectedHash:digest};
}
test('successful consumer validates guards and removes restricted role',async()=>{const f=fixture();assert.equal(await qualify({...f,consume:async()=>42}),42);assert.equal(f.receipt.refund353GrantsRestored,true);assert.equal(f.receipt.refund353GuardsPreserved,true);assert.ok(f.commands.some(q=>q.startsWith('DROP OWNED BY')))});
test('failed grant retains original error and attempts role cleanup',async()=>{const f=fixture({grantFails:true});await assert.rejects(qualify({...f,consume:async()=>{throw Error('unexpected')}}),/grant/);assert.ok(f.commands.some(q=>q.startsWith('DROP OWNED BY')))});
test('changed guard rejects result and still cleans role',async()=>{const f=fixture({guardChanged:true});await assert.rejects(qualify({...f,consume:async()=>42}));assert.equal(f.receipt.refund353GrantsRestored,true);assert.notEqual(f.receipt.refund353GuardsPreserved,true)});
test('foreign database and altered grants fail before SQL',async()=>{const f=fixture();await assert.rejects(qualify({...f,context:{...f.context,database:'production'},consume:async()=>42}));assert.equal(f.commands.length,0);await assert.rejects(qualify({...f,expectedHash:'0'.repeat(64),consume:async()=>42}));assert.equal(f.commands.length,0)});

test('named 354 tail binds each original migration and candidate prefix',async()=>{
 const vm=require('node:vm'),fs=require('node:fs'),path=require('node:path');
 const migrations=path.resolve(__dirname,'../../../services/api/prisma/migrations');
 const rows=fs.readdirSync(migrations).filter(n=>/^\d{14}_/.test(n)).sort().map(name=>({name,sha256:createHash('sha256').update(fs.readFileSync(path.join(migrations,name,'migration.sql'))).digest('hex'),finished:true,rolledBack:false}));
 const source={sourceSha:'candidate',ledger:rows};
 const common=(count)=>({name:rows[count-1].name,digest:rows[count-1].sha256,sha256:rows[count-1].sha256,ledgerSha256:'ledger293',expected(){throw Error('legacy path')},stage(){},catalogSql:'catalog'+count,exact(){return true},valid(){return true},ledgerHash:r=>'ledger'+r.length});
 const notice=common(293),payout=common(294),multi={...common(295),relation:'witness',twoRowRollbackSql:'rollback'};
 const profile={assertSource(s,sha){assert.equal(sha,'candidate')},assertPrefix(n,r){assert.equal(JSON.stringify(r),JSON.stringify(rows.slice(0,n)))}};
 const modules={'./terminal.cjs':notice,'./payout-terminal.cjs':payout,'./multi-witness.cjs':multi,'./voucher-354-profile.cjs':profile,'./named292/tree-proof.json':require('../contract-finance/common/tree-proof.json')};
 const redirectedFs={...fs,readFileSync(file,...opts){return fs.readFileSync(String(file).replace('/qualification/workspace/services/api/prisma/migrations',migrations),...opts)}};
 const box={module:{exports:{}},Buffer,process:{env:{JG_NAMED_CANDIDATE_SHA:'candidate'}},require:name=>name==='node:fs'?redirectedFs:name.startsWith('node:')?require(name):modules[name]};
 vm.runInNewContext(fs.readFileSync(path.join(__dirname,'named295-tail.cjs'),'utf8'),box);
 const args={receipt:{},folder:'unused',enter(){},deploy:async()=>{},verifyLedger:async()=>{},jsonSql:async q=>q.includes('jg_fund_balance_correction_witness_key')?{valid:true}:q==='rollback'?{twoSameLoanRows:true,duplicateRequestRejected:true}:{},sql:async()=>({code:3,scopePermissionDenied:true}),credentials:{runtime:'x',observer:'y'},ledger:rows.slice(0,292),need:(ok,msg)=>assert.ok(ok,msg),equal:(a,b)=>JSON.stringify(a)===JSON.stringify(b),candidateSource:source};
 const result=await box.module.exports.installNamed295(args);
 assert.equal(result.ledger.length,295);
 assert.equal(args.receipt.named354PrivateAcl,true);
 await assert.rejects(box.module.exports.installNamed295({...args,jsonSql:async()=>({valid:false})}),/NAMED_354_290_292_PRIVATE_ACL/);
 let aclReads=0;
 await assert.rejects(box.module.exports.installNamed295({...args,jsonSql:async q=>q.includes('jg_fund_balance_correction_witness_key')?{valid:++aclReads===1}:q==='rollback'?{twoSameLoanRows:true,duplicateRequestRejected:true}:{}}),/NAMED_354_290_292_PRIVATE_ACL/);
 const bad={...source,ledger:rows.map((row,i)=>i===293?{...row,sha256:'wrong'}:row)};
 await assert.rejects(box.module.exports.installNamed295({...args,candidateSource:bad}));
});

test('named 292 candidate retains original 290–292 business SQL',()=>{
 const vm=require('node:vm'),fs=require('node:fs'),path=require('node:path');
 const migrations=path.resolve(__dirname,'../../../services/api/prisma/migrations');
 const rows=fs.readdirSync(migrations).filter(n=>/^\d{14}_/.test(n)).sort().map(name=>({name,sha256:createHash('sha256').update(fs.readFileSync(path.join(migrations,name,'migration.sql'))).digest('hex'),finished:true,rolledBack:false}));
 const source={ledger:rows},proof=require('../contract-finance/common/tree-proof.json');
 const modules={'./terminal.cjs':{},'./payout-terminal.cjs':{},'./multi-witness.cjs':{},'./voucher-354-profile.cjs':{assertSource(s,sha){assert.equal(s,source);assert.equal(sha,'candidate')},assertPrefix(n,r){assert.equal(n,292);assert.equal(r.length,292)}}};
 const box={module:{exports:{}},Buffer,require:name=>name.startsWith('node:')?require(name):modules[name]};
 vm.runInNewContext(fs.readFileSync(path.join(__dirname,'named295-tail.cjs'),'utf8'),box);
 const verify=box.module.exports.verifyCandidate292;
 assert.equal(verify({source,sourceSha:'candidate',migrations,proof}).length,292);
 const bad={...proof,tail:proof.tail.map((row,i)=>i===2?{...row,sha256:'0'.repeat(64)}:row)};
 assert.throws(()=>verify({source,sourceSha:'candidate',migrations,proof:bad}),/NAMED_354_292_PROOF/);
 const corruptFs={...fs,readFileSync(file,...opts){const data=fs.readFileSync(file,...opts);return String(file).includes('20261119000600_company_transfer_ordinary_loan_repayment_check')?Buffer.concat([data,Buffer.from('x')]):data}};
 const corrupt={module:{exports:{}},Buffer,require:name=>name==='node:fs'?corruptFs:name.startsWith('node:')?require(name):modules[name]};
 vm.runInNewContext(fs.readFileSync(path.join(__dirname,'named295-tail.cjs'),'utf8'),corrupt);
 assert.throws(()=>corrupt.module.exports.verifyCandidate292({source,sourceSha:'candidate',migrations,proof}),/NAMED_354_292_CANDIDATE_SOURCE/);
});
