'use strict';

// A superuser creates these transaction-local witnesses before the session is
// switched to the already verified database owner. They expose no passwords.
const { createHash } = require('node:crypto');
const { types } = require('node:util');
const sha = value => createHash('sha256').update(value).digest('hex');
const quote = value => "'" + value.replaceAll("'", "''") + "'";
const oid = value => typeof value === 'string' && /^[1-9][0-9]{0,9}$/u.test(value) && BigInt(value) <= 0xffffffffn;
const xid = value => typeof value === 'string' && /^[1-9][0-9]{0,19}$/u.test(value) && BigInt(value) <= 0xffffffffffffffffn;
const need = condition => { if (!condition) throw new Error('TASK16_PRODUCTION_IDENTITY_WITNESS'); };

const ROLE_BODY = `
 SELECT session_user::regrole::oid IS DISTINCT FROM (SELECT datdba FROM pg_database WHERE datname=current_database())
 OR (SELECT count(*) FROM pg_temp.jg_expected_identity)<>1
 OR jsonb_typeof(expected)<>'array' OR jsonb_array_length(expected)=0
 OR EXISTS(SELECT 1 FROM jsonb_array_elements(expected) given WHERE NOT EXISTS(
   SELECT 1 FROM jsonb_array_elements((SELECT expected_roles FROM pg_temp.jg_expected_identity)) allowed WHERE allowed=given))
 OR (SELECT count(*) FROM jsonb_array_elements(expected))<>(SELECT count(DISTINCT x) FROM jsonb_array_elements(expected) x)
 OR ((SELECT allow_temp_membership FROM pg_temp.jg_expected_identity) AND
   (SELECT count(*) FROM pg_auth_members m,pg_temp.jg_expected_identity i WHERE m.member=i.owner_oid AND m.roleid=ANY(i.temporary_roles)
     AND m.grantor=i.admin_oid AND NOT m.admin_option AND m.inherit_option AND m.set_option)<>(SELECT cardinality(temporary_roles) FROM pg_temp.jg_expected_identity))
 OR EXISTS(SELECT 1 FROM jsonb_to_recordset(expected) e(name text,oid text,login boolean,"limit" integer,password text,xmin text)
    WHERE NOT EXISTS(SELECT 1 FROM pg_authid r WHERE r.oid=e.oid::oid AND r.rolname::text=e.name AND r.rolcanlogin=e.login AND r.rolconnlimit=e."limit"
      AND NOT (r.rolsuper OR r.rolinherit OR r.rolcreatedb OR r.rolcreaterole OR r.rolreplication OR r.rolbypassrls)
      AND r.rolvaliduntil IS NULL AND (e.xmin IS NULL OR r.xmin::text=e.xmin)
      AND CASE e.password WHEN 'absent' THEN r.rolpassword IS NULL WHEN 'scram' THEN r.rolpassword LIKE 'SCRAM-SHA-256$%' ELSE false END
      AND NOT EXISTS(SELECT 1 FROM pg_auth_members m WHERE (m.member=r.oid OR m.roleid=r.oid)
        AND NOT EXISTS(SELECT 1 FROM pg_temp.jg_expected_identity i WHERE i.allow_temp_membership AND m.member=i.owner_oid
          AND m.roleid=ANY(i.temporary_roles) AND m.grantor=i.admin_oid AND NOT m.admin_option AND m.inherit_option AND m.set_option))
      AND NOT EXISTS(SELECT 1 FROM pg_stat_activity a WHERE a.usesysid=r.oid)))
`;
const CLUSTER_BODY = `
 SELECT session_user::regrole::oid IS DISTINCT FROM (SELECT datdba FROM pg_database WHERE datname=current_database())
 OR (SELECT count(*) FROM pg_temp.jg_expected_identity)<>1
 OR expected IS DISTINCT FROM (SELECT system_id FROM pg_temp.jg_expected_identity)
 OR (SELECT system_identifier::text FROM pg_control_system()) IS DISTINCT FROM expected
`;
const TLS_BODY = `
 SELECT session_user::regrole::oid = (SELECT datdba FROM pg_database WHERE datname=current_database())
 AND COALESCE((EXISTS(SELECT 1 FROM pg_stat_ssl WHERE pid=pg_backend_pid() AND ssl)
   OR ((SELECT admin_oid FROM pg_temp.jg_expected_identity)=10::oid
     AND inet_client_addr() IS NULL AND inet_server_addr() IS NULL
     AND system_user='peer:'||(SELECT rolname FROM pg_roles WHERE oid=(SELECT admin_oid FROM pg_temp.jg_expected_identity)))),false)
`;

