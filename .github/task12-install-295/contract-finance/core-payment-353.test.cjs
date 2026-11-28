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

test('failure diagnostics retain only bounded safe categories',()=>{
  const text=fs.readFileSync(require.resolve('./core-payment-entry.cjs'),'utf8');
  const start=text.indexOf('function classifyCoreFailure('), end=text.indexOf('\nasync function main()',start);
  assert.ok(start>=0 && end>start);
  const classify=new Function(text.slice(start,end)+'; return classifyCoreFailure;')();
  assert.deepEqual(classify({failedTest:'a'.repeat(64),passed:2,diagnostic:{kind:'ASSERTION',expected:200,received:403,status:500,private:'secret'},message:'secret'}),{failedTest:'a'.repeat(64),passed:2,diagnostic:{kind:'ASSERTION',expected:200,received:403,status:500},completedSuites:[]});
  assert.deepEqual(classify({failedTest:'secret',passed:-1,diagnostic:{kind:'secret',status:999},completedSuites:[{file:'secret',passed:1,skipped:0}]}),{diagnostic:{kind:'UNAVAILABLE'},completedSuites:[]});
});
