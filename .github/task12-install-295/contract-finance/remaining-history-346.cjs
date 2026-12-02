'use strict';

const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { createHash } = require('node:crypto');
const historical = require('./historical-settlement-334-profile.cjs');
const api = '/qualification/workspace/services/api';

function assertInputs(source) {
  const expense=require('./'+source.mode+'-profile.cjs');
  const {count}=expense;
  assert.equal(source.sourceSha,process.env.JG_REMAINING_HISTORY_SOURCE_SHA,'REMAINING_HISTORY_'+count+'_SHA');
  if(source.mode==='voucher-354')expense.assertSource(source,source.sourceSha);else expense.assertSource(source,require('./multi-witness.cjs').final);
  require('./migration-inputs-346.cjs')(api,source,expense);
  const hash=createHash('sha256').update(readFileSync(__dirname+'/installer.cjs')).digest('hex');
  assert.equal(hash,expense.installerSha256,'REMAINING_HISTORY_'+count+'_INSTALLER');
}

function assertForward(receipt,source) {
  historical.assertFinanceInstallation(receipt,{...source,tails:source.tails.slice(0,39)});
  const paymentRefund=['payment-refund-353','voucher-354'].includes(source.mode);
  const company=paymentRefund||source.mode==='company-history-352';
  const signed=company||source.mode==='signed-settlement-350';
  const precision=signed||source.mode==='expense-witness-349';
  const witness=precision?source.predecessor346:source;
  const boundary=witness.migrationCount-source.predecessor.migrationCount;
  assert.deepEqual(receipt.expenseWitnessForward,{
    count:346,sourceTree:source.sourceTree,ledgerSha256:witness.ledgerSha256,sameIdentity:true,
    tails:source.tails.slice(39,boundary).map(({name,sha256})=>({name,sha256}))
  },'REMAINING_HISTORY_346_FORWARD');
  if(precision) {
    const checkpoint=signed?source.predecessor349:source;
    const end=checkpoint.migrationCount-source.predecessor.migrationCount;
    assert.deepEqual(receipt.expenseWitnessPrecisionForward,{
      count:349,sourceTree:source.sourceTree,ledgerSha256:checkpoint.ledgerSha256,sameIdentity:true,
      tails:source.tails.slice(boundary,end).map(({name,sha256})=>({name,sha256}))
    },'REMAINING_HISTORY_349_FORWARD');
    if(signed) assert.deepEqual(receipt.signedSettlementForward,{
      count:350,sourceTree:source.sourceTree,ledgerSha256:company?source.predecessor350.ledgerSha256:source.ledgerSha256,sameIdentity:true,
      tails:source.tails.slice(end,company?source.predecessor350.migrationCount-source.predecessor.migrationCount:undefined).map(({name,sha256})=>({name,sha256}))
    },'REMAINING_HISTORY_350_FORWARD');
  }
}

async function install(receipt,source,consume) {
  const voucher=source.mode==='voucher-354';
  const paymentRefund=voucher||source.mode==='payment-refund-353';
  const company=paymentRefund||source.mode==='company-history-352';
  const signed=company||source.mode==='signed-settlement-350';
  const precision=signed||source.mode==='expense-witness-349';
  const {withCombinedExpenseWitness,withCombinedExpenseWitness349,withCombinedSignedSettlement350,withCombinedCompanyHistory352,withCombinedPaymentRefund353,withCombinedVoucher354}=require('./installer.cjs');
  const consumeOwned=async context=>{
    assert.equal(context.candidateTree,source.sourceTree);
    assert.equal(receipt.installOnly295.nonOwnerDenied,true);
    assertForward(receipt,source);
    if(paymentRefund) await require('./finance-adjacent-payment-353.cjs').withPaymentRefund353(context,receipt,require('./payment-refund-353-profile.cjs'),()=>consume(context));
    else await consume(context);
  };
  const material={sourceTree:source.sourceTree,migrations:api+'/prisma/migrations',tails:source.tails};
  if(voucher) await withCombinedVoucher354(receipt,consumeOwned,{...source,...material});
  else if(paymentRefund) await withCombinedPaymentRefund353(receipt,consumeOwned,{...source,...material});
  else if(company) await withCombinedCompanyHistory352(receipt,consumeOwned,{...source,...material});
  else if(signed) await withCombinedSignedSettlement350(receipt,consumeOwned,{...source,...material});
  else if(precision) await withCombinedExpenseWitness349(receipt,consumeOwned,{...source,...material});
  else await withCombinedExpenseWitness(receipt,consumeOwned,material,346);
  assertForward(receipt,source);
  assert.equal(receipt.combinedAfterBusiness.count,source.migrationCount);
  if(paymentRefund) {
    require(voucher?'./voucher-354-profile.cjs':'./payment-refund-353-profile.cjs').assertInstallation(receipt,source);
    assert.equal(receipt.consumerFailure,undefined,'PAYMENT_REFUND_353_CONSUMER_FAILURE');
    assert.equal(receipt.consumerCleanupFailure,undefined,'PAYMENT_REFUND_353_CLEANUP_FAILURE');
    assert.ok(receipt.postBusinessChecks.every(check=>check.status==='passed'),'PAYMENT_REFUND_353_POST_CHECK_FAILURE');
  } else if(company) require('./company-history-352-profile.cjs').assertInstallation(receipt,source);
  else if(signed) require('./signed-settlement-350-profile.cjs').assertInstallation(receipt,source);
  assert.equal(receipt.historicalTakeoverCatalogAfterBusiness,true);
  assert.equal(receipt.historicalSettlementCatalogAfterBusiness,true);
  assert.equal(receipt.expenseWitnessCatalogAfterBusiness,true);
  if(precision) assert.equal(receipt.expenseWitnessPrecisionCatalogAfterBusiness,true);
}

module.exports={assertInputs,install};
