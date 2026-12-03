'use strict';

const assert = require('node:assert/strict');
const { execFile } = require('node:child_process');
const { randomUUID } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { promisify } = require('node:util');

const execute = promisify(execFile);
const apiRoot = '/qualification/workspace/services/api';
const suites = [
  'src/approval/issue430-notification.pg.spec.ts',
  'src/fund-execution/fund-execution-entry.http.pg.spec.ts'
];
const expectedScenarios = [
  'expense_claim', 'fund_execution_case', 'project_expense_request',
  'project_financing_quota', 'project_settlement_exception_quota'
];
const failureTitles = new Set([
  '费用报销并联逐人入队及退回修改持久化',
  ...['project_expense_request', 'project_financing_quota', 'project_settlement_exception_quota']
    .map(type => `${type} 实际审批事务撤销、职责去重和驳回短信`),
  '经公开候选创建分类并提交，回读冻结字段且同命令重放保持同一快照'
]);
const safeTitle = title => failureTitles.has(title) ? title : 'unrecognized';

function assertApprovalSource(source) {
  assert.ok(['payment-remainder-331', 'upward-archive-332', 'historical-settlement-334', 'expense-witness-346', 'expense-witness-349', 'company-history-352', 'payment-refund-353', 'voucher-354'].includes(source.mode));
  const voucher = source.mode === 'voucher-354';
  if (voucher || source.mode === 'payment-refund-353') {
    assert.equal(source.migrationCount, voucher ? 354 : 353);
    assert.deepEqual(source.tails.at(voucher ? -2 : -1), { name: '20261129022000_payment_refund_effective_execution',
      sha256: 'e56d7eca798345e8eae4b05a888b370e4b050389177d52b27aec64d5ce7d564a', finished: true, rolledBack: false });
  }
  if (voucher) assert.deepEqual(source.tails.at(-1), { name: '20261130010000_registered_payment_voucher_runtime_v2',
    sha256: '24615e2c2acffd6366455770bea7aef89d9ecbb505b7ef3d2fd00b78b95183e3', finished: true, rolledBack: false });
}
async function runIssue430ApprovalSms(context, receipt, source) {
  assertApprovalSource(source);
  assert.equal(context.candidateTree, source.sourceTree);
  assert.equal(context.database, 'jg_task01_' + context.runId.replaceAll('-', ''));
  const uri = new URL(context.ownerUrl);
  assert.equal(uri.hostname, '127.0.0.1');
  assert.equal(uri.username, 'jg_task01_owner');
  assert.equal(uri.pathname, '/' + context.database);
  assert.equal(uri.searchParams.get('sslmode'), 'require');
  assert.equal(uri.searchParams.get('sslaccept'), 'strict');
  assert.ok(uri.searchParams.get('sslcert'));
  const files = path.join(context.workDir, 'issue430-files');
  const reportPath = path.join(context.workDir, 'issue430-jest-report.json');
  fs.mkdirSync(files, { mode: 0o700 });
  receipt.stages.push('ISSUE430_SMS');
  const env = {
    PATH: '/usr/local/bin:/usr/bin:/bin', NODE_ENV: 'test', HOME: context.workDir, TMPDIR: context.workDir,
    DATABASE_URL: uri.toString(), RUN_POL115_ENTRY_PG16: '1', RUN_ISSUE430_SMS: '1',
    ISSUE430_NATIVE_PG_DATABASE: context.database, APPROVAL_SMS_ENABLED: 'false', SMS_ENABLED: 'false',
    FILE_STORAGE_DRIVER: 'local', FILE_STORAGE_ROOT: files,
    FILE_DOWNLOAD_SECRET: randomUUID(), JWT_ACCESS_SECRET: randomUUID(), JWT_REFRESH_SECRET: randomUUID()
  };
  let stdout;
  try {
    ({ stdout } = await execute(process.execPath, [path.join(apiRoot, 'node_modules/jest/bin/jest.js'),
      '--runInBand', '--runTestsByPath', ...suites, '--json', '--outputFile', reportPath],
    { cwd: apiRoot, env, timeout: 300_000, maxBuffer: 4 * 1024 * 1024 }));
  } catch (error) {
    const report = fs.existsSync(reportPath) ? JSON.parse(fs.readFileSync(reportPath, 'utf8')) : null;
    receipt.issue430 = {
      jestExit: Number.isInteger(error.code) ? error.code : null,
      failedCases: report?.testResults?.flatMap(suite => suite.assertionResults)
        .filter(test => test.status === 'failed').map(test => safeTitle(test.title)),
      failureDiagnostics: report?.testResults?.flatMap(suite => suite.assertionResults)
        .filter(test => test.status === 'failed').map(test => {
          const message = test.failureMessages.join('\n').replace(/\u001b\[[0-9;]*m/gu, '');
          const location = message.match(/src\/approval\/issue430-notification\.test-support\.ts:\d+:\d+/u)?.[0]
            ?? message.match(/(?:src\/approval\/issue430-notification\.pg\.spec\.ts|src\/fund-execution\/fund-execution-entry\.http\.pg\.spec\.ts):\d+:\d+/u)?.[0] ?? null;
          const matcher = message.match(/\.(toEqual|toHaveLength|toMatchObject|toThrow|toBeNull|toBe)\(/u)?.[1] ?? null;
          const expected = message.match(/Expected(?: length)?:\s*(\d{1,6})(?!\d)/u)?.[1] ?? null;
          const received = message.match(/Received(?: length)?:\s*(\d{1,6})(?!\d)/u)?.[1] ?? null;
          return { title: safeTitle(test.title), location, matcher, expected, received };
        }),
      prismaCodes: [...new Set(String(error.stderr ?? '').match(/\bP[0-9]{4}\b/gu) ?? [])]
    };
    throw new Error('ISSUE430_APPROVAL_SMS_JEST');
  }
  const report = JSON.parse(fs.readFileSync(reportPath, 'utf8'));
  assert.deepEqual(report.testResults.map(suite => path.relative(apiRoot, suite.name)).sort(), [...suites].sort());
  assert.equal(report.numPassedTestSuites, 2);
  assert.equal(report.numPassedTests, 5);
  assert.equal(report.numFailedTests, 0);
  assert.equal(report.numPendingTests, 1); // Optional fund browser case is covered separately.
  const scenarios = [...stdout.matchAll(/\{"scenario":"([a-z_]+)","mockedCorrectionSends":3,"unknownResends":0,"externalSends":0\}/gu)]
    .map(match => match[1]).sort();
  assert.deepEqual(scenarios, expectedScenarios);
  receipt.issue430 = { tests: report.numPassedTests, scenarios, externalSends: 0 };
}

module.exports = { runIssue430ApprovalSms, assertApprovalSource };
