'use strict';

// Only the pinned online sample is accepted. The database, Unix socket,
// credentials and database identity belong to this invocation.
const fs = require('node:fs');
const path = require('node:path');
const {spawnSync} = require('node:child_process');
const {createHash, randomBytes} = require('node:crypto');
const {isDeepStrictEqual} = require('node:util');

const socket = '/var/run/postgresql';
const port = 55432;
const database = 'rehearsal';
const inputDir = '/run/jg-peer-copy-input';
const pgBin = '/usr/lib/postgresql/16/bin/';
const env = {PATH:'/usr/bin:/bin', LANG:'C', LC_ALL:'C'};
const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const roleName = value => typeof value === 'string' && /^[a-z_][a-z0-9_$]{0,62}$/u.test(value);
const need = (valid, code) => { if (!valid) throw new Error('PEER_COPY_' + code); };
const publicFailureClasses = new Set(`PEER_COPY_COMMAND PEER_COPY_TARGET PEER_COPY_DATABASE_ACL PEER_COPY_READER PEER_COPY_CAPTURE
  SYNTHETIC_CI_SOURCE SYNTHETIC_CI_HISTORICAL_SCHEMA ISOLATED_CUTOVER_SOURCE TASK16_READONLY_CUTOVER
  TASK16_BACKUP_ACL_PROOF TASK16_BACKUP_ACL_TARGET EARLY_ROLES_LEDGER EARLY_ROLES_WRITE_UNKNOWN EARLY_ROLES_READBACK_UNCONFIRMED
  FROZEN_PREFIX203_SOURCE FROZEN_PREFIX203_INPUT FROZEN_PREFIX203_LEDGER_OR_IDENTITY FROZEN_PREFIX203_INSTANCE_CHANGED
  FROZEN_PREFIX203_READ FROZEN_PREFIX203_QUALIFICATION FROZEN_PREFIX203_QUALIFICATION_UNCONFIRMED FROZEN_PREFIX203_WRITE_UNKNOWN
  FROZEN_PREFIX203_WRITE_COMMITTED_READBACK_UNCONFIRMED FROZEN_POST213_INPUT FROZEN_POST213_SOURCE LOCAL_MIGRATION_TAIL_QUALIFICATION
  CURRENT259_ROLE_PROVISION_BEFORE CURRENT259_ROLE_PROVISION_COMMITTED CURRENT259_ROLE_PROVISION_PRODUCTION_INPUT
  CURRENT259_ROLE_PROVISION_PRODUCTION_BEFORE CURRENT259_ROLE_PROVISION_PRODUCTION_EARLY_IDENTITY CURRENT259_ROLE_PROVISION_PRODUCTION_EARLY_ROLES
  CURRENT259_ROLE_PROVISION_PRODUCTION_EARLY_ACL CURRENT259_ROLE_PROVISION_PRODUCTION_EARLY_ACCESS CURRENT259_ROLE_PROVISION_PRODUCTION_EARLY_READBACK
  CURRENT259_ARCHIVE_INSTALL_QUALIFICATION PRODUCTION_ARCHIVE_PEER PRODUCTION_OWNER_CONNECTION PRODUCTION_ARCHIVE_OWNER_UNCONFIRMED
  PRODUCTION_ARCHIVE_ROLE_UNCONFIRMED PRODUCTION_ARCHIVE_WRITE_UNKNOWN PRODUCTION_ARCHIVE_WRITE_COMMITTED_READBACK_UNCONFIRMED
  PRODUCTION_ARCHIVE_SECRETS_TARGET PRODUCTION_ARCHIVE_SECRETS_WRITE_UNKNOWN PRODUCTION_ARCHIVE_SECRETS_COMMITTED_TLS_UNCONFIRMED
  PRODUCTION_PREFIX_TARGET PRODUCTION_PREFIX_RESULT PRODUCTION_PREFIX_WRITE_UNKNOWN PRODUCTION_PREFIX_CLEANUP_UNCONFIRMED
  PRODUCTION_CLEARING_RUNTIME_TARGET PRODUCTION_CLEARING_RUNTIME_BEFORE PRODUCTION_CLEARING_RUNTIME_WRITE_UNKNOWN PRODUCTION_CLEARING_RUNTIME_READBACK`.split(/\s+/u));
