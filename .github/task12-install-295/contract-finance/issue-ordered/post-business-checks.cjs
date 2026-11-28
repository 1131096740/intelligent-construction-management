'use strict';

// Every named check is attempted even if an earlier check fails. Only the
// fixed labels and outcomes are retained; database and process errors stay private.
async function runPostBusinessChecks(receipt, checks, captureFailure) {
  captureFailure();
  receipt.postBusinessChecks = [];
  for (const [label, check] of checks) {
    try {
      await check();
      receipt.postBusinessChecks.push({ label, status: 'passed' });
    } catch {
      receipt.postBusinessChecks.push({ label, status: 'failed' });
    }
  }
  if (receipt.postBusinessChecks.some(item => item.status === 'failed')) {
    throw new Error('ISSUE_ORDERED_POST_BUSINESS_CHECK_FAILED');
  }
}
module.exports = { runPostBusinessChecks };
