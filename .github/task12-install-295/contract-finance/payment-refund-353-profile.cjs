'use strict';

const assert = require('node:assert/strict');
const previous = require('./company-history-352-profile.cjs');

// Update both hashes only after reviewing the exact candidate's migration.
const mode = 'payment-refund-353';
const count = 353;
const terminal = Object.freeze({ name: '20261129022000_payment_refund_effective_execution',
  sha256: 'e56d7eca798345e8eae4b05a888b370e4b050389177d52b27aec64d5ce7d564a', finished: true, rolledBack: false });
const ledgerSha256 = 'c04b6e42e85d05c541085b39707c69c180098138978723da479d0e7e1c2fd520';
const installerSha256 = 'af76866f5f357431e87c306efa7ddc5914e1b6e7dabd691467e8e7f17fdea0fb';
const grantsSha256 = '76755070eb7cfdcca7eccb8f4595a3185bb703eb8d0cdea2dce79a9261b83a6f';

function assertSource(source, predecessor295) {
  assert.equal(source.mode, mode, 'PAYMENT_REFUND_353_MODE');
  assert.equal(source.migrationCount, count, 'PAYMENT_REFUND_353_COUNT');
  assert.equal(source.ledgerSha256, ledgerSha256, 'PAYMENT_REFUND_353_LEDGER');
  assert.deepEqual(source.predecessor352, { migrationCount: previous.count, ledgerSha256: previous.ledgerSha256 }, 'PAYMENT_REFUND_353_PREDECESSOR');
  assert.equal(source.tails.length, count - 295, 'PAYMENT_REFUND_353_TAIL_COUNT');
  assert.deepEqual(source.tails.at(-1), terminal, 'PAYMENT_REFUND_353_TERMINAL');
  previous.assertSource({ ...source, mode: previous.mode, migrationCount: previous.count,
    ledgerSha256: previous.ledgerSha256, tails: source.tails.slice(0, -1) }, predecessor295);
}
function assertPrefix(size, digest) {
  if (size === count) assert.equal(digest, ledgerSha256, 'PAYMENT_REFUND_353_PREFIX');
  else previous.assertPrefix(size, digest);
}
function assertRuntimeBaseline({ loadManifest, deriveMigrationBaseline, DEFAULT_MANIFEST_PATH }) {
  const tuple = row => [row.expectedDirectoryCount, row.terminalMigration, row.terminalMigrationChecksum];
  assert.deepEqual(tuple(loadManifest(DEFAULT_MANIFEST_PATH).migrationBaseline),
    [previous.count, previous.terminal.name, previous.terminal.sha256], 'PAYMENT_REFUND_353_MANIFEST_PREDECESSOR');
  assert.deepEqual(tuple(deriveMigrationBaseline()), [count, terminal.name, terminal.sha256], 'PAYMENT_REFUND_353_RUNTIME');
}
function assertInstallation(receipt, source) {
  assert.equal(receipt.sourceSha, source.sourceSha, 'PAYMENT_REFUND_353_SOURCE');
  assert.deepEqual(receipt.companyHistoryForward, { count: previous.count, ledgerSha256: previous.ledgerSha256,
    sameIdentity: true, sourceTree: source.sourceTree,
    tails: previous.tails.map(({ name, sha256 }) => ({ name, sha256 })) }, 'PAYMENT_REFUND_353_PREDECESSOR_RECEIPT');
  assert.deepEqual(receipt.paymentRefundForward, { count, ledgerSha256, sameIdentity: true, sourceTree: source.sourceTree,
    tails: [{ name: terminal.name, sha256: terminal.sha256 }] }, 'PAYMENT_REFUND_353_FORWARD_RECEIPT');
  assert.equal(receipt.paymentRefundRestrictedGrants, grantsSha256, 'PAYMENT_REFUND_353_RESTRICTED_GRANTS');
  assert.equal(receipt.companyReturnBranchPreserved, true, 'PAYMENT_REFUND_353_RETURN_BRANCH');
  assert.equal(receipt.paymentRefundGuardsAfterBusiness, true, 'PAYMENT_REFUND_353_GUARDS');
  assert.equal(receipt.paymentRefundRoleRemoved, true, 'PAYMENT_REFUND_353_ROLE_REMOVED');
  assert.ok(receipt.combinedAfterBusiness?.count === count && receipt.combinedAfterBusiness.ledgerSha256 === ledgerSha256 &&
    receipt.combinedAfterBusiness.sameIdentity === true && receipt.combinedAfterBusiness.exactB7 === true &&
    receipt.business === 'CALLBACK_COMPLETED' && receipt.signedSettlementCatalogAfterBusiness === true,
  'PAYMENT_REFUND_353_POST_BUSINESS');
  assert.equal(receipt.cleanup, 'POSTMASTER_STOPPED_TMPFS_REMOVED_BY_CONTAINER_EXIT', 'PAYMENT_REFUND_353_CLEANUP');
}
module.exports = { mode, count, terminal, ledgerSha256, installerSha256, grantsSha256, assertSource, assertPrefix, assertRuntimeBaseline, assertInstallation };
