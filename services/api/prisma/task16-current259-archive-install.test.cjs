'use strict';
const {historicalQualificationSchemaHash,useHistoricalQualificationSchemaFile}=require('./testdata/historical-qualification-schema.cjs');
useHistoricalQualificationSchemaFile();

const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { test } = require('node:test');
const { runInThisContext } = require('node:vm');

test('production outside sequence restricts the administrator transition to the TLS installer', () => {
 const {renderProductionOutsideSequence}=require('./task16-current259-archive-install.cjs');
 const input={ownerName:'production_owner',ownerOid:'16384',adminOid:'10',outsideRoleNames:['issuer_login','issuer_owner','executor_login','executor_owner']};
 const sql=renderProductionOutsideSequence(input);
 const reset=sql.indexOf('RESET SESSION AUTHORIZATION;');
 const tls=sql.indexOf('PERFORM public.jg_install_direct_outside_runtime_tls_v2();');
 const restore=sql.indexOf('SET SESSION AUTHORIZATION "production_owner";');
 assert.ok(reset>0 && tls>reset && restore>tls);
 assert.equal((sql.match(/RESET SESSION AUTHORIZATION;/gu)||[]).length,1);
 assert.match(sql,/pg_roles WHERE oid=10::oid AND rolsuper/u);
 assert.match(sql,/pg_stat_ssl WHERE pid=pg_catalog\.pg_backend_pid\(\) AND ssl/u);
 assert.match(sql,/current_setting\('transaction_isolation'\)<>'serializable'/u);
 assert.match(sql,/current_setting\('transaction_read_only'\)<>'off'/u);
 assert.doesNotMatch(sql,/\b(?:BEGIN TRANSACTION|COMMIT|ROLLBACK)\b/u);
 for(const bad of [{...input,adminOid:input.ownerOid},{...input,ownerName:'bad"; SELECT 1'}, {...input,outsideRoleNames:['issuer_login','issuer_login','executor_login','executor_owner']}]) {
  assert.throws(()=>renderProductionOutsideSequence(bad),/CURRENT259_ARCHIVE_INSTALL_QUALIFICATION/u);
 }
});

const expectedInstallers = [
  'jg_install_contract_direct_archive_outside_v1',
  'jg_install_direct_outside_operating_archive_read_v2',
  'jg_install_direct_outside_operating_parent_v2',
  'jg_install_direct_outside_operating_slot_v2',
  'jg_install_direct_outside_operating_version_v2',
  'jg_install_direct_outside_runtime_tls_v2',
  'jg_install_direct_outside_operating_assignment_lock_v2',
  'jg_install_direct_outside_operating_reference_clock_v2',
  'jg_install_direct_outside_operating_pair_v2',
  'jg_install_direct_outside_operating_archive_completion_v2',
  'jg_install_direct_outside_operating_generation_v2',
  'jg_install_direct_outside_operating_nonce_v2',
  'jg_install_direct_outside_operating_basis_bridge_v2',
  'jg_install_contract_direct_upward_v2',
];

