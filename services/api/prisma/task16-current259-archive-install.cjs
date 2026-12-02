'use strict';

const { createHash, randomBytes, randomUUID } = require('node:crypto');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { types } = require('node:util');
const { claimCurrent259ProvisionedRoles,claimCurrent261AuthOnlyDiagnosticRoles } = require('./task16-current259-role-provision.cjs');
const { projectCurrent259ArchiveWriteFailure } = require('./enterprise-task01-resources.cjs');
const {
  claimCurrent259TechnicalResource, closeCurrent259OwnedResource,
} = require('./task16-current259-owned-resource.cjs');
const { archiveSevenMaterial, archiveSevenAuthOnlyDiagnosticMaterial, describeCurrent259SevenPrestateCommandFailure, describeCurrent259SevenPrestateReadbackFailure } = require('./task16-current259-seven-install.cjs');
const { productionWitnessMismatchSql } = require('./task16-production-identity-witness.cjs');

const OWNER = 'jg_task01_owner';
const {isExactCurrentArchiveProfile}=require('./task16-current259-profile.cjs');
const STAGES = ['archive-install-before', 'archive-install-write', 'archive-install-committed'];
const REGISTERED_STAGES = ['archive-registered-write', 'archive-registered-committed'];
const OUTSIDE_ROLES = ['issuer_login', 'issuer_owner', 'executor_login', 'executor_owner'].map(role => `jg_c259_outside_${role}`);
const UPWARD_ROLES = ['issuer_login', 'issuer_owner', 'runtime_login'].map(role => `jg_c259_upward_${role}`);
const ROLE_NAMES = [...OUTSIDE_ROLES, ...UPWARD_ROLES, 'jg_task01_observer', 'jg_task01_runtime'].sort();
const OUTSIDE = 'jg_install_contract_direct_archive_outside_v1';
const UPWARD = 'jg_install_contract_direct_upward_v2';
const REGISTRY = 'public.jg_file_business_binding_columns()';
const REGISTERED_ALIAS = 'public.jg_file_business_binding_columns_before_registered_payment()';
const ENFORCER = 'public.jg_enforce_exclusive_file_business_binding()';
const PENDING = 'public.jg_contract_direct_pending_binding_v1';
const COLLISION_ROOTS = [
  'public.jg_file_business_collision_columns()',
  'public.jg_has_exclusive_file_business_binding(pg_catalog.text)',
  ENFORCER,
];
const EXECUTOR = 'jg_c259_outside_executor_owner';
const outsideRoles=input=>input.production?input.outsideRoleNames:OUTSIDE_ROLES;
const upwardRoles=input=>input.production?input.upwardRoleNames:UPWARD_ROLES;
const executorRole=input=>outsideRoles(input)[3];
const TABLES = {
  outside: 'jg_contract_direct_archive_intent_binding_v1',
  nativeNonce: 'jg_contract_direct_archive_native_nonce_v1',
  issuer: 'jg_contract_direct_upward_issuer_binding_v2',
  closure: 'jg_contract_direct_upward_closure_v2',
  execution: 'jg_contract_direct_upward_execution_binding_v2',
};
const INSTALLERS = [
  [OUTSIDE, 'name,name,name,name', 'void', '90f04575aa5697fcfd785327c6618d2f9ff09c66de45c675847ec4cf63b6bed9'],
  ['jg_install_direct_outside_operating_archive_read_v2', '', 'void', '292f302caf19a045928cfb8f05ccf8726f5fa76f62a88a1cf1864f5ce0f3f21e'],
  ['jg_install_direct_outside_operating_parent_v2', '', 'void', '7b3c26f6a6f87effbb24b07a990257387061bd24547a4a7e6c294a304b7f1d32'],
  ['jg_install_direct_outside_operating_slot_v2', '', 'void', '67a29d063e07ed82449433c37a658ef584cd4f1a2ca765a20c3510041ba7b234'],
  ['jg_install_direct_outside_operating_version_v2', '', 'void', 'a30b81204e1866a8e2b748bc247b89369655b2d318d8a2f8aef46076acaf8d10'],
  // M253 patches this installer's source checks after its original definition.
  ['jg_install_direct_outside_runtime_tls_v2', '', 'void', 'a6d9ae6409482eb52cf6d611558436b8bdeeb580a06f56fd6b6f0e03afa8a54f'],
  ['jg_install_direct_outside_operating_assignment_lock_v2', '', 'void', 'bcae0e7ce8ca8e2156e27230f5b3cfcafab0f209da71c7e3c051bdc07c17a710'],
  ['jg_install_direct_outside_operating_reference_clock_v2', '', 'void', '426a9a36576210e3a17486e8647eb532508c7b3d366c9ff5cdef784542468d94'],
  ['jg_install_direct_outside_operating_pair_v2', '', 'void', 'eb58353e205856efa7376013098a14214225f4390ba0c9c28d373147602980a8'],
  ['jg_install_direct_outside_operating_archive_completion_v2', '', 'void', 'a3572918b9fa5df028ade4844f1f34fb8ad7c4856ce45a4c0b2a3064e108befe'],
  ['jg_install_direct_outside_operating_generation_v2', '', 'void', '786e66605ca9c40a58c9bfa2b3b44d09cde2ec095dc42ea57ce1b117bf695000'],
  ['jg_install_direct_outside_operating_nonce_v2', '', 'void', '5dad4eab665c103d1f0a41bf523a3cc1dfc39700c143ee8417c18b0cf40f49c0'],
  ['jg_install_direct_outside_operating_basis_bridge_v2', '', 'void', '6370117491047371db515a703ef2bd1ca543e526ec87fb563c2e76e249d3fd5e'],
  [UPWARD, 'text,text,text,uuid', 'jsonb', 'b32d8a3fa5595422666426732e28902b7d63a2d80b6a831df6b841e860890dd2'],
];
const CANDIDATE_INSTALLER_BODIES=Object.freeze({
  'jg_install_direct_outside_runtime_tls_v2':'e04d3e9edecf8d77ae25987b6f780c5bbf3aed0dfc905841bd3330578231e10e',
  'jg_install_direct_outside_operating_archive_read_v2':'79e353bdcf00d9567ddca3d0c06002826c98ac6bfb7eff6f36e2fc42508764fb',
  'jg_install_direct_outside_operating_parent_v2':'ba47398e29eb31280b6653fc306465e8159a80d4464cf545bab029ce16d93470',
  'jg_install_direct_outside_operating_slot_v2':'a32d6187323725a0973065f985b50aa57555070e021005465dc7b61ce4e5fcc5',
  'jg_install_direct_outside_operating_version_v2':'80d5ab3142aa93e7570d62a2f36489a6ea1721a8bb85e3c703b095ad27a216b9',
  'jg_install_direct_outside_operating_assignment_lock_v2':'f75cfa56a78fe665c8ad542e323f89e0f7ae7515c5e081842111079239652475',
  'jg_install_direct_outside_operating_reference_clock_v2':'6aeaddd96d56e42be19ce835e2b8abd67480ed2c676d63bec017a2f6b2e2ad91',
  'jg_install_direct_outside_operating_pair_v2':'e357ffdad8291688d3438a3be199cc8fb6884ae4be9b70a7a67be79d11a91358',
  'jg_install_direct_outside_operating_archive_completion_v2':'82fa1faada60b1ba399a210a3b1a52aa5e44058c8682d57d424044fea7b89512',
  'jg_install_direct_outside_operating_generation_v2':'52bb069c59a3fcd6d89f49c6cd0e6cc5d5f28fb58e65aebc27ccf0441301667a',
  'jg_install_direct_outside_operating_nonce_v2':'329ddfc1163c0ecaecbf9f827eff0659e01fe1577f5b63863e829316ea95652e',
  'jg_install_direct_outside_operating_basis_bridge_v2':'5a2af1d0a6386a93b5561ea820f1ac0b0557834aac43494aebab550ca5f1ed74',
  'jg_install_contract_direct_upward_v2':'f5ed044a8fb4b19ecedb1afbcad6ee1f135f0fa5b4fd5fe16f5b9d4b18d63a97',
});
// These functions supply the operating and upward recipes used by the
// installers and by the independent committed readback.
const CHECKERS = [
  ['jg_direct_outside_operating_basis_catalog_v2()', 'bool', 'plpgsql', 's', false, '70cf96e31452748e7e01e8f4d4ec4dad8683e992072f3041bbde522cc8866f18'],
  ['jg_require_contract_direct_upward_source_v2()', 'text', 'plpgsql', 'v', false, '9af4c2c58ac1adabb2580d76f90130c856dd1743f608824859a44d1bb5b3c0c4'],
  ['jg_upward_archive_transform_v2(text,text)', 'text', 'plpgsql', 'i', true, '276bbe28a550eadec5efe180921ed6d9cb219b7f38553123ff31b9ea1621094d'],
  ['jg_upward_archive_splice_signatures_v2()', 'text[]', 'sql', 'i', false, '460833a053385e7d218743ff935a4e4465d1844c110c3881f3f693e47d55a2a9'],
  ['jg_upward_archive_splice_metadata_v2()', 'jsonb', 'sql', 'i', false, 'cbabcde24a8a4b272cf41ddc82705803776bc94d47c560e4dc731ef91cb19fb6'],
  ['jg_upward_archive_constraint_body_v2(text)', 'text', 'plpgsql', 'i', true, 'bf0b610bd25402782ec37e8a475da8d6033212c5b63afe3458070a647edf8829'],
  ['jg_upward_archive_recipe_v2()', 'jsonb', 'sql', 'i', false, '70cfbea26f01c95b0e4a7b5674829aae767718bad7513ba69a496b55fb4eb9c2'],
];
const ARCHIVE261_CHECKERS=Object.freeze({
  'jg_upward_archive_splice_metadata_v2()':'ffe41b8fd0fabf65e106eff42c983fa15e6d2f11e123b48503f774805fa4ba88',
  'jg_upward_archive_recipe_v2()':'142d3ae6b930e932042990a9b31f5ab841beff1f2d84f1517e3c05a0ed28a17f',
  'jg_require_contract_direct_upward_source_v2()':'c4ed2c5040daf5f51e372a045e06fab5aeb8f048b16146c46e96c178f2128cee',
});
const CANDIDATE_CHECKERS=Object.freeze({
  ...ARCHIVE261_CHECKERS,
  'jg_upward_archive_recipe_v2()':'d14997577ec68a22102580e5b6a7e442946189184f822105068d252893ab0500',
  'jg_require_contract_direct_upward_source_v2()':'132573c680f454cd594e2bd497db3c528e5429f969949cab635153ad3b4515c3',
});
const attempted = new WeakSet();
const authReceipts = new WeakMap(),receipts = new WeakMap();
const fault = code => Object.assign(new Error(code), { code });
const need = (ok, code = 'CURRENT259_ARCHIVE_INSTALL_QUALIFICATION') => { if (!ok) throw fault(code); };
const sha = text => createHash('sha256').update(text).digest('hex');
const digestSql = value => `pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to((${value})::text,'UTF8')),'hex')`;
const literal = value => `'${String(value).replaceAll("'", "''")}'`;
const adminTransportFailure = `NOT COALESCE((EXISTS(SELECT 1 FROM pg_catalog.pg_stat_ssl WHERE pid=pg_catalog.pg_backend_pid() AND ssl)
 OR (current_user::regrole::oid=10 AND pg_catalog.inet_client_addr() IS NULL AND pg_catalog.inet_server_addr() IS NULL
   AND system_user='peer:'||current_user)),false)`;
const json = value => `${literal(JSON.stringify(value))}::jsonb`;
const hex = (value, length) => typeof value === 'string' && value.length === length && /^[0-9a-f]+$/u.test(value);
const numberString = (value, max) => typeof value === 'string' && /^[1-9][0-9]{0,19}$/u.test(value) && BigInt(value) <= max;
const oid = value => numberString(value, 0xffffffffn);
const xid = value => numberString(value, 0xffffffffffffffffn);

