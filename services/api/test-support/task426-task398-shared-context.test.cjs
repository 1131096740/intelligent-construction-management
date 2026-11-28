'use strict';
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { test } = require('node:test');
const { buildTask398SharedContext } = require('./task426-task398-shared-context.cjs');

const staged = process.env.TASK426_TASK398_STAGED;
if (!staged) throw new Error('TASK426_TASK398_STAGED_REQUIRED');
const original = readFileSync(staged, 'utf8');
test('only the sealed 353 runner admits the scoped callback and closes fences on failure', () => {
  const output = buildTask398SharedContext(original);
  assert.throws(() => buildTask398SharedContext(original + '\n'), /TASK426_SHARED_CONTEXT_SOURCE/u);
  assert.equal(output.split('await chainCallback(').length - 1, 1);
  assert.match(output, /mode!=="text-direct-353"\|\|typeof chainCallback!=="function"/u);
  assert.match(output, /finally \{[\s\S]*await closeOwned280CashProfile\(sql,protectedExec,fences\);/u);
  assert.match(output, /TASK398_ROLE_CHECK_OK/u);
  assert.match(output, /TASK425_TEXT_FINANCE_COVERAGE/u);
  assert.ok(output.indexOf('TASK398_ROLE_CHECK_OK') < output.indexOf('await chainCallback('));
  assert.ok(output.indexOf('await chainCallback(') < output.indexOf('TASK425_TEXT_FINANCE_COVERAGE'));
  assert.doesNotMatch(output, /chainCallback\(\{[^}]*ownerUrl/u);
});
test('chain admits one table-read exception and restores the original role check', () => {
  const output = buildTask398SharedContext(original);
  assert.equal(output.split('GRANT SELECT ON public."SignedContractSettlement" TO jg_task01_runtime;').length - 1, 1);
  assert.equal(output.split('REVOKE SELECT ON public."SignedContractSettlement" FROM jg_task01_runtime;').length - 1, 1);
  assert.match(output, /c\.relname <> 'SignedContractSettlement'/u);
  assert.match(output, /TASK426_CHAIN_EXCEPTION_BEFORE/u);
  assert.match(output, /TASK426_CHAIN_EXCEPTION_AFTER/u);
  assert.match(output, /TASK426_CHAIN_BASELINE_RESTORATION/u);
  assert.match(output, /TASK426_CHAIN_GUARD_BEFORE/u);
  assert.match(output, /TASK426_CHAIN_GUARD_AFTER/u);
});
