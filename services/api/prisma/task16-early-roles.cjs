'use strict';
// Pre-203 role reservation only. It is not an archive-install receipt.
const {randomBytes}=require('node:crypto');
const {isDeepStrictEqual}=require('node:util');
const {renderProductionRoleIdentityGuard}=require('./task16-production-role-identity.cjs');
const names=['jg_c259_outside_executor_login','jg_c259_outside_executor_owner','jg_c259_outside_issuer_login','jg_c259_outside_issuer_owner',
 'jg_c259_upward_issuer_login','jg_c259_upward_issuer_owner','jg_c259_upward_runtime_login','jg_task01_observer','jg_task01_runtime'];
const proofs=new WeakMap();
const freeze=v=>{if(v&&typeof v==='object'){Object.values(v).forEach(freeze);Object.freeze(v);}return v;};
const quote=s=>"'"+s.replaceAll("'","''")+"'";
const need=(v,code)=>{if(!v)throw Error('EARLY_ROLES_'+code);};
function createEarlyRoles({identity,sourceSha,source,isolation,syntheticAdminPeer=false}){
 const guard=renderProductionRoleIdentityGuard(identity);
 need(isolation&&isolation.baseline&&isolation.identity,'INPUT');
 need(typeof syntheticAdminPeer==='boolean'&&(!syntheticAdminPeer||isolation.baseline.scope==='SYNTHETIC_TEST_ONLY'),'INPUT');
 const frozen=isolation.baseline.scope==='FROZEN_PEER_PREFIX_NOT_ADMISSION';
 const resource=frozen?require('./task16-production-archive-supervisor.cjs').frozenPeerPrefixResource(isolation.baseline,identity,source):require('./task16-backup-acl-baseline.cjs');
 resource.assertBackupAclTarget(isolation.baseline,identity);
 need(typeof sourceSha==='string'&&/^[a-f0-9]{40}$/u.test(sourceSha),'INPUT');
 let peerLedgerGuard='';
 if(syntheticAdminPeer||frozen){
  need(source&&source.candidateSha===sourceSha,'INPUT');
  const rows=require('./task16-frozen-prefix203.cjs').verifiedReleaseRows(source);
  need(rows.length===354,'INPUT');
  if(frozen)resource.bindPrefixLedger(isolation.baseline,identity,rows.slice(0,197));
  const ledger=syntheticAdminPeer&&isolation.baseline.syntheticExpenseMode==='recovery'
    ?resource.syntheticRecoveryExpectedLedger(isolation.baseline,identity,source,197):rows.slice(0,197);
  const expected=quote(JSON.stringify(ledger));
  peerLedgerGuard=`DO $peer_ledger$ BEGIN IF (SELECT coalesce(jsonb_agg(jsonb_build_object('name',migration_name,'sha256',checksum,'finished',finished_at IS NOT NULL,'rolledBack',rolled_back_at IS NOT NULL) ORDER BY migration_name COLLATE "C",started_at,id),'[]'::jsonb) FROM public._prisma_migrations) IS DISTINCT FROM ${expected}::jsonb THEN RAISE EXCEPTION 'EARLY_ROLES_LEDGER'; END IF; END $peer_ledger$;`;
 }
 const secrets={observer:randomBytes(48).toString('hex'),runtime:randomBytes(48).toString('hex')};
 const list=names.map(quote).join(',');
 const projection=`SELECT json_build_object('writeXid',pg_current_xact_id_if_assigned()::text,
 'roles',(SELECT json_agg(json_build_object('name',r.rolname,'oid',r.oid::text,'xmin',r.xmin::text,'login',r.rolcanlogin,
 'limit',r.rolconnlimit,'password',CASE WHEN r.rolpassword IS NULL THEN 'absent' WHEN r.rolpassword LIKE 'SCRAM-SHA-256$%' THEN 'scram' ELSE 'other' END,
 'safe',NOT (r.rolsuper OR r.rolcreatedb OR r.rolcreaterole OR r.rolinherit OR r.rolreplication OR r.rolbypassrls) AND r.rolvaliduntil IS NULL,
 'memberships',(SELECT count(*) FROM pg_auth_members m WHERE m.member=r.oid OR m.roleid=r.oid)) ORDER BY r.rolname COLLATE "C") FROM pg_authid r WHERE r.rolname IN (${list})),
 'databaseAcl',(SELECT coalesce(json_agg(json_build_array(a.grantor::text,a.grantee::text,a.privilege_type,a.is_grantable) ORDER BY a.grantor,a.grantee,a.privilege_type COLLATE "C",a.is_grantable),'[]'::json)
  FROM pg_database d CROSS JOIN LATERAL aclexplode(coalesce(d.datacl,acldefault('d',d.datdba))) a WHERE d.oid=${identity.databaseOid}::oid),
 'settings',(SELECT coalesce(json_agg(json_build_object('roleOid',s.setrole::text,'databaseOid',s.setdatabase::text,'config',s.setconfig) ORDER BY s.setrole,s.setdatabase),'[]'::json)
  FROM pg_db_role_setting s JOIN pg_roles r ON r.oid=s.setrole WHERE r.rolname IN (${list})))`;
 const creation=names.map(name=>{const login=!name.endsWith('_owner'),secret=name==='jg_task01_observer'?secrets.observer:name==='jg_task01_runtime'?secrets.runtime:null;
  return `CREATE ROLE ${name} ${login?'LOGIN':'NOLOGIN'} PASSWORD ${secret?quote(secret):'NULL'} NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS CONNECTION LIMIT ${login?1:0};`;}).join('\n');
 const quiet=`SET log_transaction_sample_rate=0; SET log_statement='none'; SET log_min_error_statement='panic'; SET log_error_verbosity='terse'; SET log_parameter_max_length_on_error=0; SET log_duration=off; SET log_min_duration_statement=-1; SET log_min_duration_sample=-1; SET debug_print_parse=off; SET debug_print_rewritten=off; SET debug_print_plan=off; `;
 const sql=`${quiet}
BEGIN ISOLATION LEVEL SERIALIZABLE READ WRITE; SET LOCAL password_encryption='scram-sha-256'; ${guard} ${peerLedgerGuard}
 DO $check$ BEGIN IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname IN (${list})) THEN RAISE EXCEPTION 'EARLY_ROLES_EXIST'; END IF; END $check$;
 CREATE TEMP TABLE jg_early_acl ON COMMIT DROP AS SELECT a.grantor,a.grantee,a.privilege_type,a.is_grantable
 FROM pg_database d CROSS JOIN LATERAL aclexplode(coalesce(d.datacl,acldefault('d',d.datdba))) a WHERE d.oid=${identity.databaseOid}::oid;
 ${creation}
 ALTER ROLE jg_task01_observer SET default_transaction_read_only=on;
 GRANT CONNECT ON DATABASE "${identity.database}" TO ${names.filter(n=>!n.endsWith('_owner')).join(',')};
 DO $verify$ BEGIN
 IF (SELECT count(*) FROM pg_authid WHERE rolname IN (${list}))<>9 OR EXISTS(SELECT 1 FROM pg_authid r WHERE r.rolname IN (${list}) AND
  ((r.rolcanlogin IS DISTINCT FROM (r.rolname NOT LIKE '%\\_owner' ESCAPE '\\')) OR r.rolconnlimit<>CASE WHEN r.rolcanlogin THEN 1 ELSE 0 END
  OR r.rolsuper OR r.rolcreatedb OR r.rolcreaterole OR r.rolinherit OR r.rolreplication OR r.rolbypassrls OR r.rolvaliduntil IS NOT NULL
  OR (CASE WHEN r.rolname IN ('jg_task01_observer','jg_task01_runtime') THEN r.rolpassword NOT LIKE 'SCRAM-SHA-256$%' OR r.rolpassword IS NULL ELSE r.rolpassword IS NOT NULL END)
  OR r.xmin::text<>(pg_current_xact_id()::text::numeric % 4294967296)::text
  OR EXISTS(SELECT 1 FROM pg_auth_members m WHERE m.member=r.oid OR m.roleid=r.oid)))
 OR NOT EXISTS(SELECT 1 FROM pg_db_role_setting s JOIN pg_roles r ON r.oid=s.setrole WHERE r.rolname='jg_task01_observer' AND s.setdatabase=0 AND s.setconfig=ARRAY['default_transaction_read_only=on'])
 OR EXISTS((SELECT grantor,grantee,privilege_type,is_grantable FROM jg_early_acl UNION ALL
   SELECT ${identity.ownerOid}::oid,r.oid,'CONNECT'::text,false FROM pg_roles r WHERE r.rolname IN (${list}) AND r.rolcanlogin)
   EXCEPT ALL SELECT a.grantor,a.grantee,a.privilege_type,a.is_grantable FROM pg_database d CROSS JOIN LATERAL aclexplode(coalesce(d.datacl,acldefault('d',d.datdba))) a WHERE d.oid=${identity.databaseOid}::oid)
 OR EXISTS((SELECT a.grantor,a.grantee,a.privilege_type,a.is_grantable FROM pg_database d CROSS JOIN LATERAL aclexplode(coalesce(d.datacl,acldefault('d',d.datdba))) a WHERE d.oid=${identity.databaseOid}::oid)
   EXCEPT ALL (SELECT grantor,grantee,privilege_type,is_grantable FROM jg_early_acl UNION ALL SELECT ${identity.ownerOid}::oid,r.oid,'CONNECT'::text,false FROM pg_roles r WHERE r.rolname IN (${list}) AND r.rolcanlogin))
 THEN RAISE EXCEPTION 'EARLY_ROLES_POSTIMAGE'; END IF;
 END $verify$;
 ${projection}; COMMIT;`;
 function run(text,code){try{return JSON.parse(resource.runBackupAclTargetSql(isolation.baseline,identity,'admin',text,{adminPeer:syntheticAdminPeer}));}catch{throw Error('EARLY_ROLES_'+code);}}
 let staged;try{staged=run(sql,'WRITE_UNKNOWN');}catch{throw Error('EARLY_ROLES_WRITE_UNKNOWN');}
 need(staged&&/^[1-9][0-9]*$/u.test(staged.writeXid)&&Array.isArray(staged.roles)&&staged.roles.length===names.length,'WRITE_UNKNOWN');
 const expectedXmin=String(BigInt(staged.writeXid)%4294967296n);
 need(staged.roles.every((r,i)=>r.name===names[i]&&r.xmin===expectedXmin&&r.safe===true&&r.memberships===0&&
  r.login===!r.name.endsWith('_owner')&&r.limit===(r.login?1:0)&&r.password===(r.name.startsWith('jg_task01_')?'scram':'absent')),'WRITE_UNKNOWN');
 let readback;try{
  const check=`${quiet}
BEGIN ISOLATION LEVEL SERIALIZABLE READ WRITE; ${guard}
   SELECT json_build_object('status',pg_xact_status(${quote(staged.writeXid)}::xid8),'observation',(${projection})); ROLLBACK;`;
  readback=run(check,'READBACK');
  need(readback.status==='committed'&&['roles','databaseAcl','settings'].every(k=>isDeepStrictEqual(readback.observation[k],staged[k])),'READBACK');
 }catch{throw Error('EARLY_ROLES_READBACK_UNCONFIRMED');}
 const receipt=freeze({status:'EARLY_ROLES_RESERVED_NOT_ADMISSION',sourceSha,identity:{...identity},writeXid:staged.writeXid,
  roles:staged.roles,databaseAcl:staged.databaseAcl,settings:staged.settings});
 proofs.set(receipt,{secrets:Object.freeze(secrets)});return receipt;
}
function claimEarlyRoles(receipt){need(receipt&&proofs.has(receipt),'RECEIPT');const proof=proofs.get(receipt);proofs.delete(receipt);return proof;}
function assertEarlyRoles(receipt){need(receipt&&proofs.has(receipt),'RECEIPT');return receipt;}
module.exports=Object.freeze({createEarlyRoles,claimEarlyRoles,assertEarlyRoles});
