'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const {assertApprovalSource}=require('./issue430-approval-sms-ci.cjs');
const terminal={name:'20261129022000_payment_refund_effective_execution',sha256:'e56d7eca798345e8eae4b05a888b370e4b050389177d52b27aec64d5ce7d564a',finished:true,rolledBack:false};
test('approval SMS qualification accepts only the 353 exact terminal and preserves older modes',()=>{
 for(const mode of ['payment-remainder-331','upward-archive-332','historical-settlement-334','expense-witness-346','expense-witness-349','company-history-352'])assert.doesNotThrow(()=>assertApprovalSource({mode}));
 const source={mode:'payment-refund-353',migrationCount:353,tails:[terminal]};assert.doesNotThrow(()=>assertApprovalSource(source));
 for(const invalid of [{...source,migrationCount:352},{...source,tails:[{...terminal,sha256:'0'.repeat(64)}]},{...source,tails:[{...terminal,rolledBack:true}]},{...source,mode:'unknown'}])assert.throws(()=>assertApprovalSource(invalid));
});
