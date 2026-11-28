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