function model(alter = row => row, alterClaim = () => {}, migrationCount = 261, authOnly=false) {
  const handle = Object.freeze({}), provisionResult = Object.freeze({});
  const runId = '01234567-89ab-cdef-0123-456789abcdef';
  const databaseIdentity = {
    database: 'jg_task01_0123456789abcdef0123456789abcdef', databaseOid: '16384',
    namespaceOid: '2200', systemIdentifier: '1234567890123456789', ownerOid: '10',
  };
  const roles = [
    ['jg_c259_outside_executor_login', true], ['jg_c259_outside_executor_owner', false],
    ['jg_c259_outside_issuer_login', true], ['jg_c259_outside_issuer_owner', false],
    ['jg_c259_upward_issuer_login', true], ['jg_c259_upward_issuer_owner', false],
    ['jg_c259_upward_runtime_login', true], ['jg_task01_observer', true], ['jg_task01_runtime', true],
  ].map(([name, login], index) => ({ name, login, oid: String(17001 + index), xmin: '701', unlimitedValidity: true,
    limit: login ? 1 : 0, password: name.startsWith('jg_task01_') ? 'scram' : 'absent' }));
  const completion = {
    status: authOnly?'CURRENT261_AUTH_ONLY_ROLES_PROVISIONED_NOT_ADMISSION':'CURRENT259_ROLES_PROVISIONED_NOT_ADMISSION', executionAllowed: false, nativeAdmission: false,
    sourceSha: 'a'.repeat(40), runId, containerId: 'b'.repeat(64), databaseIdentity,
    ordinary: { name: 'jg_fixture_app_' + 'c'.repeat(24), oid: '16390', login: true, limit: 0, password: 'absent' },
    roles, commitXid: '701', databaseAcl: { before: [], after: [{
      name: databaseIdentity.database, oid: databaseIdentity.databaseOid, owner: '10',
      acl: [['10', '0', 'CONNECT', false], ['10', '0', 'TEMPORARY', false]],
    }], effective: {} },
  };
  const fs = require('node:fs');
  const root = join(__dirname, 'migrations');
  const { createHash } = require('node:crypto');
  const ledger = fs.readdirSync(root, { withFileTypes: true }).filter(item => item.isDirectory())
    .map(item => item.name).sort().slice(0,migrationCount).map(name => ({ name, sha256: createHash('sha256').update(readFileSync(join(root, name, 'migration.sql'))).digest('hex'), finished: true, rolledBack: false }));
  const source = { candidateSha: completion.sourceSha, tree: 'd'.repeat(40), sourceSealSha256: 'e'.repeat(64) };
  source.profile = structuredClone(require('./task16-current259-profile.cjs').qualifyCurrent259Source({ candidateSha: source.candidateSha,
    sealSha256: source.sourceSealSha256, schemaSha256: historicalQualificationSchemaHash(),
    migrations: ledger.map(row => ({ path: `services/api/prisma/migrations/${row.name}/migration.sql`, sha256: row.sha256 })) }));
  alterClaim({ source, completion });
  function freeze(value) {
    if (value && typeof value === 'object') {
      for (const child of Object.values(value)) freeze(child);
      Object.freeze(value);
    }
  }
  freeze(completion);
  const calls = [];
  let closed = 0, expired = false, used = false;
  const check = () => { if (expired) throw Error('expired'); };
  const resource = {
    containerId: completion.containerId,
    databaseName: databaseIdentity.database,
    async execOwnerSql(sql, phase) {
      calls.push({ sql, phase });
      if (phase === 'current259-seven-before') {
        const read = name => readFileSync(join(__dirname, name), 'utf8');
        const original = new Function('require','__dirname',read('task16-current259-seven-install.test.cjs')+'\nreturn {model,registry};')(name => name==='node:test'?{test(){}}:require(name),__dirname);
        const registry = structuredClone(original.registry);
        registry.publicRoutine.acl[1][1] = completion.ordinary.oid;
        const nonce = /'nonce','([a-f0-9]{64})'/u.exec(sql)?.[1];
        return { stdout: JSON.stringify(alter({ nonce, phase,
          backendPid: 703, backendStart: '2026-11-11T00:00:00.000004Z', pre: {...original.model(),nonce}, registry,
          fileRoles: ['10', completion.ordinary.oid], catalogSha256: '9'.repeat(64), installXid: null, commitStatus: null }, phase)) };
      }
      const nonce = /'challenge','([0-9a-f]{64})'/u.exec(sql)?.[1];
      assert.ok(nonce);
      const pre = phase === 'archive-install-before', write = phase.endsWith('-write'), combined = phase.includes('-registered-');
      return { stdout: JSON.stringify(alter({
        challenge: nonce, phase, backendPid: pre ? 700 : write ? 701 : 702,
        backendStart: pre ? '2026-11-11T00:00:00.000001Z' : write ? '2026-11-11T00:00:00.000002Z' : '2026-11-11T00:00:00.000003Z',
        catalogSha256: (pre ? '1' : '2').repeat(64), registrySha256: (combined ? '8' : '3').repeat(64), pendingSha256: '6'.repeat(64),
        installXid: pre ? null : '702', commitStatus: write || pre ? null : 'committed',
        closureSha256: pre ? null : '4'.repeat(64), bindingSha256: pre ? null : '5'.repeat(64),
        ...(combined ? { originalRegistrySha256: '3'.repeat(64), sevenCatalogSha256: '7'.repeat(64) } : {}),
      }, phase)) };
    },
  };
  const continuityToken=Object.freeze({});let continuityCalls=0;
  const checkContinuity=token=>{assert.equal(token,continuityToken);continuityCalls++;};
  const view = { source, runId, resource, check, verifyFull: check, checkContinuity };
  const ports = {
    './task16-current259-role-provision.cjs': {
      claimCurrent261AuthOnlyDiagnosticRoles(result,actualHandle){assert.equal(authOnly,true);assert.equal(result,provisionResult);assert.equal(actualHandle,handle);assert.equal(used,false);used=true;return{source,completion,check,checkContinuity,executionPurpose:'AUTH_ONLY_DIAGNOSTIC'};},
      claimCurrent259ProvisionedRoles(result, actualHandle) {
        assert.equal(result, provisionResult);
        assert.equal(actualHandle, handle);
        assert.equal(used, false);
        used = true;
        return { source, completion, check, checkContinuity };
      },
    },
    './task16-current259-owned-resource.cjs': {
      claimCurrent259TechnicalResource(value) { assert.equal(value, handle); return view; },
      async closeCurrent259OwnedResource(value) { assert.equal(value, handle); closed++; expired = true; },
    },
  };
  const file = join(__dirname, 'task16-current259-archive-install.cjs');
  const module = { exports: {} };
  runInThisContext(`(function(require,module,__dirname){${readFileSync(file, 'utf8')}\n})`, { filename: file })(
    name => Object.hasOwn(ports, name) ? ports[name] : require(name), module, __dirname,
  );
  return { ...module.exports, source, resource, continuityToken,continuityCalls:()=>continuityCalls, calls, handle, provisionResult, suppliedRoles: completion,
    expire: () => { expired = true; }, closed: () => closed };
}

