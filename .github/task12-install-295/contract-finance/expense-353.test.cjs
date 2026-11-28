'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),{execFileSync,spawnSync}=require('node:child_process');
test('353 stages all original expense lanes and retains historical negative and recovery fixtures',()=>{
 const plan=__dirname,root=path.resolve(plan,'../../..'),dir=fs.mkdtempSync(path.join(os.tmpdir(),'jg-expense353-stage-'));
 const archive=path.join(root,'.github/task12-install-290/expense'),common=path.join(plan,'common');
 for(const [name,mode] of [['old','--company-history-352'],['new','--payment-refund-353']])
   execFileSync('python3',[path.join(plan,'stage-expense.py'),archive,common,path.join(dir,name),mode]);
 const old=path.join(dir,'old'),next=path.join(dir,'new');
 for(const lane of ['negative','recovery','valid']) for(const name of fs.readdirSync(path.join(old,lane))) {
   if(name==='entry.cjs') continue;
   assert.deepEqual(fs.readFileSync(path.join(next,lane,name)),fs.readFileSync(path.join(old,lane,name)),`${lane}/${name}`);
 }
 for(const lane of ['execution','finance']) {
   const name=`project-expense-${lane}-concurrency.owned282.spec.ts`;
   assert.deepEqual(fs.readFileSync(path.join(next,'app',lane,name)),fs.readFileSync(path.join(old,'app',lane,name)));
 }
 for(const file of ['installer.cjs','app/entry.cjs','valid/entry.cjs','negative/entry.cjs','recovery/entry.cjs'])
   execFileSync(process.execPath,['--check',path.join(next,file)]);
 const installer=fs.readFileSync(path.join(next,'installer.cjs'),'utf8');
 for(const text of ['PAYMENT_REFUND_353_RETURN_BRANCH_CHANGED','EXPENSE_353_GUARD_CHANGED','payment353CatalogPreserved','paymentRefundForward']) assert.ok(installer.includes(text),text);
 for(const lane of ['execution','finance','receipt']) {
   const r=spawnSync('bash',[path.join(plan,'run-expense.sh'),root,dir,'a'.repeat(40),dir,lane,'--payment-refund-353']);
   assert.equal(r.status,64,`${lane} live mode must remain closed`);
 }
});
