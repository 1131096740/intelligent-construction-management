// Retain the original 295 preparation lease before installing and restoring 353.
module.exports.withCombinedPaymentRefund353ForRestore = (receipt,prepare295,consume,material) => {
  need(typeof prepare295==='function' && typeof consume==='function' && material && typeof material==='object',
    'BACKUP353_INSTALLER_ARGUMENTS');
  const refund=require('./payment-refund-353-profile.cjs');
  refund.assertSource(material,require('./multi-witness.cjs').final);
  return withCombinedOrdinaryLoan(receipt,consume,exactMultiWitness295,true,{...readForward320(material,refund.count),prepare295});
};
