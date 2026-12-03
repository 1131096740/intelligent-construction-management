'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path'),vm=require('node:vm'),crypto=require('node:crypto'),{execFileSync}=require('node:child_process');
const plan=__dirname,root=path.resolve(plan,'../../..');
test('353 verifies the current full ledger while preserving 352 predecessor and rejecting drift',()=>{
 const work=fs.mkdtempSync(path.join(os.tmpdir(),'jg-task410-ledger-'));
 execFileSync('python3',[path.join(plan,'stage-task410.py'),path.join(root,'.github/task12-install-290/standard/fixtures'),root,work,'--historical-settlement-334']);
 const runner=path.join(work,'services/api/prisma/run-task398-shared-standard-local.cjs');
 for(const version of [346,349,350,352,353])execFileSync('patch',['--batch','--forward','--fuzz=0','--silent',runner],{input:fs.readFileSync(path.join(plan,`task410-runner-${version}.patch`))});
 const source=fs.readFileSync(runner,'utf8');const start=source.indexOf(' if(readback.database!==database||readback.actor!=="jg_task01_owner"');const end=source.indexOf('throw new Error("TASK398_OWNED_280_LEDGER");',start);assert.ok(start>=0&&end>start);
 const code=source.slice(start,end)+'throw new Error("TASK398_OWNED_280_LEDGER");';
 const ledger=[{name:'verified',sha256:'abc',finished:true,rolledBack:false}],digest=crypto.createHash('sha256').update(JSON.stringify(ledger)).digest('hex');
 const scope={readback:{database:'db',actor:'jg_task01_owner',ownerOid:'10',sameActor:true,tls:true,inactiveLedger:0},database:'db',ledger,exact320:true,count:1,exact295:false,mode:'company-proxy-repayment-353',exact290:false,exact346:true,refund:{ledgerSha256:digest},company:{ledgerSha256:'352-other'},signed:null,precision:null,expense:null,forward:null,createHash:crypto.createHash};
 assert.doesNotThrow(()=>vm.runInNewContext(code,scope));
 assert.throws(()=>vm.runInNewContext(code,{...scope,refund:{ledgerSha256:'drift'}}),/TASK398_OWNED_280_LEDGER/);
 assert.doesNotThrow(()=>vm.runInNewContext(code,{...scope,refund:undefined,company:{ledgerSha256:digest}}));
});

test('354 runner uses the candidate ledger and rejects changed evidence',()=>{
 const work=fs.mkdtempSync(path.join(os.tmpdir(),'jg-task410-354-'));
 execFileSync('python3',[path.join(plan,'stage-task410.py'),path.join(root,'.github/task12-install-290/standard/fixtures'),root,work,'--historical-settlement-334']);
 const runner=path.join(work,'services/api/prisma/run-task398-shared-standard-local.cjs');
 const support=path.join(work,'services/api/src/database/task410-owned-test-database.ts');
 for(const version of [346,349,350,352,353]) for(const [file,prefix] of [[runner,'runner'],[support,'support']])
   execFileSync('patch',['--batch','--forward','--fuzz=0','--silent',file],{input:fs.readFileSync(path.join(plan,`task410-${prefix}-${version}.patch`))});
 const candidate=path.join(work,'candidate');
 execFileSync('python3',[path.join(plan,'stage-payment-execution.py'),path.join(root,'.github/task12-install-290/payment'),path.join(plan,'common'),candidate,'--voucher-354']);
 const script=fs.readFileSync(path.join(plan,'run-task410-company-proxy.sh'),'utf8');
 const code=script.match(/node - "\$runner" "\$support" "\$candidate\/candidate-ledger-replacements[.]json" "\$plan\/voucher-354-profile[.]cjs" <<'JS'\n([\s\S]*?)\nJS/u)?.[1];
 assert.ok(code);
 execFileSync(process.execPath,['-',runner,support,path.join(candidate,'candidate-ledger-replacements.json'),path.join(plan,'voucher-354-profile.cjs')],{input:code});
 const source=fs.readFileSync(runner,'utf8');const start=source.indexOf(' if(readback.database!==database||readback.actor==="jg_task01_owner"');
 const actualStart=start<0?source.indexOf(' if(readback.database!==database||readback.actor!=="jg_task01_owner"'):start;
 const end=source.indexOf('throw new Error("TASK398_OWNED_280_LEDGER");',actualStart);assert.ok(actualStart>=0&&end>actualStart);
 const check=source.slice(actualStart,end)+'throw new Error("TASK398_OWNED_280_LEDGER");';
 const ledger=[{name:'verified',sha256:'abc',finished:true,rolledBack:false}],digest=crypto.createHash('sha256').update(JSON.stringify(ledger)).digest('hex');
 const scope={readback:{database:'db',actor:'jg_task01_owner',ownerOid:'10',sameActor:true,tls:true,inactiveLedger:0},database:'db',ledger,exact320:true,count:1,exact295:false,mode:'company-proxy-repayment-354',exact290:false,exact346:true,voucher:{ledgerSha256:digest},refund:{ledgerSha256:'old'},company:null,signed:null,precision:null,expense:null,forward:null,createHash:crypto.createHash};
 assert.doesNotThrow(()=>vm.runInNewContext(check,scope));
 assert.throws(()=>vm.runInNewContext(check,{...scope,voucher:{ledgerSha256:'drift'}}),/TASK398_OWNED_280_LEDGER/);
 assert.throws(()=>vm.runInNewContext(check,{...scope,voucher:undefined}),/TASK398_OWNED_280_LEDGER/);
});