function collisionRecipe() {
  const source = readFileSync(join(__dirname, '../src/contract/contract-direct-pending-recipe.ts'), 'utf8');
  need(sha(source) === '439e62e0557342e54e26ecdf0201ccf7beb94ef01f9556e252e1662e62e003db');
  const recipe = JSON.parse(/export const DIRECT_PENDING_DB_RECIPE = ([\s\S]+) as const;\s*$/u.exec(source)[1]);
  const rows = recipe.routines.filter(({ signature }) => signature.startsWith('public.jg_file_business_binding_columns') || COLLISION_ROOTS.includes(signature));
  need(rows.length === 24 && new Set(rows.map(row => row.signature)).size === 24);
  return rows.map(({ signature, bodySha256 }) => ({ signature, bodySha256 }));
}

function roleInput(lease, view, authOnly=false) {
  const { source, completion } = lease;
  const { databaseIdentity: identity, ordinary, roles, commitXid, databaseAcl } = completion;
  const { database, databaseOid, namespaceOid, ownerOid, systemIdentifier } = identity;
  const { ledger, ledgerSha256 } = source.profile;
  need(Object.isFrozen(completion) && completion.status === (authOnly?'CURRENT261_AUTH_ONLY_ROLES_PROVISIONED_NOT_ADMISSION':'CURRENT259_ROLES_PROVISIONED_NOT_ADMISSION') &&
    completion.executionAllowed === false && completion.nativeAdmission === false);
  need(source.candidateSha === completion.sourceSha && source.candidateSha === view.source.candidateSha && hex(source.candidateSha, 40));
  need(hex(source.tree, 40) && source.tree === view.source.tree && hex(source.sourceSealSha256, 64) && source.sourceSealSha256 === view.source.sourceSealSha256);
  need(completion.runId === view.runId && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/u.test(view.runId) && database === `jg_task01_${view.runId.replaceAll('-', '')}`);
  need(completion.containerId === view.resource.containerId && hex(completion.containerId, 64));
  need(oid(databaseOid) && oid(namespaceOid) && ownerOid === '10' && xid(systemIdentifier) && xid(commitXid));
  need(isExactCurrentArchiveProfile(source.profile) && sha(JSON.stringify(ledger)) === ledgerSha256);
  need(ordinary && ordinary.login === true && /^jg_fixture_app_[a-f0-9]{24}$/u.test(ordinary.name) && oid(ordinary.oid));
  need(Array.isArray(roles) && roles.length === ROLE_NAMES.length);
  const roleXmin = String(BigInt(commitXid) % 4294967296n);
  const qualified = roles.map(({ name, oid: roleOid, login, xmin, unlimitedValidity }, index) => {
    need(name === ROLE_NAMES[index] && oid(roleOid) && login === !name.endsWith('_owner'));
    need(oid(xmin) && xmin === roleXmin && unlimitedValidity === true);
    return Object.freeze({ name, oid: roleOid, login, xmin, unlimitedValidity });
  });
  need(new Set([ownerOid, ordinary.oid, ...qualified.map(role => role.oid)]).size === qualified.length + 2);
  need(Object.isFrozen(databaseAcl) && Array.isArray(databaseAcl?.before) &&
    Object.isFrozen(databaseAcl.after) && Array.isArray(databaseAcl.after) && databaseAcl.after.length > 0);
  return { source, completion, database, databaseOid, namespaceOid, ownerOid, systemIdentifier, ledger, commitXid,
    ordinary: Object.freeze({ name: ordinary.name, oid: ordinary.oid, login: true }), roles: Object.freeze(qualified),
    databaseAcl, collision: collisionRecipe(),
  };
}

const databaseAclSql = `(SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
  'oid',d.oid::text,'name',d.datname,'owner',d.datdba::text,'acl',COALESCE((SELECT pg_catalog.jsonb_agg(
    pg_catalog.jsonb_build_array(a.grantor::text,a.grantee::text,a.privilege_type,a.is_grantable)
    ORDER BY a.grantor,a.grantee,a.privilege_type COLLATE "C",a.is_grantable)
    FROM pg_catalog.aclexplode(COALESCE(d.datacl,pg_catalog.acldefault('d',d.datdba))) a),'[]'::jsonb)) ORDER BY d.datname COLLATE "C")
 FROM pg_catalog.pg_database d)`;

function roleGuards(input) {
  const roles = [{ ...input.ordinary, xmin: null, limit: input.production ? input.ordinary.limit : 0, password: input.production ? input.ordinary.password : 'absent' }, ...input.roles.map(role => ({ ...role,
    limit: role.login ? 1 : 0, password: (input.production ? [input.runtimeRoleName,input.observerRoleName].includes(role.name) : role.name.startsWith('jg_task01_')) ? 'scram' : 'absent',
  }))];
  const settings = [{ oid: input.roles.find(role => role.name === (input.production ? input.observerRoleName : 'jg_task01_observer')).oid,
    database: '0', config: ['default_transaction_read_only=on'] }];
  const witnessRoles = input.production ? roles.map(({name,oid,login,limit,password,xmin}) => ({name,oid,login,limit,password,xmin})) : roles;
  const mismatch = input.production ? `(${productionWitnessMismatchSql(input.adminOid,input.ownerOid)}) OR pg_temp.jg_roles_mismatch(${json(witnessRoles)})` : `EXISTS(SELECT 1 FROM pg_catalog.jsonb_to_recordset(${json(roles)}) expected(name text,oid text,login boolean,"limit" int,password text,xmin text)
   WHERE NOT EXISTS(SELECT 1 FROM pg_catalog.pg_authid r WHERE r.oid::text=expected.oid AND r.rolname=expected.name
     AND r.rolcanlogin=expected.login AND r.rolconnlimit=expected."limit" AND NOT (r.rolsuper OR r.rolinherit OR r.rolcreatedb OR r.rolcreaterole OR r.rolreplication OR r.rolbypassrls)
     AND (expected.xmin IS NULL OR r.xmin::text=expected.xmin) AND r.rolvaliduntil IS NULL
     AND CASE expected.password WHEN 'absent' THEN r.rolpassword IS NULL ELSE r.rolpassword LIKE 'SCRAM-SHA-256$%' END
     AND NOT pg_catalog.has_schema_privilege(r.oid,${literal(input.namespaceOid)}::oid,'CREATE')
     AND NOT EXISTS(SELECT 1 FROM pg_catalog.pg_auth_members m WHERE m.member=r.oid OR m.roleid=r.oid)
     AND NOT EXISTS(SELECT 1 FROM pg_catalog.pg_stat_activity a WHERE a.usesysid=r.oid)))`;
  return `IF ${mismatch} THEN
   RAISE EXCEPTION 'CURRENT259_ARCHIVE_INSTALL_ROLES';
 END IF;
 IF (SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object('oid',s.setrole::text,'database',s.setdatabase::text,'config',s.setconfig)
       ORDER BY s.setrole,s.setdatabase),'[]'::jsonb) FROM pg_catalog.pg_db_role_setting s
     WHERE s.setrole IN (${input.roles.map(role => `${literal(role.oid)}::oid`).join(',')})) IS DISTINCT FROM ${json(settings)} THEN
   RAISE EXCEPTION 'CURRENT259_ARCHIVE_INSTALL_ROLE_SETTINGS';
 END IF;
 IF ${databaseAclSql} IS DISTINCT FROM ${json(input.databaseAcl.after)} THEN RAISE EXCEPTION 'CURRENT259_ARCHIVE_INSTALL_DATABASE_ACL'; END IF;`;
}

function backendGuards(input, write) {
  const standardPath = 'search_path=pg_catalog, pg_temp';
  const archive261 = ['TASK12_ARCHIVE261_SOURCE_V1','TASK12_ARCHIVE262_SOURCE_V1',require('./task16-current259-profile.cjs').CANDIDATE_PROFILE].includes(input.source.profile.profile);
  const specs = [
    ...INSTALLERS.map(([name, args, result, body], index) => ({ signature: `public.${name}(${args})`, result, body: input.source.profile.profile===require('./task16-current259-profile.cjs').CANDIDATE_PROFILE ? (CANDIDATE_INSTALLER_BODIES[name]??body) : body,
      language: 'plpgsql', volatility: 'v', strict: index === 0 || index === INSTALLERS.length - 1,
      config: index === 0 ? 'search_path=pg_catalog, public, pg_temp' : standardPath,
    })),
    ...CHECKERS.map(([signature, result, language, volatility, strict, body]) => ({
      signature: `public.${signature}`, result, language, volatility, strict, config: standardPath,
      body: archive261 ? (input.source.profile.profile===require('./task16-current259-profile.cjs').CANDIDATE_PROFILE ? CANDIDATE_CHECKERS[signature] : ARCHIVE261_CHECKERS[signature]) ?? body : body,
    })),
  ];
  return `IF current_user<>${literal(input.production ? input.ownerName : OWNER)} OR session_user<>current_user OR current_user::regrole::oid::text<>${literal(input.ownerOid)}
 OR pg_catalog.current_database()<>${literal(input.database)}
 OR NOT EXISTS(SELECT 1 FROM pg_catalog.pg_database WHERE oid=${literal(input.databaseOid)}::oid AND datname=pg_catalog.current_database() AND datdba=current_user::regrole::oid)
 OR pg_catalog.to_regnamespace('public')::oid::text IS DISTINCT FROM ${literal(input.namespaceOid)}
 OR ${input.production ? `pg_temp.jg_cluster_mismatch(${literal(input.systemIdentifier)})` : `(SELECT system_identifier::text FROM pg_catalog.pg_control_system())<>${literal(input.systemIdentifier)}`}
 OR ${input.production ? `((pg_catalog.host(pg_catalog.inet_client_addr()) IS DISTINCT FROM '127.0.0.1'
 OR pg_catalog.host(pg_catalog.inet_server_addr()) IS DISTINCT FROM '127.0.0.1' OR pg_catalog.inet_server_port() IS DISTINCT FROM 5432)
 AND NOT COALESCE((${input.adminOid}::oid=10::oid AND pg_catalog.inet_client_addr() IS NULL AND pg_catalog.inet_server_addr() IS NULL
   AND pg_catalog.current_setting('port')::int=${input.serverPort} AND system_user='peer:'||(SELECT rolname FROM pg_catalog.pg_roles WHERE oid=${input.adminOid}::oid)),false))` : `pg_catalog.host(pg_catalog.inet_client_addr()) IS DISTINCT FROM '127.0.0.1'
 OR pg_catalog.host(pg_catalog.inet_server_addr()) IS DISTINCT FROM '127.0.0.1' OR pg_catalog.inet_server_port() IS DISTINCT FROM 5432`}
 OR ${input.production ? 'NOT pg_temp.jg_session_tls_ok()' : 'NOT EXISTS(SELECT 1 FROM pg_catalog.pg_stat_ssl WHERE pid=pg_catalog.pg_backend_pid() AND ssl)'}
 OR pg_catalog.current_setting('server_version_num')::int / 10000<>16 OR pg_catalog.current_setting('session_replication_role')<>'origin'
 OR pg_catalog.current_setting('transaction_isolation')<>${literal(write ? 'serializable' : 'repeatable read')}
 OR pg_catalog.current_setting('transaction_read_only')<>${literal(write ? 'off' : 'on')}
 OR pg_catalog.pg_xact_status(${literal(input.commitXid)}::xid8) IS DISTINCT FROM 'committed' THEN
   RAISE EXCEPTION 'CURRENT259_ARCHIVE_INSTALL_BACKEND';
 END IF;
 IF (SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object('name',migration_name,'sha256',checksum,'finished',finished_at IS NOT NULL,'rolledBack',rolled_back_at IS NOT NULL) ORDER BY migration_name COLLATE "C"${input.recoveryLedger?',started_at,id':''}) FROM public._prisma_migrations)
 IS DISTINCT FROM ${json(input.ledger)} THEN RAISE EXCEPTION 'CURRENT259_ARCHIVE_INSTALL_LEDGER'; END IF;
 ${roleGuards(input)}
 ${archive261 ? `IF NOT EXISTS(SELECT 1 FROM pg_catalog.pg_trigger t JOIN pg_catalog.pg_proc p ON p.oid=t.tgfoid
    JOIN pg_catalog.pg_language l ON l.oid=p.prolang
    JOIN pg_catalog.pg_class c ON c.oid=t.tgrelid
    WHERE t.tgrelid='public."ContractBankEventClaim"'::regclass AND t.tgname='ContractBankEventClaim_company_transfer'
     AND NOT t.tgisinternal AND t.tgenabled='O' AND t.tgtype=7 AND t.tgnargs=0 AND t.tgqual IS NULL
     AND p.oid='public.jg_guard_contract_bank_event_company_transfer()'::regprocedure
     AND p.pronamespace=pg_catalog.to_regnamespace('public') AND p.proowner=c.relowner AND p.proowner=current_user::regrole::oid
     AND l.lanname='plpgsql' AND p.prokind='f' AND p.prorettype='pg_catalog.trigger'::regtype
     AND p.provolatile='v' AND p.proparallel='u' AND NOT (p.prosecdef OR p.proisstrict OR p.proretset OR p.proleakproof)
     AND p.proconfig=ARRAY['search_path=pg_catalog, public, pg_temp']
     AND ${digestSql('p.prosrc')}='ed2db669d021e3840924545c450f5b345f3d61ee2372c3a57ebb1f74bae20e79') THEN
   RAISE EXCEPTION 'CURRENT259_ARCHIVE_INSTALL_TASK07_PREIMAGE';
 END IF;` : ''}
 IF EXISTS(SELECT 1 FROM pg_catalog.jsonb_to_recordset(${json(specs)}) expected(signature text,result text,body text,strict boolean,config text,language text,volatility text)
   WHERE NOT EXISTS(SELECT 1 FROM pg_catalog.pg_proc p JOIN pg_catalog.pg_language l ON l.oid=p.prolang
     WHERE p.oid=pg_catalog.to_regprocedure(expected.signature) AND p.proowner=current_user::regrole::oid
       AND p.pronamespace=pg_catalog.to_regnamespace('public') AND l.lanname=expected.language AND p.prokind='f' AND p.provolatile::text=expected.volatility AND p.proparallel='u'
       AND p.proisstrict=expected.strict AND NOT (p.proretset OR p.prosecdef OR p.proleakproof)
       AND p.pronargdefaults=0 AND p.provariadic=0 AND p.prosupport=0 AND p.prorettype=pg_catalog.to_regtype('pg_catalog.'||expected.result)
       AND p.proconfig=ARRAY[expected.config] AND ${digestSql('p.prosrc')}=expected.body
       AND (SELECT count(*)=1 AND bool_and(a.grantee=p.proowner AND a.grantor=p.proowner AND a.privilege_type='EXECUTE')
         FROM pg_catalog.aclexplode(COALESCE(p.proacl,pg_catalog.acldefault('f',p.proowner))) a))) THEN
   RAISE EXCEPTION 'CURRENT259_ARCHIVE_INSTALL_ROUTINES';
 END IF;`;
}