function failureAt(stage, error) {
  const cause = error?.message;
  const known = publicFailureClasses.has(cause) || require('./task16-readonly-cutover.cjs').reconciliationFailureScope(error);
  const detail = known && cause !== 'PEER_COPY_' + stage ? '_CLASS_' + cause : '';
  return new Error('PEER_COPY_FAILED_AT_' + stage + detail);
}

function assertContainer() {
  need(process.platform === 'linux' && process.getuid() === 0 && fs.existsSync('/.dockerenv'), 'ISOLATION');
  const interfaces = fs.readdirSync('/sys/class/net', {withFileTypes:true}).filter(entry => entry.isSymbolicLink());
  const up = interfaces.filter(entry => (Number(fs.readFileSync('/sys/class/net/' + entry.name + '/flags', 'utf8')) & 1) !== 0);
  need(up.length === 1 && up[0].name === 'lo', 'ISOLATION');
  const mounts = fs.readFileSync('/proc/self/mountinfo', 'utf8').trim().split('\n').map(line => {
    const [mount, fsInfo] = line.split(' - ');
    const [, , , root, target, options] = mount.split(' ');
    return {root, target, options:options.split(','), type:fsInfo.split(' ')[0]};
  });
  function mountAt(target) { return mounts.find(mount => mount.target === target); }
  need(mountAt('/')?.options.includes('ro'), 'ISOLATION');
  for (const target of ['/tmp', fs.realpathSync(socket)]) {
    const mount = mountAt(target);
    need(mount?.type === 'tmpfs' && mount.root === '/' && mount.options.includes('rw'), 'ISOLATION');
  }
  need(fs.readdirSync(socket).length === 0, 'ISOLATION');
  for (const file of ['database.dump', 'globals.sql', 'catalog.json']) {
    const target = path.join(inputDir, file);
    need((mountAt(target) || mountAt(inputDir))?.options.includes('ro'), 'INPUT_MOUNT');
  }
}

