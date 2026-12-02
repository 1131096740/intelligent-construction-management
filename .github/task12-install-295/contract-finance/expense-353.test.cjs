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
 fs.writeFileSync(path.join(dir,'source.json'),JSON.stringify({sourceSha:'b'.repeat(40),mode:'payment-refund-353',migrationCount:353}));
 for(const lane of ['execution','finance','receipt']) {
   const r=spawnSync('bash',[path.join(plan,'run-expense.sh'),root,dir,'a'.repeat(40),dir,lane,'--payment-refund-353']);
   assert.equal(r.status,65,`${lane} must reject a source SHA mismatch before execution`);
 }
});

test('353 consumers ship both guarded lifecycle dependencies',()=>{
 const plan=__dirname;
 for(const file of ['run-payment-execution.sh','run-contract-adjacent.sh','run-expense.sh']){
   const source=fs.readFileSync(path.join(plan,file),'utf8');
   for(const name of ['finance-adjacent-payment-353.cjs','issue-ordered/post-business-checks.cjs'])
     assert.ok(source.includes(`dst=/qualification/${name},readonly`),`${file}: ${name}`);
 }
 const patch=fs.readFileSync(path.join(plan,'expense-353.patch'),'utf8');
 assert.match(patch,/withPaymentRefund353\(context,receipt,refund,async\(\)=>/);
 assert.match(patch,/if\(failure\) throw failure/);
 assert.match(patch,/payment-execution-353[.]cjs'\)[.]assertInstallation/);
});

test('354 stages original expense negative and recovery inputs with separate physical ledger checks',()=>{
 const plan=__dirname,root=path.resolve(plan,'../../..'),dir=fs.mkdtempSync(path.join(os.tmpdir(),'jg-expense354-stage-'));
 const archive=path.join(root,'.github/task12-install-290/expense'),common=path.join(plan,'common');
 for(const [name,mode] of [['old','--payment-refund-353'],['new','--voucher-354']])
   execFileSync('python3',[path.join(plan,'stage-expense.py'),archive,common,path.join(dir,name),mode]);
 for(const lane of ['negative','recovery']) for(const name of fs.readdirSync(path.join(dir,'old',lane))) {
   if(name==='entry.cjs') continue;
   assert.deepEqual(fs.readFileSync(path.join(dir,'new',lane,name)),fs.readFileSync(path.join(dir,'old',lane,name)),`${lane}/${name}`);
 }
 const installer=fs.readFileSync(path.join(dir,'new/installer.cjs'),'utf8');
 assert.match(installer,/voucher354Forward=\{count:354,ledgerSha256:hash\(JSON\.stringify\(qualifiedLedger\)/u);
 assert.match(installer,/migrationLedgerMatches\(afterConsumer\.ledger,combined \? qualifiedLedger : ledger\)/u);
 for(const name of ['installer.cjs','app/entry.cjs','valid/entry.cjs','negative/entry.cjs','recovery/entry.cjs'])
   execFileSync(process.execPath,['--check',path.join(dir,'new',name)]);
});

test('354 replaces only exact candidate mounts with slash-containing paths',()=>{
 const source=fs.readFileSync(path.join(__dirname,'run-expense.sh'),'utf8');
 const start=source.indexOf('    for i in "${!lane_args[@]}"; do');
 const end=source.indexOf('    lane_args+=(--mount',start);
 assert.ok(start>=0&&end>start);
 const script=`set -eu\nplan=/tmp/plan/nested\ncommon=/tmp/common/nested\ncandidate=/tmp/candidate/nested\nlane_args=('type=bind,src=/tmp/plan/nested/historical-takeover-333-profile.cjs,dst=/qualification/historical-takeover-333-profile.cjs,readonly' 'type=bind,src=/tmp/common/nested/terminal.cjs,dst=/qualification/terminal.cjs,readonly' 'type=bind,src=/tmp/plan/nested/historical-takeover-333-profile.cjs,dst=/other,readonly')\n${source.slice(start,end)}\nprintf '%s\\n' "\${lane_args[@]}"`;
 const result=execFileSync('bash',['-c',script],{encoding:'utf8'}).trim().split('\n');
 assert.deepEqual(result,[
  'type=bind,src=/tmp/candidate/nested/historical-takeover-333-profile.cjs,dst=/qualification/historical-takeover-333-profile.cjs,readonly',
  'type=bind,src=/tmp/candidate/nested/terminal.cjs,dst=/qualification/terminal.cjs,readonly',
  'type=bind,src=/tmp/plan/nested/historical-takeover-333-profile.cjs,dst=/other,readonly',
 ]);
});
