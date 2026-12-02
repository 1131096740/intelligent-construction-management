'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const profile=require('./payment-refund-353-profile.cjs');
const history=require('./historical-settlement-334-profile.cjs');
async function install(receipt,consume,source){
 const api='/qualification/workspace/services/api';
 const voucher=source.mode==='voucher-354'?require('./voucher-354-profile.cjs'):null;
 if(voucher)voucher.assertSource(source,source.sourceSha);else profile.assertSource(source,require('./multi-witness.cjs').final);
 (voucher||profile).assertRuntimeBaseline(require(path.join(api,'prisma/migration-baseline.cjs')));
 const installer=require('./installer.cjs');
 await (voucher?installer.withCombinedVoucher354:installer.withCombinedPaymentRefund353)(receipt,context=>require('./payment353-qualification.cjs').qualify({context,receipt,consume:()=>consume(context),voucherShard:Boolean(voucher),grantBytes:fs.readFileSync(path.join(api,'prisma/payment-financial-runtime-grants.sql')),expectedHash:profile.grantsSha256}),{...source,migrations:path.join(api,'prisma/migrations')});
}
function assertInstallation(receipt,source){
 const base=source.predecessor.migrationCount, historical=source.predecessor334.migrationCount;
 const {migrationCount:count,ledgerSha256}=source.predecessor346;
 history.assertFinanceInstallation(receipt,{...source,tails:source.tails.slice(0,historical-base)});
 assert.deepEqual(receipt.expenseWitnessForward,{count,ledgerSha256,sameIdentity:true,sourceTree:source.sourceTree,tails:source.tails.slice(historical-base,count-base).map(({name,sha256})=>({name,sha256}))});
 if(source.mode==='voucher-354')require('./voucher-354-profile.cjs').assertInstallation(receipt,source);else profile.assertInstallation(receipt,source);
 for(const field of ['multiWitnessCatalogAfterBusiness','historicalTakeoverCatalogAfterBusiness','historicalSettlementCatalogAfterBusiness','expenseWitnessCatalogAfterBusiness','expenseWitnessPrecisionCatalogAfterBusiness'])assert.equal(receipt[field],true,field);
}
module.exports={install,assertInstallation};
