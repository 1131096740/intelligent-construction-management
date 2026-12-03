'use strict';
const assert=require('node:assert/strict');
const source=require('./contract-finance-source.json');
const {sourceSha}=source;
const mode=process.argv.at(-1);
const paymentRefund=mode==='--payment-refund-353'?require('./payment-refund-353-profile.cjs'):undefined;
const company=paymentRefund||mode==='--company-history-352'?require('./company-history-352-profile.cjs'):undefined;
const signed=company||mode==='--signed-settlement-350'?require('./signed-settlement-350-profile.cjs'):undefined;
const precision=signed||mode==='--expense-witness-349'?require('./expense-witness-349-profile.cjs'):undefined;
const expenseWitness=paymentRefund??company??signed??precision??(mode==='--expense-witness-346'?require('./expense-witness-346-profile.cjs'):undefined);
const historicalSettlement=mode==='--historical-settlement-334';
const upwardArchive=mode==='--upward-archive-332';
const paymentRemainder=mode==='--payment-remainder-331';
const textDirect=mode==='--text-direct-330';
const current320=Boolean(expenseWitness)||historicalSettlement||upwardArchive||paymentRemainder||textDirect||mode==='--current-320';
const count=expenseWitness?expenseWitness.count:historicalSettlement?334:upwardArchive?332:paymentRemainder?331:textDirect?330:current320?329:295;
const {withCombined295MultiWitness,withCombined320ContractPayment,withCombined330TextAgreement,withCombined331PaymentRemainder,withCombined332UpwardArchive,withCombined334HistoricalSettlement,withCombinedExpenseWitness,withCombinedExpenseWitness349,withCombinedSignedSettlement350,withCombinedCompanyHistory352,withCombinedPaymentRefund353}=require('./installer.cjs');
const historicalProfile=historicalSettlement||expenseWitness?require('./historical-settlement-334-profile.cjs'):undefined;
const upwardArchiveProfile=upwardArchive?require('./upward-archive-332-profile.cjs'):undefined;
const receipt={schemaVersion:1,sourceSha,purpose:'ORIGINAL_POL109_EXACT_'+count,business:'NOT_ENTERED',stages:[]};
Promise.resolve().then(()=>{
  assert.equal(process.argv.length,current320?3:2);
  assert.equal(source.migrationCount,count);
  if(current320){
    assert.equal(source.mode,mode.slice(2));
    assert.equal(source.predecessor.migrationCount,295);
    const {final}=require('./multi-witness.cjs');
    if(expenseWitness) {
      const {createHash}=require('node:crypto');
      const {readFileSync}=require('node:fs');
      expenseWitness.assertSource(source,final);
      expenseWitness.assertRuntimeBaseline(require('./workspace/services/api/prisma/migration-baseline.cjs'));
      assert.equal(createHash('sha256').update(readFileSync(require.resolve('./installer.cjs'))).digest('hex'),expenseWitness.installerSha256);
    } else {
      historicalProfile?.assertSource(source,final);
    }
    upwardArchiveProfile?.assertSource(source,sourceSha,require('./multi-witness.cjs').final);
  }
  const proof=require('./workspace-proof.cjs').verifyWorkspace();
  const consume=context=>{
    if(expenseWitness) {
      assert.equal(context.candidateTree,source.sourceTree);
      const historicalTails=source.tails.slice(0,source.predecessor334.migrationCount-source.predecessor.migrationCount);
      historicalProfile.assertFinanceInstallation(receipt,{...source,tails:historicalTails});
      const checkpoint=precision?source.predecessor346:{migrationCount:count,ledgerSha256:source.ledgerSha256};
      const forward=(start,end)=>({
        count:end.migrationCount,ledgerSha256:end.ledgerSha256,sameIdentity:true,sourceTree:source.sourceTree,
        tails:source.tails.slice(start.migrationCount-295,end.migrationCount-295).map(({name,sha256})=>({name,sha256}))
      });
      assert.deepEqual(receipt.expenseWitnessForward,forward(source.predecessor334,checkpoint));
      if(precision) assert.deepEqual(receipt.expenseWitnessPrecisionForward,
        forward(checkpoint,{migrationCount:precision.count,ledgerSha256:precision.ledgerSha256}));
      if(signed) assert.deepEqual(receipt.signedSettlementForward,forward(source.predecessor349,company?source.predecessor350:source));
      if(company) assert.deepEqual(receipt.companyHistoryForward,forward(source.predecessor350,paymentRefund?source.predecessor352:source));
    } else {
      historicalProfile?.assertFinanceInstallation(receipt,source);
    }
    upwardArchiveProfile?.assertInstallation(receipt,source);
    const business=()=>require('./workspace/services/api/prisma/task12-pol109-ci.cjs').runPol109(context,receipt,proof);
    return paymentRefund?require('./finance-adjacent-payment-353.cjs').withPaymentRefund353(context,receipt,paymentRefund,business):business();
  };
  if(!current320) return withCombined295MultiWitness(receipt,consume);
  const material={sourceTree:source.sourceTree,migrations:'/qualification/workspace/services/api/prisma/migrations',tails:source.tails};
  if(paymentRefund) return withCombinedPaymentRefund353(receipt,consume,{...source,...material});
  if(company) return withCombinedCompanyHistory352(receipt,consume,{...source,...material});
  if(signed) return withCombinedSignedSettlement350(receipt,consume,{...source,...material});
  if(precision) return withCombinedExpenseWitness349(receipt,consume,{...source,...material});
  if(expenseWitness) return withCombinedExpenseWitness(receipt,consume,material,count);
  const install=historicalSettlement?withCombined334HistoricalSettlement:upwardArchive?withCombined332UpwardArchive:paymentRemainder?withCombined331PaymentRemainder:textDirect?withCombined330TextAgreement:withCombined320ContractPayment;
  return install(receipt,consume,material);
}).then(()=>{
  assert.equal(receipt.releaseTree,'67644d9465a0ab4ee80ede099139d9c129d66f14');
  assert.equal(receipt.business,'CALLBACK_COMPLETED');
  assert.deepEqual(receipt.jest,{passed:8,suites:2,failed:0,skipped:0,postgresql:7,http:1});
  assert.deepEqual(receipt.browser,{passed:expenseWitness?6:5,failed:0,flakes:0,skipped:0});
  assert.equal(receipt.noOpDeploy,true);
  assert.equal(receipt.seed,true);
  assert.equal(receipt.nestHealth,true);
  assert.equal(receipt.nestCleanup,true);
  assert.equal(receipt.installOnly295?.count,295);
  if(current320){
    assert.equal(receipt.installOnly295.ledgerSha256,source.predecessor.ledgerSha256);
    assert.equal(receipt.forward320.count,expenseWitness?source.predecessor334.migrationCount:count);
    assert.equal(receipt.forward320.sourceTree,source.sourceTree);
    assert.equal(receipt.forward320.ledgerSha256,expenseWitness?source.predecessor334.ledgerSha256:source.ledgerSha256);
    assert.equal(receipt.forward320.sameBaseB7,true);
    assert.equal(receipt.combinedAfterBusiness.count,count);
    assert.equal(receipt.combinedAfterBusiness.ledgerSha256,source.ledgerSha256);
    assert.equal(receipt.combinedAfterBusiness.sameIdentity,true);
    if(historicalProfile) {
      assert.equal(receipt.historicalTakeoverCatalogAfterBusiness,true);
      assert.equal(receipt.historicalSettlementCatalogAfterBusiness,true);
    }
    if(expenseWitness) assert.equal(receipt.expenseWitnessCatalogAfterBusiness,true);
    if(precision) {
      assert.equal(receipt.multiWitnessCatalogAfterBusiness,true);
      assert.equal(receipt.expenseWitnessPrecisionCatalogAfterBusiness,true);
    }
    if(paymentRemainder){
      assert.deepEqual(receipt.paymentRemainderPredecessor,{
        count:330,ledgerSha256:source.predecessor330.ledgerSha256,sameIdentity:true,sameBaseB7:true
      });
    }
  }
  if(paymentRefund) {
    paymentRefund.assertInstallation(receipt,source);
    assert.equal(receipt.consumerFailure,undefined,'PAYMENT_REFUND_353_CONSUMER_FAILURE');
    assert.equal(receipt.consumerCleanupFailure,undefined,'PAYMENT_REFUND_353_CLEANUP_FAILURE');
    assert.ok(receipt.postBusinessChecks.every(check=>check.status==='passed'),'PAYMENT_REFUND_353_POST_CHECK_FAILURE');
  } else if(company) company.assertInstallation(receipt,source);
  else signed?.assertInstallation(receipt,source);
  assert.equal(receipt.combinedAfterBusiness?.exactB7,true);
  assert.equal(receipt.cleanup,'POSTMASTER_STOPPED_TMPFS_REMOVED_BY_CONTAINER_EXIT');
  receipt.status='ORIGINAL_POL109_'+count+'_PASSED';
}).catch(error=>{
  const code=error.code??error.message;
  receipt.status='STOPPED';
  receipt.failure={stage:receipt.stages.at(-1)??'INPUTS',code:/^[A-Z0-9_]+$/u.test(code)?code:'POL109_295_FAILURE',
    sqlstate:error.sqlstate,prismaCode:error.prismaCode,exit:error.exit};
  process.exitCode=1;
}).finally(()=>console.log(JSON.stringify(receipt)));