test('the qualified archive and registered-file chain preserves both before contracts and installs once before the new backend', async () => {
  const f = model();
  const result = await f.installCurrent259ArchiveAuthoritiesWithRegisteredFileSource(f.provisionResult,f.handle);
  assert.deepEqual(f.calls.map(x=>x.phase),['archive-install-before','current259-seven-before','archive-registered-write','archive-registered-committed']);
  assert.match(f.calls[0].sql,/REPEATABLE READ READ ONLY/u);
  assert.match(f.calls[1].sql,/SERIALIZABLE READ WRITE[\s\S]+ROLLBACK;/u);
  const sql=f.calls[2].sql;
  const markers=['CURRENT259_SEVEN_INSTALL_PREIMAGE_DRIFT','PERFORM public.jg_install_contract_direct_archive_outside_v1',
    'PERFORM public.jg_install_direct_outside_operating_basis_bridge_v2','CURRENT259_ARCHIVE_INSTALL_REGISTERED_MIDSTATE',
    'CREATE TABLE public."RegisteredPaymentFunding"','RENAME TO jg_file_business_binding_columns_before_registered_payment',
    'upward := public.jg_install_contract_direct_upward_v2','CURRENT259_ARCHIVE_INSTALL_POSTSTATE'];
  let previous=-1;for(const marker of markers){const at=sql.indexOf(marker,previous+1);assert.ok(at>previous,marker);previous=at;}
  assert.equal([...sql.matchAll(/^COMMIT;/gmu)].length,1);
  assert.ok(sql.startsWith('\\set VERBOSITY verbose\n'));
  assert.match(sql,/SET log_error_verbosity TO 'terse';/u);
  assert.ok(f.calls[3].sql.startsWith('\\set VERBOSITY terse\n'));
  assert.match(f.calls[3].sql,/pg_xact_status\('702'::xid8\)/u);
  assert.equal(result.registeredFileSource,true);
  assert.equal(result.nativeAdmission,false);
  const lease=f.claimCurrent259ArchiveInstallation(result,f.handle);
  assert.equal(lease.completion,result);
  assert.throws(()=>f.claimCurrent259ArchiveInstallation(result,f.handle));
});

test('both archive writers bind the three frozen outside native routines before the upward splice', async () => {
  const migration = readFileSync(join(__dirname,
    'migrations/20261111092000_contract_direct_outside_operating_executor_v2/migration.sql'), 'utf8');
  const { createHash } = require('node:crypto');
  const bindings = [
    ['observe', 'public.jg_observe_direct_outside_issuer_tls_v2()', 'jg_c259_outside_issuer_login', 'jg_c259_outside_issuer_owner'],
    ['issue', 'public.jg_issue_direct_outside_operating_v2(uuid,text,text,text,text,integer,text,text,jsonb)',
      'jg_c259_outside_issuer_owner', 'jg_c259_outside_issuer_login'],
    ['execute', 'public.jg_execute_direct_outside_operating_v2(uuid,uuid,text,text,text,text,integer,text,text,jsonb)',
      'jg_c259_outside_executor_owner', 'jg_c259_outside_executor_login'],
  ];
  for (const registered of [false, true]) {
    const f = model();
    const install = registered ? f.installCurrent259ArchiveAuthoritiesWithRegisteredFileSource : f.installCurrent259ArchiveAuthorities;
    await install(f.provisionResult, f.handle);
    const writer = f.calls.find(call => call.phase.endsWith('-write')).sql;
    const after = f.calls.find(call => call.phase.endsWith('-committed')).sql;
    const wiring = writer.match(/<<archive_outside_native>>([\s\S]+?)END archive_outside_native;/u);
    assert.ok(wiring);
    const position = writer.indexOf(wiring[0]);
    assert.ok(writer.indexOf('PERFORM public.jg_install_direct_outside_operating_basis_bridge_v2') < position);
    assert.ok(position < writer.indexOf('upward := public.jg_install_contract_direct_upward_v2'));
    for (const [body, signature, owner, caller] of bindings) {
      const definition = migration.split('$'+body+'$');
      assert.equal(definition.length, 3);
      const digest = createHash('sha256').update(definition[1]).digest('hex');
      assert.ok(wiring[1].includes([signature, digest, owner, caller].map(value => "'" + value + "'").join(',')));
    }
    assert.match(wiring[1], /OUTSIDE_NATIVE_PREIMAGE[\s\S]+ALTER FUNCTION[\s\S]+GRANT EXECUTE ON FUNCTION[\s\S]+OUTSIDE_NATIVE_POSTIMAGE/u);
    assert.match(wiring[1], /to_jsonb\(p\)-ARRAY\['proowner','proacl'\][\s\S]+IS NOT DISTINCT FROM prior_metadata/u);
    assert.doesNotMatch(after, /<<archive_outside_native>>/u);
  }
});

test('the archive writer preserves only a fixed first SQL diagnostic on its rejected phase',async()=>{
 const detail={sqlState:'P0002',section:'ARCHIVE_FINAL',routine:'jg_install_contract_direct_upward_v2',sourceLine:94,
  raw:'private error context'};
 const f=model((row,phase)=>{
  if(phase==='archive-registered-write')throw Object.assign(new Error('private error context'),
   {code:'TASK01_RESOURCE_COMMAND_FAILED',archiveWriteFailure:detail});
  return row;
 });
 await assert.rejects(f.installCurrent259ArchiveAuthoritiesWithRegisteredFileSource(f.provisionResult,f.handle),error=>{
  assert.equal(error.code,'CURRENT259_ARCHIVE_INSTALL_COMMIT_UNCONFIRMED');
  assert.deepEqual(error.archiveWriteFailure,{sqlState:'P0002',section:'ARCHIVE_FINAL',
    routine:'jg_install_contract_direct_upward_v2',sourceLine:94});
  assert.doesNotMatch(JSON.stringify(error),/private|raw/u);
  return true;
 });
 assert.equal(f.calls.at(-1).phase,'archive-registered-write');
 assert.equal(f.closed(),1);
});

test('the combined writer rejects an executor already present in the original seven-file closure',async()=>{
 const f=model((row,phase)=>{
  if(phase==='current259-seven-before')row.fileRoles.push('17002');
  return row;
 });
 await assert.rejects(f.installCurrent259ArchiveAuthoritiesWithRegisteredFileSource(f.provisionResult,f.handle),
  error=>error.code==='CURRENT259_ARCHIVE_INSTALL_PRESTATE_REJECTED'&&error.phase==='current259-seven-before');
 assert.deepEqual(f.calls.map(x=>x.phase),['archive-install-before','current259-seven-before']);
 assert.equal(f.closed(),1);
});

