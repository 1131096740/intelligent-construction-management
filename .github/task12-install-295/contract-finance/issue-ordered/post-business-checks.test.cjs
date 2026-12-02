'use strict';
const assert = require('node:assert/strict');
const test = require('node:test');
const { orderedFundCatalogs, assertOrderedFundCatalogs, assertOrderedHistoryPostchecks, orderedHistoryCatalogSql, orderedB7Sql, orderedB7Sql354, orderedIssue417Sources, orderedOutsideWitness289, orderedA28Sources, multiWitnessCatalogForOwner, paymentRuntimeRevokeSql, paymentRoleRevokeSql, paymentGrantsSql, assertOrderedInstallerPostchecks, orderedSuiteComplete, readJestReport, classifySuiteFailure, classifyRaceDiagnostic, classifyPermissionText, classifyPermissionLog, runPostBusinessChecks, runGuardedConsumer } = require('./post-business-checks.cjs');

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
  const sql = paymentGrantsSql;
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

test('ordered suite requires the complete unchanged title list and no skipped cases', () => {
  const report = { success: true, numTotalTests: 2, numPassedTests: 2, numPendingTests: 0,
    testResults: [{ name: '/fixture.spec.ts', assertionResults: [
      { title: 'first', status: 'passed' }, { title: 'second', status: 'passed' }
    ] }] };
  const child = { status: 0 };
  assert.equal(orderedSuiteComplete(report, child, '/fixture.spec.ts', ['first', 'second']), true);
  assert.equal(orderedSuiteComplete(report, child, '/fixture.spec.ts', ['first']), false);
  assert.equal(orderedSuiteComplete({ ...report, numPendingTests: 1 }, child, '/fixture.spec.ts', ['first', 'second']), false);
  assert.equal(orderedSuiteComplete(report, { status: 1 }, '/fixture.spec.ts', ['first', 'second']), false);
  assert.equal(orderedSuiteComplete(report, child, '/other.spec.ts', ['first', 'second']), false);
});

test('installer postchecks reject missing protected catalog, B7, identity and ledger evidence', () => {
  const source = { migrationCount: 353, ledgerSha256: 'fixture' };
  const receipt = { expenseWitnessPrecisionCatalogAfterBusiness: true, expenseWitnessCatalogAfterBusiness: true,
    combinedAfterBusiness: { count: 353, ledgerSha256: 'fixture', sameIdentity: true, exactB7: true },
    multiWitnessCatalogAfterBusiness: true, historicalTakeoverCatalogAfterBusiness: true,
    historicalSettlementCatalogAfterBusiness: true, cleanup: 'POSTMASTER_STOPPED_TMPFS_REMOVED_BY_CONTAINER_EXIT',
    suite: { complete: true } };
  assert.doesNotThrow(() => assertOrderedInstallerPostchecks(receipt, source, { combined: true, precisionProfile: true }));
  for (const key of ['exactB7', 'sameIdentity', 'ledgerSha256']) {
    assert.throws(() => assertOrderedInstallerPostchecks({ ...receipt, combinedAfterBusiness: { ...receipt.combinedAfterBusiness, [key]: false } }, source, { combined: true, precisionProfile: true }));
  }
  for (const key of ['multiWitnessCatalogAfterBusiness', 'historicalTakeoverCatalogAfterBusiness', 'historicalSettlementCatalogAfterBusiness', 'expenseWitnessCatalogAfterBusiness', 'expenseWitnessPrecisionCatalogAfterBusiness']) {
    assert.throws(() => assertOrderedInstallerPostchecks({ ...receipt, [key]: false }, source, { combined: true, precisionProfile: true }));
  }
});

test('refund role and application role revoke their respective function privileges', () => {
  assert.match(paymentRoleRevokeSql, /FROM jg_payment_refund_353_runtime;$/u);
  assert.match(paymentRuntimeRevokeSql, /FROM jg_task01_runtime;$/u);
  assert.equal(paymentRoleRevokeSql.replace('jg_payment_refund_353_runtime', 'jg_task01_runtime').replace(/\s+/gu, ' '), paymentRuntimeRevokeSql.replace(/\s+/gu, ' '));
});

test('multi-witness owner adaptation changes only the original owner comparisons', () => {
  const original = require('../common/multi-witness.cjs').catalogSql;
  const adapted = multiWitnessCatalogForOwner('12345');
  assert.equal(adapted.replace('r.relowner=12345', 'r.relowner=10').replaceAll('acl.grantee<>12345', 'acl.grantee<>10'), original);
  assert.throws(() => multiWitnessCatalogForOwner('10; SELECT 1'));
});