function originalRegistryGuard(input) {
  return `IF NOT EXISTS(SELECT 1 FROM ${PENDING} b JOIN pg_catalog.pg_proc p ON p.oid=pg_catalog.to_regprocedure(${literal(REGISTRY)})
   WHERE b."protocolVersion"=1 AND b."applicationRoleOid"::text=${literal(input.ordinary.oid)} AND b."databaseOid"::text=${literal(input.databaseOid)}
     AND b."anchorOwnerOid"::text=${literal(input.ownerOid)} AND b."anchorNamespaceOid"::text=${literal(input.namespaceOid)}
     AND p.oid::text=b."bindings"->'routines'->${literal(REGISTRY)}->>'oid'
     AND ${digestSql('p.prosrc')}=b."bindings"->'routines'->${literal(REGISTRY)}->>'bodySha256')
   OR pg_catalog.to_regprocedure('public.jg_file_business_binding_columns_before_registered_payment()') IS NOT NULL
   OR pg_catalog.to_regclass('public."RegisteredPaymentVoucher"') IS NOT NULL THEN
   RAISE EXCEPTION 'CURRENT259_ARCHIVE_INSTALL_ORIGINAL_REGISTRY';
 END IF;`;
}

const registrySql = `(SELECT ${digestSql("pg_catalog.to_jsonb(p)-'proacl'")} FROM pg_catalog.pg_proc p WHERE p.oid=pg_catalog.to_regprocedure(${literal(REGISTRY)}))`;
const registeredOriginalRegistrySql = `(SELECT ${digestSql(`(pg_catalog.to_jsonb(p)-'proacl') || pg_catalog.jsonb_build_object(
  'proname','jg_file_business_binding_columns','proconfig',NULL::text[])`)}
  FROM pg_catalog.pg_proc p WHERE p.oid=pg_catalog.to_regprocedure(${literal(REGISTERED_ALIAS)}))`;
const pendingSql = `(SELECT ${digestSql('pg_catalog.to_jsonb(b)')} FROM ${PENDING} b WHERE b."protocolVersion"=1)`;
const catalogSql = digestSql(`pg_catalog.jsonb_build_array(
  (SELECT pg_catalog.jsonb_build_array(n.oid,n.nspowner,n.nspacl::text) FROM pg_catalog.pg_namespace n WHERE n.nspname='public'),
  (SELECT pg_catalog.jsonb_agg(pg_catalog.to_jsonb(d) ORDER BY d.oid) FROM pg_catalog.pg_default_acl d),
  (SELECT pg_catalog.jsonb_agg(${digestSql('pg_catalog.to_jsonb(p)')} ORDER BY p.oid) FROM pg_catalog.pg_proc p WHERE p.pronamespace=pg_catalog.to_regnamespace('public')),
  (SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_array(c.oid,c.relname,c.relkind,c.relowner,c.relacl::text,c.relrowsecurity,c.relforcerowsecurity) ORDER BY c.oid)
   FROM pg_catalog.pg_class c WHERE c.relnamespace=pg_catalog.to_regnamespace('public')),
  (SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_array(a.attrelid,a.attnum,a.attname,a.atttypid,a.attnotnull,a.attacl::text) ORDER BY a.attrelid,a.attnum)
   FROM pg_catalog.pg_attribute a JOIN pg_catalog.pg_class c ON c.oid=a.attrelid WHERE c.relnamespace=pg_catalog.to_regnamespace('public') AND a.attnum>0 AND NOT a.attisdropped),
  (SELECT pg_catalog.jsonb_agg(${digestSql('pg_catalog.to_jsonb(t)')} ORDER BY t.oid) FROM pg_catalog.pg_trigger t JOIN pg_catalog.pg_class c ON c.oid=t.tgrelid WHERE c.relnamespace=pg_catalog.to_regnamespace('public')),
  (SELECT pg_catalog.jsonb_agg(${digestSql('pg_catalog.to_jsonb(c)')} ORDER BY c.oid) FROM pg_catalog.pg_constraint c WHERE c.connamespace=pg_catalog.to_regnamespace('public')))`);

function beforeGuards() {
  return `IF ${Object.values(TABLES).map(table => `EXISTS(SELECT 1 FROM public.${table})`).join('\n OR ')} THEN
 RAISE EXCEPTION 'CURRENT259_ARCHIVE_INSTALL_PREEXISTING'; END IF;`;
}

function collisionGuards(input, phase) {
  const executor = input.roles.find(role => role.name === executorRole(input)).oid;
  const unavailable = input.roles.filter(role => input.production?[input.runtimeRoleName,input.observerRoleName].includes(role.name):role.name.startsWith('jg_task01_')).map(role => role.oid);
  const registered = phase === 'registered';
  const post = phase === 'post' || registered;
  const stage = post ? 'POSTIMAGE' : 'PREIMAGE';
  const faultSql = `RAISE EXCEPTION 'CURRENT259_ARCHIVE_INSTALL_COLLISION_${stage}';`;
  const specs = json(input.collision);
  const liveAcl = `(SELECT COALESCE(pg_catalog.jsonb_agg(grant_row ORDER BY grant_row),'[]'::jsonb)
   FROM (SELECT pg_catalog.jsonb_build_array(a.grantor::text,a.grantee::text,a.privilege_type,a.is_grantable) grant_row
     FROM pg_catalog.aclexplode(live.proacl) a) observed)`;
  const compare = post ? `IF ${liveAcl} IS DISTINCT FROM (
    SELECT pg_catalog.jsonb_agg(entry ORDER BY entry) FROM pg_catalog.jsonb_array_elements(
      old_acl || pg_catalog.jsonb_build_array(pg_catalog.jsonb_build_array(${literal(input.ownerOid)},${literal(executor)},'EXECUTE',false))) grants(entry))
    OR NOT pg_catalog.has_function_privilege(${literal(executor)}::oid,live.oid,'EXECUTE')
    OR pg_catalog.has_function_privilege(${literal(executor)}::oid,live.oid,'EXECUTE WITH GRANT OPTION') THEN ${faultSql} END IF;`
    : `IF COALESCE(pg_catalog.to_jsonb(live.proacl),'null'::jsonb) IS DISTINCT FROM historical->'acl'
    OR (NOT default_acl_ok AND pg_catalog.has_function_privilege(${literal(executor)}::oid,live.oid,'EXECUTE')) THEN ${faultSql} END IF;`;
  return `DECLARE
  original_routines jsonb; original_callers oid[]; collision record; historical jsonb; live record; old_acl jsonb; default_acl_ok boolean; predecessor jsonb;
 BEGIN
  SELECT b."bindings"->'routines',b."fileCallerOids" INTO STRICT original_routines,original_callers FROM ${PENDING} b
   WHERE b."protocolVersion"=1 AND b."recipeVersion"='contract-direct-pending-input-v1/1';
  IF COALESCE(cardinality(original_callers),0)<1 OR ${literal(executor)}::oid=ANY(original_callers)
   OR (SELECT array_agg(k.signature ORDER BY k.signature COLLATE "C") FROM pg_catalog.jsonb_object_keys(original_routines) k(signature)
     WHERE pg_catalog.starts_with(k.signature,'public.jg_file_business_binding_columns') OR k.signature IN (${COLLISION_ROOTS.map(literal).join(',')}))
    IS DISTINCT FROM ARRAY(SELECT signature FROM pg_catalog.jsonb_to_recordset(${specs}) s(signature text) ORDER BY signature COLLATE "C")
   OR (SELECT count(DISTINCT original_routines->signature->>'oid') FROM pg_catalog.jsonb_to_recordset(${specs}) s(signature text))<>24
  THEN ${faultSql} END IF;
  FOR collision IN SELECT * FROM pg_catalog.jsonb_to_recordset(${specs}) s(signature text,"bodySha256" text) ORDER BY signature COLLATE "C" LOOP
   historical := original_routines->collision.signature;
   SELECT p.oid,p.proacl,pg_catalog.jsonb_build_object(
     'oid',p.oid::text,'namespaceOid',p.pronamespace::text,'ownerOid',p.proowner::text,
     'bodySha256',${digestSql('p.prosrc')},'securityDefiner',p.prosecdef,'configuration',p.proconfig,'language',l.lanname,
     'returnType',t.typname,'volatility',p.provolatile,'parallel',p.proparallel,'strict',p.proisstrict,'returnsSet',p.proretset) AS metadata
    INTO STRICT live FROM pg_catalog.pg_proc p JOIN pg_catalog.pg_language l ON l.oid=p.prolang
     JOIN pg_catalog.pg_type t ON t.oid=p.prorettype
    WHERE p.oid=pg_catalog.to_regprocedure(${registered ? `CASE WHEN collision.signature=${literal(REGISTRY)} THEN ${literal(REGISTERED_ALIAS)} ELSE collision.signature END` : 'collision.signature'}) AND p.proowner=${literal(input.ownerOid)}::oid
      AND p.pronamespace=${literal(input.namespaceOid)}::oid AND p.prokind='f' AND NOT p.prosecdef;
   IF historical->>'bodySha256' IS DISTINCT FROM collision."bodySha256" OR live.metadata IS DISTINCT FROM ${registered
     ? `(CASE WHEN collision.signature IN (${[REGISTRY, ENFORCER].map(literal).join(',')})
       THEN jsonb_set(historical-'acl','{configuration}',${json(['search_path=pg_catalog, public, pg_temp'])}) ELSE historical-'acl' END)`
     : "historical-'acl'"}
     OR COALESCE(pg_catalog.jsonb_typeof(historical->'acl'),'missing') NOT IN ('array','null') THEN ${faultSql} END IF;
   SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_array(a.grantor::text,a.grantee::text,a.privilege_type,a.is_grantable)) INTO old_acl
    FROM pg_catalog.aclexplode(CASE WHEN historical->'acl'='null'::jsonb THEN pg_catalog.acldefault('f',${literal(input.ownerOid)}::oid)
      ELSE ARRAY(SELECT raw::aclitem FROM pg_catalog.jsonb_array_elements_text(historical->'acl') h(raw)) END) a;
   default_acl_ok := historical->'acl'='null'::jsonb;
   IF collision.signature=${literal(REGISTRY)} AND pg_catalog.jsonb_typeof(historical->'acl')='array' THEN
    predecessor:=original_routines->'public.jg_file_business_binding_columns_before_contract_archive_v2()';
    SELECT COALESCE(
      pg_catalog.jsonb_typeof(predecessor->'acl') IN ('array','null')
      AND (SELECT pg_catalog.jsonb_agg(v ORDER BY v) FROM pg_catalog.jsonb_array_elements(old_acl) v) IS NOT DISTINCT FROM
       (SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_array(a.grantor::text,a.grantee::text,a.privilege_type,a.is_grantable) ORDER BY pg_catalog.jsonb_build_array(a.grantor::text,a.grantee::text,a.privilege_type,a.is_grantable)) FROM pg_catalog.aclexplode(pg_catalog.acldefault('f',${literal(input.ownerOid)}::oid)) a)
      AND EXISTS(SELECT 1 FROM pg_catalog.pg_proc p WHERE p.oid=pg_catalog.to_regprocedure('public.jg_file_business_binding_columns_before_contract_archive_v2()')
       AND p.oid::text=predecessor->>'oid' AND p.proowner=${literal(input.ownerOid)}::oid
       AND ${post ? `(SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_array(a.grantor::text,a.grantee::text,a.privilege_type,a.is_grantable) ORDER BY pg_catalog.jsonb_build_array(a.grantor::text,a.grantee::text,a.privilege_type,a.is_grantable)) FROM pg_catalog.aclexplode(p.proacl) a) IS NOT DISTINCT FROM
        (SELECT pg_catalog.jsonb_agg(v ORDER BY v) FROM pg_catalog.jsonb_array_elements(old_acl || pg_catalog.jsonb_build_array(pg_catalog.jsonb_build_array(${literal(input.ownerOid)},${literal(executor)},'EXECUTE',false))) v)` : "COALESCE(pg_catalog.to_jsonb(p.proacl),'null'::jsonb)=predecessor->'acl'"})
      AND (SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_array(a.grantor::text,a.grantee::text,a.privilege_type,a.is_grantable) ORDER BY pg_catalog.jsonb_build_array(a.grantor::text,a.grantee::text,a.privilege_type,a.is_grantable))
       FROM pg_catalog.aclexplode(CASE WHEN predecessor->'acl'='null'::jsonb THEN pg_catalog.acldefault('f',${literal(input.ownerOid)}::oid)
        ELSE ARRAY(SELECT raw::aclitem FROM pg_catalog.jsonb_array_elements_text(predecessor->'acl') h(raw)) END) a)
       IS NOT DISTINCT FROM (SELECT pg_catalog.jsonb_agg(v ORDER BY v) FROM pg_catalog.jsonb_array_elements(old_acl) v),false) INTO default_acl_ok;
   END IF;
   IF old_acl IS NULL OR EXISTS(SELECT 1 FROM pg_catalog.jsonb_array_elements(old_acl) grants(entry)
     WHERE entry->>2<>'EXECUTE' OR entry->>1 IN (${[executor, ...unavailable].map(literal).join(',')}) OR entry->>0=${literal(executor)}
      OR (entry->>1='0' AND (NOT default_acl_ok OR entry->>0<>${literal(input.ownerOid)} OR entry->>3<>'false')))
    OR EXISTS(SELECT 1 FROM pg_catalog.unnest(original_callers) c(oid)
      WHERE pg_catalog.has_function_privilege(c.oid,live.oid,'EXECUTE') IS DISTINCT FROM true)
   THEN ${faultSql} END IF;
   ${compare}
   ${phase === 'grant' ? `EXECUTE pg_catalog.format('GRANT EXECUTE ON FUNCTION %s TO %I',live.oid::regprocedure,${literal(executorRole(input))});` : ''}
  END LOOP;
 END;`;
}