function readPinnedFile(name, expected) {
  const fd = fs.openSync(path.join(inputDir, name), fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
  try {
    const stat = fs.fstatSync(fd);
    need(stat.isFile() && stat.nlink === 1 && (stat.mode & 0o077) === 0 && stat.size <= 100 * 1024 * 1024, 'MATERIAL');
    const bytes = fs.readFileSync(fd);
    const after = fs.fstatSync(fd);
    need(['dev', 'ino', 'uid', 'mode', 'nlink', 'size', 'ctimeMs', 'mtimeMs'].every(key => stat[key] === after[key]) &&
      bytes.length === stat.size && digest(bytes) === expected, 'MATERIAL');
    return bytes;
  } finally { fs.closeSync(fd); }
}

function databaseAcl(catalog) {
  need(roleName(catalog.owner) && roleName(catalog.runtime) && catalog.owner !== catalog.runtime &&
    catalog.runtimeExists === true && catalog.apiExists === true && catalog.apiRole === catalog.runtime &&
    catalog.aclIsNull === false && Array.isArray(catalog.acl) && catalog.acl.length > 0, 'CATALOG');
  const statements = ['BEGIN;', 'REVOKE ALL ON DATABASE rehearsal FROM PUBLIC;',
    'REVOKE ALL ON DATABASE rehearsal FROM "' + catalog.owner + '";', 'SET LOCAL ROLE "' + catalog.owner + '";'];
  for (const row of catalog.acl) {
    need(Array.isArray(row) && row.length === 4, 'CATALOG');
    const [grantee, grantor, privilege, grantable] = row;
    need((grantee === 'PUBLIC' || roleName(grantee)) && grantor === catalog.owner &&
      ['CONNECT', 'CREATE', 'TEMPORARY'].includes(privilege) && typeof grantable === 'boolean' &&
      !(grantee === 'PUBLIC' && grantable), 'CATALOG');
    const target = grantee === 'PUBLIC' ? grantee : '"' + grantee + '"';
    statements.push('GRANT ' + privilege + ' ON DATABASE rehearsal TO ' + target + (grantable ? ' WITH GRANT OPTION;' : ';'));
  }
  return statements.join('\n') + '\nCOMMIT;';
}

function run(command, args, input, binary = false) {
  const result = spawnSync(command, args, {input, env, encoding:binary ? 'buffer' : 'utf8',
    timeout:300000, maxBuffer:100 * 1024 * 1024});
  need(!result.error && result.status === 0, 'COMMAND');
  return binary ? result.stdout : result.stdout.trim();
}
function asPostgres(command, args, input, binary) {
  return run('/usr/sbin/runuser', ['-u', 'postgres', '--', command, ...args], input, binary);
}

async function withCopyDatabase({dump, globals, catalog, readerRoleSha256}, cutover) {
  const acl = databaseAcl(catalog);
  const globalsText = globals.toString('utf8');
  const lines = globalsText.split('\n');
  need(lines.filter(line => line === 'CREATE ROLE postgres;').length === 1 && !/\bPASSWORD\b/iu.test(globalsText), 'CATALOG');
  const postgres = fs.readFileSync('/etc/passwd', 'utf8').split('\n').find(line => line.startsWith('postgres:'))?.split(':');
  need(postgres && [postgres[2], postgres[3]].every(value => /^[1-9][0-9]*$/u.test(value)), 'ISOLATION');
  const work = fs.mkdtempSync('/tmp/jg-peer-copy-');
  const data = path.join(work, 'db'), cert = path.join(data, 'server.crt');
  const token = randomBytes(24).toString('hex');
  const connect = ['-w', '-h', socket, '-p', String(port), '-U', 'postgres'];
  const pg = (name, args, input, binary) => asPostgres(pgBin + name, args, input, binary);
  const sql = (query, db = database) => pg('psql', ['-X', '-qAt', '-v', 'ON_ERROR_STOP=1', ...connect, '-d', db], query);
  function observe(db) {
    const row = JSON.parse(sql(`SELECT json_build_object('owned',current_setting('cluster_name')='${token}'
      AND current_setting('data_directory')='${data}' AND current_setting('server_version_num')::int/10000=16
      AND inet_client_addr() IS NULL AND inet_server_addr() IS NULL AND system_user='peer:postgres' AND current_user=session_user
      AND current_setting('listen_addresses')='127.0.0.1' AND current_setting('port')::int=${port}
      AND NOT EXISTS(SELECT FROM pg_stat_activity WHERE backend_type='client backend' AND pid<>pg_backend_pid()),
      'database',d.datname,'databaseOid',d.oid::text,'ownerOid',d.datdba::text,'ownerName',pg_get_userbyid(d.datdba),
      'namespaceOid',to_regnamespace('public')::oid::text,'adminOid',current_user::regrole::oid::text,'adminName',current_user,
      'systemIdentifier',(SELECT system_identifier::text FROM pg_control_system()),
      'started',extract(epoch from pg_postmaster_start_time())::numeric::text,'serverPort',current_setting('port')::int)
      FROM pg_database d WHERE datname=current_database();`, db));
    const {owned, ...identity} = row;
    need(owned === true && identity.database === db && identity.adminOid === '10', 'TARGET');
    return identity;
  }
  let started = false, stage = 'START', firstFailure;
  try {
    for (const dir of [work, socket]) fs.chownSync(dir, Number(postgres[2]), Number(postgres[3]));
    asPostgres('/usr/bin/chmod', ['0700', socket]);
    pg('initdb', ['-D', data, '-U', 'postgres', '--auth-local=peer', '--auth-host=scram-sha-256', '--locale=C', '--encoding=UTF8', '--no-sync']);
    fs.writeFileSync(path.join(data, 'pg_hba.conf'), 'local all postgres peer\nhostssl all all 127.0.0.1/32 scram-sha-256\n');
    asPostgres('/usr/bin/openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1', '-subj', '/CN=localhost',
      '-addext', 'subjectAltName=DNS:localhost,IP:127.0.0.1', '-keyout', path.join(data, 'server.key'), '-out', cert]);
    const options = `-c listen_addresses=127.0.0.1 -c port=${port} -c unix_socket_directories=${socket} -c unix_socket_permissions=0700 -c ssl=on -c cluster_name=${token}`;
    pg('pg_ctl', ['start', '-D', data, '-l', path.join(work, 'server.log'), '-w', '-t', '30', '-o', options]);
    started = true;
    observe('postgres');
    stage = 'RESTORE';
    sql(lines.filter(line => line !== 'CREATE ROLE postgres;').join('\n') + '\nCREATE DATABASE rehearsal OWNER "' + catalog.owner + '";', 'postgres');
    const archive = path.join(work, 'source.dump');
    fs.writeFileSync(archive, dump, {mode:0o600, flag:'wx'});
    fs.chownSync(archive, Number(postgres[2]), Number(postgres[3]));
    pg('pg_restore', [...connect, '-d', database, '--exit-on-error', archive]);
    sql(acl);
    const grants = JSON.parse(sql(`SELECT coalesce(json_agg(json_build_array(CASE WHEN a.grantee=0 THEN 'PUBLIC'
      ELSE pg_get_userbyid(a.grantee) END,pg_get_userbyid(a.grantor),a.privilege_type,a.is_grantable)),'[]'::json)
      FROM pg_database d CROSS JOIN LATERAL aclexplode(d.datacl) a WHERE d.datname=current_database();`));
    const sorted = rows => rows.map(row => JSON.stringify(row)).sort();
    need(isDeepStrictEqual(sorted(grants), sorted(catalog.acl)), 'DATABASE_ACL');
    const identity = observe(database);
    need(identity.ownerName === catalog.owner, 'TARGET');
    const ownerPassword = randomBytes(48).toString('hex');
    const runtimePassword = randomBytes(48).toString('hex');
    sql(`SET log_statement='none'; SET log_min_error_statement='panic'; SET password_encryption='scram-sha-256';
      ALTER ROLE "${catalog.owner}" PASSWORD '${ownerPassword}'; ALTER ROLE "${catalog.runtime}" PASSWORD '${runtimePassword}';`);
    stage = 'READER';
    const readers = JSON.parse(sql(`SELECT coalesce(json_agg(rolname),'[]'::json) FROM pg_roles WHERE rolcanlogin
      AND NOT (rolsuper OR rolcreaterole OR rolcreatedb OR rolreplication OR rolbypassrls)
      AND encode(sha256(convert_to(rolname::text,'UTF8')),'hex')='${readerRoleSha256}';`));
    need(readers.length === 1 && roleName(readers[0]) && ![catalog.owner, catalog.runtime].includes(readers[0]), 'READER');
    stage = 'CAPTURE';
    // The source materials were sampled online. Bind the common migration logic
    // to a fresh dump and ACL from this idle, exclusively owned restored cluster.
    const snapshot = pg('pg_dump', [...connect, '-Fc', '-d', database], undefined, true);
    need(snapshot.subarray(0,5).toString() === 'PGDMP', 'CAPTURE');
    const sqlSource = JSON.parse(run(process.execPath, [path.join(__dirname, 'task16-backup-acl-baseline.cjs'), '--source-acl-sql'],
      JSON.stringify({runtime:catalog.runtime})));
    const aclSource = JSON.parse(sql(sqlSource.aclSql).split('\n').at(-1));
    const capture = {dumpSha256:digest(snapshot), aclSource, backupRole:readers[0]};
    const ownerEnv = {PGHOST:'127.0.0.1', PGPORT:String(port), PGDATABASE:database, PGUSER:catalog.owner, PGPASSWORD:ownerPassword, PGSSLMODE:'require'};
    const databaseUrl = `postgresql://${catalog.owner}:${ownerPassword}@127.0.0.1:${port}/${database}?sslmode=require`;
    const phaseGate = async phase => {
      stage = phase.toUpperCase().replaceAll('-', '_');
      need(isDeepStrictEqual(observe(database), identity), 'TARGET');
      if (phase === 'archive-secrets') return Array.from({length:4}, () => randomBytes(48).toString('hex'));
      if (phase === 'grants') return runtimePassword;
    };
    await phaseGate('baseline');
    const result=await cutover({identity, ownerEnv, databaseUrl, runtimeName:catalog.runtime, capture, certificatePath:cert, phaseGate});
    stage='UPGRADED_BACKUP_RESTORE';
    const databaseFingerprint=digest(identity.systemIdentifier+'|'+database+'|public');
    const upgraded=run('/usr/bin/python3',['-I','-B',path.resolve(__dirname,'../../../scripts/ops/maintenance-peer-backup.py'),
      '--rehearsal-dump',databaseFingerprint],undefined,true);
    need(upgraded.subarray(0,5).toString()==='PGDMP','CAPTURE');
    const archiveFile=path.join(work,'upgraded.dump'),restored='rehearsal_verify';
    fs.writeFileSync(archiveFile,upgraded,{mode:0o600,flag:'wx'});
    fs.chownSync(archiveFile,Number(postgres[2]),Number(postgres[3]));
    sql('CREATE DATABASE rehearsal_verify TEMPLATE template0 OWNER "'+catalog.owner+'";','postgres');
    pg('pg_restore',[...connect,'-d',restored,'--exit-on-error',archiveFile]);
    sql(acl.replaceAll('ON DATABASE rehearsal ','ON DATABASE rehearsal_verify '),restored);
    // Compare every user table and sequence using local hashes only. Sorting
    // the row hashes preserves duplicates and does not depend on heap order.
    const contents=String.raw`BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;
SET LOCAL timezone='UTC'; SET LOCAL search_path=pg_catalog;
SELECT format('SELECT jsonb_build_array(%L,count(*),encode(sha256(convert_to(coalesce(string_agg(h, '''' ORDER BY h COLLATE "C"),''''),''UTF8'')),''hex'')) FROM (SELECT encode(sha256(convert_to(to_jsonb(t)::text,''UTF8'')),''hex'') AS h FROM %I.%I t) ordered',
 n.nspname||'.'||c.relname,n.nspname,c.relname)
FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
WHERE c.relkind IN ('r','m') AND n.nspname NOT IN ('pg_catalog','information_schema') AND n.nspname NOT LIKE 'pg_toast%'
ORDER BY n.nspname COLLATE "C",c.relname COLLATE "C"
\gexec
SELECT format('SELECT jsonb_build_array(%L,last_value,is_called) FROM %I.%I',n.nspname||'.'||c.relname,n.nspname,c.relname)
FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE c.relkind='S' AND n.nspname NOT IN ('pg_catalog','information_schema')
ORDER BY n.nspname COLLATE "C",c.relname COLLATE "C"
\gexec
ROLLBACK;`;
    const originalRows=sql(contents),restoredRows=sql(contents,restored);
    need(originalRows.length>0&&originalRows===restoredRows,'CAPTURE');
    const confirmNonce=`SELECT NOT EXISTS(SELECT FROM pg_roles r WHERE r.rolname IN ('${catalog.runtime}','${readers[0]}')
      AND (has_table_privilege(r.oid,'public.jg_contract_direct_archive_native_nonce_v1','SELECT')
        OR has_any_column_privilege(r.oid,'public.jg_contract_direct_archive_native_nonce_v1','SELECT')));`;
    need(sql(confirmNonce,restored)==='t','READER');
    return {...result,maintenanceBackupRestored:true,comparedBackupRelations:originalRows.split('\n').length,
      maintenanceDumpSha256:digest(upgraded)};
  } catch (error) {
    firstFailure = failureAt(stage, error);
    throw firstFailure;
  } finally {
    try {
      if (started || fs.existsSync(path.join(data, 'postmaster.pid'))) pg('pg_ctl', ['stop', '-D', data, '-m', 'fast', '-w', '-t', '30']);
      fs.rmSync(work, {recursive:true, force:true});
    } catch (error) {
      if (!firstFailure) throw failureAt('CLEANUP', error);
      firstFailure.message += '_CLEANUP_UNCONFIRMED';
    }
  }
}