test('354 cash and principal runner verifies the candidate ledger',()=>{
 const work=fs.mkdtempSync(path.join(os.tmpdir(),'jg-cash-354-'));
 execFileSync('python3',[path.join(plan,'stage-task398-cash-principal.py'),path.join(root,'.github/task12-install-290/standard/fixtures'),root,work]);
 const runner=path.join(work,'services/api/prisma/run-task398-shared-standard-local.cjs');
 for(const version of [330,331,332,334,346,349,350,352,353])
   execFileSync('patch',['--batch','--forward','--fuzz=0','--silent',runner],{input:fs.readFileSync(path.join(plan,`task398-cash-principal-${version}.patch`))});
 const candidate=path.join(work,'candidate');
 execFileSync('python3',[path.join(plan,'stage-payment-execution.py'),path.join(root,'.github/task12-install-290/payment'),path.join(plan,'common'),candidate,'--voucher-354']);
 const shell=fs.readFileSync(path.join(plan,'run-task398-cash-principal.sh'),'utf8');
 const transform=shell.match(/node - "\$runner" "\$candidate\/candidate-ledger-replacements[.]json" "\$plan\/voucher-354-profile[.]cjs" <<'JS'\n([\s\S]*?)\nJS/u)?.[1];
 assert.ok(transform);
 execFileSync(process.execPath,['-',runner,path.join(candidate,'candidate-ledger-replacements.json'),path.join(plan,'voucher-354-profile.cjs')],{input:transform});
 const source=fs.readFileSync(runner,'utf8'),start=source.indexOf(' if(readback.database!==database||readback.actor!=="jg_task01_owner"');
 const end=source.indexOf('throw new Error("TASK398_OWNED_280_LEDGER");',start);assert.ok(start>=0&&end>start);
 const check=source.slice(start,end)+'throw new Error("TASK398_OWNED_280_LEDGER");';
 const ledger=[{name:'verified',sha256:'abc',finished:true,rolledBack:false}],digest=crypto.createHash('sha256').update(JSON.stringify(ledger)).digest('hex');
 for(const mode of ['cash-handover-354','principal-return-354']) {
   const scope={readback:{database:'db',actor:'jg_task01_owner',ownerOid:'10',sameActor:true,tls:true,inactiveLedger:0},database:'db',ledger,forward:{},count:1,exact295:false,mode,exact290:false,voucher:{ledgerSha256:digest},refund:{ledgerSha256:'old'},company:null,signed:null,precision:null,expense:null,createHash:crypto.createHash};
   assert.doesNotThrow(()=>vm.runInNewContext(check,scope));
   assert.throws(()=>vm.runInNewContext(check,{...scope,voucher:{ledgerSha256:'drift'}}),/TASK398_OWNED_280_LEDGER/);
   assert.throws(()=>vm.runInNewContext(check,{...scope,voucher:undefined}),/TASK398_OWNED_280_LEDGER/);
 }
});
