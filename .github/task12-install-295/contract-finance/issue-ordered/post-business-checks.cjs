'use strict';

const { stripVTControlCharacters } = require('node:util');
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), {createHash} = require('node:crypto');

function readJestReport(file, fs) {
  try {
    if (!fs.existsSync(file)) return { report: null, error: 'REPORT_MISSING' };
    if (fs.statSync(file).size > 8 * 1024 * 1024) return { report: null, error: 'REPORT_TOO_LARGE' };
    let report;
    try { report = JSON.parse(fs.readFileSync(file, 'utf8')); }
    catch { return { report: null, error: 'REPORT_INVALID' }; }
    if (!report || typeof report !== 'object' || Array.isArray(report) || !Array.isArray(report.testResults) ||
        report.testResults.some(result => !result || !Array.isArray(result.assertionResults))) {
      return { report: null, error: 'REPORT_INVALID' };
    }
    return { report, error: null };
  } catch {
    return { report: null, error: 'REPORT_UNREADABLE' };
  }
}

// Shared by the retained ordered lane and a future isolated 354 consumer.
// The fixed profile defines every expected test title; partial suites never pass.
function orderedSuiteComplete(report, child, testPath, titles) {
  const rows = report?.testResults?.[0]?.assertionResults ?? [];
  return child.status === 0 && !child.error && !child.signal && report?.success === true &&
    report?.testResults?.length === 1 && report.testResults[0].name === testPath &&
    report.numTotalTests === titles.length && report.numPassedTests === titles.length && report.numPendingTests === 0 &&
    rows.length === titles.length && rows.every((row, index) => row.title === titles[index] && row.status === 'passed');
}

// Checks the original installer receipt; it does not create or attest a receipt.
function assertOrderedInstallerPostchecks(receipt, source, { combined, precisionProfile }) {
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
}

const paymentRoleGrantsSql = `GRANT SELECT (id, "projectId") ON public."PaymentRequest" TO jg_payment_refund_353_runtime;
      GRANT SELECT (id, "paymentRequestId") ON public."PaymentExecution" TO jg_payment_refund_353_runtime;
      GRANT SELECT ("amountCents") ON public."PaymentExecutionRefund" TO jg_payment_refund_353_runtime;`;
const paymentRoleCreateSql = `CREATE ROLE jg_payment_refund_353_runtime NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
      ${paymentRoleGrantsSql}`;
const paymentRuntimeRevokeSql = `REVOKE EXECUTE ON FUNCTION public.jg_read_payment_refund_capacity_v1(text,text),
          public.jg_read_payment_projection_corrections_v1(text,text[],timestamptz),
          public.jg_find_payment_projection_correction_executions_v1(text,timestamptz,text,integer) FROM jg_task01_runtime;`;
const paymentRoleRevokeSql = `REVOKE EXECUTE ON FUNCTION public.jg_read_payment_refund_capacity_v1(text,text),
        public.jg_read_payment_projection_corrections_v1(text,text[],timestamptz),
        public.jg_find_payment_projection_correction_executions_v1(text,timestamptz,text,integer)
        FROM jg_payment_refund_353_runtime;`;
const paymentRoleDropSql = 'DROP OWNED BY jg_payment_refund_353_runtime; DROP ROLE jg_payment_refund_353_runtime;';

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

// Extract the unchanged B7 query from the hash-pinned 353 installer.  The
// historical combined path uses ordinaryApprovalRelease (291 migrations).
function orderedB7Sql() {
  const source = fs.readFileSync(path.join(__dirname, '../common/installer.cjs'), 'utf8');
  assert.equal(createHash('sha256').update(source).digest('hex'), '5f6e2959275504ff409928e6cab08e9cffabacc8dd22e484399db3b3671056d0', 'ORDERED_B7_SOURCE');
  const start = '    const finalSql = `SELECT jsonb_build_object(';
  const end = '\n    const final = await jsonSql(finalSql);';
  assert.equal(source.split(start).length, 2, 'ORDERED_B7_PREIMAGE');
  const tail = source.split(start)[1];
  assert.equal(tail.split(end).length, 2, 'ORDERED_B7_PREIMAGE');
  const expression = '`SELECT jsonb_build_object(' + tail.split(end)[0].slice(0, -1);
  const release = Object.freeze({count:291, readBodySha256:'57d394ea66ab184740cb085f24cba133111c1f853ab07a168c108cba5445db82'});
  const outsideBodies = Object.freeze({'jg_enforce_exclusive_file_business_binding()': Object.freeze(['', '30d0ba55bb974923629f652d55b12ddfe53735a6bebaa69132b1ae0044ad467c'])});
  return require('node:vm').runInNewContext(expression, {release, outsideBodies, isOutsideFamily: () => true}, {timeout:1000});
}