async function runPeerCopy(cutover) {
  need(process.argv.length === 4 && process.argv[2] === '--rehearse-peer-copy' && /^[a-f0-9]{40}$/u.test(process.argv[3]), 'INPUT');
  process.umask(0o077);
  assertContainer();
  let input = '';
  for await (const chunk of process.stdin) {
    need(input.length + chunk.length <= 160, 'INPUT');
    input += chunk.toString('utf8');
  }
  const privateInput = JSON.parse(input);
  need(privateInput && isDeepStrictEqual(Object.keys(privateInput), ['readerRoleSha256']) && typeof privateInput.readerRoleSha256 === 'string' &&
    /^[a-f0-9]{64}$/u.test(privateInput.readerRoleSha256), 'INPUT');
  let source;
  try { source = require('./run-task16-synthetic197-ci.cjs').loadFixedReleaseSource(process.argv[3]); }
  catch (error) { throw failureAt('SOURCE', error); }
  const {onlineBackupDigests} = require('./task16-isolated-cutover.cjs');
  const dump = readPinnedFile('database.dump', onlineBackupDigests.dumpSha256);
  const globals = readPinnedFile('globals.sql', onlineBackupDigests.globalsSha256);
  const catalog = JSON.parse(readPinnedFile('catalog.json', onlineBackupDigests.catalogSha256));
  return withCopyDatabase({dump, globals, catalog, readerRoleSha256:privateInput.readerRoleSha256}, session => cutover({source, ...session}));
}

module.exports = Object.freeze({runPeerCopy});
