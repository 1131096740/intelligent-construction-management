'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const {verify}=require('./core-payment-runner.cjs');
test('353 is admitted only for core and unsupported ledgers remain rejected',async()=>{
  await assert.rejects(verify('payment',{},353),{message:'CONTRACT_FINANCE_MODE'});
  await assert.rejects(verify('core',{},354),{message:'CONTRACT_FINANCE_LEDGER'});
  await assert.rejects(verify('core',{},353),error=>error.message!=='CONTRACT_FINANCE_LEDGER' && error.message!=='CONTRACT_FINANCE_MODE');
});
test('consumer failure is surfaced after installer cleanup and before later assertions',()=>{
  const text=fs.readFileSync(require.resolve('./core-payment-entry.cjs'),'utf8');
  const install=text.indexOf('await withCombinedPaymentRefund353(receipt,consume');
  const failure=text.indexOf('if(paymentRefund && receipt.consumerFailure) throw');
  const forward=text.indexOf('assert.equal(receipt.forward320.sourceTree');
  assert.ok(install>=0 && failure>install && forward>failure);
});
