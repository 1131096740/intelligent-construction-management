'use strict';
const assert = require('node:assert/strict');
const test = require('node:test');
const previous = require('./company-history-352-profile.cjs');
const profile = require('./payment-refund-353-profile.cjs');

test('353 preserves the 352 prefix and rejects an altered terminal', () => {
  profile.assertPrefix(352, previous.ledgerSha256);
  profile.assertPrefix(353, profile.ledgerSha256);
  assert.throws(() => profile.assertPrefix(352, 'changed'));
  assert.throws(() => profile.assertPrefix(353, 'changed'));
});
test('353 runtime requires the current manifest and rejects the predecessor or an altered terminal', () => {
  const expected = { expectedDirectoryCount: profile.count, terminalMigration: profile.terminal.name, terminalMigrationChecksum: profile.terminal.sha256 };
  const baseline = { DEFAULT_MANIFEST_PATH: 'manifest', loadManifest: () => ({ migrationBaseline: expected }), deriveMigrationBaseline: () => expected };
  profile.assertRuntimeBaseline(baseline);
  profile.assertRuntimeBaseline(require('../../../services/api/prisma/migration-baseline.cjs'));
  assert.throws(() => profile.assertRuntimeBaseline({ ...baseline, loadManifest: () => ({ migrationBaseline: {
    expectedDirectoryCount: previous.count, terminalMigration: previous.terminal.name, terminalMigrationChecksum: previous.terminal.sha256 } }) }), /PAYMENT_REFUND_353_MANIFEST/u);
  assert.throws(() => profile.assertRuntimeBaseline({ ...baseline, deriveMigrationBaseline: () => ({ ...expected, terminalMigrationChecksum: '0'.repeat(64) }) }), /PAYMENT_REFUND_353_RUNTIME/u);
});
test('353 receipt requires predecessor, grants, post-business guards and cleanup', () => {
  const source = { sourceSha: 'candidate', sourceTree: 'tree' };
  const receipt = { sourceSha: source.sourceSha,
    companyHistoryForward: { count: 352, ledgerSha256: previous.ledgerSha256, sameIdentity: true, sourceTree: source.sourceTree,
      tails: previous.tails.map(({ name, sha256 }) => ({ name, sha256 })) },
    paymentRefundForward: { count: 353, ledgerSha256: profile.ledgerSha256, sameIdentity: true, sourceTree: source.sourceTree,
      tails: [{ name: profile.terminal.name, sha256: profile.terminal.sha256 }] },
    paymentRefundRestrictedGrants: profile.grantsSha256, companyReturnBranchPreserved: true, paymentRefundGuardsAfterBusiness: true, paymentRefundRoleRemoved: true,
    combinedAfterBusiness: { count: 353, ledgerSha256: profile.ledgerSha256, sameIdentity: true, exactB7: true },
    signedSettlementCatalogAfterBusiness: true, business: 'CALLBACK_COMPLETED', cleanup: 'POSTMASTER_STOPPED_TMPFS_REMOVED_BY_CONTAINER_EXIT' };
  profile.assertInstallation(receipt, source);
  for (const key of ['companyHistoryForward', 'paymentRefundForward', 'paymentRefundRestrictedGrants', 'companyReturnBranchPreserved', 'paymentRefundGuardsAfterBusiness', 'paymentRefundRoleRemoved', 'combinedAfterBusiness', 'cleanup']) {
    const modified = { ...receipt, [key]: null };
    assert.throws(() => profile.assertInstallation(modified, source), key);
  }
});