test('the registered-file postimages never require the now-installed voucher relation to be absent',async()=>{
 const f=model();
 await f.installCurrent259ArchiveAuthoritiesWithRegisteredFileSource(f.provisionResult,f.handle);
 const [archiveBefore,,writer,committed]=f.calls.map(call=>call.sql);
 const originalOnly=/to_regclass\('public\."RegisteredPaymentVoucher"'\) IS NOT NULL/u;
 const before=writer.match(/DO \$archive_registered_before\$([\s\S]+?)\$archive_registered_before\$;/u)[1];
 assert.match(archiveBefore,originalOnly);
 assert.match(before,originalOnly);
 for(const sql of [writer,committed]){
  const after=sql.match(/DO \$archive_registered_final\$([\s\S]+?)\$archive_registered_final\$;/u)[1];
  assert.doesNotMatch(after,originalOnly);
  assert.match(after,/transaction_read_only[\s\S]+CURRENT259_ARCHIVE_INSTALL_LEDGER[\s\S]+CURRENT259_ARCHIVE_INSTALL_ROUTINES/u);
  assert.match(after,/jg_file_business_binding_columns_before_registered_payment\(\)[\s\S]+CURRENT259_ARCHIVE_INSTALL_COLLISION_POSTIMAGE/u);
  assert.match(after,/'proname','jg_file_business_binding_columns','proconfig',NULL::text\[\]/u);
 }
});

for(const [phase,key,value,calls] of [
 ['archive-registered-write','originalRegistrySha256','0'.repeat(64),3],
 ['archive-registered-write','registrySha256','3'.repeat(64),3],
 ['archive-registered-write','installXid','701',3],
 ['archive-registered-committed','sevenCatalogSha256','0'.repeat(64),4],
 ['archive-registered-committed','backendPid',703,4],
 ['archive-registered-committed','commitStatus','in progress',4],
])test('combined '+phase+' rejects changed '+key+' and never issues a continuation',async()=>{
 const f=model((row,current)=>current===phase?{...row,[key]:value}:row);
 await assert.rejects(f.installCurrent259ArchiveAuthoritiesWithRegisteredFileSource(f.provisionResult,f.handle),
  error=>error.code==='CURRENT259_ARCHIVE_INSTALL_COMMIT_UNCONFIRMED'&&error.phase===phase);
 assert.equal(f.calls.length,calls);
 assert.equal(f.closed(),1);
 await assert.rejects(f.installCurrent259ArchiveAuthorities(f.provisionResult,f.handle));
 assert.equal(f.calls.length,calls);
});