// 354 changes exactly two payment helper bodies/ACLs and the central guard.
// All other B7 checks remain the pinned 353 query, including owner-only tables.
function orderedB7Sql354() {
  const file = path.join(__dirname, '../../../../services/api/prisma/migrations/20261130010000_registered_payment_voucher_runtime_v2/migration.sql');
  const migration = fs.readFileSync(file, 'utf8');
  assert.equal(createHash('sha256').update(migration).digest('hex'), '24615e2c2acffd6366455770bea7aef89d9ecbb505b7ef3d2fd00b78b95183e3', 'ORDERED_B7_354_SOURCE');
  const bodySha = name => {
    const match = migration.match(new RegExp('CREATE OR REPLACE FUNCTION public\\.' + name + '\\([^;]*?\\bAS\\s+(\\$[\\w]*\\$)([\\s\\S]*?)\\1', 'i'));
    assert.ok(match, 'ORDERED_B7_354_BODY');
    return createHash('sha256').update(match[2]).digest('hex');
  };
  const check = 'jg_check_registered_payment_voucher_binding_v1';
  const read = 'jg_read_registered_payment_voucher_binding_v1';
  const guard = 'jg_enforce_exclusive_file_business_binding';
  let sql = orderedB7Sql();
  const replaceOnce = (before, after) => {
    assert.equal(sql.split(before).length, 2, 'ORDERED_B7_354_PREIMAGE');
    sql = sql.replace(before, after);
  };
  for (const table of ['jg_a08_direct_original_voucher_binding_v1', 'jg_registered_payment_voucher_check_binding_v1']) {
    const anchor = table.startsWith('jg_a08_') ? "'a08VoucherOwnerOnly', EXISTS (" : 'NOT EXISTS (\n        SELECT FROM public.' + table + '\n      )';
    const closed = "EXISTS (SELECT FROM pg_class c WHERE c.oid='public." + table + "'::regclass AND c.relowner=current_user::regrole::oid AND NOT EXISTS (SELECT FROM aclexplode(coalesce(c.relacl,acldefault('r',c.relowner))) a WHERE a.grantee<>c.relowner OR a.grantor<>c.relowner) AND NOT EXISTS (SELECT FROM pg_attribute col CROSS JOIN LATERAL aclexplode(col.attacl) a WHERE col.attrelid=c.oid AND col.attnum>0 AND NOT col.attisdropped AND (a.grantee<>c.relowner OR a.grantor<>c.relowner OR a.is_grantable)))";
    replaceOnce(anchor, table.startsWith('jg_a08_') ? "'a08VoucherOwnerOnly', " + closed + ' AND EXISTS (' : anchor + ' AND ' + closed);
  }
  const app = '(SELECT "applicationRoleOid" FROM public.jg_contract_direct_upward_closure_v2 WHERE "protocolVersion"=2)';
  const ownerAcl = "a.grantee=f.proowner AND a.grantor=f.proowner\n                  AND a.privilege_type='EXECUTE' AND NOT a.is_grantable";
  replaceOnce('SELECT count(*)=1 AND bool_and(' + ownerAcl,
    "SELECT count(*)=CASE WHEN f.oid=to_regprocedure('public." + check + "(text,text,text)') THEN 2 ELSE 1 END AND bool_and((a.grantee=f.proowner OR (f.oid=to_regprocedure('public." + check + "(text,text,text)') AND a.grantee=" + app + ")) AND a.grantor=f.proowner\n                  AND a.privilege_type='EXECUTE' AND NOT a.is_grantable) AND (f.oid<>to_regprocedure('public." + check + "(text,text,text)') OR encode(sha256(convert_to(f.prosrc,'UTF8')),'hex')='" + bodySha(check) + "'");
  const readAcl = "SELECT count(*)=1 AND bool_and(a.grantee=f.proowner AND a.grantor=f.proowner\n                AND a.privilege_type='EXECUTE' AND NOT a.is_grantable)";
  const readStart = sql.indexOf("'registeredVoucherReadScopeClosed'");
  const readEnd = sql.indexOf("'procurementArchiveScopeClosed'", readStart);
  assert.ok(readStart >= 0 && readEnd > readStart, 'ORDERED_B7_354_PREIMAGE');
  let section = sql.slice(readStart, readEnd);
  assert.equal(section.split(readAcl).length, 2, 'ORDERED_B7_354_PREIMAGE');
  section = section.replace(readAcl, "SELECT count(*)=2 AND bool_and(a.grantee IN (f.proowner," + app + ") AND a.grantor=f.proowner\n                AND a.privilege_type='EXECUTE' AND NOT a.is_grantable)");
  section = section.replace('57d394ea66ab184740cb085f24cba133111c1f853ab07a168c108cba5445db82', bodySha(read));
  sql = sql.slice(0, readStart) + section + sql.slice(readEnd);
  const oldGuard = '30d0ba55bb974923629f652d55b12ddfe53735a6bebaa69132b1ae0044ad467c';
  assert.equal(sql.split(oldGuard).length, 3, 'ORDERED_B7_354_PREIMAGE');
  return sql.replaceAll(oldGuard, bodySha(guard));
}

// Derive the fixed 353 race and original test from their pinned source, then
// adapt only dedicated synthetic database identity and final migration count.
function orderedIssue417Sources({ownerName,database}) {
  assert.match(ownerName, /^[a-z_][a-z0-9_]{0,62}$/u);
  assert.equal(database, 'rehearsal', 'ISSUE417_SYNTHETIC_DATABASE');
  const base = path.join(__dirname, '..');
  const sha = value => createHash('sha256').update(value).digest('hex');
  const profilePath = path.join(base, 'historical-expense-335-profile.cjs');
  assert.equal(sha(fs.readFileSync(profilePath)), 'eab03c8d99cb12c88aba62aa2314636a095874fcbb4c79be096c5ba8d0c80461', 'ISSUE417_PROFILE_SOURCE');
  const history = require(profilePath);
  let race = fs.readFileSync(path.join(base, 'historical-expense-335-race.cjs'), 'utf8');
  assert.equal(sha(race), history.raceSha256, 'ISSUE417_RACE_SOURCE');
  const replace = (source, before, after) => {
    assert.equal(source.split(before).length, 2, 'ISSUE417_SOURCE_PREIMAGE');
    return source.replace(before, after);
  };
  const versions = [
    "migrationCount === 335 || migrationCount === 346",
    "migrationCount === 335 || migrationCount === 346 || migrationCount === 349",
    "[335, 346, 349, 350].includes(migrationCount)",
    "[335, 346, 349, 350, 352].includes(migrationCount)",
    "[335, 346, 349, 350, 352, 353].includes(migrationCount)"
  ];
  for (let i=0; i<versions.length-1; i++) race=replace(race, versions[i], versions[i+1]);
  assert.equal(sha(race), '134dda7757179187cc25c9c0a6cf51ecdcef38affbdb1b2377c4b6db7cee1d0d', 'ISSUE417_RACE_353');
  race=replace(race, versions.at(-1), "migrationCount === 354");
  race=replace(race, "assert.equal(database, 'jg_task01_' + run);", "assert.equal(database, 'rehearsal');");
  race=replace(race, "assert.equal(owner.username, 'jg_task01_owner');", 'assert.equal(owner.username, ' + JSON.stringify(ownerName) + ');');
  race=replace(race, "AND current_user=session_user AND current_user='jg_task01_owner'", "AND current_user=session_user AND current_user='" + ownerName + "'");
  let spec=fs.readFileSync(path.resolve(__dirname, '../../../../services/api', history.issue417Spec), 'utf8');
  assert.equal(sha(spec), history.issue417SpecSha256, 'ISSUE417_SPEC_SOURCE');
  spec=replace(spec, 'url.username !== "jg_task01_owner"', 'url.username !== ' + JSON.stringify(ownerName));
  spec=replace(spec, 'url.pathname !== `/jg_task01_${runId}`', 'url.pathname !== "/rehearsal"');
  spec=replace(spec, 'Number.isInteger(expectedCount) && expectedCount >= 335', 'expectedCount === 354');
  spec=replace(spec, "current_user = 'jg_task01_owner' AND session_user = current_user", "current_user = '" + ownerName + "' AND session_user = current_user");
  return Object.freeze({race,spec,catalogSql:history.catalogSql});
}