const SESSION_START_BODY = `
 SELECT to_char(a.backend_start AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') FROM pg_stat_activity a
 WHERE a.pid=pg_backend_pid() AND session_user::regrole::oid=(SELECT datdba FROM pg_database WHERE datname=current_database())
`;

// Used only by fixed owner installers when their direct TLS view is hidden.
// A forged temporary function cannot pass the owner, body, ACL and shape checks.
function installTlsWitnessFallbackSql(){
 const digest=sha(TLS_BODY);
 return `IF NOT EXISTS(SELECT 1 FROM pg_catalog.pg_stat_ssl WHERE pid=pg_catalog.pg_backend_pid() AND ssl)
 AND EXISTS(SELECT 1 FROM pg_catalog.pg_proc p JOIN pg_catalog.pg_roles r ON r.oid=p.proowner JOIN pg_catalog.pg_language l ON l.oid=p.prolang
  WHERE p.oid=pg_catalog.to_regprocedure('pg_temp.jg_session_tls_ok()') AND p.pronamespace=pg_catalog.pg_my_temp_schema()
   AND r.rolsuper AND p.proowner<>current_user::regrole::oid AND p.prokind='f' AND p.prosecdef AND p.provolatile='s' AND p.proparallel='u'
   AND NOT (p.proisstrict OR p.proretset OR p.proleakproof) AND p.pronargs=0 AND p.pronargdefaults=0 AND p.provariadic=0 AND p.prosupport=0
   AND p.prorettype='pg_catalog.bool'::regtype AND l.lanname='sql' AND p.proconfig=ARRAY['search_path=pg_catalog, pg_temp']
   AND pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(p.prosrc,'UTF8')),'hex')='${digest}'
   AND (SELECT count(*)=2 AND bool_and(a.grantor=p.proowner AND a.privilege_type='EXECUTE' AND NOT a.is_grantable)
    AND count(*) FILTER(WHERE a.grantee=p.proowner)=1 AND count(*) FILTER(WHERE a.grantee=current_user::regrole::oid)=1
    FROM pg_catalog.aclexplode(coalesce(p.proacl,pg_catalog.acldefault('f',p.proowner))) a)) THEN
 EXECUTE 'SELECT pg_temp.jg_session_tls_ok()' INTO jg_verified_install_tls;
END IF;`;
}