function installedGuards(input, writeXid, write) {
  const ids = Object.fromEntries(input.roles.map(role => [role.name, literal(role.oid)]));
  const outside=outsideRoles(input),upward=upwardRoles(input);
  const bindings = Object.values(TABLES).map(table => `(SELECT count(*)=1 AND bool_and(xmin::text::numeric=mod((${writeXid})::text::numeric,4294967296)) FROM public.${table})`);
  return `IF NOT COALESCE(${bindings.join(' AND ')},false)
 OR NOT EXISTS(SELECT 1 FROM public.${TABLES.outside} o JOIN public.${TABLES.nativeNonce} n ON n."protocolVersion"=1
   AND n."intentBindingSha256"=${digestSql('pg_catalog.to_jsonb(o)')}
   JOIN public.jg_contract_direct_archive_completion_binding_v1 upstream ON upstream.tableoid=o."completionRelationOid"
     AND upstream."protocolVersion"=1 AND ${digestSql('pg_catalog.to_jsonb(upstream)')}=o."completionSha256"
   JOIN public.${TABLES.issuer} i ON i."outsideBindingSha256"=n."intentBindingSha256"
   JOIN public.${TABLES.closure} c ON c."issuerBindingSha256"=${digestSql('pg_catalog.to_jsonb(i)')}
   JOIN public.${TABLES.execution} e ON e."sourceClosureSha256"=${digestSql('pg_catalog.to_jsonb(c)')}
   WHERE o."protocolVersion"=1 AND o."databaseOid"::text=${literal(input.databaseOid)} AND o."namespaceOid"::text=${literal(input.namespaceOid)}
     AND o."anchorOwnerOid"::text=${literal(input.ownerOid)} AND o."ordinaryApplicationRoleOid"::text=${literal(input.ordinary.oid)}
     AND o."issuerSessionOid"::text=${ids[outside[0]]} AND o."issuerOwnerOid"::text=${ids[outside[1]]}
     AND o."runtimeSessionOid"::text=${ids[outside[2]]} AND o."executorOwnerOid"::text=${ids[outside[3]]}
     AND i."issuerSessionOid"::text=${ids[upward[0]]} AND i."issuerOwnerOid"::text=${ids[upward[1]]}
     ${write ? 'AND i."channelNonce"=install_nonce' : ''} AND c."runtimeSessionOid"::text=${ids[upward[2]]}
     AND c."applicationRoleOid"::text=${literal(input.ordinary.oid)} AND e."applicationRoleOid"=c."applicationRoleOid")
 OR public.jg_direct_outside_operating_basis_catalog_v2() IS DISTINCT FROM true
 OR public.jg_require_contract_direct_upward_source_v2() IS DISTINCT FROM (SELECT "sourceClosureSha256" FROM public.${TABLES.execution}) THEN
 RAISE EXCEPTION 'CURRENT259_ARCHIVE_INSTALL_POSTSTATE'; END IF;`;
}

const closureSql = `(SELECT "sourceClosureSha256" FROM public.${TABLES.execution})`;
const bindingSql = digestSql(`pg_catalog.jsonb_build_array(${Object.values(TABLES).map(table => `(SELECT pg_catalog.to_jsonb(b) FROM public.${table} b)`).join(',')})`);
const outsideCalls = input => [
    `PERFORM public.${OUTSIDE}(${outsideRoles(input).map(role => `${literal(role)}::name`).join(',')});`,
    ...INSTALLERS.slice(1, -1).map(([name]) => `PERFORM public.${name}();`),
  ].join('\n ');

// SQL fragment only: the caller must already hold the archive locks and have
// verified the installer catalog in the enclosing serializable transaction.
// The connection must have authenticated as admin before switching to owner.
function renderProductionOutsideSequence({ ownerName, ownerOid, adminOid, outsideRoleNames }) {
  need(typeof ownerName === 'string' && /^[a-z_][a-z0-9_]{0,62}$/u.test(ownerName));
  need(oid(ownerOid) && oid(adminOid) && ownerOid !== adminOid);
  need(Array.isArray(outsideRoleNames) && outsideRoleNames.length === 4 &&
    outsideRoleNames.every(name => typeof name === 'string' && /^[a-z_][a-z0-9_]{0,62}$/u.test(name)) &&
    new Set(outsideRoleNames).size === 4);
  const tlsName = 'jg_install_direct_outside_runtime_tls_v2';
  const calls = [
    `PERFORM public.${OUTSIDE}(${outsideRoleNames.map(role => `${literal(role)}::name`).join(',')});`,
    ...INSTALLERS.slice(1, -1).map(([name]) => `PERFORM public.${name}();`),
  ];
  const index = calls.findIndex(call => call === `PERFORM public.${tlsName}();`);
  need(index > 0 && calls.filter(call => call === calls[index]).length === 1);
  const ownerGuard = `IF current_user IS DISTINCT FROM session_user OR current_user::regrole::oid<>${ownerOid}::oid OR NOT EXISTS(SELECT 1 FROM pg_catalog.pg_database WHERE datname=current_database() AND datdba=${ownerOid}::oid) OR current_setting('transaction_isolation')<>'serializable' OR current_setting('transaction_read_only')<>'off' THEN RAISE EXCEPTION 'CURRENT259_ARCHIVE_INSTALL_OWNER'; END IF;`;
  return `DO $archive_owner_before$ BEGIN ${ownerGuard}\n ${calls.slice(0,index).join('\n ')} END $archive_owner_before$;
RESET SESSION AUTHORIZATION;
DO $archive_admin_tls$ BEGIN
 IF current_user IS DISTINCT FROM session_user OR current_user::regrole::oid<>${adminOid}::oid
 OR NOT EXISTS(SELECT 1 FROM pg_catalog.pg_roles WHERE oid=${adminOid}::oid AND rolsuper)
 OR ${adminTransportFailure}
 THEN RAISE EXCEPTION 'CURRENT259_ARCHIVE_INSTALL_ADMIN_TLS'; END IF;
 ${calls[index]}
END $archive_admin_tls$;
SET SESSION AUTHORIZATION "${ownerName}";
DO $archive_owner_after$ BEGIN ${ownerGuard}\n ${calls.slice(index+1).join('\n ')} END $archive_owner_after$;`;
}
// The frozen operating entrypoint migration creates these routines owner-private.
const OUTSIDE_NATIVE = [
  ['public.jg_observe_direct_outside_issuer_tls_v2()', '466bcd9369352a335a66c0eb8022a725075c4439b73912a5eaffe9240cf736b7',
    'issuer_login', 'issuer_owner', 'sql', 'bool', false, 'search_path=pg_catalog, pg_temp'],
  ['public.jg_issue_direct_outside_operating_v2(uuid,text,text,text,text,integer,text,text,jsonb)',
    'a08085cfb362d55e39326b696536c66ca6d665da18e6848697a25c2f8c0e8783',
    'issuer_owner', 'issuer_login', 'plpgsql', 'uuid', true, 'search_path=pg_catalog, pg_temp'],
  ['public.jg_execute_direct_outside_operating_v2(uuid,uuid,text,text,text,text,integer,text,text,jsonb)',
    'f8e43c113bcbce2327a7730e6102f0b95c20d47e1bc59f2af757f8770010acb4',
    'executor_owner', 'executor_login', 'plpgsql', 'text', true, 'search_path=pg_catalog, public, pg_temp'],
];

