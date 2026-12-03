'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {withRefundGuard}=require('./refund-353-guard.cjs');
test('business failure remains primary and postcheck failure is recorded',async()=>{
 const receipt={},business=new Error('BUSINESS_FIRST');let reads=0;
 await assert.rejects(withRefundGuard({receipt,read:async()=>{if(++reads===2)throw Error('POSTCHECK');return {};},verify(){},consume:async()=>{throw business;}}),error=>error===business);
 assert.equal(receipt.refund353GuardFailure,true);assert.equal(receipt.refund353GuardsPreserved,undefined);assert.equal(reads,2);
});
test('postcheck fails a successful business, and success records preservation',async()=>{
 const receipt={};let reads=0;
 await assert.rejects(withRefundGuard({receipt,read:async()=>++reads,verify:(a,b)=>assert.equal(a,b),consume:async()=>42}));
 assert.equal(receipt.refund353GuardFailure,true);
 const passed={};assert.equal(await withRefundGuard({receipt:passed,read:async()=>1,verify:(a,b)=>assert.equal(a,b),consume:async()=>42}),42);
 assert.equal(passed.refund353GuardsPreserved,true);
});
