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