function outsideNativeWiring(input) {
  const specs = OUTSIDE_NATIVE.map(([signature, body, owner, caller, language, result, strict, config]) => {
    const names=outsideRoles(input),namesByKind={issuer_login:names[0],issuer_owner:names[1],executor_login:names[2],executor_owner:names[3]};
    const ownerRole = input.roles.find(role => role.name === namesByKind[owner]);
    const callerRole = input.roles.find(role => role.name === namesByKind[caller]);
    return `(${[signature, body, ownerRole.name, callerRole.name, language, 'pg_catalog.'+result].map(literal).join(',')},
      ${strict},${literal(config)},${literal(ownerRole.oid)}::oid,${literal(callerRole.oid)}::oid)`;
  }).join(',\n    ');
  return `<<archive_outside_native>>
 DECLARE expected record; routine oid; prior_metadata jsonb;
 BEGIN
  FOR expected IN SELECT * FROM (VALUES
    ${specs}
   ) recipe(signature,body,owner_name,caller_name,language,result,is_strict,config,owner_oid,caller_oid) LOOP
   routine := pg_catalog.to_regprocedure(expected.signature);
   SELECT pg_catalog.to_jsonb(p)-ARRAY['proowner','proacl'] INTO prior_metadata
   FROM pg_catalog.pg_proc p JOIN pg_catalog.pg_language l ON l.oid=p.prolang
   WHERE p.oid=routine AND p.proowner=${literal(input.ownerOid)}::oid AND p.pronamespace=${literal(input.namespaceOid)}::oid
    AND p.prokind='f' AND p.prosecdef AND p.provolatile='v' AND p.proparallel='u'
    AND NOT (p.proretset OR p.proleakproof) AND p.proisstrict=expected.is_strict
    AND p.pronargdefaults=0 AND p.provariadic=0 AND p.prosupport=0 AND l.lanname=expected.language
    AND p.prorettype=pg_catalog.to_regtype(expected.result) AND p.proconfig=ARRAY[expected.config]
    AND ${digestSql('p.prosrc')}=expected.body
    AND (SELECT count(*)=1 AND bool_and(a.grantee=p.proowner AND a.grantor=p.proowner
       AND a.privilege_type='EXECUTE' AND NOT a.is_grantable) FROM pg_catalog.aclexplode(p.proacl) a);
   IF NOT FOUND THEN RAISE EXCEPTION 'CURRENT259_ARCHIVE_INSTALL_OUTSIDE_NATIVE_PREIMAGE'; END IF;

   EXECUTE pg_catalog.format('ALTER FUNCTION %s OWNER TO %I',expected.signature,expected.owner_name);
   EXECUTE pg_catalog.format('GRANT EXECUTE ON FUNCTION %s TO %I',expected.signature,expected.caller_name);

   IF NOT EXISTS(SELECT 1 FROM pg_catalog.pg_proc p WHERE p.oid=routine AND p.proowner=expected.owner_oid
     AND pg_catalog.to_jsonb(p)-ARRAY['proowner','proacl'] IS NOT DISTINCT FROM prior_metadata
     AND (SELECT count(*)=2 AND count(*) FILTER(WHERE a.grantee=expected.owner_oid)=1
       AND count(*) FILTER(WHERE a.grantee=expected.caller_oid)=1
       AND bool_and(a.grantor=expected.owner_oid AND a.privilege_type='EXECUTE' AND NOT a.is_grantable)
       FROM pg_catalog.aclexplode(p.proacl) a)) THEN
    RAISE EXCEPTION 'CURRENT259_ARCHIVE_INSTALL_OUTSIDE_NATIVE_POSTIMAGE';
   END IF;
  END LOOP;
 END archive_outside_native;`;
}

function productionOutsideNativeWiring(input) {
  need(input.production && oid(input.adminOid) && oid(input.ownerOid) && input.adminOid !== input.ownerOid &&
    typeof input.ownerName === 'string' && /^[a-z_][a-z0-9_]{0,62}$/u.test(input.ownerName));
  return `RESET SESSION AUTHORIZATION;
DO $archive_native_admin$ BEGIN
 IF current_user IS DISTINCT FROM session_user OR current_user::regrole::oid<>${input.adminOid}::oid
 OR NOT EXISTS(SELECT 1 FROM pg_catalog.pg_roles WHERE oid=${input.adminOid}::oid AND rolsuper)
 OR ${adminTransportFailure}
 THEN RAISE EXCEPTION 'CURRENT259_ARCHIVE_INSTALL_ADMIN_TLS'; END IF;
 ${outsideNativeWiring(input)}
END $archive_native_admin$;
SET SESSION AUTHORIZATION "${input.ownerName}";`;
}

// The three dedicated NOLOGIN owners are required by the original installer.
// These grants exist only inside the installation transaction and are removed
// before its final role guard; rollback removes them on every failure path.
function productionOwnerMembership(input, grant) {
  need(input.production && typeof grant === 'boolean' && oid(input.adminOid) && oid(input.ownerOid) &&
    oid(input.databaseOid) && xid(input.systemIdentifier) && typeof input.database==='string' && /^[a-z_][a-z0-9_]{0,62}$/u.test(input.database) &&
    input.adminOid !== input.ownerOid && typeof input.ownerName === 'string' && /^[a-z_][a-z0-9_]{0,62}$/u.test(input.ownerName));
  const names=[input.outsideRoleNames?.[1],input.outsideRoleNames?.[3],input.upwardRoleNames?.[1]];
  need(names.length===3 && names.every(name=>typeof name==='string' && /^[a-z_][a-z0-9_]{0,62}$/u.test(name)) && new Set(names).size===3);
  const roles=names.map(name=>{const matches=input.roles.filter(role=>role.name===name);need(matches.length===1 && oid(matches[0].oid) && matches[0].login===false);return matches[0];});
  need(new Set(roles.map(role=>role.oid)).size===3 && roles.every(role=>![input.ownerOid,input.adminOid].includes(role.oid)));
  const expected=roles.map(role=>`${literal(role.oid)}::oid`).join(',');
  const quoted=names.map(name=>`"${name}"`).join(',');
  const guard=grant
    ? `EXISTS(SELECT 1 FROM pg_catalog.pg_auth_members WHERE member=${input.ownerOid}::oid AND roleid IN (${expected}))`
    : `(SELECT count(*) FROM pg_catalog.pg_auth_members WHERE member=${input.ownerOid}::oid AND roleid IN (${expected}) AND grantor=${input.adminOid}::oid AND NOT admin_option AND inherit_option AND set_option)<>3 OR (SELECT count(*) FROM pg_catalog.pg_auth_members WHERE member=${input.ownerOid}::oid AND roleid IN (${expected}))<>3`;
  return `RESET SESSION AUTHORIZATION;
DO $archive_membership_admin$ BEGIN
 IF current_user IS DISTINCT FROM session_user OR current_user::regrole::oid<>${input.adminOid}::oid
 OR NOT EXISTS(SELECT 1 FROM pg_catalog.pg_roles WHERE oid=${input.adminOid}::oid AND rolsuper)
 OR NOT EXISTS(SELECT 1 FROM pg_catalog.pg_database WHERE oid=${input.databaseOid}::oid AND datname=current_database() AND datname=${literal(input.database)} AND datdba=${input.ownerOid}::oid)
 OR (SELECT system_identifier::text FROM pg_catalog.pg_control_system())<>${literal(input.systemIdentifier)}
 OR (${productionWitnessMismatchSql(input.adminOid,input.ownerOid)})
 OR (SELECT temporary_roles FROM pg_temp.jg_expected_identity) IS DISTINCT FROM ARRAY[${expected}]::oid[]
 OR (SELECT allow_temp_membership FROM pg_temp.jg_expected_identity) IS DISTINCT FROM ${grant ? 'false' : 'true'}
 OR ${roles.map(role=>`NOT EXISTS(SELECT 1 FROM pg_catalog.pg_roles WHERE oid=${literal(role.oid)}::oid AND rolname=${literal(role.name)} AND NOT (rolcanlogin OR rolsuper OR rolcreaterole OR rolcreatedb OR rolreplication OR rolbypassrls))`).join(' OR ')}
 OR ${adminTransportFailure}
 OR current_setting('transaction_isolation')<>'serializable' OR current_setting('transaction_read_only')<>'off'
 OR ${guard} THEN RAISE EXCEPTION 'CURRENT259_ARCHIVE_INSTALL_MEMBERSHIP'; END IF;
END $archive_membership_admin$;
${grant ? `GRANT ${quoted} TO "${input.ownerName}" WITH ADMIN FALSE, INHERIT TRUE, SET TRUE;` : `REVOKE ${quoted} FROM "${input.ownerName}";`}
UPDATE pg_temp.jg_expected_identity SET allow_temp_membership=${grant ? 'true' : 'false'};
SET SESSION AUTHORIZATION "${input.ownerName}";`;
}

function productionDefaultAclSnapshot(input) {
  need(input.production && oid(input.ownerOid));
  return `CREATE TEMP TABLE jg_archive_default_acl_before ON COMMIT DROP AS
 SELECT defaclnamespace,defaclobjtype,defaclacl FROM pg_catalog.pg_default_acl WHERE defaclrole=${input.ownerOid}::oid;
 REVOKE ALL ON pg_temp.jg_archive_default_acl_before FROM PUBLIC;`;
}
function productionDefaultAclRestore(input) {
  need(input.production && oid(input.ownerOid) && typeof input.ownerName==='string' && /^[a-z_][a-z0-9_]{0,62}$/u.test(input.ownerName));
  return `DO $archive_default_restore$ DECLARE expected aclitem[]; BEGIN
 IF current_user IS DISTINCT FROM session_user OR current_user::regrole::oid<>${input.ownerOid}::oid THEN RAISE EXCEPTION 'CURRENT259_ARCHIVE_DEFAULT_OWNER'; END IF;
 SELECT defaclacl INTO expected FROM pg_temp.jg_archive_default_acl_before WHERE defaclnamespace=0 AND defaclobjtype='f';
 IF expected IS NULL THEN expected:=pg_catalog.acldefault('f',${input.ownerOid}::oid); END IF;
 IF EXISTS(SELECT 1 FROM pg_catalog.aclexplode(expected) WHERE grantee=0 AND privilege_type='EXECUTE' AND is_grantable) THEN RAISE EXCEPTION 'CURRENT259_ARCHIVE_DEFAULT_GRANTABLE'; END IF;
 IF EXISTS(SELECT 1 FROM pg_catalog.aclexplode(expected) WHERE grantee=0 AND privilege_type='EXECUTE') THEN
   EXECUTE pg_catalog.format('ALTER DEFAULT PRIVILEGES FOR ROLE %I GRANT EXECUTE ON FUNCTIONS TO PUBLIC',${literal(input.ownerName)});
 ELSE EXECUTE pg_catalog.format('ALTER DEFAULT PRIVILEGES FOR ROLE %I REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC',${literal(input.ownerName)}); END IF;
 IF EXISTS((SELECT defaclnamespace,defaclobjtype,defaclacl FROM pg_catalog.pg_default_acl WHERE defaclrole=${input.ownerOid}::oid EXCEPT ALL SELECT defaclnamespace,defaclobjtype,defaclacl FROM pg_temp.jg_archive_default_acl_before)
   UNION ALL (SELECT defaclnamespace,defaclobjtype,defaclacl FROM pg_temp.jg_archive_default_acl_before EXCEPT ALL SELECT defaclnamespace,defaclobjtype,defaclacl FROM pg_catalog.pg_default_acl WHERE defaclrole=${input.ownerOid}::oid)) THEN
   RAISE EXCEPTION 'CURRENT259_ARCHIVE_DEFAULT_DRIFT'; END IF;
END $archive_default_restore$;`;
}