test('B7 query is taken from fixed original installer and retains owner and guard checks', () => {
  const sql = orderedB7Sql();
  assert.match(sql, /^SELECT jsonb_build_object\(/u);
  for (const field of ['upward','tls','a08VoucherOwnerOnly','registeredVoucherScopeClosed','registeredVoucherReadScopeClosed','procurementArchiveScopeClosed','legacyExpenseScopeClosed','projectArchiveExactSuccessor','projectDraftScopeClosed','projectLegacyReviewClosed']) assert.ok(sql.includes("'" + field + "'"), field);
  assert.match(sql, /current_user::regrole::oid/u);
  assert.doesNotMatch(sql, /\$\{/u);
});

test('354 B7 keeps private table guards and restricts payment permissions to the bound app', () => {
  const old = orderedB7Sql(), sql = orderedB7Sql354();
  for (const key of ['procurementArchiveScopeClosed','legacyExpenseScopeClosed','projectDraftScopeClosed','projectLegacyReviewClosed']) {
    const tail = q => q.slice(q.indexOf("'" + key + "'"));
    assert.equal(tail(sql).slice(0, tail(sql).indexOf('),')), tail(old).slice(0, tail(old).indexOf('),')));
  }
  for (const table of ['jg_a08_direct_original_voucher_binding_v1', 'jg_registered_payment_voucher_check_binding_v1']) {
    assert.ok(sql.includes("c.oid='public." + table + "'::regclass AND c.relowner=current_user::regrole::oid"));
    assert.ok(!old.includes("c.oid='public." + table + "'::regclass AND c.relowner=current_user::regrole::oid"));
  }
  assert.equal((sql.match(/aclexplode\(col\.attacl\)/gu) || []).length, 2);
  assert.doesNotMatch(old, /aclexplode\(col\.attacl\)/u);
  assert.match(sql, /"applicationRoleOid" FROM public\.jg_contract_direct_upward_closure_v2 WHERE "protocolVersion"=2/u);
  assert.match(sql, /count\(\*\)=2 AND bool_and\(a\.grantee IN/u);
  assert.doesNotMatch(sql, /57d394ea66ab184740cb085f24cba133111c1f853ab07a168c108cba5445db82/u);
  assert.match(old, /57d394ea66ab184740cb085f24cba133111c1f853ab07a168c108cba5445db82/u);
});

test('issue417 synthetic sources preserve original business and race checks', () => {
  const value=orderedIssue417Sources({ownerName:'fixture_owner',database:'rehearsal'});
  assert.match(value.race, /migrationCount === 354/u);
  for (const token of ['REPEATABLE READ', '40001', 'ISSUE417_RACE_DISTINCT_SESSIONS', 'ISSUE417_RACE_FIXTURE_CLEANUP', '924effc588fe48f9f4e63bd5187c2eb6a1a48b35d1749d699fccc4135ddaaecd']) assert.ok(value.race.includes(token), token);
  for (const token of ['160015', 'ISSUE417_EXACT_FORWARD_DATABASE', 'sslaccept', 'sslcert', 'ISSUE417_EXACT_FORWARD_RUN_ID']) assert.ok(value.spec.includes(token), token);
  assert.throws(()=>orderedIssue417Sources({ownerName:'owner;DROP',database:'rehearsal'}));
  assert.throws(()=>orderedIssue417Sources({ownerName:'fixture_owner',database:'production'}));
});

test('289 outside witness retains original assertion and candidate postimages', () => {
  const migration288=require('node:fs').readFileSync(require('node:path').join(__dirname,'../../../../services/api/prisma/migrations/20261118235900_contract_outside_original_pair_voucher_check/migration.sql'),'utf8');
  const resulting288=new Map(Array.from(migration288.matchAll(/^\s*\('(public\.jg_[a-z0-9_]+\(\))',\s*'[a-f0-9]{64}',\s*'([a-f0-9]{64})',/gm),row=>[row[1],row[2]]));
  const witness288=orderedOutsideWitness289('prefix288').sql;
  const observed288=new Map(Array.from(witness288.matchAll(/to_regprocedure\('([^']+)'\)(?:\s*::\w+)?\s*,\s*'([0-9a-f]{64})'/g),row=>[row[1],row[2]]));
  assert.equal(resulting288.size,4);
  assert.deepEqual(observed288,resulting288);
  const result=orderedOutsideWitness289();
  for(const digest of ['a90189d9789c53eab90eeb7f95f36acc1a25c76665ae037b10746ac7dc508977','8f8d4395e0d01cec65a3bc7db9b94380e86880903d02ad02a19e05ba15a35959','deee5013edcc1d652faa1d1051cfc36a5fca3f975b993fae52a069c5486e4c06','30d0ba55bb974923629f652d55b12ddfe53735a6bebaa69132b1ae0044ad467c']) assert.ok(result.sql.includes(digest));
  const good={upward:true,tls:true,exactPostimage:true,outsidePairScopeClosed:true,outsideArchiveEvidenceBound:true};
  assert.doesNotThrow(()=>result.assert(good));
  for(const key of Object.keys(good)) assert.throws(()=>result.assert({...good,[key]:false}),/OUTSIDE_289_CATALOG_WITNESS/u);
  assert.throws(()=>result.assert({...good,extra:true}),/OUTSIDE_289_CATALOG_WITNESS/u);
  const final=orderedOutsideWitness289('final354');final.assert(good);
  for(const key of Object.keys(good)) assert.throws(()=>final.assert({...good,[key]:false}),/OUTSIDE_289_CATALOG_WITNESS/u);
  const digest=sql=>[...sql.matchAll(/'([a-f0-9]{64})'/gu)].map(x=>x[1]);
  const before=digest(result.sql),after=digest(final.sql);
  assert.equal(before.length,after.length);
  assert.equal(before.filter((value,index)=>value!==after[index]).length,4);
  assert.throws(()=>orderedOutsideWitness289('other'),/ORDERED_OUTSIDE_SCOPE/u);
});

test('A28 synthetic sources bind original three-case test and qualification to fixed target', () => {
  const result=orderedA28Sources({ownerName:'fixture_owner',database:'rehearsal'});
  for(const token of ['RUN_CONTRACT_TAKEOVER_A28_PG16','a28-continuation','sslmode','sslaccept','sslcert','由实际岗位接管并继续办理']) {
    if(token==='a28-continuation')continue;assert.ok(result.spec.includes(token),token);
  }
  for(const token of ['NOSUPERUSER','NOCREATEROLE','NOINHERIT','CONNECTION LIMIT 3','jg_a28_synthetic_cleanup_v1','DROP ROLE','JG_A28_SYNTHETIC_RUN'])assert.ok(result.qualification.includes(token),token);
  assert.throws(()=>orderedA28Sources({ownerName:'owner;DROP',database:'rehearsal'}));
  assert.throws(()=>orderedA28Sources({ownerName:'fixture_owner',database:'production'}));
});

test('history and expense queries preserve the pinned original SQL', () => {
  const queries = orderedHistoryCatalogSql();
  for (const [key, file] of Object.entries({takeover:'historical-takeover-333-profile.cjs', settlement:'historical-settlement-334-profile.cjs', expense:'expense-witness-346-profile.cjs', signed:'signed-settlement-350-profile.cjs'}))
    assert.equal(queries[key], require('../' + file).catalogSql);
  assert.equal(Object.isFrozen(queries), true);
});

test('history postchecks retain the intermediate expense baseline and signed catalog', () => {
  const validatorBody = 'a'.repeat(64), expense346 = {costValidator:{body:'b'.repeat(64)}, guards:{}};
  const expense = {...expense346, costValidator:{body:validatorBody}}, signed = {historical:{guard:true}};
  const before = {takeover:{constraint:true}, signed}, after = {takeover:{constraint:true}, settlement:signed.historical, expense, signed};
  assert.doesNotThrow(() => assertOrderedHistoryPostchecks({before,after,expense346,validatorBody}));
  assert.throws(() => assertOrderedHistoryPostchecks({before,after:{...after, expense:expense346},expense346,validatorBody}));
  assert.throws(() => assertOrderedHistoryPostchecks({before,after:{...after, settlement:{}},expense346,validatorBody}));
  assert.throws(() => assertOrderedHistoryPostchecks({before,after,expense346,validatorBody:'wrong'}));
});

test('fund catalog owner binding preserves bootstrap and unchanged permissions checks', () => {
  const original = orderedFundCatalogs('10'), changed = orderedFundCatalogs('12345');
  assert.match(changed.balance, /rolsuper AND oid<>10/u);
  assert.match(changed.balance, /r.oid<>12345/u);
  assert.equal(changed.balance.replace('relowner=12345','relowner=10').replace(' AND r.oid<>12345',''), require('../common/successor.cjs').catalogSql);
  assert.equal(changed.payout.replace('p.proowner=12345','p.proowner=10').replace('a.grantee<>12345','a.grantee<>10'), original.payout);
  assert.equal(changed.notice.replace('relowner=12345','relowner=10').replaceAll('p.proowner=12345','p.proowner=10').replaceAll('acl.grantee<>12345','acl.grantee<>10'), original.notice);
  assert.throws(() => orderedFundCatalogs('0'));
  const balance = Object.fromEntries(require('../common/successor.cjs').catalogFields.map(k => [k,true]));
  const before = {balance,payout:{exactFunction:true,fixtureRolesAbsent:true,scopeEmpty:true},notice:{keyUnprovisioned:true,ownership:true,restrictedLock:true,restrictedTrigger:true,workerAbsent:true}};
  assert.doesNotThrow(() => assertOrderedFundCatalogs(before,structuredClone(before)));
  assert.throws(() => assertOrderedFundCatalogs(before,{...before,payout:{...before.payout,scopeEmpty:false}}));
});

test('fund v7 binds the original full suite and exact historical fixtures', () => {
  const {orderedFundV7Sources} = require('./post-business-checks.cjs');
  const {execFileSync} = require('node:child_process');
  const head = execFileSync('git',['rev-parse','HEAD'],{encoding:'utf8'}).trim();
  const source = orderedFundV7Sources(head);
  assert.equal(source.count,26);
  assert.equal(source.suite,'src/fund-execution/fund-execution-service.pg.spec.ts');
  assert.deepEqual(Object.keys(source.fixtures).sort(),[
    'fund-execution-selection-options.pre-cutover.fixture.ts',
    'fund-execution.pre-cutover.fixture.ts'
  ]);
  assert.throws(() => orderedFundV7Sources('invalid'));
  assert.throws(() => orderedFundV7Sources('0'.repeat(40)));
});

test('fund v7 requires the complete suite and two-session real deadlock log', () => {
  const {assertOrderedFundV7Result} = require('./post-business-checks.cjs');
  const report = {success:true,numTotalTestSuites:1,numPassedTestSuites:1,numTotalTests:26,numPassedTests:26,numPendingTests:0};
  const log = 'before\nNATIVE_TASK16 [1] 40P01 ERROR:  40P01: deadlock detected\nNATIVE_TASK16 [1] 40P01 DETAIL:  Process 1 waits for x; blocked by process 2.\nProcess 2 waits for y; blocked by process 1.\n';
  const child = {status:0};
  assert.doesNotThrow(()=>assertOrderedFundV7Result('before\n',log,report,child));
  assert.throws(()=>assertOrderedFundV7Result('missing',log,report,child));
  assert.throws(()=>assertOrderedFundV7Result('before\n',log.replace('Process 2','Process 1'),report,child));
  assert.throws(()=>assertOrderedFundV7Result('before\n','before\nNATIVE_TASK16 [1] 40P01 ERROR:  40P01: deadlock detected\nNATIVE_TASK16 [2] 00000 LOG: unrelated\nProcess 1 waits for x; blocked by process 2.\nProcess 2 waits for y; blocked by process 1.\n',report,child));
  assert.throws(()=>assertOrderedFundV7Result('before\n',log.replace('blocked by process 1.','blocked by process 3.'),report,child));
  assert.throws(()=>assertOrderedFundV7Result('before\n',log.replace('[1] 40P01 DETAIL:', '[2] 40P01 DETAIL:'),report,child));
  assert.throws(()=>assertOrderedFundV7Result('before\n',log,{...report,numPendingTests:1},child));
  assert.throws(()=>assertOrderedFundV7Result('before\n',log,report,{status:1}));
});

test('354 profile pins every candidate ledger prefix to actual migration files',()=>{
 const fs=require('node:fs'),path=require('node:path'),{createHash}=require('node:crypto');
 const {prefixes,assertPrefix,assertDigest,assertSource,assertInstallation}=require('../voucher-354-profile.cjs');
 const root=path.resolve(__dirname,'../../../../services/api/prisma/migrations');
 const names=fs.readdirSync(root).filter(n=>/^\d{14}_[a-z0-9_]+$/u.test(n)).sort();
 assert.equal(names.length,354);
 const rows=names.map(name=>({name,sha256:createHash('sha256').update(fs.readFileSync(path.join(root,name,'migration.sql'))).digest('hex'),finished:true,rolledBack:false}));
 assert.deepEqual(Object.keys(prefixes).map(Number),Array.from({length:63},(_,i)=>i+292));
 for(let n=292;n<=354;n++){
  const prefix=rows.slice(0,n);assertPrefix(n,prefix);
  assertDigest(n,prefixes[n]);assert.throws(()=>assertDigest(n,'0'.repeat(64)));
  const altered=prefix.map(row=>({...row}));altered[n-1].sha256='0'.repeat(64);
  assert.throws(()=>assertPrefix(n,altered),/VOUCHER_354_PREFIX_DIGEST/u);
 }
 const source={mode:'voucher-354',sourceSha:'a'.repeat(40),sourceTree:'b'.repeat(40),migrationCount:354,
  ledgerSha256:prefixes[354],verifiedUnchangedPrefixCount:203,
  historicalBaseCommit:'37da07d23d38f55ab7395d0ca7667cba4fa7524d',
  historicalBaseLedgerSha256:require('../payment-refund-353-profile.cjs').ledgerSha256,
  predecessor:{migrationCount:295,ledgerSha256:prefixes[295],tails:rows.slice(292,295)},tails:rows.slice(295),ledger:rows};
 for(const n of [330,331,332,333,334,346,349,350,352,353])source['predecessor'+n]={migrationCount:n,ledgerSha256:prefixes[n]};
 assertSource(source,source.sourceSha);
 for(let i=0;i<354;i++){
  const altered=structuredClone(source);altered.ledger[i].sha256='0'.repeat(64);
  assert.throws(()=>assertSource(altered,source.sourceSha));
 }
 assert.throws(()=>assertSource({...source,sourceSha:'c'.repeat(40)},source.sourceSha));
 const forward=(n,start)=>({count:n,ledgerSha256:prefixes[n],sameIdentity:true,sourceTree:source.sourceTree,tails:rows.slice(start,n).map(({name,sha256})=>({name,sha256}))});
 const receipt={sourceSha:source.sourceSha,companyHistoryForward:forward(352,350),paymentRefundForward:forward(353,352),voucher354Forward:forward(354,353),
  paymentRefundRestrictedGrants:'76755070eb7cfdcca7eccb8f4595a3185bb703eb8d0cdea2dce79a9261b83a6f',
  companyReturnBranchPreserved:true,paymentRefundGuardsAfterBusiness:true,paymentRefundRoleRemoved:true,voucher354CashPreserved:true,
  voucher354B7AfterBusiness:true,signedSettlementCatalogAfterBusiness:true,
  combinedAfterBusiness:{count:354,ledgerSha256:prefixes[354],sameIdentity:true,exactB7:true},business:'CALLBACK_COMPLETED',cleanup:'POSTMASTER_STOPPED_TMPFS_REMOVED_BY_CONTAINER_EXIT'};
 assertInstallation(receipt,source);
 for(const key of ['companyReturnBranchPreserved','paymentRefundGuardsAfterBusiness','paymentRefundRoleRemoved','voucher354CashPreserved','voucher354B7AfterBusiness','signedSettlementCatalogAfterBusiness'])
  assert.throws(()=>assertInstallation({...receipt,[key]:false},source));
 assert.throws(()=>assertInstallation({...receipt,voucher354Forward:forward(353,352)},source));
 assert.throws(()=>assertInstallation({...receipt,cleanup:'UNKNOWN'},source));
});

test('354 payment installer stages the fixed 353 fixtures with candidate source and postchecks', t=>{
 const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),cp=require('node:child_process');
 const root=path.resolve(__dirname,'../../../..'),base=fs.mkdtempSync(path.join(os.tmpdir(),'jg-payment354-stage-'));
 t.after(()=>fs.rmSync(base,{recursive:true,force:true}));
 for(const [name,mode] of [['old','--payment-refund-353'],['candidate','--voucher-354']]){
  const dest=path.join(base,name);fs.mkdirSync(dest);
  cp.execFileSync('python3',[path.join(root,'.github/task12-install-295/contract-finance/stage-payment-execution.py'),
   path.join(root,'.github/task12-install-290/payment'),path.join(root,'.github/task12-install-295/contract-finance/common'),dest,mode],{cwd:root,stdio:'pipe'});
 }
 for(const name of ['seed-readback.sql','task12-owned-280.test-support.ts','paid/payment-retained-ci.cjs','other/payment-retained-ci.cjs'])
  assert.deepEqual(fs.readFileSync(path.join(base,'candidate',name)),fs.readFileSync(path.join(base,'old',name)));
 for(const name of ['fresh.cjs','valid.cjs']){
  const original=fs.readFileSync(path.join(base,'old',name),'utf8'),adapted=fs.readFileSync(path.join(base,'candidate',name),'utf8');
  let businessFixture=adapted;
  if(name==='fresh.cjs'){
   const ownerPredicate=/WHERE r\.oid=[^\n]+? AND d\.datname=current_database\(\)/u;
   const [restrictedOwner]=adapted.match(ownerPredicate);
   assert.match(restrictedOwner,/r\.oid=current_user::regrole::oid AND r\.oid<>10/u);
   assert.match(restrictedOwner,/NOT \(r\.rolsuper /u);
   businessFixture=adapted.replace(restrictedOwner,original.match(ownerPredicate)[0]);
  }
  assert.equal(businessFixture,original.replace("const expenseWitness=source.mode==='payment-refund-353' ?", "const expenseWitness=source.mode==='voucher-354' ? require('./payment-execution-354.cjs') : source.mode==='payment-refund-353' ?")
   .replace("const count=expenseWitness?(source.mode==='payment-refund-353'?353:","const count=expenseWitness?(source.mode==='voucher-354'?354:source.mode==='payment-refund-353'?353:"));
 }
 const specOriginal=fs.readFileSync(path.join(base,'old/payment-execution-concurrency.spec.ts'),'utf8');
 assert.equal(fs.readFileSync(path.join(base,'candidate/payment-execution-concurrency.spec.ts'),'utf8'),specOriginal.replace('["332", "334", "346", "349", "350", "352", "353"].includes','["332", "334", "346", "349", "350", "352", "353", "354"].includes'));
 const ledgerSupport=fs.readFileSync(path.join(base,'candidate/contract-finance-owned.test-support.ts'),'utf8');
 assert.match(ledgerSupport,/configured !== "354"/u);assert.match(ledgerSupport,/count === 354/u);
 const candidate=fs.readFileSync(path.join(base,'candidate/installer.cjs'),'utf8');
 assert.match(candidate,/assertInstallerInputs\(historical,product,seal,candidate,candidate\.sourceSha\)/u);
 assert.match(candidate,/plan\.migrationSource \|\| plan\.historical/u);
 assert.match(candidate,/VOUCHER_354_RUNTIME_SOURCE/u);
 assert.doesNotMatch(candidate,/VOUCHER_354_FORWARD_NOT_ADMITTED/u);
 assert.ok(candidate.includes(JSON.stringify(orderedB7Sql354())));
 assert.match(candidate,/candidate354 && qualifiedLedger\.length===354/u);
 assert.match(candidate,/equal\(await jsonSql\(voucher354B7Sql\),voucher354B7\) && equal\(voucher354B7,expectedFinal\)/u);
 const manifest=require('../../../../services/api/prisma/production-migration-source.json');
 const rows=manifest.migrations.map(({name,sha256})=>({name,sha256,finished:true,rolledBack:false}));
 for(const n of [280,281,282,283,284,285,286,287,288,289,290,291,329,330,331]){
  const digest=require('node:crypto').createHash('sha256').update(JSON.stringify(rows.slice(0,n))).digest('hex');
  assert.ok(candidate.includes(digest),`candidate milestone ${n}`);
 }
 cp.execFileSync(process.execPath,['--check',path.join(base,'candidate/installer.cjs')]);
 const installed=require(path.join(base,'candidate/installer.cjs'));
 const payment354=require(path.join(base,'candidate/payment-execution-354.cjs'));
 const payment353=require(path.join(root,'.github/task12-install-295/contract-finance/payment-execution-353.cjs'));
 assert.equal(payment354.catalogSql,payment353.catalogSql);
 assert.throws(()=>payment354.assertCatalog({}));
 const finance=fs.readFileSync(path.join(base,'candidate/finance-adjacent-entry-354.cjs'),'utf8');
 assert.match(finance,/voucher\?354:paymentRefund\?353/u);
 assert.match(finance,/withCombinedVoucher354\(receipt,consume,\{\.\.\.source,\.\.\.material\}\)/u);
 assert.match(finance,/withPaymentRefund353\(context,receipt,expenseProfile,business\)/u);
 cp.execFileSync(process.execPath,['--check',path.join(base,'candidate/finance-adjacent-entry-354.cjs')]);
 const issueEntry=fs.readFileSync(path.join(base,'candidate/issue-ordered-entry-354.cjs'),'utf8');
 assert.match(issueEntry,/withCombinedVoucher354\(receipt, consume, \{ \.\.\.source, \.\.\.material \}\)/u);
 assert.match(issueEntry,/runGuardedConsumer\(receipt, doBusiness, doCleanup\)/u);
 assert.match(issueEntry,/assertOrderedInstallerPostchecks\(receipt, source, \{ combined, precisionProfile \}\)/u);
 cp.execFileSync(process.execPath,['--check',path.join(base,'candidate/issue-ordered-entry-354.cjs')]);
 assert.equal(typeof installed.withCombinedVoucher354,'function');
 assert.throws(()=>installed.withCombinedVoucher354({},()=>{},{}));
 const Module=require('node:module'),file=path.join(base,'candidate/installer.cjs'),probe=new Module(file,module);
 probe.filename=file;probe.paths=Module._nodeModulePaths(path.dirname(file));
 probe._compile(candidate+'\nmodule.exports.__testReadForward = readForward320;\n',file);
 const forward=probe.exports.__testReadForward({sourceTree:'b'.repeat(40),migrations:path.join(root,'services/api/prisma/migrations'),tails:rows.slice(295)},354);
 assert.equal(forward.tails.length,59);assert.equal(forward.sql.length,59);
 assert.deepEqual(forward.tails.at(-1),{name:rows[353].name,sha256:rows[353].sha256});
 assert.equal(forward.paymentRefund.count,353);assert.equal(forward.companyHistory.count,352);
 const badTails=structuredClone(rows.slice(295));badTails[0].sha256='0'.repeat(64);
 assert.throws(()=>probe.exports.__testReadForward({sourceTree:'b'.repeat(40),migrations:path.join(root,'services/api/prisma/migrations'),tails:badTails},354));
 for(const [mode,args] of [['prefix288',[288]],['prefix289',[289]],['final354',[289,true,true]]])
  assert.equal(installed.outsideWitnessSql(...args),orderedOutsideWitness289(mode).sql);
 const prior={writer:{acl:['owner'],body:'fixed'},finish:{body:'fixed'}};
 const current={writer:{acl:['owner','app'],body:'fixed'},finish:{body:'fixed'}};
 const proof={valid:true,priorAcl:['owner'],currentAcl:['owner','app']};
 assert.equal(installed.voucher354CashMatches(current,prior,proof),true);
 assert.equal(installed.voucher354CashMatches(current,prior,{...proof,valid:false}),false);
 assert.equal(installed.voucher354CashMatches({...current,writer:{...current.writer,acl:['owner','app','extra']}},prior,proof),false);
 assert.equal(installed.voucher354CashMatches({...current,finish:{body:'changed'}},prior,proof),false);
 assert.equal(installed.voucher354CashMatches(current,prior,{...proof,priorAcl:['other']}),false);
 for(const [name,count] of [['terminal.cjs',293],['payout-terminal.cjs',294],['multi-witness.cjs',295]]){
  const original=require(path.join(root,'.github/task12-install-295/contract-finance/common',name));
  const adapted=require(path.join(base,'candidate',name));
  assert.equal(adapted.catalogSql,original.catalogSql);
  assert.deepEqual(adapted.expected(rows.slice(0,count-1)),rows.slice(0,count));
  const altered=structuredClone(rows.slice(0,count-1));altered[203].sha256='0'.repeat(64);
  assert.throws(()=>adapted.expected(altered));
 }
 const h333=require(path.join(base,'candidate/historical-takeover-333-profile.cjs'));
 const h334=require(path.join(base,'candidate/historical-settlement-334-profile.cjs'));
 const prefixes=require('../voucher-354-profile.cjs').prefixes;
 const upward=require(path.join(base,'candidate/upward-archive-332-profile.cjs'));
 const upwardSource={mode:'upward-archive-332',sourceSha:'a'.repeat(40),sourceTree:'b'.repeat(40),migrationCount:332,ledgerSha256:prefixes[332],
  predecessor:{migrationCount:295,ledgerSha256:prefixes[295]},predecessor330:{migrationCount:330,ledgerSha256:prefixes[330]},
  predecessor331:{migrationCount:331,ledgerSha256:prefixes[331]},tails:rows.slice(295,332)};
 upward.assertSource(upwardSource,upwardSource.sourceSha,prefixes[295]);
 assert.throws(()=>upward.assertSource({...upwardSource,ledgerSha256:'0'.repeat(64)},upwardSource.sourceSha,prefixes[295]));
 for(const [profile,name,n] of [[h333,'historical-takeover-333-profile.cjs',333],[h334,'historical-settlement-334-profile.cjs',334]]){
  const original=require(path.join(root,'.github/task12-install-295/contract-finance',name));
  assert.equal(profile.catalogSql,original.catalogSql);
  const source={mode:profile.mode,sourceSha:'a'.repeat(40),sourceTree:'b'.repeat(40),migrationCount:n,ledgerSha256:prefixes[n],
   predecessor:{migrationCount:295,ledgerSha256:prefixes[295]},
   predecessor332:{migrationCount:332,ledgerSha256:prefixes[332]},
   predecessor333:{migrationCount:333,ledgerSha256:prefixes[333]},tails:rows.slice(295,n)};
  profile.assertSource(source,prefixes[295]);
  assert.throws(()=>profile.assertSource({...source,ledgerSha256:'0'.repeat(64)},prefixes[295]));
 }
 for(const n of [345,346]){
  const name=`expense-witness-${n}-profile.cjs`,profile=require(path.join(base,'candidate',name));
  const original=require(path.join(root,'.github/task12-install-295/contract-finance',name));
  assert.equal(profile.catalogSql,original.catalogSql);assert.equal(profile.cashSql,original.cashSql);
  for(let size=334;size<=n;size++){
   profile.assertPrefix(size,prefixes[size]);
   assert.throws(()=>profile.assertPrefix(size,'0'.repeat(64)));
  }
  const source={mode:profile.mode,sourceSha:'a'.repeat(40),sourceTree:'b'.repeat(40),migrationCount:n,ledgerSha256:prefixes[n],
   predecessor:{migrationCount:295,ledgerSha256:prefixes[295]},predecessor332:{migrationCount:332,ledgerSha256:prefixes[332]},
   predecessor333:{migrationCount:333,ledgerSha256:prefixes[333]},predecessor334:{migrationCount:334,ledgerSha256:prefixes[334]},tails:rows.slice(295,n)};
  profile.assertSource(source,prefixes[295]);
  assert.throws(()=>profile.assertSource({...source,ledgerSha256:'0'.repeat(64)},prefixes[295]));
 }
 for(const [name,n] of [['expense-witness-349-profile.cjs',349],['signed-settlement-350-profile.cjs',350],
                       ['company-history-352-profile.cjs',352],['payment-refund-353-profile.cjs',353]]){
  const profile=require(path.join(base,'candidate',name));
  const original=require(path.join(root,'.github/task12-install-295/contract-finance',name));
  if(original.catalogSql) assert.equal(profile.catalogSql,original.catalogSql);
  for(let size=334;size<=n;size++){
   profile.assertPrefix(size,prefixes[size]);assert.throws(()=>profile.assertPrefix(size,'0'.repeat(64)));
  }
  const source={mode:profile.mode,sourceSha:'a'.repeat(40),sourceTree:'b'.repeat(40),migrationCount:n,ledgerSha256:prefixes[n],
   predecessor:{migrationCount:295,ledgerSha256:prefixes[295]},predecessor332:{migrationCount:332,ledgerSha256:prefixes[332]},
   predecessor333:{migrationCount:333,ledgerSha256:prefixes[333]},predecessor334:{migrationCount:334,ledgerSha256:prefixes[334]},
   predecessor346:{migrationCount:346,ledgerSha256:prefixes[346]},predecessor349:{migrationCount:349,ledgerSha256:prefixes[349]},
   predecessor350:{migrationCount:350,ledgerSha256:prefixes[350]},predecessor352:{migrationCount:352,ledgerSha256:prefixes[352]},tails:rows.slice(295,n)};
  profile.assertSource(source,prefixes[295]);
  assert.throws(()=>profile.assertSource({...source,ledgerSha256:'0'.repeat(64)},prefixes[295]));
 }
});

test('fund v7 diagnostic exposes only fixed boolean observations',()=>{
 const {classifyOrderedFundV7}=require('./post-business-checks.cjs');
 const report={success:true,numTotalTestSuites:1,numPassedTestSuites:1,numTotalTests:26,numPassedTests:26,numPendingTests:0};
 const log='before\nNATIVE_TASK16 [11] 40P01 ERROR:  40P01: deadlock detected\nNATIVE_TASK16 [11] 40P01 DETAIL: Process 11 waits for x; blocked by process 22.\nProcess 22 waits for y; blocked by process 11.\n';
 assert.deepEqual(classifyOrderedFundV7('before\n',log,report,{status:0}),{continuous:true,real40P01:true,paired:true,processOk:true,suite:true});
 assert.deepEqual(classifyOrderedFundV7('other',log,undefined,{status:1}),{continuous:false,real40P01:false,paired:false,processOk:false,suite:false});
});

test('fund v7 failure diagnostics contain only bounded ordinal and error class',()=>{
 const {classifyOrderedFundV7Failure}=require('./post-business-checks.cjs');
 const rows=Array.from({length:26},(_,i)=>({status:i===2?'failed':'passed',title:'private title',failureMessages:i===2?['private value P2025 private sql']:[]}));
 const output=classifyOrderedFundV7Failure({success:false,testResults:[{message:'private diagnostic',assertionResults:rows}]},{status:1});
 assert.deepEqual(output,{ordinals:[3],category:'DATABASE_P2025'});
 assert.doesNotMatch(JSON.stringify(output),/private|sql|title/u);
 assert.deepEqual(classifyOrderedFundV7Failure({success:false,testResults:[{message:'secret 42501',assertionResults:rows.slice(0,3)}]},{status:1}),{ordinals:[],category:'DATABASE_42501'});
 assert.equal(classifyOrderedFundV7Failure(null,{error:{code:'ETIMEDOUT'}}).category,'TIMEOUT');
 assert.equal(classifyOrderedFundV7Failure(null,{status:1}).category,'REPORT_UNAVAILABLE');
});

test('payment fresh preserves both original tests while binding only the isolated 354 target',()=>{
 const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),cp=require('node:child_process');
 const {orderedPaymentFreshSources}=require('./post-business-checks.cjs');
 const root=path.resolve(__dirname,'../../../..'),temp=fs.mkdtempSync(path.join(os.tmpdir(),'payment-source-check-'));
 try{
  cp.execFileSync('python3',[path.join(root,'.github/task12-install-295/contract-finance/stage-payment-execution.py'),path.join(root,'.github/task12-install-290/payment'),path.join(root,'.github/task12-install-295/contract-finance/common'),temp,'--payment-refund-353'],{cwd:root,stdio:'pipe'});
  const original=fs.readFileSync(path.join(temp,'payment-execution-concurrency.spec.ts'),'utf8');
  const value=orderedPaymentFreshSources({ownerName:'fixture_owner',ownerOid:'123'});
  assert.equal(value.spec,original.replace('["332", "334", "346", "349", "350", "352", "353"].includes','["354"].includes'));
  assert.match(value.spec,/keeps remaining amount, idempotency, voucher and funding facts atomic/u);
  assert.match(value.spec,/task07 preserves remaining-amount and idempotency races/u);
  assert.match(value.owned,/url\.pathname === "\/rehearsal"/u);assert.match(value.owned,/port === 5432/u);assert.match(value.owned,/url\.username === "fixture_owner"/u);
  assert.match(value.ledger,/current_user::regrole::oid = 123::oid/u);assert.match(value.ledger,/datdba = 123::oid/u);assert.match(value.ledger,/configured !== "354"/u);
  assert.match(value.ledger,/pg_stat_ssl/u);assert.match(value.ledger,/count === 354/u);
  assert.equal(value.readback,fs.readFileSync(path.join(temp,'seed-readback.sql'),'utf8'));
  assert.throws(()=>orderedPaymentFreshSources({ownerName:'owner;DROP',ownerOid:'123'}));
  assert.throws(()=>orderedPaymentFreshSources({ownerName:'fixture_owner',ownerOid:'0'}));
 }finally{fs.rmSync(temp,{recursive:true,force:true});}
});
