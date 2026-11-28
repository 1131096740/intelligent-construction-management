'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createHash, randomBytes } = require('node:crypto');
const { spawnSync } = require('node:child_process');
const { stripVTControlCharacters } = require('node:util');
const { admitSource } = require('./install-only292.cjs');
const { withCombined334HistoricalSettlement, withCombinedExpenseWitness, withCombinedExpenseWitness349,
  withCombinedSignedSettlement350, withCombinedCompanyHistory352, withCombinedPaymentRefund353 } = require('./installer.cjs');
const { final } = require('./multi-witness.cjs');
const historical = require('./historical-settlement-334-profile.cjs');
const source = require('./contract-finance-source.json');

const root = '/qualification';
const api = path.join(root, 'workspace/services/api');
const { profileFor } = require('./issue-ordered-profiles.cjs');
const { readJestReport, classifySuiteFailure, classifyRaceDiagnostic, classifyPermissionText, classifyPermissionLog, runPostBusinessChecks, runGuardedConsumer } = require('./post-business-checks.cjs');
const scope = process.argv[2];
const profile = profileFor(scope);
const { file, titles } = profile;
const payment353 = source.mode === 'payment-refund-353';
const company = source.mode === 'company-history-352';
const signed = source.mode === 'signed-settlement-350';
const precision = source.mode === 'expense-witness-349';
const combined = payment353 || company || signed || precision || source.mode === 'expense-witness-346';
const expenseWitness = combined ? require('./expense-witness-346-profile.cjs') : null;
const precisionProfile = payment353 || company || signed || precision ? require('./expense-witness-349-profile.cjs') : null;
const ledgerProfile = payment353 ? require('./payment-refund-353-profile.cjs') : company ? require('./company-history-352-profile.cjs') : signed ? require('./signed-settlement-350-profile.cjs') : precisionProfile ?? expenseWitness ?? historical;
const purpose = scope.toUpperCase() + '_ORIGINAL_' + source.migrationCount;
const receipt = { schemaVersion: 1, purpose, sourceSha: source.sourceSha,
  stages: ['INPUTS'], status: 'STOPPED' };
const sha256 = value => createHash('sha256').update(value).digest('hex');

