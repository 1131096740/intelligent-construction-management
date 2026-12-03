'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const path = require('node:path');

test('354 ledger output remains complete when read through a pipe', () => {
  const root = path.resolve(__dirname, '../../..');
  const sha = execFileSync('git', ['-C', root, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
  const output = execFileSync(process.execPath, [path.join(__dirname, 'check-ledger.cjs'), root, sha, '--voucher-354'], { encoding: 'utf8' });
  const source = JSON.parse(output);
  assert.equal(source.migrationCount, 354);
  assert.equal(source.ledger.length, 354);
  assert.equal(source.predecessor353.migrationCount, 353);
});
