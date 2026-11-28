'use strict';
const assert = require('node:assert/strict');
const test = require('node:test');
const { readJestReport, classifySuiteFailure, classifyRaceDiagnostic, classifyPermissionText, classifyPermissionLog, runPostBusinessChecks, runGuardedConsumer } = require('./post-business-checks.cjs');

test('preserves business and post-check failures while continuing to installer postchecks', async () => {
  const receipt = { suite: { complete: false } };
  const calls = [];
  await runPostBusinessChecks(receipt, [
    ['runtime_acl', async () => { assert.equal(receipt.suite.firstFailure.kind, 'JEST_ASSERTION'); calls.push('runtime_acl'); throw new Error('sensitive parameters'); }],
    ['guard_check', async () => { calls.push('guard_check'); }],
    ['role_cleanup', async () => { calls.push('role_cleanup'); throw new Error('private database error'); }]
  ], () => { receipt.suite.firstFailure = { kind: 'JEST_ASSERTION', line: 321 }; });
  calls.push('installer_postcheck');
  assert.deepEqual(calls, ['runtime_acl', 'guard_check', 'role_cleanup', 'installer_postcheck']);
  assert.deepEqual(receipt.suite.firstFailure, { kind: 'JEST_ASSERTION', line: 321 });
  assert.deepEqual(receipt.postBusinessChecks, [
    { label: 'runtime_acl', status: 'failed' }, { label: 'guard_check', status: 'passed' },
    { label: 'role_cleanup', status: 'failed' }
  ]);
  assert.equal(receipt.postBusinessChecks.every(item => item.status === 'passed'), false);
  assert.doesNotMatch(JSON.stringify(receipt), /sensitive|private database/);
});

test('malformed or truncated reports are safely classified and cleanup still runs', async () => {
  const fs = { existsSync: () => true, statSync: () => ({ size: 23 }), readFileSync: () => '{"private":"truncated' };
  const result = readJestReport('/private/path', fs);
  assert.deepEqual(result, { report: null, error: 'REPORT_INVALID' });
  const receipt = { suite: { complete: false } };
  const calls = [];
  await runPostBusinessChecks(receipt, [['cleanup', async () => { calls.push('cleanup'); }]], () => { receipt.suite.reportError = result.error; });
  calls.push('installer_postcheck');
  assert.deepEqual(calls, ['cleanup', 'installer_postcheck']);
  assert.equal(receipt.suite.reportError, 'REPORT_INVALID');
  assert.equal(receipt.suite.complete, false);
  assert.doesNotMatch(JSON.stringify(receipt), /private|truncated/);
  assert.equal(readJestReport('/private/path', { ...fs, readFileSync: () => '{"testResults":"wrong"}' }).error, 'REPORT_INVALID');
});

test('classifies compilation and process failure without disclosing suite messages', () => {
  const report = { testResults: [{ status: 'failed', assertionResults: [], message: 'TS1234 private SQL credentials' }] };
  assert.deepEqual(classifySuiteFailure(report, { status: 1 }), { kind: 'JEST_COMPILE', code: 'TS1234' });
  assert.deepEqual(classifySuiteFailure(null, { status: 1 }), { kind: 'JEST_PROCESS_FAILURE' });
  assert.deepEqual(classifySuiteFailure(null, { error: { code: 'ETIMEDOUT' } }), { kind: 'JEST_TIMEOUT' });
  assert.doesNotMatch(JSON.stringify(classifySuiteFailure(report, { status: 1 })), /private|SQL|credentials/);
});

test('cleans up a role after a post-grant precheck failure without leaking it', async () => {
  const receipt = {};
  const calls = [];
  await runGuardedConsumer(receipt, async () => {
    calls.push('grant');
    throw new Error('private connection details');
  }, async () => { calls.push('revoke'); });
  calls.push('installer_postcheck');
  assert.deepEqual(calls, ['grant', 'revoke', 'installer_postcheck']);
  assert.deepEqual(receipt.consumerFailure, { kind: 'CONSUMER_SETUP_OR_PROCESS_FAILURE' });
  assert.doesNotMatch(JSON.stringify(receipt), /private|connection/);
});

