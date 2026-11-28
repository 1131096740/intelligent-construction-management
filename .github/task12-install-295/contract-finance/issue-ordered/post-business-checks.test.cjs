'use strict';
const assert = require('node:assert/strict');
const test = require('node:test');
const { runPostBusinessChecks } = require('./post-business-checks.cjs');

test('retains the business failure and attempts independent cleanup after an ACL failure', async () => {
  const receipt = { suite: { complete: false } };
  const capture = () => { receipt.suite.firstFailure = { kind: 'JEST_ASSERTION', line: 321 }; };
  const calls = [];
  await assert.rejects(runPostBusinessChecks(receipt, [
    ['runtime_acl', async () => { assert.equal(receipt.suite.firstFailure?.kind, 'JEST_ASSERTION'); calls.push('runtime_acl'); throw new Error('sensitive parameters'); }],
    ['guard_check', async () => { calls.push('guard_check'); }],
    ['role_cleanup', async () => { calls.push('role_cleanup'); throw new Error('private database error'); }]
  ], capture), /ISSUE_ORDERED_POST_BUSINESS_CHECK_FAILED/);
  assert.deepEqual(calls, ['runtime_acl', 'guard_check', 'role_cleanup']);
  assert.deepEqual(receipt.suite.firstFailure, { kind: 'JEST_ASSERTION', line: 321 });
  assert.deepEqual(receipt.postBusinessChecks, [
    { label: 'runtime_acl', status: 'failed' }, { label: 'guard_check', status: 'passed' },
    { label: 'role_cleanup', status: 'failed' }
  ]);
  assert.doesNotMatch(JSON.stringify(receipt), /sensitive|private database/);
});
