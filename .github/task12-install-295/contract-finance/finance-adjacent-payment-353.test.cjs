'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const crypto=require('node:crypto');
const path=require('node:path');
const helpers=require('./issue-ordered/post-business-checks.cjs');
const grant=Buffer.from('\\getenv runtime_role OPERATING_LEDGER_RUNTIME_ROLE');
const hash=crypto.createHash('sha256').update(grant).digest('hex');
const moduleStub={exports:{}};
vm.runInNewContext(fs.readFileSync(path.join(__dirname,'finance-adjacent-payment-353.cjs'),'utf8'),{
  module:moduleStub, require:name=>name==='node:fs'?{readFileSync:()=>grant}:
    name==='./issue-ordered/post-business-checks.cjs'?helpers:require(name), Buffer
});
const withPayment=moduleStub.exports.withPaymentRefund353;
function setup({failBusiness=false,failGuardAfter=false}={}) {
  let grantQueries=0, guardQueries=0; const calls=[]; const receipt={};
  const guards={functions:[{},{},{}],triggers:['jg_payment_execution_refund_guard','jg_payment_refund_effective_capacity_v1','jg_payment_correction_refund_capacity'].map(name=>({function:name,enabled:'O'}))};
  const sql=async query=>{calls.push(query);
    if(query.startsWith('SELECT NOT EXISTS'))return {stdout:'t'};
    if(query.includes("'restricted', NOT rolsuper"))return {stdout:JSON.stringify({restricted:true,functionCount:++grantQueries===3?0:3})};
    if(query.includes("'functions', (SELECT")) { if(++guardQueries===2&&failGuardAfter) throw Error('private'); return {stdout:JSON.stringify(guards)}; }
    return {stdout:''};
  };
  const business=async()=>{if(failBusiness)throw Error('BUSINESS_FAILED');};
  return {receipt,calls,run:()=>withPayment({sql},receipt,{grantsSha256:hash},business)};
}
test('business failure still checks guards and removes the role',async()=>{
  const x=setup({failBusiness:true}); await x.run();
  assert.equal(x.receipt.consumerFailure.code,'BUSINESS_FAILED');
  assert.equal(x.receipt.paymentRefundGuardsAfterBusiness,true);
  assert.equal(x.receipt.paymentRefundRoleRemoved,true);
  assert.ok(x.calls.some(q=>q.includes('DROP OWNED BY')));
});
test('guard failure is recorded and cleanup still runs',async()=>{
  const x=setup({failGuardAfter:true}); await x.run();
  assert.ok(x.receipt.postBusinessChecks.some(row=>row.label==='guards'&&row.status==='failed'));
  assert.equal(x.receipt.paymentRefundRoleRemoved,true);
});
