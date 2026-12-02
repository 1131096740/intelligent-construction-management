'use strict';

const { createHash } = require('node:crypto');
const TARGET = 'public.jg_issue_contract_direct_upward_intent_v2(uuid,text,text,text,text,integer,text,text,jsonb)';
const TARGET_BODY_SHA = 'c9ff15d34905cb3628d8a95acf58c5e4a7bc5d654c40b4ec27e7990c6a0c7a0e';
const BODY = `
DECLARE e record; b record; role_name name; routine oid;
BEGIN
 SELECT * INTO STRICT e FROM pg_temp.jg_upward_transfer_expected;
 IF e.used OR session_user::regrole::oid<>e.owner_oid OR current_database()<>e.database_name
   OR NOT EXISTS(SELECT 1 FROM pg_database WHERE oid=e.database_oid AND datname=current_database() AND datdba=e.owner_oid)
   OR (SELECT system_identifier::text FROM pg_control_system()) IS DISTINCT FROM e.system_id
   OR NOT COALESCE((EXISTS(SELECT 1 FROM pg_stat_ssl WHERE pid=pg_backend_pid() AND ssl)
     OR (current_user::regrole::oid=10 AND inet_client_addr() IS NULL AND inet_server_addr() IS NULL
       AND system_user='peer:'||current_user)),false)
   OR current_setting('transaction_isolation')<>'serializable' OR current_setting('transaction_read_only')<>'off'
 THEN RAISE EXCEPTION 'TASK16_UPWARD_TRANSFER_IDENTITY'; END IF;
 SELECT *,xmin::text AS row_xmin INTO STRICT b FROM public.jg_contract_direct_upward_issuer_binding_v2 WHERE "protocolVersion"=2;
 IF b.row_xmin::numeric<>mod(pg_current_xact_id()::text::numeric,4294967296)
   OR b."databaseOid"<>e.database_oid OR b."anchorOwnerOid"<>e.owner_oid
   OR b."issuerOwnerOid"<>e.issuer_owner_oid OR b."issuerSessionOid"<>e.issuer_login_oid
   OR b."namespaceOid"<>to_regnamespace('public') OR b."channelNonce"<>e.channel_nonce
   OR b."basisRoutineOid" IS DISTINCT FROM to_regprocedure('public.jg_contract_direct_archive_upward_intent_basis_v2(text,text,text,text,integer,text,text,jsonb)')
   OR b."outsideBindingSha256" IS DISTINCT FROM (SELECT encode(sha256(convert_to(to_jsonb(o)::text,'UTF8')),'hex') FROM public.jg_contract_direct_archive_intent_binding_v1 o WHERE o."protocolVersion"=1)
 THEN RAISE EXCEPTION 'TASK16_UPWARD_TRANSFER_BINDING'; END IF;
 SELECT rolname INTO STRICT role_name FROM pg_roles WHERE oid=e.issuer_owner_oid
   AND NOT (rolcanlogin OR rolsuper OR rolcreatedb OR rolcreaterole OR rolreplication OR rolbypassrls)
   AND NOT has_schema_privilege(oid,'public','CREATE');
 routine:=to_regprocedure('${TARGET}');
 IF NOT EXISTS(SELECT 1 FROM pg_proc p JOIN pg_language l ON l.oid=p.prolang
   WHERE p.oid=routine AND p.pronamespace=to_regnamespace('public') AND p.proowner=e.owner_oid
     AND p.prokind='f' AND p.prosecdef AND p.proisstrict AND p.provolatile='v' AND p.proparallel='u'
     AND p.pronargdefaults=0 AND p.provariadic=0 AND p.prosupport=0 AND l.lanname='plpgsql'
     AND p.prorettype='uuid'::regtype AND p.proconfig=ARRAY['search_path=pg_catalog, pg_temp']
     AND encode(sha256(convert_to(p.prosrc,'UTF8')),'hex')='${TARGET_BODY_SHA}'
     AND (SELECT count(*)=1 AND bool_and(a.grantor=e.owner_oid AND a.grantee=e.owner_oid AND a.privilege_type='EXECUTE' AND NOT a.is_grantable)
       FROM aclexplode(COALESCE(p.proacl,acldefault('f',p.proowner))) a))
 THEN RAISE EXCEPTION 'TASK16_UPWARD_TRANSFER_PREIMAGE'; END IF;
 UPDATE pg_temp.jg_upward_transfer_expected SET used=true;
 EXECUTE format('ALTER FUNCTION ${TARGET} OWNER TO %I',role_name);
 IF NOT EXISTS(SELECT 1 FROM pg_proc WHERE oid=routine AND proowner=e.issuer_owner_oid)
 THEN RAISE EXCEPTION 'TASK16_UPWARD_TRANSFER_POSTIMAGE'; END IF;
END;
`;
const BODY_SHA256 = createHash('sha256').update(BODY).digest('hex');
const oid = value => typeof value==='string' && /^[1-9][0-9]{0,9}$/u.test(value) && BigInt(value)<=0xffffffffn;
const xid = value => typeof value==='string' && /^[1-9][0-9]{0,19}$/u.test(value) && BigInt(value)<=0xffffffffffffffffn;
const role = value => typeof value==='string' && /^[a-z_][a-z0-9_]{0,62}$/u.test(value);
const quote = value => `'${value.replaceAll("'", "''")}'`;