test('compile diagnostics expose only a TS code and the authorized test file line', () => {
  const file = 'src/database/example.spec.ts';
  const result = message => classifySuiteFailure({ testResults: [{ status: 'failed', assertionResults: [], message }] }, { status: 1 }, file);
  assert.deepEqual(result('\u001b[31msrc/database/example.spec.ts:42:7 - error TS2339: secret SQL\u001b[0m'),
    { kind: 'JEST_COMPILE', code: 'TS2339', line: 42 });
  assert.deepEqual(result('src/database/unrelated.spec.ts:7:9 - error TS2339: private'), { kind: 'JEST_COMPILE', code: 'TS2339' });
  assert.deepEqual(result('src/database/unrelated.spec.ts:7:9 - error TS1111: private\nsrc/database/example.spec.ts:42:7 - error TS2222: private'),
    { kind: 'JEST_COMPILE', code: 'TS1111' });
  assert.deepEqual(result('typescript: private details'), { kind: 'JEST_COMPILE' });
  assert.doesNotMatch(JSON.stringify(result('src/database/example.spec.ts:42:7 - error TS2339: secret SQL')), /secret|SQL|src\//);
});

test('records only whitelisted postgres diagnostics', async () => {
  const receipt = {};
  await runGuardedConsumer(receipt, async () => {
    const error = new Error('INSTALLER_COMMAND_FAILED');
    error.psqlObservation = { sqlstate: '42501', permissionDenied: true, message: 'private SQL' };
    throw error;
  }, async () => {});
  assert.deepEqual(receipt.consumerFailure, { kind: 'CONSUMER_SETUP_OR_PROCESS_FAILURE', code: 'INSTALLER_COMMAND_FAILED', sqlstate: '42501', permissionDenied: true });
  assert.doesNotMatch(JSON.stringify(receipt), /private|SQL/);
});

test('full restricted grant precheck has balanced SQL parentheses', () => {
  const fs = require('node:fs');
  const source = fs.readFileSync(require('node:path').join(__dirname, 'entry.cjs'), 'utf8');
  const sql = source.split('  const paymentGrantsSql = `')[1].split('`;\n')[0];
  const balanced = text => {
    let depth = 0, quoted = false;
    for (let i = 0; i < text.length; i++) {
      if (text[i] === "'") { if (quoted && text[i + 1] === "'") { i++; continue; } quoted = !quoted; continue; }
      if (!quoted && text[i] === '(') depth++;
      if (!quoted && text[i] === ')' && --depth < 0) return false;
    }
    return !quoted && depth === 0;
  };
  assert.equal(balanced(sql), true);
  assert.equal(balanced(sql.replace("AND a.privilege_type='EXECUTE')))\n    FROM pg_roles", "AND a.privilege_type='EXECUTE'))\n    FROM pg_roles")), false);
});

test('race diagnostics admit only fixed classifications', () => {
  assert.deepEqual(classifyRaceDiagnostic('JG400_RACE_SER_REFUND_P2034_OTHER private SQL'),
    { isolation: 'SER', first: 'REFUND', prismaCode: 'P2034', sqlstate: 'OTHER' });
  assert.equal(classifyRaceDiagnostic('JG400_RACE_SER_REFUND_SECRET_OTHER'), undefined);
  assert.doesNotMatch(JSON.stringify(classifyRaceDiagnostic('JG400_RACE_RC_CORRECTION_P2010_23514 private SQL')), /private|SQL/);
});

test('runtime eligibility probe reads only five named boolean privileges', () => {
  const fs = require('node:fs');
  const source = fs.readFileSync(require('node:path').join(__dirname, 'entry.cjs'), 'utf8');
  const section = source.split("receipt.consumerPhase = 'RUNTIME_GRANT_ELIGIBILITY';")[1].split("receipt.consumerPhase = 'RUNTIME_FUNCTION_GRANTS';")[0];
  assert.equal((section.match(/has_column_privilege\(/g) ?? []).length, 5);
  for (const name of ['requestId', 'requestProject', 'executionId', 'executionRequest', 'refundAmount']) assert.ok(section.includes(`'${name}'`));
  assert.doesNotMatch(section, /\b(?:GRANT|REVOKE|INSERT|UPDATE|DELETE)\b/u);
  assert.match(section, /typeof eligibility\[key\] === 'boolean'/);
});

test('grant failure projects only a fixed marker and SQLSTATE', async () => {
  const { projectPsql } = require('../common/owner-observation.cjs');
  const observed = projectPsql('ERROR: P0001: payment financial runtime lacks existing payment read permissions\nsecret SQL');
  const receipt = {};
  await runGuardedConsumer(receipt, async () => { const e = new Error('INSTALLER_COMMAND_FAILED'); e.psqlObservation = observed; throw e; }, async () => {});
  assert.deepEqual(receipt.consumerFailure, { kind: 'CONSUMER_SETUP_OR_PROCESS_FAILURE', code: 'INSTALLER_COMMAND_FAILED', sqlstate: 'P0001', marker: 'PAYMENT_RUNTIME_READ_REQUIRED' });
  assert.doesNotMatch(JSON.stringify(receipt), /secret|payment financial runtime/);
});

test('permission diagnostics expose only fixed schema names in the test window', () => {
  const before = 'prior SECRET\n';
  assert.equal(classifyPermissionLog(before, before + 'ERROR: permission denied for table Project\nprivate SQL'), 'Project');
  assert.equal(classifyPermissionLog(before, before + 'ERROR: permission denied for table sensitive_customer_name\n'), 'OTHER');
  assert.equal(classifyPermissionLog('changed', before), 'UNAVAILABLE');
  assert.equal(classifyPermissionText('SQLSTATE 42501 without object'), undefined);
  assert.equal(classifyPermissionLog(before, before + 'ERROR: permission denied for table "PaymentExecutionCorrection"\n'), 'PaymentExecutionCorrection');
  assert.equal(classifyPermissionText('permission denied for table CompanyTransferEvent'), 'CompanyTransferEvent');
  assert.equal(classifyPermissionText('permission denied for function jg_company_transfer_correction_delta'), 'jg_company_transfer_correction_delta');
});
