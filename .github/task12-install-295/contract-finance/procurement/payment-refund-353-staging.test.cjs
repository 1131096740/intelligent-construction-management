'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const vm=require('node:vm');
const staged=process.env.JG_PROCUREMENT_353_STAGED_INSTALLER;
const installer=staged?readFileSync(staged,'utf8'):'';
test('354 procurement entry binds the candidate source before the original consumer',()=>{
 const code=readFileSync(__dirname+'/procurement-entry.cjs','utf8'),source={sourceSha:'a'.repeat(40),migrationCount:354};let consumed=false;
 const requireStub=name=>name==='node:assert/strict'?assert:name==='./contract-finance-source.json'?source:name==='./multi-witness.cjs'?{final:'historical'}:
  name==='./install-only292.cjs'?{admitSource(){}}:name==='./voucher-354-profile.cjs'?{assertSource:(s,sha)=>{assert.equal(s,source);assert.equal(sha,source.sourceSha);},assertRuntimeBaseline(){}}:
  name==='./workspace/services/api/prisma/migration-baseline.cjs'?{}:name==='./consumer.cjs'?(consumed=true,{}):require(name);
 const proc={argv:['node','entry','--voucher-354'],getuid:()=>1000,env:{},exitCode:0};
 vm.runInNewContext(code,{require:requireStub,process:proc,console});
 assert.equal(consumed,true);assert.equal(proc.exitCode,0);
});
test('354 procurement retains pinned original workspace tests in both lanes',{skip:process.env.JG_VOUCHER_354_PATCH_TEST!=='1'},()=>{
 const fs=require('node:fs'),path=require('node:path'),zlib=require('node:zlib'),{spawnSync}=require('node:child_process'),{createHash}=require('node:crypto');
 const root=path.resolve(__dirname,'../../../..'),archive=path.join(root,'.github/task12-install-290/procurement');
 const pins=JSON.parse(fs.readFileSync(path.join(archive,'pins.json'))),delta={};
 for(const n of [320,330,331,332,334,346,349,350,352,353])Object.assign(delta,Object.fromEntries(JSON.parse(fs.readFileSync(path.join(__dirname,`candidate-delta${n}.json`))).map(row=>[row.path,row])));
 const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
 for(const lane of ['general16','project11']){
  const rows=JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(archive,'plans',lane,'source-inputs.json.gz')))).files;let checked=0;
  for(const row of rows){const name=row.file,file=path.join(root,name);if(!/\.(?:test\.(?:cjs|ts)|spec\.ts)$/u.test(name)||!fs.existsSync(file))continue;
   const current=hash(fs.readFileSync(file)),expected=delta[name]?.candidate??row.sha256;
   if(current===expected||pins[lane].overlays[name])continue;
   const saved=spawnSync('git',['-C',root,'show','37da07d23d38f55ab7395d0ca7667cba4fa7524d:'+name],{maxBuffer:8*1024*1024});
   assert.equal(saved.status,0,name);assert.equal(hash(saved.stdout),expected,name);checked++;
  }
  assert.ok(checked>0,lane+' exercises original-test overlay');
 }
});
const line=installer.split('\n').find(s=>s.includes('release.procurementScope || procurementLane'));
test('354 installer accepts the original procurement role patch without fuzz',{skip:process.env.JG_VOUCHER_354_PATCH_TEST!=='1'},()=>{
 const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),{spawnSync}=require('node:child_process');
 const plan=path.resolve(__dirname,'..'),root=path.resolve(plan,'../../..'),temp=fs.mkdtempSync(path.join(os.tmpdir(),'jg-procure-patch-test-')),material=path.join(temp,'material');
 try{
  const staged=spawnSync('python3',[path.join(plan,'stage-payment-execution.py'),path.join(root,'.github/task12-install-290/payment'),path.join(plan,'common'),material,'--voucher-354'],{encoding:'utf8',timeout:60000});
  assert.equal(staged.status,0,'fixed candidate material');
  const patch=fs.readFileSync(path.join(__dirname,'installer-procurement.patch'),'utf8').split('\n@@ -1388,3 ')[0];
  const checked=spawnSync('patch',['--batch','--forward','--fuzz=0','--dry-run',path.join(material,'installer.cjs')],{input:patch+'\n',encoding:'utf8'});
  assert.equal(checked.status,0,'fixed original role patch');
 }finally{fs.rmSync(temp,{recursive:true,force:true});}
});
test('procurement HBA admits only the selected original role',{skip:!staged},()=>{
 assert.ok(line);
 const template='`'+line+'`';
 const run=lane=>vm.runInNewContext(template,{release:{},procurementLane:lane,database:'synthetic',ordinaryApprovalRelease:{},purpose:null,exactMultiWitness295:{},restore:false});
 assert.match(run('general16'),/hostssl synthetic general_procurement_runtime /u);
 assert.doesNotMatch(run('general16'),/hostssl synthetic project_business_scope_runtime /u);
 assert.match(run('project11'),/hostssl synthetic project_business_scope_runtime /u);
 assert.doesNotMatch(run('project11'),/hostssl synthetic general_procurement_runtime /u);
 assert.doesNotMatch(run(undefined),/hostssl synthetic (?:general_procurement_runtime|project_business_scope_runtime) /u);
});
test('353 wrapper preserves original lane and wraps the original business callback',{skip:!staged},()=>{
 assert.match(installer,/readForward320\([\s\S]*source\.migrationCount\)/u);
 assert.match(installer,/payment353-qualification\.cjs'\)\.qualify\(\{context,receipt,consume:\(\)=>consume\(context\)/u);
 assert.match(installer,/exactMultiWitness295,false,material,undefined,lane\)/u);
});