function renderProductionIdentityWitness({ ownerName, ownerOid, databaseOid, systemIdentifier, adminOid, roles, temporaryRoleOids=[], readback=false }) {
 need(typeof ownerName==='string' && /^[a-z_][a-z0-9_]{0,62}$/u.test(ownerName));
 need(oid(ownerOid) && oid(databaseOid) && oid(adminOid) && ownerOid!==adminOid && xid(systemIdentifier));
 need(typeof readback==='boolean');
 need(Array.isArray(roles) && !types.isProxy(roles) && roles.length>0 && roles.length<=16);
 const sanitized=roles.map(row=>{
  need(row && Object.getPrototypeOf(row)===Object.prototype && !types.isProxy(row));
  need(Object.keys(row).sort().join(',')==='limit,login,name,oid,password,xmin');
  need(typeof row.name==='string' && /^[a-z_][a-z0-9_]{0,62}$/u.test(row.name) && oid(row.oid));
  need(typeof row.login==='boolean' && Number.isInteger(row.limit) && row.limit>=-1 && row.limit<=100);
  need(['absent','scram'].includes(row.password) && (row.xmin===null || xid(row.xmin)));
  return {...row};
 });
 need(new Set(sanitized.map(row=>row.oid)).size===sanitized.length);
 need(Array.isArray(temporaryRoleOids) && !types.isProxy(temporaryRoleOids) && temporaryRoleOids.length<=3 && new Set(temporaryRoleOids).size===temporaryRoleOids.length && temporaryRoleOids.every(value=>oid(value)&&sanitized.some(row=>row.oid===value && row.login===false)));
 const rolesJson=quote(JSON.stringify(sanitized));
 return `DO $jg_admin_identity$ BEGIN
 IF current_user IS DISTINCT FROM session_user OR current_user::regrole::oid<>${adminOid}::oid
   OR NOT EXISTS(SELECT 1 FROM pg_roles WHERE oid=${adminOid}::oid AND rolsuper)
   OR NOT EXISTS(SELECT 1 FROM pg_database WHERE oid=${databaseOid}::oid AND datname=current_database() AND datdba=${ownerOid}::oid)
   OR (SELECT system_identifier::text FROM pg_control_system()) IS DISTINCT FROM ${quote(systemIdentifier)}
   OR NOT EXISTS(SELECT 1 FROM pg_roles WHERE oid=${ownerOid}::oid AND rolname=${quote(ownerName)}) THEN
   RAISE EXCEPTION 'TASK16_PRODUCTION_IDENTITY'; END IF;
 END $jg_admin_identity$;
 CREATE TEMP TABLE jg_expected_identity(expected_roles jsonb NOT NULL, system_id text NOT NULL, owner_oid oid NOT NULL, admin_oid oid NOT NULL, temporary_roles oid[] NOT NULL, allow_temp_membership boolean NOT NULL) ON COMMIT ${readback?'PRESERVE ROWS':'DROP'};
 REVOKE ALL ON pg_temp.jg_expected_identity FROM PUBLIC;
 INSERT INTO pg_temp.jg_expected_identity VALUES (${rolesJson}::jsonb,${quote(systemIdentifier)},${ownerOid}::oid,${adminOid}::oid,ARRAY[${temporaryRoleOids.map(value=>`${value}::oid`).join(',')}]::oid[],false);
 DO $jg_witness_owner$ BEGIN
 IF EXISTS(SELECT 1 FROM pg_proc WHERE pronamespace=pg_my_temp_schema() AND proname IN ('jg_roles_mismatch','jg_cluster_mismatch','jg_session_tls_ok','jg_session_backend_start') AND proowner<>${adminOid}::oid) THEN RAISE EXCEPTION 'TASK16_PRODUCTION_WITNESS_OWNER'; END IF;
 END $jg_witness_owner$;
 CREATE OR REPLACE FUNCTION pg_temp.jg_roles_mismatch(expected jsonb) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $jg_roles$${ROLE_BODY}$jg_roles$;
 CREATE OR REPLACE FUNCTION pg_temp.jg_cluster_mismatch(expected text) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $jg_cluster$${CLUSTER_BODY}$jg_cluster$;
 CREATE OR REPLACE FUNCTION pg_temp.jg_session_tls_ok() RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $jg_tls$${TLS_BODY}$jg_tls$;
 CREATE OR REPLACE FUNCTION pg_temp.jg_session_backend_start() RETURNS text LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $jg_start$${SESSION_START_BODY}$jg_start$;
 REVOKE ALL ON FUNCTION pg_temp.jg_roles_mismatch(jsonb),pg_temp.jg_cluster_mismatch(text),pg_temp.jg_session_tls_ok(),pg_temp.jg_session_backend_start() FROM PUBLIC;
 GRANT EXECUTE ON FUNCTION pg_temp.jg_roles_mismatch(jsonb),pg_temp.jg_cluster_mismatch(text),pg_temp.jg_session_tls_ok(),pg_temp.jg_session_backend_start() TO ${'"'+ownerName+'"'};`;
}