test('qualified owned roles install the fixed archive chain and require a new backend commit readback', async () => {
  const f = model();
  const receipt = await f.installCurrent259ArchiveAuthorities(f.provisionResult, f.handle);
  assert.deepEqual(f.calls.map(call => call.phase), ['archive-install-before', 'archive-install-write', 'archive-install-committed']);
  const sql = f.calls[1].sql;
  assert.deepEqual([...sql.matchAll(/(?:PERFORM|:=) public\.(jg_install_[a-z0-9_]+)\(/gu)].map(match => match[1]), expectedInstallers);
  assert.match(sql, /jg_install_contract_direct_archive_outside_v1\('jg_c259_outside_issuer_login'::name,'jg_c259_outside_issuer_owner'::name,'jg_c259_outside_executor_login'::name,'jg_c259_outside_executor_owner'::name\)/u);
  assert.match(sql, /jg_install_contract_direct_upward_v2\('jg_c259_upward_issuer_login'::text,'jg_c259_upward_issuer_owner'::text,'jg_c259_upward_runtime_login'::text,install_nonce\)/u);
  assert.match(sql, /BEGIN ISOLATION LEVEL SERIALIZABLE/u);
  assert.match(f.calls[2].sql, /pg_catalog\.pg_xact_status/u);
  assert.equal(receipt.installXid, '702');
  assert.equal(receipt.upwardClosureSha256, '4'.repeat(64));
  assert.equal(receipt.ordinary.oid, '16390');
  assert.equal(JSON.stringify(receipt).includes('channelNonce'), false);
  const claimed = f.claimCurrent259ArchiveInstallation(receipt, f.handle);
  assert.equal(claimed.completion, receipt);
  assert.throws(() => f.claimCurrent259ArchiveInstallation(receipt, f.handle));
  f.expire();
  assert.throws(() => claimed.check());
});

for (const [title, change] of [
  ['an uncommitted XID', row => { row.commitStatus = 'in progress'; }],
  ['a reused write backend', row => { row.backendPid = 701; row.backendStart = '2026-11-11T00:00:00.000002Z'; }],
  ['different binding rows', row => { row.bindingSha256 = '7'.repeat(64); }],
  ['a changed pending source binding', row => { row.pendingSha256 = '7'.repeat(64); }],
  ['different installed catalog', row => { row.catalogSha256 = '8'.repeat(64); }],
]) {
  test(`commit readback rejects ${title} and retires the original owned resource`, async () => {
    const f = model((row, phase) => { if (phase === 'archive-install-committed') change(row); return row; });
    await assert.rejects(f.installCurrent259ArchiveAuthorities(f.provisionResult, f.handle), error =>
      error.code === 'CURRENT259_ARCHIVE_INSTALL_COMMIT_UNCONFIRMED' && error.phase === 'archive-install-committed');
    assert.equal(f.calls.length, 3);
    assert.equal(f.closed(), 1);
    await assert.rejects(f.installCurrent259ArchiveAuthorities(f.provisionResult, f.handle), /QUALIFICATION/u);
    assert.equal(f.calls.length, 3);
  });
}

test('prestate mismatch never reaches the write phase', async () => {
  const f = model((row, phase) => {
    if (phase === 'archive-install-before') row.challenge = '9'.repeat(64);
    return row;
  });
  await assert.rejects(f.installCurrent259ArchiveAuthorities(f.provisionResult, f.handle), /PRESTATE_REJECTED/u);
  assert.deepEqual(f.calls.map(call => call.phase), ['archive-install-before']);
  assert.equal(f.closed(), 1);
});

test('a changed original registry prevents the committed continuation', async () => {
  const f = model((row, phase) => {
    if (phase === 'archive-install-write') row.registrySha256 = '9'.repeat(64);
    return row;
  });
  await assert.rejects(f.installCurrent259ArchiveAuthorities(f.provisionResult, f.handle), /COMMIT_UNCONFIRMED/u);
  assert.deepEqual(f.calls.map(call => call.phase), ['archive-install-before', 'archive-install-write']);
  assert.equal(f.closed(), 1);
});

test('plain provision and archive receipts cannot replace the private same-handle claims', async () => {
  const f = model();
  await assert.rejects(f.installCurrent259ArchiveAuthorities({}, f.handle));
  assert.equal(f.calls.length, 0);
  const installed = await f.installCurrent259ArchiveAuthorities(f.provisionResult, f.handle);
  assert.throws(() => f.claimCurrent259ArchiveInstallation({ ...installed }, f.handle), /QUALIFICATION/u);
  assert.throws(() => f.claimCurrent259ArchiveInstallation(installed, {}), /QUALIFICATION/u);
  assert.equal(f.claimCurrent259ArchiveInstallation(installed, f.handle).completion, installed);
});

for (const [title, alterClaim] of [
  ['an ordinary role switched to NOLOGIN', ({ completion }) => { completion.ordinary.login = false; }],
  ['an ordinary OID reused for a dedicated role', ({ completion }) => { completion.roles[0].oid = completion.ordinary.oid; }],
  ['a changed ledger checksum', ({ source }) => { source.profile.ledger[0].sha256 = 'f'.repeat(64); }],
]) {
  test(`qualification rejects ${title} before any SQL transport`, async () => {
    const f = model(undefined, alterClaim);
    await assert.rejects(f.installCurrent259ArchiveAuthorities(f.provisionResult, f.handle), /PRESTATE_REJECTED/u);
    assert.equal(f.calls.length, 0);
    assert.equal(f.closed(), 1);
  });
}

test('a write transport failure retains its fixed phase without disclosing the SQL exception', async () => {
  const f = model((row, phase) => {
    if (phase === 'archive-install-write') throw Error('synthetic private error');
    return row;
  });
  await assert.rejects(f.installCurrent259ArchiveAuthorities(f.provisionResult, f.handle), error =>
    error.message === 'CURRENT259_ARCHIVE_INSTALL_COMMIT_UNCONFIRMED' && error.phase === 'archive-install-write');
  assert.deepEqual(f.calls.map(call => call.phase), ['archive-install-before', 'archive-install-write']);
  assert.equal(f.closed(), 1);
});

test('upward channel nonce is generated inside the installer transaction', async () => {
  const f = model();
  await f.installCurrent259ArchiveAuthorities(f.provisionResult, f.handle);
  assert.match(f.calls[1].sql, /install_nonce := pg_catalog\.gen_random_uuid\(\);/u);
  for (const { sql } of f.calls) assert.doesNotMatch(sql, /'[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}'/u);
});

for (const [title, change] of [
  ['a role xmin from another transaction', role => { role.xmin = '702'; }],
  ['a role with an expiration', role => { role.unlimitedValidity = false; }],
]) {
  test(`qualification rejects ${title}`, async () => {
    const f = model(undefined, ({ completion }) => change(completion.roles[0]));
    await assert.rejects(f.installCurrent259ArchiveAuthorities(f.provisionResult, f.handle), /PRESTATE_REJECTED/u);
    assert.equal(f.calls.length, 0);
  });
}

test('all three owner scripts recheck role tuple identity and the exact observer setting', async () => {
  const f = model();
  await f.installCurrent259ArchiveAuthorities(f.provisionResult, f.handle);
  for (const { sql } of f.calls) {
    assert.ok(sql.includes('r.xmin::text=expected.xmin'));
    assert.ok(sql.includes('r.rolvaliduntil IS NULL'));
    assert.ok(sql.includes('pg_catalog.pg_db_role_setting'));
    assert.ok(sql.includes('default_transaction_read_only=on'));
  }
});

test('archive install verifies the historical collision set and grants its fixed overlay before M234', async () => {
  const f = model();
  await f.installCurrent259ArchiveAuthorities(f.provisionResult, f.handle);
  const [before, write, committed] = f.calls.map(call => call.sql);
  const grant = 'GRANT EXECUTE ON FUNCTION %s TO %I';
  assert.ok(write.includes(grant) && write.indexOf(grant) < write.indexOf('PERFORM public.jg_install_contract_direct_archive_outside_v1'));
  assert.ok(!before.includes(grant) && !committed.includes(grant));
  assert.ok(write.includes('CURRENT259_ARCHIVE_INSTALL_COLLISION_PREIMAGE'));
  assert.ok(committed.includes('CURRENT259_ARCHIVE_INSTALL_COLLISION_POSTIMAGE'));
  // NULL is the recorded PostgreSQL default, including its original PUBLIC
  // execute; only the fixed 204 registry replacement may match that default.
  assert.match(before,/COALESCE\(pg_catalog\.to_jsonb\(live\.proacl\),'null'::jsonb\) IS DISTINCT FROM historical->'acl'/u);
  assert.match(before,/historical->'acl'='null'::jsonb THEN pg_catalog\.acldefault\('f'/u);
  assert.match(before,/entry->>1='0' AND \(NOT default_acl_ok OR entry->>0<>/u);
  assert.match(before,/entry->>3<>'false'/u);
  assert.match(before,/NOT default_acl_ok AND pg_catalog\.has_function_privilege/u);
  assert.match(before,/collision\.signature='public\.jg_file_business_binding_columns\(\)'/u);
  assert.match(before,/pg_catalog\.to_regprocedure\('public\.jg_file_business_binding_columns_before_contract_archive_v2\(\)'\)/u);
  assert.match(committed,/old_acl \|\| pg_catalog\.jsonb_build_array/u);
  assert.match(before,/p\.oid::text=predecessor->>'oid' AND p\.proowner=/u);
  assert.match(before,/pg_catalog\.jsonb_array_elements_text\(predecessor->'acl'\)/u);
  assert.match(committed,/pg_catalog\.aclexplode\(p\.proacl\) a\) IS NOT DISTINCT FROM/u);
});

test('database ACL provenance crosses only the same-handle archive continuation', async () => {
  const f = model();
  const receipt = await f.installCurrent259ArchiveAuthorities(f.provisionResult, f.handle);
  assert.equal(Object.hasOwn(receipt, 'databaseAcl'), false);
  assert.equal(Object.hasOwn(receipt, 'roleCompletion'), false);
  const continuation = f.claimCurrent259ArchiveInstallation(receipt, f.handle);
  assert.equal(continuation.roleCompletion, f.suppliedRoles);
  assert.equal(continuation.roleCompletion.databaseAcl.after[0].oid, '16384');
  assert.ok(Object.isFrozen(continuation.roleCompletion.databaseAcl.after[0].acl));
});

test('the registered archive prestate retains the common fixed owner diagnostic before closing',async()=>{
 const f=model((row,phase)=>{
  if(phase==='current259-seven-before'){
   throw Object.assign(Error('private database message'),{code:'TASK01_RESOURCE_COMMAND_FAILED',
    sevenOwnerFailure:{sqlState:'P0001',guard:'CURRENT259_SEVEN_INSTALL_SCOPE',section:'SCOPE_GUARD',scopeReason:'OPERATING_IMPACT_ROUTINE',raw:'private field'}});
  }
  return row;
 });
 await assert.rejects(f.installCurrent259ArchiveAuthoritiesWithRegisteredFileSource(f.provisionResult,f.handle),error=>{
  assert.equal(error.code,'CURRENT259_ARCHIVE_INSTALL_PRESTATE_REJECTED');
  assert.equal(error.phase,'current259-seven-before');
  assert.deepEqual(error.sevenFailure,{phase:'current259-seven-before',boundary:'OWNER_SQL',causeCode:'TASK01_RESOURCE_COMMAND_FAILED',
   sqlState:'P0001',guard:'CURRENT259_SEVEN_INSTALL_SCOPE',section:'SCOPE_GUARD',scopeReason:'OPERATING_IMPACT_ROUTINE'});
  assert.doesNotMatch(JSON.stringify(error),/private/u);
  return true;
 });
 assert.deepEqual(f.calls.map(x=>x.phase),['archive-install-before','current259-seven-before']);
 assert.equal(f.closed(),1);
});

test('the registered archive preserves the fixed parser field and stops before its writer',async()=>{
 const f=model((row,phase)=>{
  if(phase==='current259-seven-before')row.pre.expected.columns.find(column=>column.name==='adjustsEntryId').notNull='private mismatch';
  return row;
 });
 await assert.rejects(f.installCurrent259ArchiveAuthoritiesWithRegisteredFileSource(f.provisionResult,f.handle),error=>{
  assert.equal(error.code,'CURRENT259_ARCHIVE_INSTALL_PRESTATE_REJECTED');
  assert.equal(error.phase,'current259-seven-before');
  assert.deepEqual(error.sevenFailure,{phase:'current259-seven-before',boundary:'READBACK',
   causeCode:'TASK16_CURRENT259_SEVEN_PREIMAGE',preimageField:'adjustsEntryId'});
  assert.doesNotMatch(JSON.stringify(error),/private/u);
  return true;
 });
 assert.deepEqual(f.calls.map(x=>x.phase),['archive-install-before','current259-seven-before']);
 assert.equal(f.closed(),1);
});

test('the historical 259 and explicit 261 archive profiles render independent frozen catalogs', async () => {
  for (const count of [259,261]) {
    const f=model(undefined,undefined,count);
    await f.installCurrent259ArchiveAuthoritiesWithRegisteredFileSource(f.provisionResult,f.handle);
    const sql=f.calls.find(call=>call.phase==='archive-registered-write').sql;
    assert.equal(sql.includes('CURRENT259_ARCHIVE_INSTALL_TASK07_PREIMAGE'),count===261);
    assert.equal(sql.includes('ed2db669d021e3840924545c450f5b345f3d61ee2372c3a57ebb1f74bae20e79'),count===261);
    assert.equal(sql.includes('ffe41b8fd0fabf65e106eff42c983fa15e6d2f11e123b48503f774805fa4ba88'),count===261);
    assert.equal(sql.includes('cbabcde24a8a4b272cf41ddc82705803776bc94d47c560e4dc731ef91cb19fb6'),count===259);
    assert.match(sql,/b32d8a3fa5595422666426732e28902b7d63a2d80b6a831df6b841e860890dd2/u);
  }
  assert.throws(()=>model(undefined,undefined,260),/CURRENT259_SOURCE/u);
  let qualified;
  model(undefined,({source})=>{qualified=source.profile;});
  const {qualifyCurrent259Source}=require('./task16-current259-profile.cjs');
  const raw={candidateSha:qualified.candidateSha,sealSha256:qualified.sealSha256,schemaSha256:qualified.schemaSha256,
    migrations:qualified.ledger.map(row=>({path:`services/api/prisma/migrations/${row.name}/migration.sql`,sha256:row.sha256}))};
  for (const migrations of [
    raw.migrations.map((row,index)=>index===260?{...row,sha256:'0'.repeat(64)}:row),
    [...raw.migrations,{path:'services/api/prisma/migrations/20261111150000_unqualified/migration.sql',sha256:'1'.repeat(64)}],
  ]) assert.throws(()=>qualifyCurrent259Source({...raw,migrations}),/CURRENT259_SOURCE/u);
});

test('archive continuation retains the original role and resource capability without a full-hash call',async()=>{const f=model();const result=await f.installCurrent259ArchiveAuthorities(f.provisionResult,f.handle);const lease=f.claimCurrent259ArchiveInstallation(result,f.handle);lease.checkContinuity(f.continuityToken);assert.equal(f.continuityCalls(),2);assert.throws(()=>lease.checkContinuity({}));});

 test('fixed auth diagnostic claim refuses public strings, clones and proxy previews without granting full authority',()=>{
 const api=require('./task16-current259-archive-install.cjs');assert.equal(typeof api.installCurrent261AuthOnlyDiagnosticArchive,'function');
 for(const v of [{},Object.freeze({executionPurpose:'AUTH_ONLY_DIAGNOSTIC'}),new Proxy({},{})])assert.throws(()=>api.claimCurrent261AuthOnlyDiagnosticArchive(v,{}));
 });

test('auth archive executes the registered SQL chain but yields only its separate one-use diagnostic capability',async()=>{
 const f=model(row=>row,()=>{},261,true),result=await f.installCurrent261AuthOnlyDiagnosticArchive(f.provisionResult,f.handle);
 assert.throws(()=>f.claimCurrent259ArchiveInstallation(result,f.handle));assert.throws(()=>f.claimCurrent261AuthOnlyDiagnosticArchive({...result},f.handle));
 const lease=f.claimCurrent261AuthOnlyDiagnosticArchive(result,f.handle);assert.equal(lease.executionPurpose,'AUTH_ONLY_DIAGNOSTIC');assert.equal(typeof lease.ordinaryAclWitness,'function');
 assert.throws(()=>f.claimCurrent261AuthOnlyDiagnosticArchive(result,f.handle));
});

test('native contract archive pure protocol retains the original registered atomic recipe at the actual owned port',async()=>{
 const f=model(),completion=JSON.parse(JSON.stringify(f.suppliedRoles));delete completion.containerId;
 completion.databaseIdentity={...completion.databaseIdentity,actor:'jg_task01_owner',sessionActor:'jg_task01_owner',actorOid:'10',tls:true,clientAddress:'127.0.0.1',serverAddress:'127.0.0.1',serverPort:55432};
 const api=require('./task16-current259-archive-install.cjs'),protocol=api.beginNativeTask12ArchiveProtocol(JSON.stringify({source:f.source,completion,serverPort:55432}));
 const seven=protocol.acceptBefore((await f.resource.execOwnerSql(protocol.beforeSql,'archive-install-before')).stdout);
 const writer=seven.acceptBefore((await f.resource.execOwnerSql(seven.beforeSql,'current259-seven-before')).stdout);
 const reader=writer.acceptWritten((await f.resource.execOwnerSql(writer.sql,'archive-registered-write')).stdout);
 const result=reader.acceptCommitted((await f.resource.execOwnerSql(reader.sql,'archive-registered-committed')).stdout);
 assert.equal(result.status,'NATIVE_TASK12_ARCHIVE_SOURCE_MATCHED_NOT_ADMISSION');assert.equal(result.installXid,'702');assert.equal(result.nativeAdmission,false);
 for(const call of f.calls){assert.ok(!/(?:pg_catalog\.)?inet_server_port\(\)\s*(?:IS DISTINCT FROM|=)\s*5432/u.test(call.sql));assert.ok(call.sql.includes('55432'));}
 for(const name of expectedInstallers)assert.ok(writer.sql.includes(name));assert.ok(writer.sql.includes('CREATE TABLE public."RegisteredPaymentFunding"'));
 assert.throws(()=>reader.acceptCommitted('{}'));assert.throws(()=>api.readNativeTask12ArchiveProjection({...result}));
 assert.throws(()=>api.beginNativeTask12ArchiveProtocol(JSON.stringify({source:f.source,completion,serverPort:55433})));
});

test('production archive protocol binds the admin witness and keeps readback separate',async()=>{
 const f=model(),completion=JSON.parse(JSON.stringify(f.suppliedRoles));delete completion.containerId;
 completion.databaseIdentity={...completion.databaseIdentity,database:'prod_db',ownerOid:'16999',ownerName:'prod_owner',adminOid:'10',actor:'prod_owner',sessionActor:'prod_owner',actorOid:'16999',tls:true,clientAddress:'127.0.0.1',serverAddress:'127.0.0.1',serverPort:55432};
 completion.databaseAcl.after[0].owner='16999';completion.databaseAcl.after[0].name='prod_db';
 completion.outsideRoleNames=['jg_c259_outside_issuer_login','jg_c259_outside_issuer_owner','jg_c259_outside_executor_login','jg_c259_outside_executor_owner'];
 completion.upwardRoleNames=['jg_c259_upward_issuer_login','jg_c259_upward_issuer_owner','jg_c259_upward_runtime_login'];
 completion.runtimeRoleName='jg_task01_runtime';completion.observerRoleName='jg_task01_observer';
 const api=require('./task16-current259-archive-install.cjs');
 const protocol=api.beginProductionTask12ArchiveProtocol(JSON.stringify({source:f.source,completion,serverPort:55432}));
 assert.match(protocol.beforeSql,/ON COMMIT PRESERVE ROWS/u);
 assert.match(protocol.beforeSql,/SET SESSION AUTHORIZATION "prod_owner"/u);
 assert.match(protocol.beforeSql,/inet_server_port\(\) IS DISTINCT FROM 55432/u);
 assert.match(protocol.beforeSql,/DROP FUNCTION pg_temp\.jg_roles_mismatch/u);
 const seven=protocol.acceptBefore((await f.resource.execOwnerSql(protocol.beforeSql,'archive-install-before')).stdout);
 assert.match(seven.beforeSql,/BEGIN ISOLATION LEVEL SERIALIZABLE READ WRITE/u);
 assert.match(seven.beforeSql,/SET SESSION AUTHORIZATION "prod_owner"/u);
 assert.throws(()=>protocol.acceptBefore('{}'));
 assert.throws(()=>api.beginProductionTask12ArchiveProtocol(JSON.stringify({source:f.source,completion:{...completion,outsideRoleNames:['bad','bad','bad','bad']},serverPort:55432})));
});

test('production protocol composes all installation stages in one guarded write',async()=>{
 const f=model(),completion=JSON.parse(JSON.stringify(f.suppliedRoles));delete completion.containerId;
 completion.databaseIdentity={...completion.databaseIdentity,database:'prod_db',ownerOid:'16999',ownerName:'prod_owner',adminOid:'10',actor:'prod_owner',sessionActor:'prod_owner',actorOid:'16999',tls:true,clientAddress:'127.0.0.1',serverAddress:'127.0.0.1',serverPort:5432};
 completion.databaseAcl.after[0].owner='16999';completion.databaseAcl.after[0].name='prod_db';
 completion.outsideRoleNames=['jg_c259_outside_issuer_login','jg_c259_outside_issuer_owner','jg_c259_outside_executor_login','jg_c259_outside_executor_owner'];
 completion.upwardRoleNames=['jg_c259_upward_issuer_login','jg_c259_upward_issuer_owner','jg_c259_upward_runtime_login'];
 completion.runtimeRoleName='jg_task01_runtime';completion.observerRoleName='jg_task01_observer';
 const fakeSeven={identityWitnessSql:'SELECT 1;',readbackWitnessSql:'SELECT 1;',upwardTransferSql:'SELECT 1;',cleanupUpwardTransferSql:'SELECT 1;',cleanupWitnessSql:'SELECT 1;',
  beforeSql:'BEGIN ISOLATION LEVEL SERIALIZABLE READ WRITE; ROLLBACK;',readBefore:()=>({backendPid:703,backendStart:'2026-11-11T00:00:00.000004Z',writerBefore:'SELECT 1;',writerMiddle:'SELECT 1;',finalCatalog:"'"+'7'.repeat(64)+"'",committedCheck:()=>''})};
 const name='./task16-current259-seven-install.cjs',real=require(name),file=join(__dirname,'task16-current259-archive-install.cjs'),box={exports:{}};
 runInThisContext(`(function(require,module,__dirname){${readFileSync(file,'utf8')}\n})`,{filename:file})(n=>n===name?{...real,createProductionArchiveSevenMaterial:()=>fakeSeven}:require(n),box,__dirname);
 const protocol=box.exports.beginProductionTask12ArchiveProtocol(JSON.stringify({source:f.source,completion,serverPort:5432}));
 const before=await f.resource.execOwnerSql(protocol.beforeSql,'archive-install-before'),seven=protocol.acceptBefore(before.stdout);
 const writer=seven.acceptBefore('{}'),sql=writer.sql;
 const grant=sql.indexOf('GRANT "jg_c259_outside_issuer_owner"'),tls=sql.indexOf('PERFORM public.jg_install_direct_outside_runtime_tls_v2();');
 const upward=sql.indexOf('upward := public.jg_install_contract_direct_upward_v2'),revoke=sql.indexOf('REVOKE "jg_c259_outside_issuer_owner"');
 assert.ok(grant>0&&tls>grant&&upward>tls&&revoke>upward);
 assert.match(sql,/CURRENT259_ARCHIVE_DEFAULT_DRIFT/u);
 assert.match(sql,/allow_temp_membership=true/u);
 assert.match(sql,/allow_temp_membership=false/u);
 const staged=await f.resource.execOwnerSql(sql,'archive-registered-write'),reader=writer.acceptWritten(staged.stdout);
 const committed=await f.resource.execOwnerSql(reader.sql,'archive-registered-committed'),result=reader.acceptCommitted(committed.stdout);
 assert.equal(result.status,'PRODUCTION_ARCHIVE_SOURCE_MATCHED_NOT_ADMISSION');assert.equal(result.executionAllowed,false);
 assert.throws(()=>reader.acceptCommitted('{}'));
});