function upwardCall(input) {
  const upwardRuntime = input.roles.find(role => role.name === upwardRoles(input)[2]);
  if(input.production) need(typeof input.channelNonce==='string' && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/u.test(input.channelNonce));
  return [
    ...(input.production ? [] : [outsideNativeWiring(input)]),
    input.production ? `install_nonce := ${literal(input.channelNonce)}::uuid;` : 'install_nonce := pg_catalog.gen_random_uuid();',
    `upward := public.${UPWARD}(${upwardRoles(input).map(role => `${literal(role)}::text`).join(',')},install_nonce);`,
    `IF upward IS DISTINCT FROM pg_catalog.jsonb_build_object('protocolVersion',2,'sourceClosureSha256',${closureSql},
       'databaseOid',${literal(input.databaseOid)},'applicationRoleOid',${literal(input.ordinary.oid)},'runtimeRoleOid',${literal(upwardRuntime.oid)})
      THEN RAISE EXCEPTION 'CURRENT259_ARCHIVE_INSTALL_UPWARD_RESULT'; END IF;`,
  ].join('\n ');
}
function beginArchive(write, clientVerbosity = 'terse') {
  return `\\set VERBOSITY ${clientVerbosity}
SET log_min_error_statement TO 'panic';
SET log_error_verbosity TO 'terse';
SET log_statement TO 'none';
SET log_duration TO 'off';
SET log_min_duration_statement TO -1;
SET log_min_duration_sample TO -1;
SET log_transaction_sample_rate TO 0;
SET log_parameter_max_length TO 0;
SET log_parameter_max_length_on_error TO 0;
SET debug_print_parse TO 'off';
SET debug_print_rewritten TO 'off';
SET debug_print_plan TO 'off';
BEGIN ISOLATION LEVEL ${write ? 'SERIALIZABLE' : 'REPEATABLE READ READ ONLY'};
SET LOCAL search_path TO pg_catalog, pg_temp;
SET LOCAL lock_timeout TO '4s';
SET LOCAL statement_timeout TO '100s';
${write ? 'LOCK TABLE public._prisma_migrations IN SHARE MODE;\nLOCK TABLE '+Object.values(TABLES).map(table => `public.${table}`).join(',')+' IN ACCESS EXCLUSIVE MODE NOWAIT;' : ''}`;
}
function render(input, phase, challenge, prior) {
  const write = phase === STAGES[1], committed = phase === STAGES[2];
  const installXid = write ? 'pg_catalog.pg_current_xact_id()' : committed ? `${literal(prior.installXid)}::xid8` : 'NULL::xid8';
  const closure = write || committed ? closureSql : 'NULL::text';
  const binding = write || committed ? bindingSql : 'NULL::text';
  const calls = write ? outsideCalls(input)+'\n '+upwardCall(input) : '';
  return `${beginArchive(write)}
DO $archive_install$
DECLARE upward jsonb; install_nonce uuid;
BEGIN
 ${backendGuards(input, write)}
 ${originalRegistryGuard(input)}
 ${!committed ? beforeGuards() : ''}
 ${write ? `IF ${catalogSql} IS DISTINCT FROM ${literal(prior.catalogSha256)} THEN RAISE EXCEPTION 'CURRENT259_ARCHIVE_INSTALL_DRIFT'; END IF;` : ''}
 ${!committed ? collisionGuards(input, write ? 'grant' : 'before') : ''}
 ${calls}
 ${write ? roleGuards(input) : '' }
 ${write || committed ? installedGuards(input, installXid, write) : ''}
 ${write || committed ? collisionGuards(input, 'post') : ''}
 ${write || committed ? `IF ${registrySql} IS DISTINCT FROM ${literal(prior.registrySha256)} THEN RAISE EXCEPTION 'CURRENT259_ARCHIVE_INSTALL_REGISTRY_DRIFT'; END IF;` : ''}
 ${write || committed ? `IF ${pendingSql} IS DISTINCT FROM ${literal(prior.pendingSha256)} THEN RAISE EXCEPTION 'CURRENT259_ARCHIVE_INSTALL_PENDING_DRIFT'; END IF;` : ''}
END;
$archive_install$;
SELECT pg_catalog.jsonb_build_object('challenge','${challenge}','phase',${literal(phase)},
 'backendPid',pg_catalog.pg_backend_pid(),'backendStart',${input.production ? 'pg_temp.jg_session_backend_start()' : `pg_catalog.to_char(a.backend_start AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`},
 'catalogSha256',${catalogSql},'registrySha256',${registrySql},'pendingSha256',${pendingSql},'installXid',(${installXid})::text,
 'commitStatus',${committed ? `pg_catalog.pg_xact_status(${installXid})` : 'NULL::text'},'closureSha256',${closure},'bindingSha256',${binding})
 FROM pg_catalog.pg_stat_activity a WHERE a.pid=pg_catalog.pg_backend_pid();
COMMIT;
`;
}

function registeredMidstate(input) {
  const ids = Object.fromEntries(input.roles.map(role => [role.name, literal(role.oid)]));
  const outside=outsideRoles(input);
  return `IF NOT COALESCE(${[TABLES.outside,TABLES.nativeNonce].map(table =>
    `(SELECT count(*)=1 AND bool_and(xmin::text::numeric=mod(pg_catalog.pg_current_xact_id()::text::numeric,4294967296)) FROM public.${table})`).join(' AND ')},false)
  OR NOT EXISTS(SELECT 1 FROM public.${TABLES.outside} o JOIN public.${TABLES.nativeNonce} n ON n."protocolVersion"=1
   AND n."intentBindingSha256"=${digestSql('pg_catalog.to_jsonb(o)')} AND n."nonce" IS NOT NULL
   JOIN public.jg_contract_direct_archive_completion_binding_v1 c ON c.tableoid=o."completionRelationOid"
     AND c."protocolVersion"=1 AND ${digestSql('pg_catalog.to_jsonb(c)')}=o."completionSha256"
   WHERE o."protocolVersion"=1 AND o."databaseOid"::text=${literal(input.databaseOid)} AND o."namespaceOid"::text=${literal(input.namespaceOid)}
    AND o."anchorOwnerOid"::text=${literal(input.ownerOid)} AND o."ordinaryApplicationRoleOid"::text=${literal(input.ordinary.oid)}
    AND o."issuerSessionOid"::text=${ids[outside[0]]} AND o."issuerOwnerOid"::text=${ids[outside[1]]}
    AND o."runtimeSessionOid"::text=${ids[outside[2]]} AND o."executorOwnerOid"::text=${ids[outside[3]]})
  OR ${[TABLES.issuer,TABLES.closure,TABLES.execution].map(table=>`EXISTS(SELECT 1 FROM public.${table})`).join(' OR ')}
  OR public.jg_direct_outside_operating_basis_catalog_v2() IS DISTINCT FROM true THEN
  RAISE EXCEPTION 'CURRENT259_ARCHIVE_INSTALL_REGISTERED_MIDSTATE'; END IF;`;
}
function renderRegistered(input, phase, challenge, before, material, staged) {
  const write = phase === REGISTERED_STAGES[0];
  const installXid = write ? 'pg_catalog.pg_current_xact_id()' : `${literal(staged.installXid)}::xid8`;
  return `${beginArchive(write, write ? 'verbose' : 'terse')}
${write ? `DO $archive_registered_before$
BEGIN
 ${backendGuards(input, true)}
 ${originalRegistryGuard(input)}
 ${beforeGuards()}
 IF ${catalogSql} IS DISTINCT FROM ${literal(before.catalogSha256)}
   OR ${registrySql} IS DISTINCT FROM ${literal(before.registrySha256)}
   OR ${pendingSql} IS DISTINCT FROM ${literal(before.pendingSha256)}
 THEN RAISE EXCEPTION 'CURRENT259_ARCHIVE_INSTALL_DRIFT'; END IF;
 ${collisionGuards(input, 'before')}
END;
$archive_registered_before$;
${input.production ? productionDefaultAclSnapshot(input) : ''}
${material.writerBefore}
SET LOCAL search_path TO pg_catalog, pg_temp;
${input.production ? `DO $archive_registered_grant$
BEGIN
 ${collisionGuards(input, 'grant')}
END;
$archive_registered_grant$;
${productionOwnerMembership(input,true)}
${renderProductionOutsideSequence({ownerName:input.ownerName,ownerOid:input.ownerOid,adminOid:input.adminOid,outsideRoleNames:input.outsideRoleNames})}
DO $archive_registered_middle$
BEGIN
 ${registeredMidstate(input)}
 ${collisionGuards(input, 'post')}
 IF ${registrySql} IS DISTINCT FROM ${literal(before.registrySha256)}
   OR ${pendingSql} IS DISTINCT FROM ${literal(before.pendingSha256)}
 THEN RAISE EXCEPTION 'CURRENT259_ARCHIVE_INSTALL_REGISTERED_DRIFT'; END IF;
END;
$archive_registered_middle$;` : `
DO $archive_registered_middle$
BEGIN
 ${collisionGuards(input, 'grant')}
 ${outsideCalls(input)}
 ${registeredMidstate(input)}
 ${collisionGuards(input, 'post')}
 IF ${registrySql} IS DISTINCT FROM ${literal(before.registrySha256)}
   OR ${pendingSql} IS DISTINCT FROM ${literal(before.pendingSha256)}
 THEN RAISE EXCEPTION 'CURRENT259_ARCHIVE_INSTALL_REGISTERED_DRIFT'; END IF;
END;
$archive_registered_middle$;`}
${material.writerMiddle}
SET LOCAL search_path TO pg_catalog, pg_temp;
${input.production ? productionOutsideNativeWiring(input) : ''}` : ''}
${write && input.production ? `DO $archive_production_upward$
DECLARE upward jsonb; install_nonce uuid;
BEGIN
 ${backendGuards(input,true)}
 ${upwardCall(input)}
END $archive_production_upward$;
${productionOwnerMembership(input,false)}` : ''}
DO $archive_registered_final$
DECLARE upward jsonb; install_nonce uuid;
BEGIN
 ${backendGuards(input, write)}
 ${write ? (input.production ? `install_nonce := ${literal(input.channelNonce)}::uuid;` : upwardCall(input)) : `IF pg_catalog.pg_xact_status(${installXid}) IS DISTINCT FROM 'committed'
   THEN RAISE EXCEPTION 'CURRENT259_ARCHIVE_INSTALL_REGISTERED_NOT_COMMITTED'; END IF;`}
 ${write ? roleGuards(input) : ''}
 ${installedGuards(input, installXid, write)}
 ${collisionGuards(input, 'registered')}
 IF ${registeredOriginalRegistrySql} IS DISTINCT FROM ${literal(before.registrySha256)}
   OR ${pendingSql} IS DISTINCT FROM ${literal(before.pendingSha256)}
 THEN RAISE EXCEPTION 'CURRENT259_ARCHIVE_INSTALL_REGISTERED_DRIFT'; END IF;
END;
$archive_registered_final$;
${write && input.production ? productionDefaultAclRestore(input) : ''}
SET LOCAL search_path TO pg_catalog, public, pg_temp;
SET LOCAL quote_all_identifiers TO off;
SET LOCAL standard_conforming_strings TO on;
${!write ? `${material.committedCheck(staged.installXid)}
DO $archive_registered_committed$
BEGIN
 IF ${catalogSql} IS DISTINCT FROM ${literal(staged.catalogSha256)}
   OR ${registrySql} IS DISTINCT FROM ${literal(staged.registrySha256)}
   OR ${material.finalCatalog} IS DISTINCT FROM ${literal(staged.sevenCatalogSha256)}
 THEN RAISE EXCEPTION 'CURRENT259_ARCHIVE_INSTALL_REGISTERED_COMMITTED_DRIFT'; END IF;
END;
$archive_registered_committed$;` : ''}
SELECT pg_catalog.jsonb_build_object('challenge','${challenge}','phase',${literal(phase)},
 'backendPid',pg_catalog.pg_backend_pid(),'backendStart',${input.production ? 'pg_temp.jg_session_backend_start()' : `pg_catalog.to_char(a.backend_start AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`},
 'catalogSha256',${catalogSql},'registrySha256',${registrySql},'pendingSha256',${pendingSql},'installXid',(${installXid})::text,
 'commitStatus',${write ? 'NULL::text' : `pg_catalog.pg_xact_status(${installXid})`},'closureSha256',${closureSql},'bindingSha256',${bindingSql},
 'originalRegistrySha256',${registeredOriginalRegistrySql},'sevenCatalogSha256',${material.finalCatalog})
 FROM pg_catalog.pg_stat_activity a WHERE a.pid=pg_catalog.pg_backend_pid();
COMMIT;
`;
}
function readResult(result, phase, challenge) {
  need(result && typeof result.stdout === 'string' && Buffer.byteLength(result.stdout) <= 8192);
  const row = JSON.parse(result.stdout);
  const registered = REGISTERED_STAGES.includes(phase);
  need(row && Object.keys(row).length === (registered ? 13 : 11) && row.phase === phase && row.challenge === challenge &&
    Number.isInteger(row.backendPid) && row.backendPid > 0 && row.backendPid <= 0x7fffffff &&
    typeof row.backendStart === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{6}Z$/u.test(row.backendStart) &&
    hex(row.catalogSha256, 64) && hex(row.registrySha256, 64) && hex(row.pendingSha256, 64));
  if (phase === STAGES[0]) need(row.installXid === null && row.commitStatus === null && row.closureSha256 === null && row.bindingSha256 === null);
  else need(xid(row.installXid) && hex(row.closureSha256, 64) && hex(row.bindingSha256, 64) && row.commitStatus === (phase === STAGES[2] || phase === REGISTERED_STAGES[1] ? 'committed' : null));
  if (registered) need(hex(row.originalRegistrySha256, 64) && hex(row.sevenCatalogSha256, 64));
  return row;
}

// SQL-only continuation for the claimed registered archive. The original
// installer, public completion and independent readback keep their own shapes.
function ordinaryAclWitness(input, completion, sevenCatalogSql) {
  return function witness(phase) {
    need(arguments.length === 1 && ['current259-ordinary-acl-before', 'current259-ordinary-acl-write',
      'current259-ordinary-acl-committed'].includes(phase));
    const write = phase === 'current259-ordinary-acl-write';
    const installXid = `${literal(completion.installXid)}::xid8`;
    return Object.freeze({ catalogSql, sevenCatalogSql, guardSql: `${backendGuards(input, write)}
${installedGuards(input, installXid, false)}
${collisionGuards(input, 'registered')}
IF pg_catalog.pg_xact_status(${installXid}) IS DISTINCT FROM 'committed'
 OR ${registrySql} IS DISTINCT FROM ${literal(completion.registrySha256)}
 OR ${registeredOriginalRegistrySql} IS DISTINCT FROM ${literal(completion.originalRegistrySha256)}
 OR ${pendingSql} IS DISTINCT FROM ${literal(completion.pendingSha256)}
 OR ${bindingSql} IS DISTINCT FROM ${literal(completion.bindingSha256)}
 OR ${closureSql} IS DISTINCT FROM ${literal(completion.upwardClosureSha256)}
 THEN RAISE EXCEPTION 'CURRENT259_ARCHIVE_INSTALL_ORDINARY_ACL_DRIFT'; END IF;` });
  };
}

async function installCurrent259ArchiveAuthorities(provisionResult, handle) {
  need(arguments.length === 2);
  return installArchive(provisionResult, handle, false);
}
async function installCurrent259ArchiveAuthoritiesWithRegisteredFileSource(provisionResult, handle) {
  need(arguments.length === 2);
  return installArchive(provisionResult, handle, true);
}
async function installCurrent261AuthOnlyDiagnosticArchive(provisionResult,handle){need(arguments.length===2);return installArchive(provisionResult,handle,true,true);}
async function installArchive(provisionResult, handle, registered, authOnly=false) {
  need(handle && typeof handle === 'object' && !types.isProxy(handle) && !attempted.has(handle));
  const claim=authOnly?claimCurrent261AuthOnlyDiagnosticRoles:claimCurrent259ProvisionedRoles;need(typeof claim==='function');
  const lease = claim(provisionResult, handle);need(authOnly?Object.getOwnPropertyDescriptor(lease,'executionPurpose')?.value==='AUTH_ONLY_DIAGNOSTIC':Object.getOwnPropertyDescriptor(lease,'executionPurpose')===undefined);
  attempted.add(handle);
  let writing = false, phase = STAGES[0], sevenFailure;
  try {
    const view = claimCurrent259TechnicalResource(handle);
    const check = () => { lease.check(); view.check(); view.verifyFull(); };
    const checkContinuity = token => { lease.checkContinuity(token); view.checkContinuity(token); };
    check();
    const input = roleInput(lease, view, authOnly);
    const read = async (next, prior) => {
      phase = next;
      check();
      const challenge = randomBytes(32).toString('hex');
      const sql = render(input, phase, challenge, prior);
      if (phase === STAGES[1]) writing = true;
      const result = await view.resource.execOwnerSql(sql, phase);
      check();
      return readResult(result, phase, challenge);
    };
    const before = await read(STAGES[0]);
    let staged, committed, sevenCatalogSql;
    if (registered) {
      phase = 'current259-seven-before';
      const plan = (authOnly?archiveSevenAuthOnlyDiagnosticMaterial:archiveSevenMaterial)(lease, view, randomBytes(32).toString('hex'));
      check();
      let beforeSeven;
      try { beforeSeven = await view.resource.execOwnerSql(plan.beforeSql, phase); }
      catch (error) { sevenFailure = describeCurrent259SevenPrestateCommandFailure(error); throw error; }
      check();
      let material;
      try { material = plan.readBefore(beforeSeven); }
      catch (error) { sevenFailure = describeCurrent259SevenPrestateReadbackFailure(error); throw error; }
      sevenCatalogSql = material.finalCatalog;
      const distinct = (a, b) => a.backendPid !== b.backendPid && a.backendStart !== b.backendStart;
      need(distinct(before, material));
      const runRegistered = async (next, prior) => {
        phase = next;
        const challenge = randomBytes(32).toString('hex');
        const sql = renderRegistered(input, phase, challenge, before, material, prior);
        check();
        if (next === REGISTERED_STAGES[0]) writing = true;
        const result = await view.resource.execOwnerSql(sql, phase);
        check();
        return readResult(result, phase, challenge);
      };
      staged = await runRegistered(REGISTERED_STAGES[0]);
      need(staged.originalRegistrySha256 === before.registrySha256 && staged.registrySha256 !== before.registrySha256 &&
        staged.pendingSha256 === before.pendingSha256 && staged.catalogSha256 !== before.catalogSha256 &&
        staged.installXid !== input.commitXid && distinct(staged, before) && distinct(staged, material));
      committed = await runRegistered(REGISTERED_STAGES[1], staged);
      need(committed.originalRegistrySha256 === staged.originalRegistrySha256 && committed.sevenCatalogSha256 === staged.sevenCatalogSha256 &&
        distinct(committed, before) && distinct(committed, material));
    } else {
      staged = await read(STAGES[1], before);
      need(staged.registrySha256 === before.registrySha256 && staged.pendingSha256 === before.pendingSha256 &&
        staged.catalogSha256 !== before.catalogSha256 && staged.installXid !== input.commitXid);
      committed = await read(STAGES[2], staged);
    }
    need(committed.backendPid !== staged.backendPid && committed.backendStart !== staged.backendStart &&
      ['installXid', 'bindingSha256', 'closureSha256', 'registrySha256', 'pendingSha256', 'catalogSha256'].every(key => committed[key] === staged[key]));
    check();
    const completion = Object.freeze({ status: 'CURRENT259_ARCHIVE_AUTHORITIES_INSTALLED', sourceSha: input.completion.sourceSha,
      runId: input.completion.runId, containerId: input.completion.containerId, databaseIdentity: input.completion.databaseIdentity,
      ordinary: input.ordinary, roles: input.roles, installXid: committed.installXid, upwardClosureSha256: committed.closureSha256,
      bindingSha256: committed.bindingSha256, registrySha256: committed.registrySha256, pendingSha256: committed.pendingSha256,
      catalogSha256: committed.catalogSha256,
      ...(registered ? { registeredFileSource: true, nativeAdmission: false, executionAllowed: false,
        originalRegistrySha256: committed.originalRegistrySha256, sevenCatalogSha256: committed.sevenCatalogSha256 } : {}),
    });
    (authOnly?authReceipts:receipts).set(completion, { source: input.source, roleCompletion: input.completion, handle, check, checkContinuity,
      ...(registered ? { ordinaryAclWitness: ordinaryAclWitness(input, completion, sevenCatalogSql) } : {}) });
    return completion;
  } catch (cause) {
    const archiveWriteFailure = phase === REGISTERED_STAGES[0] && cause && typeof cause === 'object' && !types.isProxy(cause)
      && Object.getOwnPropertyDescriptor(cause, 'code')?.value === 'TASK01_RESOURCE_COMMAND_FAILED'
      ? projectCurrent259ArchiveWriteFailure(Object.getOwnPropertyDescriptor(cause, 'archiveWriteFailure')?.value) : undefined;
    const context = { phase, ...(sevenFailure ? { sevenFailure } : {}), ...(archiveWriteFailure ? { archiveWriteFailure } : {}) };
    try { await closeCurrent259OwnedResource(handle); }
    catch { throw Object.assign(fault(writing ? 'CURRENT259_ARCHIVE_INSTALL_COMMIT_AND_CLEANUP_UNCONFIRMED' : 'CURRENT259_ARCHIVE_INSTALL_CLEANUP_UNCONFIRMED'), context); }
    throw Object.assign(fault(writing ? 'CURRENT259_ARCHIVE_INSTALL_COMMIT_UNCONFIRMED' : 'CURRENT259_ARCHIVE_INSTALL_PRESTATE_REJECTED'), context);
  }
}

const originalReceipts=receipts;
function claimCurrent259ArchiveInstallation(completion, handle) {need(arguments.length===2);return claimArchive(completion,handle,false);}
function claimCurrent261AuthOnlyDiagnosticArchive(completion,handle){need(arguments.length===2);return claimArchive(completion,handle,true);}
function claimArchive(completion,handle,authOnly){
  const receipts=authOnly?authReceipts:originalReceipts;
  need(completion && !types.isProxy(completion) && receipts.has(completion));
  const receipt = receipts.get(completion);
  need(receipt.handle === handle);
  receipts.delete(completion);
  receipt.check();
  return Object.freeze({ ...(authOnly?{executionPurpose:'AUTH_ONLY_DIAGNOSTIC'}:{}),source: receipt.source, completion, roleCompletion: receipt.roleCompletion, check: receipt.check, checkContinuity: receipt.checkContinuity,
    ...(receipt.ordinaryAclWitness ? { ordinaryAclWitness: receipt.ordinaryAclWitness } : {}) });
}

const nativeArchiveProjections=new WeakMap();
function readNativeTask12ArchiveProjection(result){
 need(arguments.length===1&&result&&!types.isProxy(result)&&nativeArchiveProjections.has(result));return nativeArchiveProjections.get(result);
}
function beginNativeTask12ArchiveProtocol(text){
 need(arguments.length===1&&typeof text==='string'&&Buffer.byteLength(text)<=1024*1024);
 const value=JSON.parse(text);need(Object.keys(value).sort().join(',')==='completion,serverPort,source');
 const freeze=value=>{if(value&&typeof value==='object'){Object.values(value).forEach(freeze);Object.freeze(value);}return value;};freeze(value);
 const {source,completion,serverPort}=value,{databaseIdentity:identity,ordinary,roles,commitXid,databaseAcl}=completion;
 need(!Object.hasOwn(completion,'containerId')&&completion.status==='CURRENT259_ROLES_PROVISIONED_NOT_ADMISSION'&&completion.executionAllowed===false&&completion.nativeAdmission===false);
 need(source.candidateSha===completion.sourceSha&&hex(source.candidateSha,40)&&hex(source.tree,40)&&hex(source.sourceSealSha256,64)&&isExactCurrentArchiveProfile(source.profile)&&source.profile.candidateSha===source.candidateSha&&source.profile.sealSha256===source.sourceSealSha256&&sha(JSON.stringify(source.profile.ledger))===source.profile.ledgerSha256);
 need(/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/u.test(completion.runId)&&identity.database==='jg_task01_'+completion.runId.replaceAll('-','')&&oid(identity.databaseOid)&&oid(identity.namespaceOid)&&identity.ownerOid==='10'&&xid(identity.systemIdentifier)&&xid(commitXid));
 need(identity.actorOid==='10'&&identity.actor===OWNER&&identity.sessionActor===OWNER&&identity.tls===true&&identity.clientAddress==='127.0.0.1'&&identity.serverAddress==='127.0.0.1'&&identity.serverPort===serverPort&&Number.isInteger(serverPort)&&serverPort>1024&&serverPort<=65535&&serverPort!==5432);
 need(ordinary&&ordinary.login===true&&/^jg_fixture_app_[a-f0-9]{24}$/u.test(ordinary.name)&&oid(ordinary.oid)&&Array.isArray(roles)&&roles.length===ROLE_NAMES.length&&databaseAcl&&Array.isArray(databaseAcl.before)&&Array.isArray(databaseAcl.after)&&databaseAcl.after.length>0);
 const qualified=roles.map((role,index)=>{need(role.name===ROLE_NAMES[index]&&oid(role.oid)&&role.login===!role.name.endsWith('_owner')&&role.xmin===String(BigInt(commitXid)%4294967296n)&&role.unlimitedValidity===true);return Object.freeze({name:role.name,oid:role.oid,login:role.login,xmin:role.xmin,unlimitedValidity:true});});
 need(new Set(['10',ordinary.oid,...qualified.map(role=>role.oid)]).size===qualified.length+2);
 const input={source,completion,database:identity.database,databaseOid:identity.databaseOid,namespaceOid:identity.namespaceOid,ownerOid:'10',systemIdentifier:identity.systemIdentifier,ledger:source.profile.ledger,commitXid,ordinary:Object.freeze({name:ordinary.name,oid:ordinary.oid,login:true}),roles:qualified,databaseAcl,collision:collisionRecipe()};
 const {bindNativeTask12ArchiveEndpointSql:bind,createNativeTask12ArchiveSevenMaterial}=require('./task16-current259-seven-install.cjs');
 const challenge=randomBytes(32).toString('hex');let stage=0;
 const take=expected=>{need(stage===expected);stage++;};
 const distinct=(a,b)=>a.backendPid!==b.backendPid&&a.backendStart!==b.backendStart;
 return Object.freeze({beforeSql:bind(render(input,STAGES[0],challenge),serverPort),acceptBefore(stdout){
  take(0);const before=readResult({stdout},STAGES[0],challenge),seven=createNativeTask12ArchiveSevenMaterial(text,randomBytes(32).toString('hex'));
  return Object.freeze({beforeSql:seven.beforeSql,acceptBefore(stdout){
   take(1);const material=seven.readBefore({stdout});need(distinct(before,material));const writeChallenge=randomBytes(32).toString('hex');
   return Object.freeze({sql:bind(renderRegistered(input,REGISTERED_STAGES[0],writeChallenge,before,material),serverPort),acceptWritten(stdout){
    take(2);const staged=readResult({stdout},REGISTERED_STAGES[0],writeChallenge);
    need(staged.originalRegistrySha256===before.registrySha256&&staged.registrySha256!==before.registrySha256&&staged.pendingSha256===before.pendingSha256&&staged.catalogSha256!==before.catalogSha256&&staged.installXid!==input.commitXid&&distinct(staged,before)&&distinct(staged,material));
    const readChallenge=randomBytes(32).toString('hex');
    return Object.freeze({sql:bind(renderRegistered(input,REGISTERED_STAGES[1],readChallenge,before,material,staged),serverPort),acceptCommitted(stdout){
     take(3);const committed=readResult({stdout},REGISTERED_STAGES[1],readChallenge);
     need(committed.originalRegistrySha256===staged.originalRegistrySha256&&committed.sevenCatalogSha256===staged.sevenCatalogSha256&&distinct(committed,before)&&distinct(committed,material)&&distinct(committed,staged)&&['installXid','bindingSha256','closureSha256','registrySha256','pendingSha256','catalogSha256'].every(key=>committed[key]===staged[key]));
     const result=Object.freeze({status:'NATIVE_TASK12_ARCHIVE_SOURCE_MATCHED_NOT_ADMISSION',sourceSha:source.candidateSha,runId:completion.runId,databaseIdentity:identity,ordinary:input.ordinary,roles:input.roles,installXid:committed.installXid,upwardClosureSha256:committed.closureSha256,bindingSha256:committed.bindingSha256,registrySha256:committed.registrySha256,pendingSha256:committed.pendingSha256,catalogSha256:committed.catalogSha256,originalRegistrySha256:committed.originalRegistrySha256,sevenCatalogSha256:committed.sevenCatalogSha256,registeredFileSource:true,nativeAdmission:false,executionAllowed:false});
     nativeArchiveProjections.set(result,Object.freeze({source,completion:result,roleCompletion:completion,serverPort,ordinaryAclWitness(phase){const witness=ordinaryAclWitness(input,result,material.finalCatalog)(phase);return Object.freeze({...witness,guardSql:bind(witness.guardSql,serverPort)});}}));return result;
    }});
   }});
  }});
 }});
}

// SQL-only staged protocol. The caller must use separate authenticated admin
// sessions, stop on any SQL or cleanup error, and retain the stopped API.
function beginProductionTask12ArchiveProtocol(text,isolation) {
  need((arguments.length===1||(arguments.length===2&&isolation)) && typeof text==='string' && Buffer.byteLength(text)<=1024*1024);
  const value=JSON.parse(text);
  need(value && Object.getPrototypeOf(value)===Object.prototype && Object.keys(value).sort().join(',')==='completion,serverPort,source');
  const freeze=v=>{if(v&&typeof v==='object'){Object.values(v).forEach(freeze);Object.freeze(v);}return v;};freeze(value);
  const {source,serverPort}=value,original=value.completion,id=original?.databaseIdentity;
  need(source && original && id && source.candidateSha===original.sourceSha && hex(source.candidateSha,40) &&
    hex(source.tree,40) && hex(source.sourceSealSha256,64) && isExactCurrentArchiveProfile(source.profile) &&
    source.profile.candidateSha===source.candidateSha && source.profile.sealSha256===source.sourceSealSha256 &&
    sha(JSON.stringify(source.profile.ledger))===source.profile.ledgerSha256);
  need(original.status==='CURRENT259_ROLES_PROVISIONED_NOT_ADMISSION' && original.executionAllowed===false && original.nativeAdmission===false &&
    Array.isArray(original.outsideRoleNames) && original.outsideRoleNames.length===4 &&
    Array.isArray(original.upwardRoleNames) && original.upwardRoleNames.length===3 &&
    Array.isArray(original.roles) && original.roles.length===9);
  const roleNames=[...original.outsideRoleNames,...original.upwardRoleNames,original.runtimeRoleName,original.observerRoleName];
  need(roleNames.every(name=>typeof name==='string' && /^[a-z_][a-z0-9_]{0,62}$/u.test(name)) && new Set(roleNames).size===9 &&
    original.roles.every(role=>roleNames.includes(role.name)));
  const channelNonce=randomUUID();
  const completion={...original,channelNonce,executorRoleName:original.outsideRoleNames[3],outsideIssuerOwnerRoleName:original.outsideRoleNames[1],
    upwardIssuerLoginRoleName:original.upwardRoleNames[0],upwardIssuerOwnerRoleName:original.upwardRoleNames[1]};
  const {createProductionArchiveSevenMaterial,bindNativeTask12ArchiveEndpointSql:bindEndpoint}=require('./task16-current259-seven-install.cjs');
  const sevenInput=JSON.stringify({source,completion,serverPort}),sevenNonce=randomBytes(32).toString('hex');
  const seven=isolation===undefined?createProductionArchiveSevenMaterial(sevenInput,sevenNonce):createProductionArchiveSevenMaterial(sevenInput,sevenNonce,isolation);
  let ledger=source.profile.ledger;
  if(isolation?.baseline?.syntheticExpenseMode==='recovery'){
    need(isolation.baseline.scope==='SYNTHETIC_TEST_ONLY'&&isolation.syntheticRecoverySource&&
      JSON.stringify(isolation.syntheticRecoverySource)===JSON.stringify(source));
    ledger=require('./task16-backup-acl-baseline.cjs').syntheticRecoveryExpectedLedger(isolation.baseline,isolation.identity,isolation.syntheticRecoverySource,262);
  }
  const input={production:true,source,completion,database:id.database,databaseOid:id.databaseOid,namespaceOid:id.namespaceOid,
    ownerOid:id.ownerOid,ownerName:id.ownerName,adminOid:id.adminOid,serverPort,systemIdentifier:id.systemIdentifier,
    ledger,recoveryLedger:ledger!==source.profile.ledger,commitXid:completion.commitXid,ordinary:completion.ordinary,roles:completion.roles,
    databaseAcl:completion.databaseAcl,collision:collisionRecipe(),outsideRoleNames:completion.outsideRoleNames,
    upwardRoleNames:completion.upwardRoleNames,runtimeRoleName:completion.runtimeRoleName,observerRoleName:completion.observerRoleName,channelNonce};
  const bind=sql=>serverPort===5432?sql:bindEndpoint(sql,serverPort);
  const auth=`SET SESSION AUTHORIZATION "${id.ownerName}";`;
  function wrap(sql,kind) {
    const token=kind==='read'?'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;':kind==='seven'?'BEGIN ISOLATION LEVEL SERIALIZABLE READ WRITE;':'BEGIN ISOLATION LEVEL SERIALIZABLE;';
    need(sql.split(token).length===2);
    if(kind==='read') {
      const setup=`BEGIN;\n${seven.readbackWitnessSql}\nCOMMIT;\n${auth}\n${token}`;
      return bind(sql.replace(token,setup)+`\nRESET SESSION AUTHORIZATION;\n${seven.cleanupWitnessSql}\n`);
    }
    const setup=`${token}\n${kind==='seven'?seven.identityWitnessSql:seven.readbackWitnessSql}\n${kind==='write'?seven.upwardTransferSql:''}\n${auth}`;
    const wrapped=sql.replace(token,setup);
    return kind==='seven'?wrapped:bind(wrapped+`\nRESET SESSION AUTHORIZATION;\n${seven.cleanupUpwardTransferSql}\n${seven.cleanupWitnessSql}\n`);
  }
  let stage=0;const take=expected=>{need(stage===expected);stage++;};
  const distinct=(a,b)=>a.backendPid!==b.backendPid&&a.backendStart!==b.backendStart;
  const challenge=randomBytes(32).toString('hex');
  return Object.freeze({beforeSql:wrap(render(input,STAGES[0],challenge),'read'),acceptBefore(stdout){
    take(0);const before=readResult({stdout},STAGES[0],challenge);
    return Object.freeze({beforeSql:wrap(seven.beforeSql,'seven'),acceptBefore(stdout){
      take(1);const material=seven.readBefore({stdout});need(distinct(before,material));const writeChallenge=randomBytes(32).toString('hex');
      return Object.freeze({sql:wrap(renderRegistered(input,REGISTERED_STAGES[0],writeChallenge,before,material),'write'),acceptWritten(stdout){
        take(2);const staged=readResult({stdout},REGISTERED_STAGES[0],writeChallenge);
        need(staged.originalRegistrySha256===before.registrySha256&&staged.registrySha256!==before.registrySha256&&staged.pendingSha256===before.pendingSha256&&staged.catalogSha256!==before.catalogSha256&&staged.installXid!==input.commitXid&&distinct(staged,before)&&distinct(staged,material));
        const readChallenge=randomBytes(32).toString('hex');
        return Object.freeze({sql:wrap(renderRegistered(input,REGISTERED_STAGES[1],readChallenge,before,material,staged),'read'),acceptCommitted(stdout){
          take(3);const committed=readResult({stdout},REGISTERED_STAGES[1],readChallenge);
          need(committed.originalRegistrySha256===staged.originalRegistrySha256&&committed.sevenCatalogSha256===staged.sevenCatalogSha256&&distinct(committed,before)&&distinct(committed,material)&&distinct(committed,staged)&&['installXid','bindingSha256','closureSha256','registrySha256','pendingSha256','catalogSha256'].every(key=>committed[key]===staged[key]));
          return Object.freeze({status:'PRODUCTION_ARCHIVE_SOURCE_MATCHED_NOT_ADMISSION',sourceSha:source.candidateSha,installXid:committed.installXid,registrySha256:committed.registrySha256,closureSha256:committed.closureSha256,
            ...(isolation?.baseline?.scope==='SYNTHETIC_TEST_ONLY'&&require('./task16-backup-acl-baseline.cjs').voucherShardHistoricalRoot(isolation.baseline,isolation.identity)
              ?{bindingSha256:committed.bindingSha256,sevenCatalogSha256:committed.sevenCatalogSha256}:{}),nativeAdmission:false,executionAllowed:false});
        }});
      }});
    }});
  }});
}
module.exports = Object.freeze({ beginProductionTask12ArchiveProtocol,renderProductionOutsideSequence,renderProductionOwnerMembershipSql:productionOwnerMembership,beginNativeTask12ArchiveProtocol,readNativeTask12ArchiveProjection,installCurrent261AuthOnlyDiagnosticArchive,claimCurrent261AuthOnlyDiagnosticArchive,installCurrent259ArchiveAuthorities, installCurrent259ArchiveAuthoritiesWithRegisteredFileSource, claimCurrent259ArchiveInstallation });
