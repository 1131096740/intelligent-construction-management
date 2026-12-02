'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
function load(stubs){
 const module={exports:{}};
 const source=fs.readFileSync(__dirname+'/payment-execution-353.cjs','utf8');
 const requireStub=name=>Object.hasOwn(stubs,name)?stubs[name]:require(name);
 vm.runInThisContext('(function(require,module,exports){'+source+'\n})',{filename:'payment-execution-353.cjs'})(requireStub,module,module.exports);
 return module.exports;
}
test('353 install invokes the original business inside qualification and forwards the pinned source',async()=>{
 const calls=[];const source={sourceSha:'candidate'};const receipt={};const context={database:'synthetic'};
 const api='/qualification/workspace/services/api';
 const adapter=load({
  './payment-refund-353-profile.cjs':{grantsSha256:'pin',assertSource:(s,p)=>{assert.equal(s,source);assert.equal(p,'prefix');},assertRuntimeBaseline:()=>calls.push('baseline')},
  './historical-settlement-334-profile.cjs':{}, './multi-witness.cjs':{final:'prefix'},
  [api+'/prisma/migration-baseline.cjs']:{},
  'node:fs':{readFileSync:()=>Buffer.from('grants')},
  './installer.cjs':{withCombinedPaymentRefund353:async(r,consume,material)=>{assert.equal(r,receipt);assert.equal(material.sourceSha,'candidate');assert.equal(material.migrations,api+'/prisma/migrations');await consume(context);}},
  './payment353-qualification.cjs':{qualify:async args=>{assert.equal(args.context,context);assert.equal(args.expectedHash,'pin');calls.push('before');await args.consume();calls.push('after');}},
 });
 await adapter.install(receipt,async c=>{assert.equal(c,context);calls.push('business');},source);
 assert.deepEqual(calls,['baseline','before','business','after']);
});
test('a qualification failure stops the original business',async()=>{
 let ran=false;const api='/qualification/workspace/services/api';
 const adapter=load({'./payment-refund-353-profile.cjs':{assertSource(){},assertRuntimeBaseline(){}},'./historical-settlement-334-profile.cjs':{},'./multi-witness.cjs':{},[api+'/prisma/migration-baseline.cjs']:{},'node:fs':{readFileSync:()=>Buffer.from('')},'./installer.cjs':{withCombinedPaymentRefund353:async(r,cb)=>cb({})},'./payment353-qualification.cjs':{qualify:async()=>{throw Error('qualification');}}});
 await assert.rejects(adapter.install({},async()=>{ran=true;},{}),/qualification/u);assert.equal(ran,false);
});
test('354 install runs the original business inside the unchanged payment qualification',async()=>{
 const calls=[],source={mode:'voucher-354',sourceSha:'candidate'},receipt={},context={};
 const api='/qualification/workspace/services/api';
 const adapter=load({'./payment-refund-353-profile.cjs':{grantsSha256:'pin'},'./historical-settlement-334-profile.cjs':{},
  './voucher-354-profile.cjs':{assertSource:(s,sha)=>{assert.equal(s,source);assert.equal(sha,'candidate');},assertRuntimeBaseline:()=>calls.push('baseline')},
  [api+'/prisma/migration-baseline.cjs']:{},'node:fs':{readFileSync:()=>Buffer.from('grants')},
  './installer.cjs':{withCombinedVoucher354:async(r,consume,material)=>{assert.equal(r,receipt);assert.equal(material.sourceSha,'candidate');await consume(context);}},
  './payment353-qualification.cjs':{qualify:async args=>{assert.equal(args.expectedHash,'pin');calls.push('before');await args.consume();calls.push('after');}}});
 await adapter.install(receipt,async c=>{assert.equal(c,context);calls.push('business');},source);
 assert.deepEqual(calls,['baseline','before','business','after']);
});
test('354 installer retains the fixed onboarding role patch without fuzzy matching',{skip:process.env.JG_VOUCHER_354_PATCH_TEST!=='1'},()=>{
 const path=require('node:path'),os=require('node:os'),{spawnSync}=require('node:child_process');
 const plan=path.resolve(__dirname,'..'),root=path.resolve(plan,'../../..'),temp=fs.mkdtempSync(path.join(os.tmpdir(),'jg-onboard-patch-test-')),material=path.join(temp,'material');
 try{
  const staged=spawnSync('python3',[path.join(plan,'stage-payment-execution.py'),path.join(root,'.github/task12-install-290/payment'),path.join(plan,'common'),material,'--voucher-354'],{encoding:'utf8',timeout:60000});
  assert.equal(staged.status,0,'fixed candidate material');
  let patch=fs.readFileSync(path.join(__dirname,'installer-onboarding.patch'),'utf8').split('\n@@ -1388,3 ')[0];
  for(const [before,after] of [
   ['const plan = {runId, database, historical, source:{witness:{profile}},','const plan = {runId, database, historical, ...(candidate354?{migrationSource:product}:{}), source:{witness:{profile}},'],
   ['migrateNativeTask16(plan,root,port,credentials.owner,sql,jsonSql,command,enter,fromHistory)','migrateNativeTask16(plan,root,port,credentials.owner,sql,jsonSql,command,enter,fromHistory,receipt)']]){
   assert.equal(patch.split(before).length,2);patch=patch.replace(before,after);
  }
  const checked=spawnSync('patch',['--batch','--forward','--fuzz=0','--dry-run',path.join(material,'installer.cjs')],{input:patch+'\n',encoding:'utf8'});
  assert.equal(checked.status,0,'fixed original role patch');
 }finally{fs.rmSync(temp,{recursive:true,force:true});}
});
test('354 changed workspace tests retain the exact fixed 353 bytes',{skip:process.env.JG_VOUCHER_354_PATCH_TEST!=='1'},()=>{
 const path=require('node:path'),zlib=require('node:zlib'),{spawnSync}=require('node:child_process'),{createHash}=require('node:crypto');
 const root=path.resolve(__dirname,'../../../..'),archive=path.join(root,'.github/task12-install-290/onboarding');
 const old=JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(archive,'workspace-inputs.json.gz')))).files,prior={};
 for(const n of [329,330,331,332,334,346,349,350,352,353])Object.assign(prior,JSON.parse(fs.readFileSync(path.join(__dirname,`onboarding-${n}-source-drift.json`))));
 const hash=bytes=>createHash('sha256').update(bytes).digest('hex');let changed=0;
 for(const [name,original] of Object.entries(old)){
  if(!/\.(?:test\.(?:cjs|ts)|spec\.ts)$/u.test(name))continue;
  const file=path.join(root,name),expected=Object.hasOwn(prior,name)?prior[name]:original;
  if(!fs.existsSync(file)||hash(fs.readFileSync(file))===expected)continue;
  const saved=spawnSync('git',['-C',root,'show','37da07d23d38f55ab7395d0ca7667cba4fa7524d:'+name],{maxBuffer:8*1024*1024});
  assert.equal(saved.status,0,name);assert.equal(hash(saved.stdout),expected,name);changed++;
 }
 assert.ok(changed>0,'candidate exercises original-test overlay');
});
