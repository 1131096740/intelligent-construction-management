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
  assert.deepEqual(classify({prismaCode:'P2002',sqlstate:'23505',diagnostic:{kind:'OTHER',frames:[[123,4],['secret',1]],contractChainLine:83}}),{prismaCode:'P2002',sqlstate:'23505',diagnostic:{kind:'OTHER',frames:[[123,4]],contractChainLine:83},completedSuites:[]});
  assert.deepEqual(classify({failedTest:'secret',passed:-1,diagnostic:{kind:'secret',status:999},completedSuites:[{file:'secret',passed:1,skipped:0}]}),{diagnostic:{kind:'UNAVAILABLE'},completedSuites:[]});
});

test('witness cleanup cannot mask a verify failure',async()=>{
  const text=fs.readFileSync(require.resolve('./core-payment-entry.cjs'),'utf8');
  const start=text.indexOf('      let verifyFailed=false;'),end=text.indexOf('\n    } else {\n      receipt.finance=await verify',start);
  assert.ok(start>=0 && end>start);
  const execute=new Function('scope',`with(scope) { return (async()=>{${text.slice(start,end)}})(); }`);
  for(const verifyFails of [true,false]) {
    const receipt={}, scope={receipt,mode:'core',count:353,key:'synthetic',table:'synthetic',
      verify:async()=>{if(verifyFails)throw Error('VERIFY_FAILURE');return {};},
      context:{sql:async()=>{throw Error('CLEANUP_FAILURE');}}, classifyCoreFailure:()=>({kind:'OTHER'}),assert};
    await assert.rejects(execute(scope),{message:verifyFails?'VERIFY_FAILURE':'CLEANUP_FAILURE'});
    assert.equal(receipt.settlementReadWitnessCleanupFailure,'WITNESS_CLEANUP_FAILED');
  }
});
