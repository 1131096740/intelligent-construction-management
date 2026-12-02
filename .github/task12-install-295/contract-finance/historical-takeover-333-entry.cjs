'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createHash, randomBytes } = require('node:crypto');
const { spawnSync } = require('node:child_process');
const { admitSource } = require('./install-only292.cjs');
const installer = require('./installer.cjs');
const { final } = require('./multi-witness.cjs');
const source = require('./contract-finance-source.json');

const root = '/qualification';
const api = path.join(root, 'workspace/services/api');
const spec = 'src/contract-takeover/contract-takeover-a28.http.pg.spec.ts';
const paymentRefund = source.mode === 'payment-refund-353';
const company = paymentRefund || source.mode === 'company-history-352';
const precision = company || source.mode === 'expense-witness-349';
const expenseWitness = precision || source.mode === 'expense-witness-346';
const historicalSettlement = expenseWitness || source.mode === 'historical-settlement-334';
const profile = paymentRefund ? require('./payment-refund-353-profile.cjs')
  : company ? require('./company-history-352-profile.cjs')
  : precision ? require('./expense-witness-349-profile.cjs')
  : expenseWitness ? require('./expense-witness-346-profile.cjs')
  : historicalSettlement ? require('./historical-settlement-334-profile.cjs') : require('./historical-takeover-333-profile.cjs');
const count = source.migrationCount;
const scenario = process.env.JG_HISTORICAL_ACCEPTANCE_SCENARIO ?? '';
const opening = scenario === 'a29-opening';
const unknownOverpay = scenario === 'a28-unknown-overpay';
const purpose = 'HISTORICAL_TAKEOVER_' + (opening ? 'A29_OPENING' : unknownOverpay ? 'A28_UNKNOWN_OVERPAY' : 'A28') + '_' + count;
const expectedCases = opening || unknownOverpay ? 1 : 3;
const businessStage = opening ? 'A29_HISTORICAL_OPENING_AND_NEW_PAYMENT_HTTP'
  : unknownOverpay ? 'A28_DOWNSTREAM_HISTORICAL_OVERPAY_PENDING_HTTP' : 'A28_HISTORICAL_CONTRACT_TAKEOVER_HTTP';
const receipt = { schemaVersion: 1, purpose, sourceSha: source.sourceSha, stages: ['INPUTS'], status: 'STOPPED' };
const openingCheckpoints = [
  'ACTORS_READY', 'OPENING_REGISTERED', 'FINANCE_CONFIRMED', 'TAKEOVER_ACTIVATED',
  'HISTORY_AND_OPENING_RECONCILED', 'SIGNED_APPLICATION_READY', 'SIGNED_SETTLEMENT_CONFIRMED', 'PAYMENT_BASIS_CONFIRMED',
  'PAYMENT_REQUESTED', 'PAYMENT_APPROVED', 'PAYMENT_OPTIONS_CONFIRMED', 'PAYMENT_REGISTERED', 'PAYMENT_RECONCILED'
];