function productionWitnessMismatchSql(adminOid,ownerOid) {
 need(oid(adminOid)&&oid(ownerOid)&&adminOid!==ownerOid);
 const routines=[['jg_roles_mismatch','jsonb',sha(ROLE_BODY),'boolean'],['jg_cluster_mismatch','text',sha(CLUSTER_BODY),'boolean'],['jg_session_tls_ok','',sha(TLS_BODY),'boolean'],['jg_session_backend_start','',sha(SESSION_START_BODY),'text']];
 const routineChecks=routines.map(([name,arg,digest,result])=>`NOT EXISTS(SELECT 1 FROM pg_proc p JOIN pg_roles r ON r.oid=p.proowner JOIN pg_language l ON l.oid=p.prolang WHERE p.oid=to_regprocedure('pg_temp.${name}(${arg})') AND p.pronamespace=pg_my_temp_schema() AND p.proowner=${adminOid}::oid AND r.rolsuper AND l.lanname='sql' AND p.prorettype='${result}'::regtype AND p.prosecdef AND p.provolatile='s' AND p.proconfig=ARRAY['search_path=pg_catalog, pg_temp'] AND encode(sha256(convert_to(p.prosrc,'UTF8')),'hex')='${digest}' AND NOT EXISTS(SELECT 1 FROM aclexplode(COALESCE(p.proacl,acldefault('f',p.proowner))) a WHERE a.grantor<>p.proowner OR a.grantee NOT IN (p.proowner,${ownerOid}::oid) OR a.privilege_type<>'EXECUTE' OR a.is_grantable))`);
 routineChecks.push(`NOT EXISTS(SELECT 1 FROM pg_class c WHERE c.oid=to_regclass('pg_temp.jg_expected_identity') AND c.relnamespace=pg_my_temp_schema() AND c.relowner=${adminOid}::oid AND c.relkind='r' AND NOT EXISTS(SELECT 1 FROM aclexplode(COALESCE(c.relacl,acldefault('r',c.relowner))) a WHERE a.grantee<>c.relowner OR a.grantor<>c.relowner))`);
 return routineChecks.join(' OR ');
}
function productionWitnessCleanupSql(adminOid,ownerOid) {
 const mismatch=productionWitnessMismatchSql(adminOid,ownerOid);
 return `DO $jg_cleanup_guard$ BEGIN IF current_user IS DISTINCT FROM session_user OR current_user::regrole::oid<>${adminOid}::oid OR (${mismatch}) THEN RAISE EXCEPTION 'TASK16_PRODUCTION_WITNESS_CLEANUP'; END IF; END $jg_cleanup_guard$;
 DROP FUNCTION pg_temp.jg_roles_mismatch(jsonb),pg_temp.jg_cluster_mismatch(text),pg_temp.jg_session_tls_ok(),pg_temp.jg_session_backend_start();
 DROP TABLE pg_temp.jg_expected_identity;`;
}
function tailBodies(appOid,ownerOid){
 need(oid(appOid)&&oid(ownerOid)&&appOid!==ownerOid);
 const session=`session_user::regrole::oid=${ownerOid}::oid`;
 return {
  app:` SELECT jsonb_build_object('oid',r.oid::text,'name',r.rolname,'login',r.rolcanlogin,'limit',r.rolconnlimit,'passwordAbsent',r.rolpassword IS NULL,'superuser',r.rolsuper,'inherit',r.rolinherit,'createRole',r.rolcreaterole,'createDb',r.rolcreatedb,'replication',r.rolreplication,'bypassRls',r.rolbypassrls,'memberships',(SELECT count(*) FROM pg_auth_members m WHERE m.member=r.oid OR m.roleid=r.oid),'createSchema',has_schema_privilege(r.oid,'public','CREATE')) FROM pg_authid r WHERE r.oid=${appOid}::oid AND ${session} `,
  digest:` SELECT encode(sha256(convert_to(jsonb_build_object('roles',(SELECT jsonb_agg(to_jsonb(r) ORDER BY r.oid) FROM pg_authid r),'memberships',(SELECT coalesce(jsonb_agg(to_jsonb(m) ORDER BY m.roleid,m.member,m.grantor),'[]'::jsonb) FROM pg_auth_members m))::text,'UTF8')),'hex') WHERE ${session} `,
  backendStart:` SELECT to_char(a.backend_start AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') FROM pg_stat_activity a WHERE a.pid=pg_backend_pid() AND ${session} `,
 };
}
function renderProductionTailWitness(input,appOid){
 const base=renderProductionIdentityWitness(input),{adminOid,ownerOid,ownerName}=input,bodies=tailBodies(appOid,ownerOid);
 need(input.roles.some(role=>role.oid===appOid&&role.login===true));
 return `${base}
 DO $tail_guard$ BEGIN IF EXISTS(SELECT 1 FROM pg_proc WHERE pronamespace=pg_my_temp_schema() AND proname IN ('jg_tail_app','jg_tail_role_digest','jg_tail_backend_start') AND proowner<>${adminOid}::oid) THEN RAISE EXCEPTION 'TASK16_TAIL_WITNESS_OWNER'; END IF; END $tail_guard$;
 CREATE OR REPLACE FUNCTION pg_temp.jg_tail_app() RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $tail_app$${bodies.app}$tail_app$;
 CREATE OR REPLACE FUNCTION pg_temp.jg_tail_role_digest() RETURNS text LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $tail_digest$${bodies.digest}$tail_digest$;
 CREATE OR REPLACE FUNCTION pg_temp.jg_tail_backend_start() RETURNS text LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $tail_backend$${bodies.backendStart}$tail_backend$;
 REVOKE ALL ON FUNCTION pg_temp.jg_tail_app(),pg_temp.jg_tail_role_digest(),pg_temp.jg_tail_backend_start() FROM PUBLIC;
 GRANT EXECUTE ON FUNCTION pg_temp.jg_tail_app(),pg_temp.jg_tail_role_digest(),pg_temp.jg_tail_backend_start() TO "${ownerName}";`;
}
function productionTailWitnessMismatchSql(adminOid,ownerOid,appOid){
 const bodies=tailBodies(appOid,ownerOid),checks=[['jg_tail_app','jsonb',bodies.app],['jg_tail_role_digest','text',bodies.digest],['jg_tail_backend_start','text',bodies.backendStart]].map(([name,result,body])=>
  `NOT EXISTS(SELECT 1 FROM pg_proc p JOIN pg_roles r ON r.oid=p.proowner JOIN pg_language l ON l.oid=p.prolang WHERE p.oid=to_regprocedure('pg_temp.${name}()') AND p.pronamespace=pg_my_temp_schema() AND p.proowner=${adminOid}::oid AND r.rolsuper AND l.lanname='sql' AND p.prorettype='${result}'::regtype AND p.prosecdef AND p.provolatile='s' AND p.proconfig=ARRAY['search_path=pg_catalog, pg_temp'] AND encode(sha256(convert_to(p.prosrc,'UTF8')),'hex')='${sha(body)}' AND NOT EXISTS(SELECT 1 FROM aclexplode(COALESCE(p.proacl,acldefault('f',p.proowner))) a WHERE a.grantor<>p.proowner OR a.grantee NOT IN (p.proowner,${ownerOid}::oid) OR a.privilege_type<>'EXECUTE' OR a.is_grantable))`);
 return `(${productionWitnessMismatchSql(adminOid,ownerOid)}) OR ${checks.join(' OR ')}`;
}
function productionTailWitnessCleanupSql(adminOid,ownerOid,appOid){
 const mismatch=productionTailWitnessMismatchSql(adminOid,ownerOid,appOid);
 return `DO $tail_cleanup$ BEGIN IF current_user IS DISTINCT FROM session_user OR current_user::regrole::oid<>${adminOid}::oid OR (${mismatch}) THEN RAISE EXCEPTION 'TASK16_TAIL_WITNESS_CLEANUP'; END IF; END $tail_cleanup$;
 DROP FUNCTION pg_temp.jg_tail_app(),pg_temp.jg_tail_role_digest(),pg_temp.jg_tail_backend_start();\n${productionWitnessCleanupSql(adminOid,ownerOid)}`;
}
module.exports=Object.freeze({installTlsWitnessFallbackSql,renderProductionIdentityWitness,productionWitnessMismatchSql,productionWitnessCleanupSql,renderProductionTailWitness,productionTailWitnessMismatchSql,productionTailWitnessCleanupSql});