function summarizeFirstFailure(file, test, detailed = false) {
  const diagnostic = stripVTControlCharacters((test.failureMessages ?? []).join('\n'));
  const codes = [...diagnostic.matchAll(
    /\b(P\d{4})\b|\b(?:SQLSTATE|[Cc]ode:)\s*[`"']?([0-9][0-9A-Z]{4})\b/gu
  )].map(match => match[1] ?? match[2]);
  const statusPair = diagnostic.match(/Expected:\s*([1-5]\d{2})\s+Received:\s*([1-5]\d{2})\b/u);
  const location = diagnostic.split('\n').find(line => line.includes(file + ':') && line.trimStart().startsWith('at '));
  const line = location?.split(file + ':')[1]?.match(/^\d{1,5}(?=:)/u)?.[0];
  let kind = /ISOLATED_DATABASE_REQUIRED/u.test(diagnostic) ? 'ISOLATED_DATABASE_REQUIRED' :
    /PrismaClientInitializationError/u.test(diagnostic) ? 'PRISMA_INITIALIZATION' :
    /PrismaClientKnownRequestError/u.test(diagnostic) ? 'PRISMA_REQUEST' :
    /PrismaClientUnknownRequestError/u.test(diagnostic) ? 'PRISMA_UNKNOWN_REQUEST' :
    /Cannot find module/u.test(diagnostic) ? 'MODULE_NOT_FOUND' : undefined;
  const constraint = diagnostic.match(/\bconstraint\s+\\?"([A-Za-z_][A-Za-z0-9_]{0,80})\\?"/u)?.[1];
  const postgres = diagnostic.match(/PostgresError \{ code: "([A-Z0-9]{5})", message: ("(?:[^"\\\n]|\\.){1,600}"), severity:/u);
  const serverMessageSha256 = postgres && sha256(postgres[2]);
  const timeout = detailed && diagnostic.match(/^Error: thrown: "Exceeded timeout of (\d{1,6}) ms for a test\./u)?.[1];
  const raceDiagnostic = scope === 'issue400_353' ? classifyRaceDiagnostic(diagnostic) : undefined;
  const deniedObject = scope === 'issue426_company_refund_353' || scope === 'issue426_legacy_projection_353' ? classifyPermissionText(diagnostic) : undefined;
  const dateDiagnostic = scope === 'issue400_352' && diagnostic.match(/\b(JG400_DATE_COLUMN_PREVIOUS_DAY|JG400_DATE_COLUMN_OTHER_MISMATCH|JG400_DATE_VIEW_MISMATCH)\b/u)?.[1];
  if (detailed && !kind) {
    kind = timeout ? 'JEST_TIMEOUT' :
      /^Error: expect\(/u.test(diagnostic) ? 'JEST_ASSERTION' :
      /^BadRequestException:/u.test(diagnostic) ? 'NEST_BAD_REQUEST' :
      /^ConflictException:/u.test(diagnostic) ? 'NEST_CONFLICT' :
      /^ForbiddenException:/u.test(diagnostic) ? 'NEST_FORBIDDEN' :
      /^NotFoundException:/u.test(diagnostic) ? 'NEST_NOT_FOUND' :
      'UNCLASSIFIED';
  }
  return { codes: [...new Set(codes)].slice(0, 6),
    ...(dateDiagnostic && { dateDiagnostic }), ...(raceDiagnostic && { raceDiagnostic }), ...(deniedObject && { deniedObject }),
    ...(kind && { kind }), ...(line && { line: Number(line) }),
    ...(timeout && { timeoutMilliseconds: Number(timeout) }),
    ...(detailed && Number.isSafeInteger(test.duration) && test.duration >= 0 && { durationMilliseconds: test.duration }),
    ...(constraint && { constraint }),
    ...(serverMessageSha256 && { serverMessageSha256 }),
    ...(statusPair && { expectedStatus: Number(statusPair[1]), receivedStatus: Number(statusPair[2]) }) };
}

async function consume({ ownerUrl, runtimeUrl, database, runId, workDir, candidateTree, sql, readPostgresLog }) {
  assert.equal(candidateTree, source.sourceTree);
  assert.equal(database, 'jg_task01_' + runId.replaceAll('-', ''));
  const url = new URL(ownerUrl);
  assert.equal(url.protocol, 'postgresql:');
  assert.equal(url.hostname, '127.0.0.1');
  assert.equal(url.username, 'jg_task01_owner');
  assert.equal(url.pathname, '/' + database);
  assert.deepEqual(url.searchParams.getAll('sslmode'), ['require']);
  assert.deepEqual(url.searchParams.getAll('sslaccept'), ['strict']);
  assert.deepEqual(url.searchParams.getAll('sslcert'), [path.join(workDir, 'ca.crt')]);
  historical.assertFinanceInstallation(receipt, combined ? { ...source, tails: source.tails.slice(0, 39) } : source);
  if (combined) {
    assert.equal(receipt.expenseWitnessForward.count, expenseWitness.count);
    assert.equal(receipt.expenseWitnessForward.ledgerSha256, expenseWitness.ledgerSha256);
    assert.equal(receipt.expenseWitnessForward.sameIdentity, true);
  }
  if (precisionProfile) {
    assert.equal(receipt.expenseWitnessPrecisionForward.count, precisionProfile.count);
    assert.equal(receipt.expenseWitnessPrecisionForward.ledgerSha256, precisionProfile.ledgerSha256);
    assert.equal(receipt.expenseWitnessPrecisionForward.sameIdentity, true);
  }
  const { stdout } = await sql(`SELECT (
    current_database() = '${database}' AND current_user = session_user AND current_user = 'jg_task01_owner' AND
    current_user::regrole::oid = 10 AND EXISTS(SELECT FROM pg_database WHERE datname=current_database() AND datdba=10) AND
    current_setting('server_version_num')::int BETWEEN 160000 AND 169999 AND inet_server_port() = ${Number(url.port)} AND
    host(inet_client_addr()) = '127.0.0.1' AND host(inet_server_addr()) = '127.0.0.1' AND
    EXISTS(SELECT FROM pg_stat_ssl WHERE pid=pg_backend_pid() AND ssl)
  )::text;`);
  assert.equal(stdout.trim(), 'true', 'ISSUE_ORDERED_ISOLATED_OWNER_TLS');
  receipt.isolatedFixtureOwnerVerified = true;
  let paymentGrantsBefore, paymentGuardsBefore, projectionRuntimeBefore, companyAclBefore;
  let companyAcl, diagnosticAcl, diagnosticAclBefore, transferFunctionBefore;
  let transferFunctionGrantAttempted = false;
  let captureFailure = () => {};
  let restrictedRoleMayExist = false, runtimeGrantAttempted = false;
  const diagnosticMode = scope === 'issue426_company_refund_diagnostic_353';
  const projectionRuntime = scope === 'issue426_company_refund_353' || scope === 'issue426_legacy_projection_353' || diagnosticMode;
  const transferFunctionSignature = 'public.jg_company_transfer_correction_delta(text,timestamp without time zone,boolean,text)';
  const transferFunctionSql = `SELECT json_build_object(
    'allowed',has_function_privilege('jg_task01_runtime',p.oid,'EXECUTE'),
    'grantable',has_function_privilege('jg_task01_runtime',p.oid,'EXECUTE WITH GRANT OPTION'),
    'publicAllowed',EXISTS (SELECT 1 FROM aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a WHERE a.grantee=0 AND a.privilege_type='EXECUTE'))
    FROM pg_proc p WHERE p.oid=to_regprocedure('${transferFunctionSignature}');`;
  const paymentGuardsSql = `SELECT json_build_object(
    'functions', (SELECT json_agg(json_build_object('name',p.proname,'definer',p.prosecdef,
      'digest',encode(public.digest(convert_to(pg_get_functiondef(p.oid),'UTF8'),'sha256'),'hex')) ORDER BY p.proname)
      FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='public'
      AND p.proname IN ('jg_payment_execution_refund_guard','jg_payment_refund_effective_capacity_v1','jg_payment_correction_refund_capacity')),
    'triggers', (SELECT json_agg(json_build_object('name',t.tgname,'function',p.proname,'enabled',t.tgenabled) ORDER BY t.tgname)
      FROM pg_trigger t JOIN pg_proc p ON p.oid=t.tgfoid JOIN pg_namespace n ON n.oid=p.pronamespace
      WHERE NOT t.tgisinternal AND n.nspname='public' AND p.proname IN
        ('jg_payment_execution_refund_guard','jg_payment_refund_effective_capacity_v1','jg_payment_correction_refund_capacity')));`;
  const paymentGrantsSql = `SELECT json_build_object(
    'restricted', NOT rolsuper AND NOT rolcreaterole AND NOT rolcreatedb AND NOT rolreplication AND NOT rolbypassrls,
    'functionCount', (SELECT count(*) FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
      WHERE n.nspname='public' AND p.oid IN (to_regprocedure('public.jg_read_payment_refund_capacity_v1(text,text)'),
        to_regprocedure('public.jg_read_payment_projection_corrections_v1(text,text[],timestamptz)'),
        to_regprocedure('public.jg_find_payment_projection_correction_executions_v1(text,timestamptz,text,integer)'))
      AND has_function_privilege('jg_payment_refund_353_runtime',p.oid,'EXECUTE')
      AND NOT has_function_privilege('jg_payment_refund_353_runtime',p.oid,'EXECUTE WITH GRANT OPTION')
      AND NOT EXISTS (SELECT 1 FROM aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a WHERE a.grantee=0 AND a.privilege_type='EXECUTE')))
    FROM pg_roles WHERE rolname='jg_payment_refund_353_runtime';`;
  const doBusiness = async () => {
  if (payment353) {
    const grantBytes = fs.readFileSync(path.join(api, 'prisma/payment-financial-runtime-grants.sql'));
    assert.equal(sha256(grantBytes), ledgerProfile.grantsSha256, 'PAYMENT_REFUND_353_GRANTS_SOURCE');
    const grantScript = grantBytes.toString('utf8').replace('\\getenv runtime_role OPERATING_LEDGER_RUNTIME_ROLE', '\\set runtime_role jg_payment_refund_353_runtime');
    assert.notEqual(grantScript, grantBytes.toString('utf8'), 'PAYMENT_REFUND_353_GRANTS_BINDING');
    receipt.consumerPhase = 'RESTRICTED_ROLE_ABSENT';
    assert.equal((await sql("SELECT NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='jg_payment_refund_353_runtime');")).stdout.trim(), 't', 'PAYMENT_REFUND_353_ROLE_ABSENT');
    receipt.consumerPhase = 'RESTRICTED_ROLE_CREATE';
    restrictedRoleMayExist = true;
    await sql(`CREATE ROLE jg_payment_refund_353_runtime NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
      GRANT SELECT (id, "projectId") ON public."PaymentRequest" TO jg_payment_refund_353_runtime;
      GRANT SELECT (id, "paymentRequestId") ON public."PaymentExecution" TO jg_payment_refund_353_runtime;
      GRANT SELECT ("amountCents") ON public."PaymentExecutionRefund" TO jg_payment_refund_353_runtime;`);
    receipt.consumerPhase = 'RESTRICTED_ROLE_GRANTS';
    await sql(grantScript);
    if (projectionRuntime) {
      const runtime = new URL(runtimeUrl);
      assert.equal(runtime.username, 'jg_task01_runtime', 'ISSUE426_RUNTIME_IDENTITY');
      assert.equal(runtime.hostname, url.hostname, 'ISSUE426_RUNTIME_HOST');
      assert.equal(runtime.port, url.port, 'ISSUE426_RUNTIME_PORT');
      assert.equal(runtime.pathname, url.pathname, 'ISSUE426_RUNTIME_DATABASE');
      assert.deepEqual(runtime.searchParams.getAll('sslmode'), ['require']);
      assert.deepEqual(runtime.searchParams.getAll('sslaccept'), ['strict']);
      assert.deepEqual(runtime.searchParams.getAll('sslcert'), [path.join(workDir, 'ca.crt')]);
      const runtimeSql = paymentGrantsSql.replaceAll('jg_payment_refund_353_runtime', 'jg_task01_runtime');
      projectionRuntimeBefore = JSON.parse((await sql(runtimeSql)).stdout.trim());
      assert.deepEqual(projectionRuntimeBefore, { restricted: true, functionCount: 0 }, 'ISSUE426_RUNTIME_BASELINE');
      const hidden = (await sql(`SELECT NOT has_any_column_privilege('jg_task01_runtime', 'public."PaymentExecutionCorrection"', 'SELECT') OR
        (NOT has_column_privilege('jg_task01_runtime','public."PaymentExecutionCorrection"','originalSnapshot','SELECT')
         AND NOT has_column_privilege('jg_task01_runtime','public."PaymentExecutionCorrection"','reversalSnapshot','SELECT')
         AND NOT has_column_privilege('jg_task01_runtime','public."PaymentExecutionCorrection"','correctionSnapshot','SELECT'));`)).stdout.trim();
      assert.equal(hidden, 't', 'ISSUE426_HIDDEN_CORRECTION_SNAPSHOTS');
      companyAcl = require('./issue426-company-read-acl.cjs');
      receipt.consumerPhase = 'RUNTIME_COLUMN_ACL_BASELINE';
      companyAclBefore = JSON.parse((await sql(companyAcl.snapshotSql)).stdout.trim());
      companyAcl.validateSnapshot(companyAclBefore);
      const addedColumnSql = companyAcl.commands(companyAclBefore, 'GRANT');
      receipt.companyRuntimeColumnGrantCount = companyAclBefore.filter(row => !row.allowed).length;
      receipt.consumerPhase = 'RUNTIME_COLUMN_ACL_GRANT';
      if (addedColumnSql) await sql(addedColumnSql);
      const afterColumnGrant = JSON.parse((await sql(companyAcl.snapshotSql)).stdout.trim());
      companyAcl.validateSnapshot(afterColumnGrant);
      assert.ok(afterColumnGrant.every(row => row.allowed), 'ISSUE426_READ_ACL_MISSING');
      receipt.consumerPhase = 'RUNTIME_GRANT_ELIGIBILITY';
      const eligibility = JSON.parse((await sql(`SELECT json_build_object(
        'requestId', has_column_privilege('jg_task01_runtime','public."PaymentRequest"','id','SELECT'),
        'requestProject', has_column_privilege('jg_task01_runtime','public."PaymentRequest"','projectId','SELECT'),
        'executionId', has_column_privilege('jg_task01_runtime','public."PaymentExecution"','id','SELECT'),
        'executionRequest', has_column_privilege('jg_task01_runtime','public."PaymentExecution"','paymentRequestId','SELECT'),
        'refundAmount', has_column_privilege('jg_task01_runtime','public."PaymentExecutionRefund"','amountCents','SELECT'));`)).stdout.trim());
      const expectedKeys = ['requestId', 'requestProject', 'executionId', 'executionRequest', 'refundAmount'];
      assert.deepEqual(Object.keys(eligibility).sort(), [...expectedKeys].sort(), 'ISSUE426_ELIGIBILITY_SHAPE');
      assert.ok(expectedKeys.every(key => typeof eligibility[key] === 'boolean'), 'ISSUE426_ELIGIBILITY_TYPE');
      receipt.companyRuntimeEligibility = eligibility;
      receipt.consumerPhase = 'RUNTIME_FUNCTION_GRANTS';
      runtimeGrantAttempted = true;
      await sql(grantBytes.toString('utf8').replace('\\getenv runtime_role OPERATING_LEDGER_RUNTIME_ROLE', '\\set runtime_role jg_task01_runtime'));
      assert.deepEqual(JSON.parse((await sql(runtimeSql)).stdout.trim()), { restricted: true, functionCount: 3 }, 'ISSUE426_RUNTIME_GRANTS');
      transferFunctionBefore = JSON.parse((await sql(transferFunctionSql)).stdout.trim());
      assert.equal(typeof transferFunctionBefore.allowed, 'boolean', 'ISSUE426_TRANSFER_FUNCTION_BASELINE');
      assert.equal(transferFunctionBefore.grantable, false, 'ISSUE426_TRANSFER_FUNCTION_GRANT_OPTION');
      assert.equal(transferFunctionBefore.publicAllowed, false, 'ISSUE426_TRANSFER_FUNCTION_PUBLIC');
      if (!transferFunctionBefore.allowed) {
        transferFunctionGrantAttempted = true;
        await sql(`GRANT EXECUTE ON FUNCTION ${transferFunctionSignature} TO jg_task01_runtime;`);
      }
      const transferFunctionAfter = JSON.parse((await sql(transferFunctionSql)).stdout.trim());
      assert.deepEqual(transferFunctionAfter, {allowed:true,grantable:false,publicAllowed:false}, 'ISSUE426_TRANSFER_FUNCTION_GRANTED');
      if (diagnosticMode) {
        diagnosticAcl = require('./issue426-acl-diagnostic-db.cjs');
        diagnosticAclBefore = JSON.parse((await sql(`SELECT coalesce(json_agg(q),'[]'::json) FROM (${diagnosticAcl.snapshotSql}) q;`)).stdout.trim());
        diagnosticAcl.validate(diagnosticAclBefore);
      }
    }
    receipt.consumerPhase = 'RESTRICTED_GRANTS_PRECHECK';
    paymentGrantsBefore = JSON.parse((await sql(paymentGrantsSql)).stdout.trim());
    assert.deepEqual(paymentGrantsBefore, { restricted: true, functionCount: 3 }, 'PAYMENT_REFUND_353_GRANTS_BEFORE');
    receipt.consumerPhase = 'PAYMENT_GUARDS_PRECHECK';
    paymentGuardsBefore = JSON.parse((await sql(paymentGuardsSql)).stdout.trim());
    assert.equal(paymentGuardsBefore.functions?.length, 3, 'PAYMENT_REFUND_353_GUARD_FUNCTIONS');
    for (const name of ['jg_payment_execution_refund_guard','jg_payment_refund_effective_capacity_v1','jg_payment_correction_refund_capacity']) {
      assert.ok(paymentGuardsBefore.triggers?.some(row => row.function === name && row.enabled === 'O'), 'PAYMENT_REFUND_353_GUARD_TRIGGER');
    }
  }
  const work = fs.mkdtempSync(path.join(workDir, scope + '-'));
  const reportFile = path.join(work, 'jest.json');
  const diagnosticFile = path.join(work, 'diagnostic.json');
  const secret = () => randomBytes(32).toString('hex');
  receipt.consumerPhase = 'BUSINESS_TEST';
  receipt.stages.push(profile.stage);
  const writeSecret = profile.requiresOperatingLedgerWriteSecret ? secret() : undefined;
  if (scope === 'issue426_a01_349' || scope === 'issue426_a01_350' || scope === 'issue426_a01_352' || scope === 'issue426_a01_353' || (scope === 'issue434_349' || scope === 'issue434_352' || scope === 'issue434_353')) {
    await sql(`INSERT INTO public."OperatingLedgerWriteSecret" ("id", "secretHash")
      VALUES (1, public.crypt('${writeSecret}', public.gen_salt('bf')));`);
  }
  let postgresBefore;
  if (projectionRuntime) { try { postgresBefore = readPostgresLog(); } catch { /* diagnostic only */ } }
  const child = spawnSync(process.execPath, [path.join(api, 'node_modules/jest/bin/jest.js'),
    '--runInBand', '--runTestsByPath', file, '--json', '--outputFile', reportFile], {
    cwd: api, encoding: 'utf8', timeout: 600_000, maxBuffer: 8 * 1024 * 1024,
    env: { PATH: '/usr/local/bin:/usr/bin:/bin', HOME: workDir, TMPDIR: workDir,
      NODE_ENV: 'test', CI: 'true', DATABASE_URL: ownerUrl, [profile.orderedDatabaseKey]: database,
      [profile.enableKey]: '1',
      ...(profile.enableSettledReturn && { RUN_ISSUE435_SETTLED_RETURN: '1' }),
      ...(profile.databaseUrlKey && { [profile.databaseUrlKey]: ownerUrl }),
      ...(projectionRuntime && { ISSUE426_COMPANY_REFUND_APP_DATABASE_URL: runtimeUrl }),
      ...(diagnosticMode && { ISSUE426_ACL_DIAGNOSTIC_OUT: diagnosticFile }),
      ...(writeSecret && { OPERATING_LEDGER_DB_WRITE_SECRET: writeSecret }),
      FILE_STORAGE_DRIVER: 'local', FILE_STORAGE_ROOT: path.join(work, 'files'),
      FILE_DOWNLOAD_SECRET: secret(), JWT_ACCESS_SECRET: secret(), JWT_REFRESH_SECRET: secret(),
      APPROVAL_SMS_ENABLED: 'false', SMS_ENABLED: 'false' }
  });
  let postgresDenied;
  if (projectionRuntime) {
    try { postgresDenied = classifyPermissionLog(postgresBefore, readPostgresLog()); }
    catch { postgresDenied = 'UNAVAILABLE'; }
  }
  const { report, error: reportError } = readJestReport(reportFile, fs);
  if (diagnosticMode) {
    try {
      const data = fs.readFileSync(diagnosticFile, 'utf8');
      assert.ok(data.length < 65536);
      const result = JSON.parse(data);
      assert.ok(['PATH_COMPLETED','ATTEMPT_ERROR','OTHER_FAILURE','UNKNOWN_OBJECT','REPEATED_DENIAL','NO_DIFFERENCE','GRANT_ERROR','INVALID_DIFFERENCE'].includes(result.outcome));
      assert.ok(['OK','MISMATCH','ERROR'].includes(result.cleanup));
      assert.ok(Array.isArray(result.events) && result.events.every(({object,difference}) => Object.hasOwn(diagnosticAcl.groups,object) && Array.isArray(difference) && difference.every(column => diagnosticAcl.groups[object].includes(column))));
      receipt.companyReadDiagnostic = { outcome: result.outcome, cleanup: result.cleanup, events: result.events,
        ...(result.firstFailure && { firstFailure: { code: '42501', object: Object.hasOwn(diagnosticAcl.groups,result.firstFailure.object) ? result.firstFailure.object : 'UNKNOWN' } }) };
    } catch { receipt.companyReadDiagnostic = { outcome: 'UNAVAILABLE' }; }
  }
  const rows = report?.testResults?.[0]?.assertionResults ?? [];
  const counts = { registered: report?.numTotalTests, passed: report?.numPassedTests,
    skipped: report?.numPendingTests, processExit: child.status };
  receipt.suite = { ...counts, titles: rows.map(row => ({ title: row.title, status: row.status })),
    complete: child.status === 0 && !child.error && !child.signal && report?.success === true &&
      report?.testResults?.length === 1 && report.testResults[0].name === path.join(api, file) &&
      counts.registered === titles.length && counts.passed === titles.length && counts.skipped === 0 &&
      rows.length === titles.length && rows.every((row, index) => row.title === titles[index] && row.status === 'passed') };
  captureFailure = () => {
    if (reportError) receipt.suite.reportError = reportError;
    if (postgresDenied) receipt.suite.postgresDeniedObject = postgresDenied;
    const firstFailed = rows.find(row => row.status === 'failed');
    if (!firstFailed && !receipt.suite.complete) receipt.suite.firstFailure = classifySuiteFailure(report, child, file);
    if (firstFailed) {
      receipt.suite.firstFailure = summarizeFirstFailure(file, firstFailed,
        scope === 'issue418_recognized_dedup_349' || scope === 'issue418_recognized_dedup_350' || scope === 'issue418_recognized_dedup_353' || (scope === 'issue434_349' || scope === 'issue434_352' || scope === 'issue434_353'));
      if ((scope === 'issue434_349' || scope === 'issue434_352' || scope === 'issue434_353')) {
        const { failureMessages = [] } = firstFailed;
        const review = failureMessages.join('\n').match(
          /\bISSUE434_APPROVAL_DUTY_([0-3])_HTTP_([1-5]\d{2})_(LEDGER_NOT_ACTIVE|COMPANY_NOT_PARTICIPATING|OTHER)\b/u);
        if (review) Object.assign(receipt.suite.firstFailure, {
          approvalDutyIndex: Number(review[1]), expectedStatus: 201, receivedStatus: Number(review[2]), reason: review[3]
        });
      }
    }
    if (scope === 'issue404' || scope === 'issue404_349' || scope === 'issue404_350' || scope === 'issue404_353') {
      const failedCases = rows.slice(0, titles.length).flatMap((row, index) =>
        row.status === 'failed' ? [{ index, ...summarizeFirstFailure(file, row, true) }] : []);
      if (failedCases.length) receipt.suite.failedCases = failedCases;
    }
  };
  };
  const doCleanup = async () => {
  if (payment353) {
    const checks = [];
    if (projectionRuntime && transferFunctionBefore) checks.push(['transfer_function_restore', async () => {
      if (transferFunctionGrantAttempted) await sql(`REVOKE EXECUTE ON FUNCTION ${transferFunctionSignature} FROM jg_task01_runtime;`);
      assert.deepEqual(JSON.parse((await sql(transferFunctionSql)).stdout.trim()), transferFunctionBefore, 'ISSUE426_TRANSFER_FUNCTION_RESTORED');
      receipt.companyTransferFunctionAclRestored = true;
    }]);
    if (projectionRuntime && runtimeGrantAttempted) {
      checks.push(['runtime_revoke', async () => {
        await sql(`REVOKE EXECUTE ON FUNCTION public.jg_read_payment_refund_capacity_v1(text,text),
          public.jg_read_payment_projection_corrections_v1(text,text[],timestamptz),
          public.jg_find_payment_projection_correction_executions_v1(text,timestamptz,text,integer) FROM jg_task01_runtime;`);
      }]);
      checks.push(['runtime_restored', async () => {
        const runtimeSql = paymentGrantsSql.replaceAll('jg_payment_refund_353_runtime', 'jg_task01_runtime');
        assert.deepEqual(JSON.parse((await sql(runtimeSql)).stdout.trim()), projectionRuntimeBefore, 'ISSUE426_RUNTIME_RESTORED');
        receipt.companyRefundRuntime = { role: 'jg_task01_runtime', snapshotColumnsDenied: true, temporaryGrantsRestored: true };
      }]);
    }
    if (diagnosticMode && diagnosticAclBefore) checks.push(['diagnostic_column_acl_restore', async () => {
      for (const object of Object.keys(diagnosticAcl.groups)) {
        const command = diagnosticAcl.command(diagnosticAclBefore,object,'REVOKE');
        if (command.sql) await sql(command.sql);
      }
      const restored = JSON.parse((await sql(`SELECT coalesce(json_agg(q),'[]'::json) FROM (${diagnosticAcl.snapshotSql}) q;`)).stdout.trim());
      diagnosticAcl.validate(restored);
      assert.deepEqual(restored,diagnosticAclBefore,'ISSUE426_DIAGNOSTIC_ACL_RESTORED');
      receipt.companyDiagnosticAclRestored = true;
    }]);
    if (projectionRuntime && companyAclBefore) checks.push(['runtime_column_acl_restore', async () => {
      const revokeSql = companyAcl.commands(companyAclBefore, 'REVOKE');
      if (revokeSql) await sql(revokeSql);
      const restored = JSON.parse((await sql(companyAcl.snapshotSql)).stdout.trim());
      companyAcl.validateSnapshot(restored);
      assert.deepEqual(restored, companyAclBefore, 'ISSUE426_READ_ACL_RESTORED');
      receipt.companyRuntimeColumnAclRestored = true;
    }]);
    if (restrictedRoleMayExist) checks.push(['restricted_grants', async () => {
      assert.deepEqual(JSON.parse((await sql(paymentGrantsSql)).stdout.trim()), paymentGrantsBefore, 'PAYMENT_REFUND_353_GRANTS_AFTER');
    }]);
    checks.push(['guards', async () => {
      assert.deepEqual(JSON.parse((await sql(paymentGuardsSql)).stdout.trim()), paymentGuardsBefore, 'PAYMENT_REFUND_353_GUARDS_AFTER');
      receipt.paymentRefundGuardsAfterBusiness = true;
    }]);
    if (restrictedRoleMayExist) checks.push(['restricted_revoke', async () => {
      await sql(`REVOKE EXECUTE ON FUNCTION public.jg_read_payment_refund_capacity_v1(text,text),
        public.jg_read_payment_projection_corrections_v1(text,text[],timestamptz),
        public.jg_find_payment_projection_correction_executions_v1(text,timestamptz,text,integer)
        FROM jg_payment_refund_353_runtime;`);
    }]);
    if (restrictedRoleMayExist) checks.push(['restricted_revoked', async () => {
      assert.deepEqual(JSON.parse((await sql(paymentGrantsSql)).stdout.trim()),
        { restricted: true, functionCount: 0 }, 'PAYMENT_REFUND_353_GRANTS_REVOKED');
      receipt.paymentRefundRestrictedGrants = ledgerProfile.grantsSha256;
    }]);
    if (restrictedRoleMayExist) checks.push(['role_cleanup', async () => {
      await sql('DROP OWNED BY jg_payment_refund_353_runtime; DROP ROLE jg_payment_refund_353_runtime;');
      receipt.paymentRefundRoleRemoved = true;
    }]);
    await runPostBusinessChecks(receipt, checks, captureFailure);
  } else {
    captureFailure();
  }
  };
  if (payment353) await runGuardedConsumer(receipt, doBusiness, doCleanup);
  else { await doBusiness(); await doCleanup(); }
}

async function main() {
  assert.equal(process.argv.length, 3);
  assert.notEqual(process.getuid(), 0);
  assert.equal(process.env.DATABASE_URL, undefined);
  assert.equal(combined, Boolean(profile.requiredMigrationCount), 'ISSUE_ORDERED_MIGRATION_SCOPE');
  assert.equal(precision, profile.requiredMigrationCount === 349, 'ISSUE_ORDERED_PRECISION_SCOPE');
  assert.equal(signed, profile.requiredMigrationCount === 350, 'ISSUE_ORDERED_SIGNED_SCOPE');
  assert.equal(company, profile.requiredMigrationCount === 352, 'ISSUE_ORDERED_COMPANY_SCOPE');
  assert.equal(payment353, profile.requiredMigrationCount === 353, 'ISSUE_ORDERED_PAYMENT_SCOPE');
  ledgerProfile.assertSource(source, final);
  if (combined) {
    const required = source.tails[profile.requiredMigrationCount - 296];
    assert.equal(required?.name, profile.requiredTerminalMigration);
    assert.equal(required?.sha256, profile.requiredTerminalMigrationSha256);
  }
  assert.equal(sha256(fs.readFileSync(path.join(root, 'installer.cjs'))), ledgerProfile.installerSha256);
  assert.equal(sha256(fs.readFileSync(path.join(api, file))),
    profile.fixtureDigest ?? profile.sourceDigest);
  const baseline = require(path.join(api, 'prisma/migration-baseline.cjs'));
  if (combined) ledgerProfile.assertRuntimeBaseline(baseline);
  else {
    const schema = baseline.loadCanonicalMigrationBaseline();
    assert.equal(schema.expectedDirectoryCount, 334);
    assert.equal(schema.terminalMigration, historical.terminal.name);
    assert.equal(schema.terminalMigrationChecksum, historical.terminal.sha256);
  }
  receipt.input = admitSource(root, root + '/source/services/api/prisma', root + '/source-seal.txt');
  const material = { sourceTree: source.sourceTree, migrations: path.join(api, 'prisma/migrations'), tails: source.tails };
  if (payment353) {
    await withCombinedPaymentRefund353(receipt, consume, { ...source, ...material });
    assert.ok(!receipt.consumerFailure && !receipt.consumerCleanupFailure, 'ISSUE_ORDERED_CONSUMER_FAILED');
    assert.ok(receipt.postBusinessChecks?.length > 0 && receipt.postBusinessChecks.every(item => item.status === 'passed'), 'ISSUE_ORDERED_POST_BUSINESS_CHECK_FAILED');
    if (scope === 'issue426_company_refund_353' || scope === 'issue426_company_refund_diagnostic_353' || scope === 'issue426_legacy_projection_353') assert.equal(receipt.companyRuntimeColumnAclRestored, true, 'ISSUE426_READ_ACL_RESTORED');
    if (scope === 'issue426_company_refund_353' || scope === 'issue426_company_refund_diagnostic_353' || scope === 'issue426_legacy_projection_353') assert.equal(receipt.companyTransferFunctionAclRestored, true, 'ISSUE426_TRANSFER_FUNCTION_RESTORED');
    if (scope === 'issue426_company_refund_diagnostic_353') assert.equal(receipt.companyDiagnosticAclRestored, true, 'ISSUE426_DIAGNOSTIC_ACL_RESTORED');
    if (scope === 'issue426_company_refund_diagnostic_353') {
      assert.equal(receipt.companyReadDiagnostic?.outcome, 'PATH_COMPLETED', 'ISSUE426_DIAGNOSTIC_INCOMPLETE');
      assert.equal(receipt.companyReadDiagnostic?.cleanup, 'OK', 'ISSUE426_DIAGNOSTIC_CLEANUP');
    }
    ledgerProfile.assertInstallation(receipt, source);
  } else if (company) {
    await withCombinedCompanyHistory352(receipt, consume, { ...source, ...material });
    ledgerProfile.assertInstallation(receipt, source);
  } else if (signed) {
    await withCombinedSignedSettlement350(receipt, consume, { ...source, ...material });
    ledgerProfile.assertInstallation(receipt, source);
  } else if (precision) {
    await withCombinedExpenseWitness349(receipt, consume, { ...source, ...material });
  } else if (combined) {
    await withCombinedExpenseWitness(receipt, consume, material, ledgerProfile.count);
  } else {
    await withCombined334HistoricalSettlement(receipt, consume, material);
  }
  if (precisionProfile) assert.equal(receipt.expenseWitnessPrecisionCatalogAfterBusiness, true);
  if (combined) assert.equal(receipt.expenseWitnessCatalogAfterBusiness, true);
  assert.equal(receipt.combinedAfterBusiness.count, source.migrationCount);
  assert.equal(receipt.combinedAfterBusiness.ledgerSha256, source.ledgerSha256);
  assert.equal(receipt.combinedAfterBusiness.sameIdentity, true);
  assert.equal(receipt.combinedAfterBusiness.exactB7, true);
  assert.equal(receipt.multiWitnessCatalogAfterBusiness, true);
  assert.equal(receipt.historicalTakeoverCatalogAfterBusiness, true);
  assert.equal(receipt.historicalSettlementCatalogAfterBusiness, true);
  assert.equal(receipt.cleanup, 'POSTMASTER_STOPPED_TMPFS_REMOVED_BY_CONTAINER_EXIT');
  assert.equal(receipt.suite?.complete, true, 'ISSUE_ORDERED_ORIGINAL_COVERAGE');
  receipt.status = purpose + '_PASSED';
}
main().catch(error => {
  receipt.failure = { stage: receipt.stages.at(-1),
    code: /^[A-Z0-9_]+$/u.test(error.message) ? error.message : 'ISSUE_ORDERED_FAILED',
    sqlstate: error.sqlstate, prismaCode: error.prismaCode };
  process.exitCode = 1;
}).finally(() => process.stdout.write(JSON.stringify(receipt) + '\n'));
