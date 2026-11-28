'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {assertCatalog}=require('./payment-execution-353.cjs');
const guards=['jg_payment_execution_refund_guard','jg_payment_refund_effective_capacity_v1','jg_payment_correction_refund_capacity'];
const readers=['jg_read_payment_refund_capacity_v1','jg_read_payment_projection_corrections_v1','jg_find_payment_projection_correction_executions_v1'];
const catalog=()=>({functions:guards.map(name=>({name,definer:true,digest:'a'.repeat(64)})),triggers:guards.map(name=>({function:name,enabled:'O'})),readers:readers.map(name=>({name,definer:true,digest:'b'.repeat(64),acl:[[10,'EXECUTE',false]]}))});
test('requires each live refund guard and denies PUBLIC on all readers',()=>{
 assert.doesNotThrow(()=>assertCatalog(catalog()));
 for(const mutate of [x=>x.functions.pop(),x=>{x.triggers[0].enabled='D';},x=>{x.readers[0].acl.push([0,'EXECUTE',false]);},x=>{x.readers[0].definer=false;}]){const bad=catalog();mutate(bad);assert.throws(()=>assertCatalog(bad));}
});
test('stages the original payment lanes and retains 352 predecessor checks',()=>{
 const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),{execFileSync}=require('node:child_process'),{createHash}=require('node:crypto');
 const plan=__dirname,root=path.resolve(plan,'../../..'),dir=fs.mkdtempSync(path.join(os.tmpdir(),'jg-payment353-stage-'));
 const stage=path.join(dir,'353'),old=path.join(dir,'352'),script=path.join(plan,'stage-payment-execution.py'),archive=path.join(root,'.github/task12-install-290/payment'),common=path.join(plan,'common');
 for(const [dest,mode] of [[old,'--company-history-352'],[stage,'--payment-refund-353']]) execFileSync('python3',[script,archive,common,dest,mode]);
 for(const lane of ['paid','other']) for(const file of ['payment-retained-ci.cjs','retained-payment.cjs','retained-payment.json']) assert.deepEqual(fs.readFileSync(path.join(stage,lane,file)),fs.readFileSync(path.join(old,lane,file)));
 const support=fs.readFileSync(path.join(stage,'contract-finance-owned.test-support.ts'),'utf8');
 assert.match(support,/ledger\.slice\(0,352\)/);assert.match(support,/count === 353/);
 assert.match(support,/c04b6e42e85d05c541085b39707c69c180098138978723da479d0e7e1c2fd520/);
 for(const file of ['fresh.cjs','valid.cjs']) {const text=fs.readFileSync(path.join(stage,file),'utf8');assert.match(text,/payment-execution-353\.cjs/);execFileSync(process.execPath,['--check',path.join(stage,file)]);}
 assert.equal(createHash('sha256').update(fs.readFileSync(path.join(stage,'payment-execution-concurrency.spec.ts'))).digest('hex'),'f5b44b9e802d970fef550ee661cb995538756835afddad12aad90c53c0693635');
});

test('business failure wins over catalog failure without exposing catalog diagnostics',async()=>{
 const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
 const sandboxModule={exports:{}}; let captured; let reads=0;
 const sample=catalog();
 const context={sql:async()=>({stdout:JSON.stringify(++reads===1?sample:{secret:'private catalog diagnostic'})})};
 const guarded={withPaymentRefund353:async(_context,receipt,_profile,business)=>{
   try { await business(); } catch(error) { captured=error; receipt.consumerFailure={code:error.message}; }
 }};
 const installer={withCombinedPaymentRefund353:async(_receipt,consumer)=>consumer(context)};
 const profile={assertSource(){},assertRuntimeBaseline(){}};
 vm.runInNewContext(fs.readFileSync(path.join(__dirname,'payment-execution-353.cjs'),'utf8'),{
   module:sandboxModule, require:name=>name==='./payment-refund-353-profile.cjs'?profile:
     name==='./historical-settlement-334-profile.cjs'?{}:name==='./multi-witness.cjs'?{final:{}}:
     name==='./installer.cjs'?installer:name==='./finance-adjacent-payment-353.cjs'?guarded:
     name.endsWith('/prisma/migration-baseline.cjs')?{}:require(name),JSON,Array,String
 });
 const receipt={};await sandboxModule.exports.install(receipt,async()=>{throw Error('BUSINESS_FIRST');},{});
 assert.equal(captured.message,'BUSINESS_FIRST');
 assert.equal(receipt.payment353CatalogFailure,true);
 assert.equal(JSON.stringify(receipt).includes('private catalog diagnostic'),false);
});
