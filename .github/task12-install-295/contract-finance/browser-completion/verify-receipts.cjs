'use strict';
const assert=require('node:assert/strict');
const {createHash}=require('node:crypto');
const {readFileSync}=require('node:fs');
const path=require('node:path');
const outer=JSON.parse(readFileSync(process.argv[2],'utf8').trimEnd().split('\n').at(-1));
const dir=process.argv[3];
const read=name=>JSON.parse(readFileSync(path.join(dir,name),'utf8'));
const terminal=read('receipt-complete.json');
const markers=['receipt.json','receipt-stage2.json'].map(read);
const count=Number(process.argv[4]??295);
assert.ok([295,329,330,331,332,334,346,349,352,353].includes(count));
assert.equal(outer.status,'TASK398_BROWSER_COMPLETION_EXACT_'+count+'_PASSED');
if(count!==295){
  assert.equal(outer.forward320?.count,count>=346?334:count);
  assert.equal(outer.forward320?.sameIdentity,true);
  assert.equal(outer.forward320?.sameBaseB7,true);
  assert.match(outer.forward320?.sourceTree??'',/^[a-f0-9]{40}$/u);
  assert.match(outer.forward320?.ledgerSha256??'',/^[a-f0-9]{64}$/u);
  assert.equal(outer.combinedAfterBusiness?.count,count);
  assert.equal(outer.combinedAfterBusiness?.ledgerSha256,count===353?outer.paymentRefundForward?.ledgerSha256:count===352?outer.companyHistoryForward?.ledgerSha256:count===349?outer.expenseWitnessPrecisionForward?.ledgerSha256:count===346?outer.expenseWitnessForward?.ledgerSha256:outer.forward320.ledgerSha256);
  assert.equal(outer.combinedAfterBusiness?.exactB7,true);
  if(count>=330){
    assert.equal(outer.textDirectPredecessor?.count,329);
    assert.equal(outer.textDirectPredecessor?.sameIdentity,true);
    assert.equal(outer.textDirectPredecessor?.sameBaseB7,true);
  }
  if(count>=331){
    assert.deepEqual(outer.paymentRemainderPredecessor,{
      count:330,ledgerSha256:'12a3ffa7cae1b9a54294ebaf38f71788ff4ccb2670a8d539148c84597b5aa99f',
      sameIdentity:true,sameBaseB7:true
    });
    if(count===331) assert.equal(outer.forward320.ledgerSha256,'0ad8b165cbf5c974596c4da840ab327e438ef84fd1beb3788ef980c8f28dd014');
  }
  if(count>=332){
    assert.deepEqual(outer.upwardArchivePredecessor,{
      count:331,ledgerSha256:'0ad8b165cbf5c974596c4da840ab327e438ef84fd1beb3788ef980c8f28dd014',
      sameIdentity:true,sameBaseB7:true
    });
    if(count===332) assert.equal(outer.forward320.ledgerSha256,'b9cd72d795d2ae6d9d61f038c8c89b2391375bc5fdc56337c9dab6d3a18858f4');
  }
  if(count>=334){
    const {count:preimageCount,ledgerSha256,sameIdentity,sameBaseB7}=outer.historicalTakeoverPredecessor;
    assert.deepEqual({count:preimageCount,ledgerSha256,sameIdentity,sameBaseB7},{
      count:332,ledgerSha256:'b9cd72d795d2ae6d9d61f038c8c89b2391375bc5fdc56337c9dab6d3a18858f4',
      sameIdentity:true,sameBaseB7:true
    });
    assert.equal(outer.historicalSettlementPredecessor.count,333);
    assert.equal(outer.historicalSettlementPredecessor.ledgerSha256,'a00af648da634cce25c27c796171ca21cfa93d17679bfd8176f961b45ecf4fca');
    assert.equal(outer.forward320.ledgerSha256,'27f3af946003d07582efb288b443362fcf61bed0281feb548f9978b739fb5411');
    assert.equal(outer.combinedAfterBusiness.sameIdentity,true);
    assert.equal(outer.historicalTakeoverCatalogAfterBusiness,true);
    assert.equal(outer.historicalSettlementCatalogAfterBusiness,true);
  }
  if(count>=346){
    assert.equal(outer.expenseWitnessForward.count,346);
    assert.equal(outer.expenseWitnessForward.sameIdentity,true);
    assert.equal(outer.expenseWitnessForward.sourceTree,outer.forward320.sourceTree);
    assert.equal(outer.expenseWitnessForward.ledgerSha256,'bdddd170728d7c28c1b5a4f4a4b2b8981aa1ba2d041590475d695427502d8225');
    assert.equal(outer.expenseWitnessForward.tails.length,12);
    assert.deepEqual(outer.expenseWitnessForward.tails.at(-1),{
      name:'20261129015000_expense_public_cash_operating_source',
      sha256:'d2f1419df6337020ad7dc5385b4b52a2997f276656dd3ff90f71d8c62f5c8b9a'
    });
    assert.equal(outer.expenseWitnessCatalogAfterBusiness,true);
  }
  if(count>=349){
    const precision=outer.expenseWitnessPrecisionForward;
    assert.equal(precision.count,349);
    assert.equal(precision.sameIdentity,true);
    assert.equal(precision.sourceTree,outer.forward320.sourceTree);
    assert.equal(precision.ledgerSha256,'8bfe19831eeb7da7c38c8a4f8c4cda98b9b1a165bf4013f0e39816c0fd340679');
    assert.equal(precision.tails.length,3);
    assert.deepEqual(precision.tails.at(-1),{
      name:'20261129018000_reimbursement_exact_cash_cost_links',
      sha256:'58b3cc0404a85a97dbb484654245d4bd042e5fb2014f32997244b2597cb5110b'
    });
    assert.equal(outer.expenseWitnessPrecisionCatalogAfterBusiness,true);
  }
  if(count>=352){
    assert.equal(outer.signedSettlementForward?.count,350);
    assert.equal(outer.signedSettlementForward?.ledgerSha256,'6dd4b8f7c484e4afeacd893991256275b087e2ae1ee2c940df87f812dc60a860');
    assert.equal(outer.companyHistoryForward?.count,352);
    assert.equal(outer.companyHistoryForward?.ledgerSha256,'155903a7032c978e10b8d73f48a0621bf9561ae69ef58a0128d2455f1ccfa5f8');
    assert.equal(outer.companyHistoryForward?.sameIdentity,true);
    assert.equal(outer.companyHistoryForward?.sourceTree,outer.forward320.sourceTree);
    assert.equal(outer.companyHistoryForward?.tails.length,2);
  }
}
if(count===353){
  assert.equal(outer.paymentRefundForward?.count,353);
  assert.equal(outer.paymentRefundForward?.ledgerSha256,'c04b6e42e85d05c541085b39707c69c180098138978723da479d0e7e1c2fd520');
  assert.equal(outer.paymentRefundForward?.sameIdentity,true);
  assert.equal(outer.paymentRefundForward?.sourceTree,outer.forward320.sourceTree);
  assert.deepEqual(outer.paymentRefundForward?.tails,[{name:'20261129022000_payment_refund_effective_execution',sha256:'e56d7eca798345e8eae4b05a888b370e4b050389177d52b27aec64d5ce7d564a'}]);
  assert.equal(outer.companyReturnBranchPreserved,true);
  assert.equal(outer.refund353GrantsRestored,true);
  assert.equal(outer.refund353GuardsPreserved,true);
}
assert.equal(outer.installOnly295.count,295);
assert.equal(outer.installOnly295.ledgerSha256,'b0d398a46c4c6a3209e1448ddd415938ea95425c3d823f1f8a77d81dde396f2d');
assert.deepEqual(outer.combinedAfterBusiness.balance.keyUnprovisioned,true);
assert.equal(outer.cleanup,'POSTMASTER_STOPPED_TMPFS_REMOVED_BY_CONTAINER_EXIT');
assert.deepEqual(outer.original,{business:1,passed:1,skipped:0,evidenceStatus:terminal.status});
assert.equal(terminal.candidate,outer.sourceSha);
assert.equal(terminal.runId,outer.runId.replaceAll('-',''));
assert.equal(terminal.status,'BROWSER_COMPLETION_CASE_RETURNED_NOT_FULL_ACCEPTANCE');
assert.equal(new Set(terminal.requestKeySha256).size,2);
assert.ok(terminal.requestKeySha256.every(key=>/^[a-f0-9]{64}$/u.test(key)));
for (const [index,marker] of markers.entries()) {
 assert.equal(marker.status,'UNKNOWN_DO_NOT_RETRY');
 assert.equal(marker.candidate,terminal.candidate);
 assert.equal(marker.runId,terminal.runId);
 assert.deepEqual(marker.requestKeySha256,terminal.requestKeySha256.slice(0,index+1));
}
assert.equal(terminal.firstResponseRecovered,true);
assert.equal(terminal.firstResponseRecoveredAfterReload,true);
assert.deepEqual([terminal.before.paid,terminal.after.paid,terminal.final.paid],['0','3000','10000']);
assert.deepEqual(terminal.final.executionWitness.map(witness=>witness.amount),['3000','7000']);
assert.equal(terminal.voucherDownloaded,true);
assert.equal(createHash('sha256').update(readFileSync(path.join(dir,'downloaded-voucher.png'))).digest('hex'),
  '5e3d382db4dd83d59aa5742793ad6b7903409e865c83bcbc54835049f043bc15');
console.log('TASK398_BROWSER_COMPLETION_'+count+'_RECEIPTS_VERIFIED');
