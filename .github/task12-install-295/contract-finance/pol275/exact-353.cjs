'use strict';
const assert=require('node:assert/strict');
const {createHash}=require('node:crypto');
const {readFileSync}=require('node:fs');
const warm354InstallerSha256='33e4c48370a822424e5449511a2d7c3f1823f92056acef04fe28d3b4ff2eb0bf';
const warmInstallerSha256='d16c34fbc93f1f1b94e6ded138a9d10b4d32d31a98cfcc2d576c37a4005388e3';
function assertInputs(source,lane) {
  if(source.mode==='voucher-354') {
    const profile=require('./voucher-354-profile.cjs');
    assert.equal(source.sourceSha,process.env.JG_POL275_SOURCE_SHA,'POL275_354_SOURCE_SHA');
    assert.equal(process.env.DATABASE_URL,undefined,'POL275_354_EXTERNAL_DATABASE');
    profile.assertSource(source,source.sourceSha);
    require('./migration-inputs-346.cjs')('/qualification/workspace/services/api',source,profile);
    const digest=createHash('sha256').update(readFileSync(__dirname+'/installer.cjs')).digest('hex');
    assert.equal(digest,lane==='warm'?warm354InstallerSha256:profile.installerSha256,'POL275_354_INSTALLER_SHA');
    return;
  }
  const profile=require('./payment-refund-353-profile.cjs');
  assert.match(source.sourceSha,/^[a-f0-9]{40}$/u,'POL275_353_SOURCE_SHA');
  assert.equal(source.sourceSha,process.env.JG_POL275_SOURCE_SHA,'POL275_353_SOURCE_SHA');
  assert.equal(process.env.DATABASE_URL,undefined,'POL275_353_EXTERNAL_DATABASE');
  profile.assertSource(source,require('./multi-witness.cjs').final);
  require('./migration-inputs-346.cjs')('/qualification/workspace/services/api',source,profile);
  const digest=createHash('sha256').update(readFileSync(__dirname+'/installer.cjs')).digest('hex');
  assert.equal(digest,lane==='warm'?warmInstallerSha256:profile.installerSha256,'POL275_353_INSTALLER_SHA');
}
function forward(receipt,source) {
  if(source.mode==='voucher-354') {
    assert.deepEqual(receipt.voucher354Forward,{count:354,ledgerSha256:source.ledgerSha256,sameIdentity:true,sourceTree:source.sourceTree,
      tails:source.ledger.slice(-1).map(({name,sha256})=>({name,sha256}))},'POL275_354_FORWARD_LEDGER');
    return {...receipt.voucher354Forward,sameBaseB7:receipt.forward320.sameBaseB7};
  }
  require('./exact-352.cjs').forward(receipt,{...source,...source.predecessor352,tails:source.tails.slice(0,-1)});
  assert.deepEqual(receipt.paymentRefundForward,{count:353,ledgerSha256:source.ledgerSha256,sameIdentity:true,sourceTree:source.sourceTree,
    tails:source.tails.slice(-1).map(({name,sha256})=>({name,sha256}))},'POL275_353_FORWARD_LEDGER');
  return {...receipt.paymentRefundForward,sameBaseB7:receipt.forward320.sameBaseB7};
}
function assertInstallation(receipt,source) {
  if(source.mode==='voucher-354') require('./voucher-354-profile.cjs').assertInstallation(receipt,source);
  else require('./payment-refund-353-profile.cjs').assertInstallation(receipt,source);
  assert.equal(receipt.consumerFailure,undefined,'PAYMENT_REFUND_353_CONSUMER_FAILURE');
  assert.equal(receipt.consumerCleanupFailure,undefined,'PAYMENT_REFUND_353_CLEANUP_FAILURE');
  assert.ok(receipt.postBusinessChecks.every(check=>check.status==='passed'),'PAYMENT_REFUND_353_POST_CHECK_FAILURE');
}
module.exports={warmInstallerSha256,warm354InstallerSha256,assertInputs,forward,assertInstallation};