// The 289 migration declares each function's required 288 and resulting 289 body.
function orderedOutsideWitness289(mode='prefix289') {
  assert.ok(['prefix288','prefix289','final354'].includes(mode),'ORDERED_OUTSIDE_SCOPE');
  const source=fs.readFileSync(path.join(__dirname,'../common/installer.cjs'),'utf8');
  assert.equal(createHash('sha256').update(source).digest('hex'),'5f6e2959275504ff409928e6cab08e9cffabacc8dd22e484399db3b3671056d0','ORDERED_OUTSIDE_SOURCE');
  const section=(begin,end)=>{assert.equal(source.split(begin).length,2,'ORDERED_OUTSIDE_PREIMAGE');const tail=source.split(begin)[1];assert.equal(tail.split(end).length,2,'ORDERED_OUTSIDE_PREIMAGE');return begin+tail.split(end)[0];};
  const bodySource=section('const outsideBodies = Object.freeze({','const signedSettlementOutsidePostimages =');
  const requiredBodies=require('node:vm').runInNewContext(bodySource+'\noutsideBodies',{},{timeout:1000});
  const migration289=fs.readFileSync(path.join(__dirname,'../../../../services/api/prisma/migrations/20261119000500_contract_outside_archive_evidence_voucher_check/migration.sql'),'utf8');
  assert.equal(createHash('sha256').update(migration289).digest('hex'),'8c2ee753ff8b541f725ec99ef8b75fdb99b6e3d9cb10999ecc7ae66e0cd71378','ORDERED_OUTSIDE_289_SOURCE');
  const declared=/^\s*\('public\.(jg_[a-z0-9_]+\(\))',\s*'([a-f0-9]{64})',\s*'([a-f0-9]{64})',/gm;
  const outsideBodies=Object.fromEntries(Array.from(migration289.matchAll(declared),row=>[row[1],[row[2],row[3]]]));
  assert.deepEqual(Object.keys(outsideBodies),Object.keys(requiredBodies),'ORDERED_OUTSIDE_PREIMAGE');
  let signedSettlementOutsidePostimages={},upwardArchivePostimages={};
  if(mode==='final354'){
    const migration=fs.readFileSync(path.join(__dirname,'../../../../services/api/prisma/migrations/20261130010000_registered_payment_voucher_runtime_v2/migration.sql'),'utf8');
    assert.equal(createHash('sha256').update(migration).digest('hex'),'24615e2c2acffd6366455770bea7aef89d9ecbb505b7ef3d2fd00b78b95183e3','ORDERED_OUTSIDE_354_SOURCE');
    const digest=name=>{const match=migration.match(new RegExp('CREATE OR REPLACE FUNCTION public\\.'+name+'\\([^;]*?\\bAS\\s+(\\$[\\w]*\\$)([\\s\\S]*?)\\1','i'));assert.ok(match,'ORDERED_OUTSIDE_354_BODY');return createHash('sha256').update(match[2]).digest('hex');};
    outsideBodies['jg_enforce_exclusive_file_business_binding()'][1]=digest('jg_enforce_exclusive_file_business_binding');
    signedSettlementOutsidePostimages={'jg_require_contract_direct_upward_source_v2()':digest('jg_require_contract_direct_upward_source_v2')};
    upwardArchivePostimages={'jg_upward_archive_catalog_projection_v2()':digest('jg_upward_archive_catalog_projection_v2'),'jg_upward_direct_archive_admission_v1()':digest('jg_upward_direct_archive_admission_v1')};
  }
  const functions=section('function outsideWitnessSql(count, signedSettlementInstalled = false, upwardArchiveInstalled = false) {','function finalWitnessMismatch(');
  const need=(ok,code)=>{if(!ok)throw Error(code);};
  const equal=(actual,expected)=>require('node:util').isDeepStrictEqual(actual,JSON.parse(JSON.stringify(expected)));
  const count=mode==='prefix288'?288:289;
  const invocation=mode==='final354'?'outsideWitnessSql(289,true,true)':`outsideWitnessSql(${count})`;
  const value=require('node:vm').runInNewContext(functions+'\n({sql:'+invocation+`,assert:observed=>assertOutsideWitness(${count},observed)})`,
    {need,equal,outsideBodies,signedSettlementOutsidePostimages,upwardArchivePostimages},{timeout:1000});
  return Object.freeze({sql:value.sql,assert:value.assert});
}

// Bind the original A28 HTTP test and signed-settlement qualification to the
// disposable synthetic target while retaining their application assertions.
function orderedA28Sources({ownerName,database}) {
  assert.match(ownerName, /^[a-z_][a-z0-9_]{0,62}$/u);
  assert.equal(database, 'rehearsal', 'A28_SYNTHETIC_DATABASE');
  const api=path.resolve(__dirname,'../../../../services/api');
  const sha=value=>createHash('sha256').update(value).digest('hex');
  let spec=fs.readFileSync(path.join(api,'src/contract-takeover/contract-takeover-a28.http.pg.spec.ts'),'utf8');
  let qualification=fs.readFileSync(path.join(api,'prisma/signed-settlement-qualification.cjs'),'utf8');
  assert.equal(sha(spec),'d3017764718f78cc6d9ebc5b1ce6171307a1ca0504f4c1d4ad34d6b40d64e1cc','A28_SPEC_SOURCE');
  assert.equal(sha(qualification),'594f601e64d1007c96972311b58e08193fba0110c19c43b38f981b64291f4521','A28_QUALIFICATION_SOURCE');
  const replace=(source,before,after)=>{assert.equal(source.split(before).length,2,'A28_SOURCE_PREIMAGE');return source.replace(before,after);};
  spec=replace(spec,'/^\\/jg_task01_[a-f0-9]{32}$/u.test(url.pathname)','url.pathname === "/rehearsal"');
  spec=replace(spec,'url.username === "jg_task01_owner"','url.username === '+JSON.stringify(ownerName));
  qualification=replace(qualification,'!/^\\/(?:jiangkong_(?:pol114|governance_uat|money_verify)|jg_task01_[a-f0-9]{32})$/u.test(url.pathname)',
    '!(url.pathname === "/rehearsal" && /^[a-f0-9]{32}$/u.test(process.env.JG_A28_SYNTHETIC_RUN ?? ""))');
  qualification=replace(qualification,'const runMatch = /^\\/jg_task01_([a-f0-9]{32})$/u.exec(url.pathname);',
    'const runMatch = url.pathname === "/rehearsal" && /^[a-f0-9]{32}$/u.test(process.env.JG_A28_SYNTHETIC_RUN ?? "") ? [url.pathname, process.env.JG_A28_SYNTHETIC_RUN] : null;');
  qualification=replace(qualification, '`DROP OWNED BY ${role}`', '`SELECT public.jg_a28_synthetic_cleanup_v1()`');
  return Object.freeze({spec,qualification});
}

// Stage the original 353 payment fresh fixtures, then bind their existing
// dedicated-target and ledger guards to the verified 354 synthetic target.
function orderedPaymentFreshSources({ownerName,ownerOid}) {
  assert.match(ownerName,/^[a-z_][a-z0-9_]{0,62}$/u);
  assert.match(ownerOid,/^[1-9][0-9]*$/u);
  const root=path.resolve(__dirname,'../../../..'),os=require('node:os'),cp=require('node:child_process');
  const temp=fs.mkdtempSync(path.join(os.tmpdir(),'jg-payment-material-'));
  const hash=value=>createHash('sha256').update(value).digest('hex');
  const read=(name,digest)=>{const value=fs.readFileSync(path.join(temp,name),'utf8');assert.equal(hash(value),digest,'PAYMENT_FRESH_SOURCE');return value;};
  const replace=(source,before,after)=>{assert.equal(source.split(before).length,2,'PAYMENT_FRESH_PREIMAGE');return source.replace(before,after);};
  try {
    cp.execFileSync('python3',[path.join(root,'.github/task12-install-295/contract-finance/stage-payment-execution.py'),
      path.join(root,'.github/task12-install-290/payment'),path.join(root,'.github/task12-install-295/contract-finance/common'),temp,'--payment-refund-353'],{cwd:root,timeout:60000,stdio:'pipe'});
    const fresh=read('fresh.cjs','dedeeda3f6ca3294b2628bbccd03a591959830924d0d4c91734f20db6010e865');
    assert.ok(fresh.includes('for (const stage of ["FIRST","SECOND"])')&&fresh.includes('1|1|12800000|1|exact'),'PAYMENT_FRESH_ORIGINAL');
    let spec=read('payment-execution-concurrency.spec.ts','f5b44b9e802d970fef550ee661cb995538756835afddad12aad90c53c0693635');
    let owned=read('task12-owned-280.test-support.ts','0653380689b72c974ab8abf63aa19dcd2fda7e8dc48114ccdd7a6d38793d5ba7');
    let ledger=read('contract-finance-owned.test-support.ts','62f29fa9a2247aca300464c1aa57a54236d288fd3a0ebfad64dceb70cc15738d');
    const readback=read('seed-readback.sql','298413ce4de87a37ef5d4fe15d700b4292cea3f2383af42ab01831d895444554');
    const manifest=JSON.parse(fs.readFileSync(path.join(root,'services/api/prisma/production-migration-source.json'),'utf8'));
    assert.equal(manifest.migrations.length,354,'PAYMENT_FRESH_LEDGER');
    const rows=manifest.migrations.map(({name,sha256})=>{const file=path.join(root,'services/api/prisma/migrations',name,'migration.sql');assert.equal(hash(fs.readFileSync(file)),sha256,'PAYMENT_FRESH_LEDGER');return {name,sha256,finished:true,rolledBack:false};});
    require(path.join(__dirname,'../voucher-354-profile.cjs')).assertPrefix(354,rows);
    const digest=n=>hash(JSON.stringify(rows.slice(0,n)));
    owned=replace(owned,'url.pathname === "/jg_task01_" + runId.replaceAll("-", "")','url.pathname === "/rehearsal"');
    owned=replace(owned,'port > 1024 && port !== 5432','port === 5432');
    owned=replace(owned,'url.username === "jg_task01_owner"','url.username === '+JSON.stringify(ownerName));
    ledger=replace(ledger,'url.username !== "jg_task01_owner"','url.username !== '+JSON.stringify(ownerName));
    ledger=replace(ledger,"current_user = 'jg_task01_owner'",'current_user = '+JSON.stringify(ownerName).replace(/^"|"$/gu,"'"));
    ledger=replace(ledger,'current_user::regrole::oid = 10',`current_user::regrole::oid = ${ownerOid}::oid`);
    ledger=replace(ledger,'datdba = 10',`datdba = ${ownerOid}::oid`);
    const mode='configured !== undefined && configured !== "329" && configured !== "330" && configured !== "331" && configured !== "332" && configured !== "334" && configured !== "346" && configured !== "349" && configured !== "350" && configured !== "352" && configured !== "353"';
    ledger=replace(ledger,mode,'configured !== "354"');
    const old282=/const ledgerSha256 = "([a-f0-9]{64})"/u.exec(ledger)?.[1];assert.ok(old282);ledger=replace(ledger,old282,digest(282));
    for(const n of [292,294,295,329,330,331,332,333,334,346,349,350,352]){
      const re=new RegExp(`ledger\\.slice\\(0,${n}\\)\\)\\)\\.digest\\("hex"\\) !==\\s*"([a-f0-9]{64})"`,'u');
      const found=re.exec(ledger);assert.ok(found,`PAYMENT_FRESH_PREFIX_${n}`);ledger=replace(ledger,found[1],digest(n));
    }
    const full=/count === 353 && createHash\("sha256"\)\.update\(JSON\.stringify\(ledger\)\)\.digest\("hex"\) !==\s*"([a-f0-9]{64})"/u.exec(ledger);assert.ok(full,'PAYMENT_FRESH_FULL_LEDGER');
    ledger=replace(ledger,full[0],`count === 354 && createHash("sha256").update(JSON.stringify(ledger)).digest("hex") !== "${digest(354)}"`);
    spec=replace(spec,'["332", "334", "346", "349", "350", "352", "353"].includes','["354"].includes');
    return Object.freeze({spec,owned,ledger,readback});
  } finally { fs.rmSync(temp,{recursive:true,force:true}); }
}

// Fixed original v7 inputs; the two predecessor classes are test fixtures, not production code.
function orderedFundV7Sources(candidateSha) {
  assert.match(candidateSha, /^[a-f0-9]{40}$/u, 'FUND_V7_SOURCE');
  const root = path.resolve(__dirname, '../../../..');
  const git = (...args) => require('node:child_process').execFileSync('/usr/bin/git',
    ['--no-replace-objects', '-C', root, ...args], {timeout:30000, maxBuffer:4*1024*1024});
  const revision = '704ab8220c9f66e9726d2b7a119a714a6e34e366';
  git('merge-base', '--is-ancestor', revision, candidateSha);
  const profileBytes = fs.readFileSync(path.join(root,'.github/task12-install-295/contract-finance/finance-adjacent-profiles.json'));
  const hash = value => createHash('sha256').update(value).digest('hex');
  assert.equal(hash(profileBytes), 'b5fa85b2f3c77dfdf5bd5a1f8e8f80ae05364627a3bb5ad1c7f8e1f26145337d', 'FUND_V7_PROFILE_SOURCE');
  const profile = JSON.parse(profileBytes).v7;
  assert.equal(profile.runnerSha256, '9341877301d1bd6268cb3a4871884666e3c835b0c748f0c485dd8f4eca546917');
  assert.equal(profile.suiteSha256, '536bf5d7ffa627e3720e4398539e0db24ec8d91d86e301d5cfe5d5157b103b8f');
  assert.equal(profile.count, 26);
  const runner=fs.readFileSync(path.join(root,'.github/task12-install-289',profile.runner));
  const suite=fs.readFileSync(path.join(root,'services/api',profile.suite));
  assert.equal(hash(runner),profile.runnerSha256,'FUND_V7_RUNNER_SOURCE');
  assert.equal(hash(suite),profile.suiteSha256,'FUND_V7_SUITE_SOURCE');
  assert.equal(profile.legacySeed.revision,revision,'FUND_V7_FIXTURE_SOURCE');
  const fixtures={};
  for (const [source,info] of Object.entries(profile.legacySeed.files)) {
    assert.match(source,/^fund-execution(?:-selection-options)?\.service\.ts$/u);
    assert.match(info.fixture,/^fund-execution(?:-selection-options)?\.pre-cutover\.fixture\.ts$/u);
    const bytes=git('show',`${revision}:services/api/src/fund-execution/${source}`);
    assert.equal(hash(bytes),info.sha256,'FUND_V7_FIXTURE_SOURCE');
    fixtures[info.fixture]=bytes.toString('utf8');
  }
  assert.equal(Object.keys(fixtures).length,2,'FUND_V7_FIXTURE_SOURCE');
  return Object.freeze({suite:profile.suite,count:26,fixtures:Object.freeze(fixtures)});
}

// Keep the original runner's real deadlock evidence and all 26 Jest results.
// Only booleans leave this classifier; server lines and session IDs stay private.
function classifyOrderedFundV7(beforeLog, afterLog, report, child) {
  const continuous = typeof beforeLog === 'string' && typeof afterLog === 'string' && afterLog.startsWith(beforeLog);
  const log = continuous ? afterLog.slice(beforeLog.length) : '';
  const real40P01 = /ERROR:\s+40P01:\s+deadlock detected/u.test(log);
  const events = log.matchAll(/^NATIVE_TASK16 \[(\d+)\] 40P01 ERROR:[^\n]*40P01:[^\n]*deadlock detected\nNATIVE_TASK16 \[\1\] 40P01 DETAIL:([^\n]*\n(?:[^\n]*\n)*?)(?=^NATIVE_TASK16 \[\d+\] [0-9A-Z]{5} |$)/gmu);
  const paired = Array.from(events).some(event => {
    const waits = [...event[2].matchAll(/Process (\d+) waits for [^\n]*blocked by process (\d+)\./gu)];
    return waits.length === 2 && waits[0][1] !== waits[1][1] &&
      waits[0][1] === waits[1][2] && waits[1][1] === waits[0][2] &&
      (event[1] === waits[0][1] || event[1] === waits[1][1]);
  });
  const processOk = Boolean(child && child.status === 0 && !child.error && !child.signal);
  const suite = Boolean(report && report.success === true && report.numTotalTestSuites === 1 &&
    report.numPassedTestSuites === 1 && report.numTotalTests === 26 &&
    report.numPassedTests === 26 && report.numPendingTests === 0);
  return Object.freeze({continuous,real40P01,paired,processOk,suite});
}
// A failed suite can report only its fixed one-based case positions and a
// bounded class; never expose names, error text, SQL, IDs or credentials.
function classifyOrderedFundV7Failure(report,child) {
  const suites=Array.isArray(report?.testResults)?report.testResults:[];
  const rows=suites.length===1&&Array.isArray(suites[0]?.assertionResults)?suites[0].assertionResults:[];
  const ordinals=rows.length===26?rows.flatMap((row,i)=>row?.status==='failed'?[i+1]:[]):[];
  const messages=[...suites.map(row=>typeof row?.message==='string'?row.message:''),
    ...rows.flatMap(row=>Array.isArray(row?.failureMessages)?row.failureMessages:[])].filter(x=>typeof x==='string').join('\n');
  let category;
  if(child?.error?.code==='ETIMEDOUT')category='TIMEOUT';
  else if(child?.signal)category='TERMINATED';
  else if(/Cannot find module|MODULE_NOT_FOUND/u.test(messages))category='MODULE_NOT_FOUND';
  else if(/\bTS\d{4}\b|failed to compile/iu.test(messages))category='COMPILE';
  else if(/PrismaClientInitializationError/u.test(messages))category='DATABASE_INITIALIZATION';
  else {const code=['42501','23505','23503','P2002','P2003','P2025','P2034'].find(x=>new RegExp(`\\b${x}\\b`,'u').test(messages));
    category=code?`DATABASE_${code}`:suites.length===0?'REPORT_UNAVAILABLE':report?.success===false?'ASSERTION_OR_BUSINESS':'INCOMPLETE';}
  return Object.freeze({ordinals:Object.freeze(ordinals),category});
}
function assertOrderedFundV7Result(beforeLog, afterLog, report, child) {
  const value=classifyOrderedFundV7(beforeLog,afterLog,report,child);
  assert.ok(value.continuous, 'FUND_V7_LOG_CONTINUITY');
  assert.ok(value.paired, 'FUND_V7_DEADLOCK_SESSIONS');
  assert.ok(value.processOk, 'FUND_V7_PROCESS');
  assert.ok(value.suite, 'FUND_V7_TEST_COVERAGE');
}

// Reuse the original history and expense queries without changing their SQL.
// A caller must bind each observation to its own verified isolated target.
function orderedHistoryCatalogSql() {
  const base = path.join(__dirname, '..');
  const pins = {
    'historical-takeover-333-profile.cjs':'afab58acca2a8cf730bf9e24419fe79c01aa55b1f182acfc845bd563fbe7b908',
    'historical-settlement-334-profile.cjs':'7648c3cc6d969c00fbc3ddc2c75aaaaaa44d37c5404a5c2c990d7adb809cd0d4',
    'expense-witness-345-profile.cjs':'78ebdd4746b599ec9a9dcba13bffb7dada1ee53cce6444024d16bdc5dc617108',
    'expense-witness-346-profile.cjs':'97ff2ef28f6e391511b667b42aa60c779d3f68118e9203178da7e1e92e4c7f94',
    'expense-witness-349-profile.cjs':'85770028fffad317bf8e09d88d6ae8954bf24d822ab2766ef1bf40b1d7b1de98',
    'signed-settlement-350-profile.cjs':'836e8a95bce4f2b4e00674b8503fe10f4c3f33b120ae6d043dfe724ad1e10db9',
    'expense-witness-prefixes.json':'08a45e786dbee9bd10be52eee54b8a955a9f5c7ea8b766e338ce13857320baf1'
  };
  for (const [file, sha] of Object.entries(pins))
    assert.equal(createHash('sha256').update(fs.readFileSync(path.join(base,file))).digest('hex'), sha, 'ORDERED_HISTORY_SOURCE');
  return Object.freeze({
    takeover: require(path.join(base,'historical-takeover-333-profile.cjs')).catalogSql,
    settlement: require(path.join(base,'historical-settlement-334-profile.cjs')).catalogSql,
    expense: require(path.join(base,'expense-witness-346-profile.cjs')).catalogSql,
    signed: require(path.join(base,'signed-settlement-350-profile.cjs')).catalogSql
  });
}

// Snapshot provenance and target identity are checked by the isolated capability.
// Preserve the original 353 after-consumer history and expense assertions.
function assertOrderedHistoryPostchecks({ before, after, expense346, validatorBody }) {
  orderedHistoryCatalogSql(); // validate the source of the original assertion too
  assert.match(validatorBody, /^[a-f0-9]{64}$/u, 'ORDERED_EXPENSE_VALIDATOR');
  assert.deepEqual(after.takeover, before.takeover, 'A28_333_CATALOG_AFTER_CONSUMER');
  assert.deepEqual(after.settlement, before.signed.historical, 'A28_334_CATALOG_AFTER_CONSUMER');
  require(path.join(__dirname, '../expense-witness-349-profile.cjs')).assertExpenseCatalog(after.expense, expense346, validatorBody);
  assert.deepEqual(after.signed, before.signed, 'SIGNED_SETTLEMENT_350_CATALOG_AFTER_CONSUMER');
}

// SQL and original validators for the three retained fund-balance catalogs.
// The isolated owner can be non-superuser; the bootstrap superuser check stays 10.
function orderedFundCatalogs(ownerOid) {
  assert.match(ownerOid, /^[1-9][0-9]{0,9}$/u, 'ORDERED_OWNER_OID');
  const base = path.join(__dirname, '../common');
  const pins = {
    'successor.cjs':'939c2fdc239dc50cf8a64dd79c6d64a84f767df9c9ce9edeb2928d4a88da9b5e',
    'payout-terminal.cjs':'0502d28c4a88f0d7cb3075c344a75d9a2ca64fe6c36c53890e78ad8cf2a31a71',
    'terminal.cjs':'e223f3c296bf002fce4d01546af910ae77b4ba4d019d71871e0080a3080d0b57',
    'scope.json':'db3dded107e3c454c9fc2bda5ff3acaf6ff90a15bddfa5c475ef1d2484b7df0a',
    'terminal.json':'d48436c9319446bc4d0be5b6382fa4c91f33f179b70562e8fec5f38280f19a73'
  };
  for (const [file, sha] of Object.entries(pins))
    assert.equal(createHash('sha256').update(fs.readFileSync(path.join(base,file))).digest('hex'), sha, 'ORDERED_FUND_SOURCE');
  const successor = require(path.join(base,'successor.cjs'));
  const payout = require(path.join(base,'payout-terminal.cjs'));
  const notice = require(path.join(base,'terminal.cjs'));
  function replace(sql, before, after, count) {
    assert.equal(sql.split(before).length - 1, count, 'ORDERED_FUND_PREIMAGE');
    return sql.replaceAll(before, after);
  }
  let balance = replace(successor.catalogSql, 'relowner=10', `relowner=${ownerOid}`, 1);
  balance = replace(balance, 'r.rolcanlogin AND NOT r.rolsuper', `r.rolcanlogin AND NOT r.rolsuper AND r.oid<>${ownerOid}`, 1);
  let payoutSql = replace(payout.catalogSql, 'p.proowner=10', `p.proowner=${ownerOid}`, 1);
  payoutSql = replace(payoutSql, 'a.grantee<>10', `a.grantee<>${ownerOid}`, 1);
  let noticeSql = replace(notice.catalogSql, 'relowner=10', `relowner=${ownerOid}`, 1);
  noticeSql = replace(noticeSql, 'p.proowner=10', `p.proowner=${ownerOid}`, 2);
  noticeSql = replace(noticeSql, 'acl.grantee<>10', `acl.grantee<>${ownerOid}`, 2);
  return Object.freeze({ balance, payout: payoutSql, notice: noticeSql });
}
function assertOrderedFundCatalogs(before, after) {
  orderedFundCatalogs('10'); // verify fixed validators and their sources
  const base = path.join(__dirname, '../common');
  assert.ok(require(path.join(base,'successor.cjs')).exactCatalog(before.balance), 'ORDERED_BALANCE_INVALID');
  assert.ok(require(path.join(base,'payout-terminal.cjs')).valid(before.payout), 'ORDERED_PAYOUT_INVALID');
  assert.ok(require(path.join(base,'terminal.cjs')).exact(before.notice), 'ORDERED_NOTICE_INVALID');
  assert.deepEqual(after, before, 'ORDERED_FUND_CATALOG_AFTER_CONSUMER');
}

// The retained multi-witness catalog was recorded with fixture owner OID 10.
// Rebind only its three owner comparisons to the verified isolated owner OID.
function multiWitnessCatalogForOwner(ownerOid) {
  const source = path.join(__dirname, '../common/multi-witness.cjs');
  assert.equal(createHash('sha256').update(fs.readFileSync(source)).digest('hex'), '0907280df7519ccbb5b54104ef098209588cd96696dcff6b2184ef151b0b5f68', 'ORDERED_MULTI_SOURCE');
  let sql = require(source).catalogSql;
  assert.match(ownerOid, /^[1-9][0-9]{0,9}$/u, 'ORDERED_OWNER_OID');
  const replacements = [['r.relowner=10', `r.relowner=${ownerOid}`],
    ['acl.grantee<>10', `acl.grantee<>${ownerOid}`]];
  for (const [before, after] of replacements) {
    const expected = before === 'r.relowner=10' ? 1 : 2;
    assert.equal(sql.split(before).length - 1, expected, 'ORDERED_MULTI_CATALOG_PREIMAGE');
    sql = sql.replaceAll(before, after);
  }
  return sql;
}

const permissionObjects = new Set([
  'User', 'UserPosition', 'Position', 'ProjectMember', 'ProjectRosterMember', 'Project',
  'OperatingFact', 'OperatingImpactEntry', 'OperatingCostAttributionConfirmation', 'ExpensePublicCashCostLink',
  'RegisteredOperationalPayment', 'ExpenseClaimPaymentExecution', 'PaymentExecutionRefund', 'PaymentExecution',
  'PaymentRequest', 'RegisteredFundAccount', 'CompanyEntityVersion', 'CompanyEntity', 'ProjectAffiliateAssignment',
  'ProjectParticipatingCompany', 'ClearingCase', 'AuditLog', 'PaymentExecutionCorrection', 'RegisteredPaymentVoucher',
  'ProjectFundDisputeEntry', 'ProjectFundDisputeReplacement', 'ProjectNecessaryExpenseReserveEntry',
  'ProjectNecessaryExpenseReserveReplacement', 'HistoricalFinancialTakeoverRowMapping',
  'CompanyTransfer', 'CompanyTransferEvent', 'InterEntityRelationshipEntry', 'CompanyTransferOriginalDebtCorrection',
  'jg_company_transfer_correction_delta',
  'jg_read_payment_refund_capacity_v1', 'jg_read_payment_projection_corrections_v1',
  'jg_find_payment_projection_correction_executions_v1'
]);
function classifyPermissionText(text) {
  const match = /permission denied for (?:table|relation|function) ["']?([A-Za-z][A-Za-z0-9_]*)(?:["'\s:(]|$)/u.exec(text);
  return match ? (permissionObjects.has(match[1]) ? match[1] : 'OTHER') : undefined;
}
function classifyPermissionLog(before, after) {
  if (typeof before !== 'string' || typeof after !== 'string' || !after.startsWith(before)) return 'UNAVAILABLE';
  return classifyPermissionText(after.slice(before.length));
}

function classifyRaceDiagnostic(text) {
  const match = /\bJG400_RACE_(RC|SER)_(REFUND|CORRECTION)_(P2034|P2010|P2003|P2004|P2028|OTHER)_(23514|40001|40P01|OTHER)\b/u.exec(text);
  return match ? { isolation: match[1], first: match[2], prismaCode: match[3], sqlstate: match[4] } : undefined;
}

function classifySuiteFailure(report, child, testFile) {
  if (child.error?.code === 'ETIMEDOUT') return { kind: 'JEST_TIMEOUT' };
  if (child.signal) return { kind: 'JEST_TERMINATED' };
  const messages = Array.isArray(report?.testResults) ? report.testResults.map(row => typeof row?.message === 'string' ? row.message : '').join('\n') : '';
  if (/\bTS\d{4}\b|typescript|failed to compile/iu.test(messages)) {
    const clean = stripVTControlCharacters(messages);
    const code = clean.match(/\bTS\d{4}\b/u)?.[0];
    let line;
    if (typeof testFile === 'string' && /^src\/[a-zA-Z0-9_./-]+\.spec\.ts$/u.test(testFile)) {
      const escaped = testFile.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
      const match = clean.match(new RegExp(`(?:^|[\\s/])${escaped}:(\\d{1,6}):(\\d{1,6})\\s*-\\s*error\\s+(TS\\d{4})\\b`, 'mu'));
      if (match && match[3] === code && Number(match[1]) > 0) line = Number(match[1]);
    }
    return { kind: 'JEST_COMPILE', ...(code && { code }), ...(line && { line }) };
  }
  if (/Cannot find module|MODULE_NOT_FOUND/u.test(messages)) return { kind: 'MODULE_NOT_FOUND' };
  if (/PrismaClientInitializationError/u.test(messages)) return { kind: 'PRISMA_INITIALIZATION' };
  if (report?.testResults?.some(row => row.status === 'failed')) return { kind: 'JEST_SUITE_FAILURE' };
  if (child.error) return { kind: 'JEST_PROCESS_ERROR' };
  if (child.status !== 0) return { kind: 'JEST_PROCESS_FAILURE' };
  return { kind: 'JEST_REPORT_INCOMPLETE' };
}

// Defer failure until the installer has completed its own post-consumer and
// cleanup checks. Store fixed labels only, never private exception text.
async function runPostBusinessChecks(receipt, checks, captureFailure) {
  captureFailure();
  receipt.postBusinessChecks = [];
  for (const [label, check] of checks) {
    try {
      await check();
      receipt.postBusinessChecks.push({ label, status: 'passed' });
    } catch {
      receipt.postBusinessChecks.push({ label, status: 'failed' });
    }
  }
}
async function runGuardedConsumer(receipt, business, cleanup) {
  try {
    await business();
  } catch (error) {
    const code = error instanceof Error && /^[A-Z0-9_]{1,100}$/u.test(error.message) ? error.message : undefined;
    const observation = error && typeof error === 'object' ? error.psqlObservation : null;
    const sqlstate = typeof observation?.sqlstate === 'string' && /^[0-9A-Z]{5}$/u.test(observation.sqlstate) ? observation.sqlstate : undefined;
    const allowedMarkers = ['PAYMENT_RUNTIME_READ_REQUIRED', 'PAYMENT_RUNTIME_ROLE_INVALID', 'PAYMENT_RUNTIME_FUNCTION_MISSING',
      'PAYMENT_RUNTIME_PUBLIC_FUNCTION', 'PAYMENT_RUNTIME_GRANT_NOT_RESTRICTED'];
    const marker = allowedMarkers.includes(observation?.marker) ? observation.marker : undefined;
    receipt.consumerFailure = { kind: 'CONSUMER_SETUP_OR_PROCESS_FAILURE', ...(code && { code }),
      ...(sqlstate && { sqlstate }), ...(marker && { marker }), ...(observation?.permissionDenied === true && { permissionDenied: true }) };
  } finally {
    try { await cleanup(); }
    catch { receipt.consumerCleanupFailure = { kind: 'CONSUMER_CLEANUP_FAILURE' }; }
  }
}
module.exports = { orderedPaymentFreshSources, classifyOrderedFundV7Failure, classifyOrderedFundV7, assertOrderedFundV7Result, orderedFundV7Sources, orderedFundCatalogs, assertOrderedFundCatalogs, assertOrderedHistoryPostchecks, orderedHistoryCatalogSql, orderedB7Sql, orderedB7Sql354, orderedIssue417Sources, orderedOutsideWitness289, orderedA28Sources, multiWitnessCatalogForOwner, paymentRoleCreateSql, paymentRoleGrantsSql, paymentRuntimeRevokeSql, paymentRoleRevokeSql, paymentRoleDropSql, paymentGuardsSql, paymentGrantsSql, assertOrderedInstallerPostchecks, orderedSuiteComplete, readJestReport, classifySuiteFailure, classifyRaceDiagnostic, classifyPermissionText, classifyPermissionLog, runPostBusinessChecks, runGuardedConsumer };