function renderProductionUpwardTransfer({adminOid,ownerOid,ownerName,databaseOid,databaseName,systemIdentifier,issuerOwnerOid,issuerLoginOid,channelNonce}) {
 if (![adminOid,ownerOid,databaseOid,issuerOwnerOid,issuerLoginOid].every(oid) || !role(ownerName) || !role(databaseName) || !xid(systemIdentifier) || typeof channelNonce!=='string' || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/u.test(channelNonce) || new Set([adminOid,ownerOid,issuerOwnerOid,issuerLoginOid]).size!==4) throw new Error('TASK16_UPWARD_TRANSFER_INPUT');
 return `DO $jg_transfer_admin$ BEGIN
 IF current_user IS DISTINCT FROM session_user OR current_user::regrole::oid<>${adminOid}::oid
 OR NOT EXISTS(SELECT 1 FROM pg_roles WHERE oid=${adminOid}::oid AND rolsuper)
 OR NOT EXISTS(SELECT 1 FROM pg_database WHERE oid=${databaseOid}::oid AND datname=${quote(databaseName)} AND datname=current_database() AND datdba=${ownerOid}::oid)
 OR NOT EXISTS(SELECT 1 FROM pg_roles WHERE oid=${ownerOid}::oid AND rolname=${quote(ownerName)})
 OR (SELECT system_identifier::text FROM pg_control_system()) IS DISTINCT FROM ${quote(systemIdentifier)}
 OR NOT COALESCE((EXISTS(SELECT 1 FROM pg_stat_ssl WHERE pid=pg_backend_pid() AND ssl)
   OR (current_user::regrole::oid=10 AND inet_client_addr() IS NULL AND inet_server_addr() IS NULL
     AND system_user='peer:'||current_user)),false)
 THEN RAISE EXCEPTION 'TASK16_UPWARD_TRANSFER_ADMIN'; END IF; END $jg_transfer_admin$;
 CREATE TEMP TABLE jg_upward_transfer_expected(database_oid oid NOT NULL,database_name name NOT NULL,owner_oid oid NOT NULL,system_id text NOT NULL,issuer_owner_oid oid NOT NULL,issuer_login_oid oid NOT NULL,channel_nonce uuid NOT NULL,used boolean NOT NULL) ON COMMIT DROP;
 REVOKE ALL ON pg_temp.jg_upward_transfer_expected FROM PUBLIC;
 INSERT INTO pg_temp.jg_upward_transfer_expected VALUES(${databaseOid}::oid,${quote(databaseName)},${ownerOid}::oid,${quote(systemIdentifier)},${issuerOwnerOid}::oid,${issuerLoginOid}::oid,${quote(channelNonce)}::uuid,false);
 CREATE FUNCTION pg_temp.jg_transfer_upward_issuer_owner() RETURNS void LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $jg_transfer$${BODY}$jg_transfer$;
 REVOKE ALL ON FUNCTION pg_temp.jg_transfer_upward_issuer_owner() FROM PUBLIC;
 GRANT EXECUTE ON FUNCTION pg_temp.jg_transfer_upward_issuer_owner() TO "${ownerName}";`;
}
function renderProductionUpwardTransferCleanup(adminOid) {
 if (!oid(adminOid)) throw new Error('TASK16_UPWARD_TRANSFER_INPUT');
 return `DO $jg_transfer_cleanup$ BEGIN
 IF current_user IS DISTINCT FROM session_user OR current_user::regrole::oid<>${adminOid}::oid
 OR NOT EXISTS(SELECT 1 FROM pg_proc p JOIN pg_roles r ON r.oid=p.proowner WHERE p.oid=to_regprocedure('pg_temp.jg_transfer_upward_issuer_owner()')
  AND p.pronamespace=pg_my_temp_schema() AND p.proowner=${adminOid}::oid AND r.rolsuper AND p.prosecdef
  AND encode(sha256(convert_to(p.prosrc,'UTF8')),'hex')='${BODY_SHA256}')
 THEN RAISE EXCEPTION 'TASK16_UPWARD_TRANSFER_CLEANUP'; END IF; END $jg_transfer_cleanup$;
 DROP FUNCTION pg_temp.jg_transfer_upward_issuer_owner();`;
}
module.exports=Object.freeze({renderProductionUpwardTransfer,renderProductionUpwardTransferCleanup,BODY_SHA256});