async function consume({ ownerUrl, database, workDir, candidateTree, fixtureRoles }) {
  assert.equal(candidateTree, source.sourceTree);
  const owner = new URL(ownerUrl);
  assert.match(database, /^jg_task01_[a-f0-9]{32}$/u);
  assert.equal(owner.protocol, 'postgresql:');
  assert.equal(owner.hostname, '127.0.0.1');
  assert.equal(owner.username, 'jg_task01_owner');
  assert.equal(owner.pathname, '/' + database);
  assert.equal(owner.searchParams.get('sslmode'), 'require');
  assert.equal(owner.searchParams.get('sslaccept'), 'strict');
  assert.equal(owner.searchParams.get('sslcert'), path.join(workDir, 'ca.crt'));

  receipt.stages.push(businessStage);
  const directory = fs.mkdtempSync(path.join(workDir, 'a28-'));
  const reportPath = path.join(directory, 'jest.json');
  // A28 mutates takeover tables outside the original Line A runtime grants.
  // Keep the granted roles unchanged and explicitly scope this run to the disposable owner.
  const randomSecret = () => randomBytes(32).toString('hex');
  const rolePassword = fixtureRoles ? randomSecret() : undefined;
  if (rolePassword) fixtureRoles.create('signed-settlement', rolePassword);
  let child;
  try {
    child = spawnSync(process.execPath, [path.join(api, 'node_modules/jest/bin/jest.js'),
      '--runInBand', '--runTestsByPath', spec, '--json', '--outputFile=' + reportPath], {
      cwd: api, encoding: 'utf8', timeout: 300_000, maxBuffer: 8 * 1024 * 1024,
      env: {
        PATH: '/usr/local/bin:/usr/bin:/bin', HOME: workDir, TMPDIR: workDir, NODE_ENV: 'test', CI: 'true',
        RUN_CONTRACT_TAKEOVER_A28_PG16: '1', JG_HISTORICAL_ACCEPTANCE_SCENARIO: scenario, JG_NATIVE_A28_DATABASE: database, DATABASE_URL: owner.href,
        ...(rolePassword ? { JG_SIGNED_SETTLEMENT_FIXTURE_PASSWORD: rolePassword } : {}),
        FILE_STORAGE_DRIVER: 'local', FILE_STORAGE_ROOT: path.join(directory, 'files'),
        APPROVAL_SMS_ENABLED: 'false', SMS_ENABLED: 'false',
        FILE_DOWNLOAD_SECRET: randomSecret(), JWT_ACCESS_SECRET: randomSecret(), JWT_REFRESH_SECRET: randomSecret(),
        OPERATING_LEDGER_DB_WRITE_SECRET: randomSecret()
      }
    });
  } finally {
    if (rolePassword) fixtureRoles.drop('signed-settlement');
  }
  const report = fs.existsSync(reportPath) && fs.statSync(reportPath).size <= 8 * 1024 * 1024
    ? JSON.parse(fs.readFileSync(reportPath, 'utf8')) : null;
  const suite = report?.testResults?.[0];
  const cases = suite?.assertionResults ?? [];
  receipt.a28 = {
    databaseRole: 'isolated_fixture_owner',
    httpAuthorization: 'application_business_roles',
    enabledOperatingLedgerRelationships: opening ? ['inside'] : unknownOverpay ? [] : ['upward'],
    passed: report?.numPassedTests ?? 0,
    skipped: report?.numPendingTests ?? 0,
    registered: report?.numTotalTests ?? 0,
    ...(opening ? {
      checkpoints: [...(child.stdout ?? '').matchAll(/^A29_CHECKPOINT ([A-Z_]+)$/gmu)]
        .map(match => match[1]).filter(checkpoint => openingCheckpoints.includes(checkpoint)).slice(0, openingCheckpoints.length),
      approvalSteps: [...(child.stdout ?? '').matchAll(/^A29_APPROVAL (SIGNATURE|DETAIL|REVIEW) (\d|1[01]) ([1-5]\d{2})$/gmu)]
        .slice(0, 36).map(([, operation, step, status]) => ({ operation, step: Number(step), status: Number(status) }))
    } : {}),
    failedCases: cases.flatMap((test, index) => {
      if (test.status !== 'failed') return [];
      const message = (test.failureMessages ?? []).join('\n').replace(/\u001b\[[0-9;]*m/gu, '').slice(0, 32_768);
      const lines = [...new Set([...message.matchAll(/contract-takeover-a28\.http\.pg\.spec\.ts:(\d{1,5}):\d{1,5}/gu)]
        .map(match => Number(match[1])))].slice(0, 4);
      const activationFailure = /A28_ACTIVATION_HTTP\(([1-5]\d{2}),([\p{Script=Han}，。；：！？、]{1,96})\)/u.exec(message);
      const paymentBasisFailure = /A28_SIGNED_PAYMENT_BASIS_HTTP\(([1-5]\d{2}),(POL114_SIGNED_SETTLEMENT_QUERY_[A-Z0-9]+|QUERY_UNAVAILABLE)(?:,([A-Za-z.]{1,60}),([A-Za-z]{1,45}))?\)/u.exec(message);
      const kind = /^(?:Error: )?(PrismaClientKnownRequestError|PrismaClientValidationError|PrismaClientInitializationError|TypeError|RangeError|ReferenceError|SyntaxError|Exceeded timeout of)\b/mu.exec(message)?.[1];
      return [{ index: index + 1, lines, ...(opening && kind ? { kind } : {}),
        statuses: activationFailure ? [201, Number(activationFailure[1])]
          : paymentBasisFailure ? [200, Number(paymentBasisFailure[1])]
          : [...message.matchAll(/"status": ([1-5]\d{2})/gu)].slice(0, 2).map(match => Number(match[1])),
        ...(activationFailure ? { activationPublicMessage: activationFailure[2] } : {}),
        ...(paymentBasisFailure ? {
          paymentBasisQuery: paymentBasisFailure[2],
          operation: paymentBasisFailure[3],
          errorName: paymentBasisFailure[4]
        } : {}) }];
    })
  };
  receipt.a28.complete = child.status === 0 && report?.success === true && report.testResults.length === 1 &&
    suite.name === path.join(api, spec) && report.numPassedTests === expectedCases && report.numTotalTests === expectedCases &&
    report.numPendingTests === 0 && cases.length === expectedCases && cases.every(test => test.status === 'passed');
}

async function main() {
  assert.equal(process.argv.length, 2);
  assert.ok(precision ? ['a28-continuation', 'a29-opening'].includes(scenario)
    : expenseWitness ? ['a28-continuation', 'a29-opening'].includes(scenario)
    : !scenario || (historicalSettlement && (opening || unknownOverpay)));
  assert.notEqual(process.getuid(), 0);
  assert.equal(process.env.DATABASE_URL, undefined);
  profile.assertSource(source, final);
  const installerSha256 = createHash('sha256').update(fs.readFileSync(path.join(root, 'installer.cjs'))).digest('hex');
  assert.equal(installerSha256, profile.installerSha256, 'A28_INSTALLER_RUNTIME_FINGERPRINT');
  receipt.installerSha256 = installerSha256;
  const baselineModule = require(path.join(api, 'prisma/migration-baseline.cjs'));
  if (expenseWitness) {
    profile.assertRuntimeBaseline(baselineModule);
  } else {
    const baseline = baselineModule.loadCanonicalMigrationBaseline();
    assert.equal(baseline.expectedDirectoryCount, count);
    assert.equal(baseline.terminalMigration, profile.terminal.name);
    assert.equal(baseline.terminalMigrationChecksum, profile.terminal.sha256);
  }
  receipt.input = admitSource(root, root + '/source/services/api/prisma', root + '/source-seal.txt');
  const material = { sourceTree: source.sourceTree, migrations: path.join(api, 'prisma/migrations'), tails: source.tails };
  if (expenseWitness) {
    if (paymentRefund) {
      await installer.withCombinedPaymentRefund353(receipt, context => require('./payment353-qualification.cjs').qualify({context,receipt,
        consume:()=>consume(context),grantBytes:fs.readFileSync(path.join(api,'prisma/payment-financial-runtime-grants.sql')),
        expectedHash:profile.grantsSha256}), { ...source, ...material });
    } else if (company) {
      await installer.withCombinedCompanyHistory352(receipt, consume, { ...source, ...material });
    } else if (precision) {
      await installer.withCombinedExpenseWitness349(receipt, consume, { ...source, ...material });
    } else {
      await installer.withCombinedExpenseWitness(receipt, consume, material, profile.count);
    }
    const historical = require('./historical-settlement-334-profile.cjs');
    historical.assertFinanceInstallation(receipt, { ...source, tails: source.tails.slice(0, 39) });
    const forward = company ? receipt.companyHistoryForward : precision ? receipt.expenseWitnessPrecisionForward : receipt.expenseWitnessForward;
    assert.equal(forward.count, paymentRefund ? source.predecessor352.migrationCount : count);
    assert.equal(forward.sourceTree, source.sourceTree);
    assert.equal(forward.ledgerSha256, paymentRefund ? source.predecessor352.ledgerSha256 : profile.ledgerSha256);
    assert.equal(forward.sameIdentity, true);
    const tails = source.tails.map(({ name, sha256 }) => ({ name, sha256 }));
    const boundary = precision ? source.predecessor346.migrationCount - source.predecessor.migrationCount : 39;
    assert.deepEqual(forward.tails, tails.slice(company ? source.predecessor350.migrationCount - source.predecessor.migrationCount : boundary, paymentRefund ? -1 : undefined));
    if (company) profile.assertInstallation(receipt, source);
    if (precision) {
      assert.deepEqual(receipt.expenseWitnessForward, {
        count: source.predecessor346.migrationCount, ledgerSha256: source.predecessor346.ledgerSha256,
        sameIdentity: true, sourceTree: source.sourceTree, tails: tails.slice(39, boundary)
      });
      assert.equal(receipt.expenseWitnessPrecisionCatalogAfterBusiness, true);
    }
    assert.equal(receipt.expenseWitnessCatalogAfterBusiness, true);
  } else {
    const install = historicalSettlement ? installer.withCombined334HistoricalSettlement : installer.withCombined333HistoricalTakeover;
    await install(receipt, consume, material);
    assert.equal(receipt.historicalTakeoverPredecessor.ledgerSha256, profile.predecessor332);
    assert.equal(receipt.forward320.ledgerSha256, profile.ledgerSha256);
  }
  assert.equal(receipt.combinedAfterBusiness.ledgerSha256, profile.ledgerSha256);
  assert.equal(receipt.combinedAfterBusiness.count, count);
  assert.equal(receipt.combinedAfterBusiness.sameIdentity, true);
  assert.equal(receipt.combinedAfterBusiness.exactB7, true);
  assert.equal(receipt.historicalTakeoverCatalogAfterBusiness, true);
  assert.equal(receipt.multiWitnessCatalogAfterBusiness, true);
  if (historicalSettlement) assert.equal(receipt.historicalSettlementCatalogAfterBusiness, true);
  assert.equal(receipt.cleanup, 'POSTMASTER_STOPPED_TMPFS_REMOVED_BY_CONTAINER_EXIT');
  assert.ok(receipt.a28.complete, expenseWitness ? purpose + '_HTTP_COVERAGE' : 'A28_333_HTTP_COVERAGE');
  if (opening) assert.deepEqual(receipt.a28.checkpoints, openingCheckpoints);
  receipt.status = purpose + '_PASSED';
}

main().catch(error => {
  receipt.status = 'STOPPED';
  const code = error.code ?? error.message;
  receipt.failure = { stage: receipt.stages.at(-1), code: /^[A-Z0-9_]+$/u.test(code) ? code : expenseWitness ? purpose + '_FAILED' : 'A28_333_FAILED',
    sqlstate: error.sqlstate, prismaCode: error.prismaCode };
  process.exitCode = 1;
}).finally(() => process.stdout.write(JSON.stringify(receipt) + '\n'));
