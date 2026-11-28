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
