'use strict';
const fs=require('node:fs'),path=require('node:path'),{createHash}=require('node:crypto');
const callerProofs=new WeakMap();
// Fixed read-only closure used to prepare migrations 204/205. It does not
// execute grants, mint an authorization, or establish a stopped-service fence.
function qualification203Sql(appName,adminName,triggerOids){
 if(![appName,adminName].every(x=>typeof x==='string'&&/^[a-z_][a-z0-9_]{0,62}$/u.test(x))||appName===adminName)
  throw Error('FROZEN_QUALIFICATION203_INPUT');
 if(triggerOids!==undefined&&(!Array.isArray(triggerOids)||triggerOids.length===0||triggerOids.length>4096||!triggerOids.every((n,i)=>Number.isInteger(n)&&n>0&&n<=0xffffffff&&(!i||triggerOids[i-1]<n))))throw Error('FROZEN_QUALIFICATION203_INPUT');
 const triggerFilter=triggerOids?` AND t.oid=ANY(ARRAY[${triggerOids.map(n=>n+'::oid').join(',')}]::oid[])`:'';
 return `BEGIN READ ONLY;
WITH RECURSIVE routines AS (
 SELECT oid,proowner,prosecdef FROM pg_proc WHERE oid IN ('public.jg_enforce_exclusive_file_business_binding()'::regprocedure,'public.jg_enforce_file_replacement_exclusive_binding()'::regprocedure)),
 roots(oid) AS (SELECT oid FROM pg_roles WHERE rolcanlogin UNION SELECT proowner FROM pg_proc WHERE prosecdef AND pronamespace=to_regnamespace('public')),
 reachable(oid) AS (SELECT oid FROM roots UNION SELECT m.roleid FROM reachable r JOIN pg_auth_members m ON m.member=r.oid WHERE m.set_option),
 candidates(oid) AS (SELECT DISTINCT r.oid FROM reachable r WHERE has_schema_privilege(r.oid,'public','USAGE') AND has_function_privilege(r.oid,'public.jg_file_business_binding_columns()','EXECUTE')
 AND (EXISTS(SELECT FROM routines p WHERE p.prosecdef AND p.proowner=r.oid) OR EXISTS(SELECT FROM pg_trigger t JOIN routines f ON f.oid=t.tgfoid
 WHERE NOT t.tgisinternal AND t.tgenabled IN ('O','A')${triggerFilter} AND (((t.tgtype & 4)=4 AND has_any_column_privilege(r.oid,t.tgrelid,'INSERT')) OR
 ((t.tgtype & 16)=16 AND ((cardinality(t.tgattr::smallint[])=0 AND has_any_column_privilege(r.oid,t.tgrelid,'UPDATE')) OR EXISTS(SELECT FROM unnest(t.tgattr::smallint[]) a(attnum) WHERE has_column_privilege(r.oid,t.tgrelid,a.attnum,'UPDATE'))))))))
 SELECT json_build_object('appOid',(SELECT oid::bigint FROM pg_roles WHERE rolname='${appName}' AND rolcanlogin AND NOT (rolsuper OR rolcreaterole OR rolcreatedb OR rolreplication OR rolbypassrls OR rolinherit) AND NOT EXISTS(SELECT 1 FROM pg_auth_members WHERE member=pg_roles.oid)),
 'adminOid',(SELECT oid::bigint FROM pg_roles WHERE rolname='${adminName}' AND rolsuper),
 'adminOwnsPublicDefiner',EXISTS(SELECT 1 FROM pg_proc p JOIN pg_roles r ON r.oid=p.proowner WHERE r.rolname='${adminName}' AND p.prosecdef AND p.pronamespace=to_regnamespace('public')),
 'allCallers',(SELECT coalesce(json_agg(oid::bigint ORDER BY oid),'[]'::json) FROM candidates),
 'businessCallers',(SELECT coalesce(json_agg(c.oid::bigint ORDER BY c.oid),'[]'::json) FROM candidates c JOIN pg_roles r ON r.oid=c.oid WHERE NOT r.rolsuper));
ROLLBACK;`;
}
function validateQualification203(row){
 const oid=n=>Number.isInteger(n)&&n>0&&n<=0xffffffff;
 if(!row||!oid(row.appOid)||!oid(row.adminOid)||row.appOid===row.adminOid||row.adminOwnsPublicDefiner!==false||
  !Array.isArray(row.allCallers)||!Array.isArray(row.businessCallers)||row.businessCallers.length===0||
  ![row.allCallers,row.businessCallers].every(a=>a.every((v,i)=>oid(v)&&(!i||a[i-1]<v)))||
  JSON.stringify(row.allCallers.filter(v=>!row.businessCallers.includes(v)))!==JSON.stringify([row.adminOid])||
  row.businessCallers.some(v=>!row.allCallers.includes(v)))throw Error('FROZEN_QUALIFICATION203_CLOSURE');
 return Object.freeze({appOid:row.appOid,fileCallerOids:Object.freeze([...row.businessCallers])});
}
function registryGrant203Sql(expectedSha,earlyReceipt){
 if(typeof expectedSha!=='string'||!/^[a-f0-9]{64}$/u.test(expectedSha))throw Error('FROZEN_REGISTRY203_INPUT');
 require('./task16-early-roles.cjs').assertEarlyRoles(earlyReceipt);
 const executor=earlyReceipt.roles.find(r=>r.name==='jg_c259_outside_executor_owner'),id=earlyReceipt.identity;
 if(!executor||!/^\d+$/u.test(executor.oid)||!/^\d+$/u.test(executor.xmin)||!/^\d+$/u.test(id.ownerOid)||
  !/^\d+$/u.test(id.databaseOid)||!/^\d+$/u.test(id.systemIdentifier)||!Number.isInteger(id.serverPort)||id.serverPort<1||id.serverPort>65535)throw Error('FROZEN_REGISTRY203_INPUT');
 const file=path.join(__dirname,'migrations/20261109100000_contract_direct_pending_input_v1/migration.sql'),bytes=fs.readFileSync(file);
 if(createHash('sha256').update(bytes).digest('hex')!==expectedSha)throw Error('FROZEN_REGISTRY203_SOURCE');
 const source=bytes.toString('utf8'),matches=[...source.matchAll(/\$recipe\$([\s\S]*?)\$recipe\$/gu)];
 if(matches.length!==1)throw Error('FROZEN_REGISTRY203_SOURCE');
 const recipe=JSON.parse(matches[0][1]),signatures=recipe.routines.filter(row=>row.signature.startsWith('public.jg_file_business_binding_columns')||
  ['public.jg_file_business_collision_columns()','public.jg_has_exclusive_file_business_binding(pg_catalog.text)','public.jg_enforce_exclusive_file_business_binding()'].includes(row.signature)).map(row=>row.signature);
 if(!signatures.length||new Set(signatures).size!==signatures.length||signatures.some(v=>!/^public\.[A-Za-z_0-9]+\([a-zA-Z_.]*\)$/u.test(v)))throw Error('FROZEN_REGISTRY203_SOURCE');
 return `BEGIN; SET LOCAL search_path=pg_catalog,pg_temp;
 DO $grant$ DECLARE sig text; f oid; BEGIN
 IF current_user IS DISTINCT FROM session_user OR current_user::regrole::oid<>${id.ownerOid}::oid OR current_user::regrole::oid<>(SELECT datdba FROM pg_database WHERE datname=current_database())
 OR NOT EXISTS(SELECT 1 FROM pg_database WHERE oid=${id.databaseOid}::oid AND datname=current_database())
 OR (SELECT system_identifier::text FROM pg_control_system()) IS DISTINCT FROM '${id.systemIdentifier}'
 OR inet_server_port() IS DISTINCT FROM ${id.serverPort} OR NOT EXISTS(SELECT 1 FROM pg_stat_ssl WHERE pid=pg_backend_pid() AND ssl)
 OR NOT EXISTS(SELECT 1 FROM pg_roles r WHERE r.oid=${executor.oid}::oid AND r.rolname='jg_c259_outside_executor_owner' AND NOT r.rolcanlogin AND NOT (r.rolsuper OR r.rolcreaterole OR r.rolcreatedb OR r.rolreplication OR r.rolbypassrls OR r.rolinherit)
  AND NOT EXISTS(SELECT 1 FROM pg_auth_members m WHERE m.member=r.oid OR m.roleid=r.oid))
 THEN RAISE EXCEPTION 'FROZEN_REGISTRY203_IDENTITY'; END IF;
 FOREACH sig IN ARRAY ARRAY[${signatures.map(v=>`'${v}'`).join(',')}] LOOP
  f:=to_regprocedure(sig); IF f IS NOT NULL THEN
   IF NOT EXISTS(SELECT 1 FROM pg_proc WHERE oid=f AND proowner=current_user::regrole::oid) THEN RAISE EXCEPTION 'FROZEN_REGISTRY203_OWNER'; END IF;
   EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO jg_c259_outside_executor_owner',f::regprocedure);
  END IF;
 END LOOP; END $grant$;
 COMMIT;`;
}
// Capture the 203 permission preimage on the already capability-guarded
// isolated target. This only reads catalog state; it grants nothing.
function relativeAclPreimage203Sql(appOid,ownerOid){
 const valid=x=>typeof x==='string'&&/^[1-9][0-9]{0,9}$/u.test(x)&&BigInt(x)<=0xffffffffn;
 if(!valid(appOid)||!valid(ownerOid)||appOid===ownerOid)throw Error('FROZEN_ACL203_INPUT');
 return `WITH rel AS (
  SELECT c.oid,c.relname,c.relkind,c.relowner,c.relacl FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
   WHERE n.nspname='public' AND c.relkind IN ('r','p','v','m','f','S')
 ), cols AS (SELECT r.oid,r.relname,a.attnum,a.attname,a.attacl FROM rel r JOIN pg_attribute a ON a.attrelid=r.oid AND a.attnum>0 AND NOT a.attisdropped),
 table_effective AS (SELECT r.oid,r.relname,v.privilege,has_table_privilege(${appOid}::oid,r.oid,v.privilege) allowed,
  has_table_privilege(${appOid}::oid,r.oid,v.privilege||' WITH GRANT OPTION') grantable FROM rel r CROSS JOIN (VALUES('SELECT'),('INSERT'),('UPDATE'),('DELETE'),('TRUNCATE'),('REFERENCES'),('TRIGGER')) v(privilege) WHERE r.relkind IN ('r','p','v','m','f')),
 column_effective AS (SELECT c.oid,c.relname,c.attnum,c.attname,v.privilege,has_column_privilege(${appOid}::oid,c.oid,c.attnum,v.privilege) allowed,
  has_column_privilege(${appOid}::oid,c.oid,c.attnum,v.privilege||' WITH GRANT OPTION') grantable FROM cols c JOIN rel r ON r.oid=c.oid CROSS JOIN (VALUES('SELECT'),('INSERT'),('UPDATE'),('REFERENCES')) v(privilege) WHERE r.relkind IN ('r','p','v','m','f'))
 SELECT jsonb_build_object('appOid',${appOid}::text,'ownerOid',${ownerOid}::text,
 'relations',(SELECT coalesce(jsonb_agg(jsonb_build_array(oid::text,relname,relkind,relowner::text,relacl) ORDER BY oid),'[]'::jsonb) FROM rel),
 'columns',(SELECT coalesce(jsonb_agg(jsonb_build_array(oid::text,attnum,attname,attacl) ORDER BY oid,attnum),'[]'::jsonb) FROM cols),
 'effectiveTables',(SELECT coalesce(jsonb_agg(jsonb_build_array(oid::text,privilege,allowed,grantable) ORDER BY oid,privilege),'[]'::jsonb) FROM table_effective),
 'effectiveColumns',(SELECT coalesce(jsonb_agg(jsonb_build_array(oid::text,attnum,privilege,allowed,grantable) ORDER BY oid,attnum,privilege),'[]'::jsonb) FROM column_effective),
 'effectiveSequences',(SELECT coalesce(jsonb_agg(jsonb_build_array(r.oid::text,v.privilege,has_sequence_privilege(${appOid}::oid,r.oid,v.privilege),has_sequence_privilege(${appOid}::oid,r.oid,v.privilege||' WITH GRANT OPTION')) ORDER BY r.oid,v.privilege),'[]'::jsonb) FROM rel r CROSS JOIN (VALUES('SELECT'),('USAGE'),('UPDATE')) v(privilege) WHERE r.relkind='S'),
 'routines',(SELECT coalesce(jsonb_agg(jsonb_build_array(p.oid::text,p.proname,p.proowner::text,p.proacl) ORDER BY p.oid),'[]'::jsonb) FROM pg_proc p WHERE p.pronamespace=to_regnamespace('public')),
 'routineAcl',(SELECT coalesce(jsonb_agg(jsonb_build_array(p.oid::text,a.grantor::text,a.grantee::text,a.privilege_type,a.is_grantable) ORDER BY p.oid,a.grantor,a.grantee,a.privilege_type),'[]'::jsonb) FROM pg_proc p CROSS JOIN LATERAL aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a WHERE p.pronamespace=to_regnamespace('public')),
 'roles',(SELECT coalesce(jsonb_agg(jsonb_build_array(oid::text,rolname,rolsuper,rolinherit,rolcreaterole,rolcreatedb,rolcanlogin,rolreplication,rolbypassrls,rolconnlimit,rolvaliduntil,rolconfig) ORDER BY oid),'[]'::jsonb) FROM pg_roles),
 'directAcl',(SELECT coalesce(jsonb_agg(jsonb_build_array(kind,oid::text,attnum,grantor::text,grantee::text,privilege_type,is_grantable) ORDER BY kind,oid,attnum,grantor,grantee,privilege_type),'[]'::jsonb) FROM (
  SELECT 'relation'::text kind,r.oid,0::integer attnum,a.grantor,a.grantee,a.privilege_type,a.is_grantable FROM rel r CROSS JOIN LATERAL aclexplode(coalesce(r.relacl,acldefault(CASE WHEN r.relkind='S' THEN 's'::"char" ELSE 'r'::"char" END,r.relowner))) a
  UNION ALL SELECT 'column',c.oid,c.attnum,a.grantor,a.grantee,a.privilege_type,a.is_grantable FROM cols c CROSS JOIN LATERAL aclexplode(c.attacl) a) direct),
 'memberships',(SELECT coalesce(jsonb_agg(jsonb_build_array(roleid::text,member::text,grantor::text,admin_option,inherit_option,set_option) ORDER BY roleid,member,grantor),'[]'::jsonb) FROM pg_auth_members),
 'defaults',(SELECT coalesce(jsonb_agg(jsonb_build_array(oid::text,defaclrole::text,defaclnamespace::text,defaclobjtype,defaclacl) ORDER BY oid),'[]'::jsonb) FROM pg_default_acl WHERE defaclrole=${ownerOid}::oid));`;
}
// Execute before the controlled DDL/ACL window in the same transaction. The
// caller must bind the preimage to the protected target capability; this guard
// rejects drift and performs no grant or production admission.
function relativeAclPreimageGuard203Sql(preimage){
 if(!preimage||typeof preimage!=='object'||Array.isArray(preimage)||
  !['relations','columns','effectiveTables','effectiveColumns','effectiveSequences','roles','routines','routineAcl','directAcl','memberships','defaults'].every(k=>Array.isArray(preimage[k])))throw Error('FROZEN_ACL203_INPUT');
 const query=relativeAclPreimage203Sql(preimage.appOid,preimage.ownerOid).replace(/;\s*$/u,'');
 const expected=JSON.stringify(preimage).replaceAll("'","''");
 return `DO $acl203$ DECLARE observed jsonb; BEGIN SELECT q.value INTO STRICT observed FROM (${query}) AS q(value); IF observed IS DISTINCT FROM '${expected}'::jsonb THEN RAISE EXCEPTION 'FROZEN_ACL203_PREIMAGE_CHANGED'; END IF; END $acl203$;`;
}
// Narrow 204 check for the synthetic app: old direct grants cannot disappear;
// new grants are limited to the original evidence columns and owner defaults.
// Other legitimate caller grants fail closed until their closure is bound.
function relativeAclDirectGuardSql(preimage,stage,fileCallers=[]){
 if(![204,205].includes(stage)||!Array.isArray(fileCallers)||fileCallers.length>256||!fileCallers.every((n,i)=>Number.isInteger(n)&&n>0&&n<=0xffffffff&&(!i||fileCallers[i-1]<n)))throw Error('FROZEN_ACL203_INPUT');
 const beforeGuard=relativeAclPreimageGuard203Sql(preimage); // validates shape and OIDs only
 void beforeGuard;
 const query=relativeAclPreimage203Sql(preimage.appOid,preimage.ownerOid).replace(/;\s*$/u,'');
 const expected=JSON.stringify(preimage).replaceAll("'","''");
 return `DO $acl204$ DECLARE old jsonb:='${expected}'::jsonb; now_acl jsonb; item jsonb; rel jsonb; col jsonb; name text; column_name text; BEGIN
  SELECT q.value INTO STRICT now_acl FROM (${query}) q(value);
  IF now_acl->'roles' IS DISTINCT FROM old->'roles' OR now_acl->'memberships' IS DISTINCT FROM old->'memberships' OR now_acl->'defaults' IS DISTINCT FROM old->'defaults' THEN RAISE EXCEPTION 'FROZEN_ACL204_IDENTITY'; END IF;
  FOR item IN SELECT value FROM jsonb_array_elements(old->'directAcl') LOOP
   IF NOT (now_acl->'directAcl' @> jsonb_build_array(item)) THEN RAISE EXCEPTION 'FROZEN_ACL204_REMOVED'; END IF;
  END LOOP;
  FOR item IN SELECT value FROM jsonb_array_elements(now_acl->'directAcl') LOOP
   IF old->'directAcl' @> jsonb_build_array(item) THEN CONTINUE; END IF;
   SELECT value INTO rel FROM jsonb_array_elements(now_acl->'relations') WHERE value->>0=item->>1;
   IF rel IS NULL OR rel->>3<>old->>'ownerOid' OR item->>3<>old->>'ownerOid' OR item->>6<>'false' THEN RAISE EXCEPTION 'FROZEN_ACL204_GRANT'; END IF;
   name:=rel->>1;column_name:=NULL;
   IF item->>0='column' THEN SELECT value INTO col FROM jsonb_array_elements(now_acl->'columns') WHERE value->>0=item->>1 AND value->>1=item->>2;column_name:=col->>2; END IF;
   IF ((${stage}=204 AND name='ContractArchiveEvidenceFile') OR (${stage}=205 AND name='jg_contract_direct_pending_binding_v1')) AND item->>0='relation' AND item->>4=old->>'ownerOid' THEN CONTINUE; END IF;
   IF ((${stage}=204 AND name='ContractArchiveEvidenceFile') OR (${stage}=205 AND name='jg_contract_direct_pending_binding_v1')) AND item->>0='relation' AND item->>5='SELECT' AND EXISTS (
    SELECT 1 FROM pg_default_acl d CROSS JOIN LATERAL aclexplode(d.defaclacl) a
    WHERE d.defaclrole=(old->>'ownerOid')::oid AND d.defaclobjtype='r' AND d.defaclnamespace IN (0,to_regnamespace('public'))
     AND a.grantor=(old->>'ownerOid')::oid AND a.grantee=(item->>4)::oid AND a.privilege_type='SELECT' AND NOT a.is_grantable
   ) THEN CONTINUE; END IF;
   IF ${stage}=204 AND item->>0='column' AND item->>5='SELECT' AND name IN ('ContractArchiveEvidenceFile','ContractArchiveFile') AND (
    item->>4=old->>'appOid' OR (item->>4)::oid IN (SELECT p.proowner FROM pg_proc p WHERE p.oid IN (
     'public."appendOperatingFactThroughService"(public."OperatingLedgerFactWritePayload",text,text)'::regprocedure,
     'public."appendOperatingFactThroughService"(public."OperatingLedgerFactWritePayloadV2",text,text)'::regprocedure,
     'public."appendOperatingImpactThroughService"(public."OperatingLedgerImpactWritePayload",text,text)'::regprocedure,
     'public."appendOperatingImpactThroughService"(public."OperatingLedgerImpactWritePayloadV2",text,text)'::regprocedure))
    OR (has_column_privilege((item->>4)::oid,'public."ProjectParticipatingCompany"','endedAt','UPDATE') AND has_function_privilege((item->>4)::oid,'public."serializeProjectParticipatingCompanyMutation"(text)','EXECUTE'))
    OR (name='ContractArchiveEvidenceFile' AND column_name IN ('id','fileId') AND (item->>4)::oid=ANY(ARRAY[${fileCallers.map(n=>n+'::oid').join(',')}]::oid[]))
   ) AND ((name='ContractArchiveEvidenceFile' AND column_name=ANY(ARRAY['id','archiveFileId','contractVersionId','fileId','displayOrder','mimeType','sizeBytes','contentSha256'])) OR
    (name='ContractArchiveFile' AND column_name=ANY(ARRAY['archiveProtocolVersion','archiveSource','approvalInstanceId','sealTaskId','idempotencyKey','requestSha256','sourceRevision','documentContentRevision','documentContentFingerprint','authoritySnapshot','authoritySha256','fileManifestSha256','responseSnapshot']))) THEN CONTINUE; END IF;
   IF ${stage}=204 AND item->>4=old->>'appOid' AND name='ContractArchiveEvidenceFile' AND item->>0='column' AND item->>5 IN ('SELECT','INSERT') AND column_name=ANY(ARRAY['id','archiveFileId','contractVersionId','fileId','displayOrder','mimeType','sizeBytes','contentSha256']) THEN CONTINUE; END IF;
   IF ${stage}=204 AND item->>4=old->>'appOid' AND name='ContractArchiveFile' AND item->>0='column' AND item->>5='SELECT' AND column_name=ANY(ARRAY['archiveProtocolVersion','archiveSource','approvalInstanceId','sealTaskId','idempotencyKey','requestSha256','sourceRevision','documentContentRevision','documentContentFingerprint','authoritySnapshot','authoritySha256','fileManifestSha256','responseSnapshot']) THEN CONTINUE; END IF;
   IF ${stage}=205 AND item->>4=old->>'appOid' AND name='jg_contract_direct_pending_binding_v1' AND item->>0='column' AND item->>5='SELECT' AND column_name=ANY(ARRAY['protocolVersion','recipeVersion','applicationRoleOid','fileCallerOids','databaseOid','anchorNamespaceOid','anchorOwnerOid','bindings']) THEN CONTINUE; END IF;
   IF ${stage}=205 AND item->>4=old->>'appOid' AND name='ContractVersion' AND item->>0='column' AND item->>5 IN ('SELECT','INSERT','UPDATE') AND column_name='originalSignedNumber' THEN CONTINUE; END IF;
   RAISE EXCEPTION 'FROZEN_ACL204_GRANT';
  END LOOP;
  -- Existing function ACLs must retain every direct privilege; original
  -- migrations may rename a routine without changing its identity.
  FOR item IN SELECT value FROM jsonb_array_elements(old->'routineAcl') LOOP
   IF NOT (now_acl->'routineAcl' @> jsonb_build_array(item)) THEN RAISE EXCEPTION 'FROZEN_ACL204_ROUTINE_REMOVED'; END IF;
  END LOOP;
  FOR item IN SELECT value FROM jsonb_array_elements(now_acl->'routineAcl') LOOP
   IF old->'routineAcl' @> jsonb_build_array(item) THEN CONTINUE; END IF;
   SELECT value INTO rel FROM jsonb_array_elements(now_acl->'routines') WHERE value->>0=item->>0;
   IF rel IS NULL OR rel->>2<>old->>'ownerOid' OR item->>1<>old->>'ownerOid' OR item->>3<>'EXECUTE' OR item->>4<>'false' THEN RAISE EXCEPTION 'FROZEN_ACL204_ROUTINE'; END IF;
   name:=rel->>1;
   IF ${stage}=204 AND name='jg_file_business_binding_columns' AND (item->>0)::oid=to_regprocedure('public.jg_file_business_binding_columns()') AND EXISTS (
    SELECT 1 FROM jsonb_array_elements(old->'routines') previous
    JOIN LATERAL jsonb_array_elements(old->'routineAcl') permission ON permission->>0=previous->>0
    WHERE previous->>1='jg_file_business_binding_columns' AND permission->>1=item->>1 AND permission->>2=item->>2 AND permission->>3=item->>3 AND permission->>4=item->>4
   ) THEN CONTINUE; END IF;
   IF (item->>0)::oid IS DISTINCT FROM to_regprocedure(CASE name
    WHEN 'jg_contract_archive_v2_parent_guard' THEN 'public.jg_contract_archive_v2_parent_guard()'
    WHEN 'jg_contract_archive_v2_evidence_guard' THEN 'public.jg_contract_archive_v2_evidence_guard()'
    WHEN 'jg_assert_contract_archive_v2_manifest' THEN 'public.jg_assert_contract_archive_v2_manifest(text)'
    WHEN 'jg_contract_archive_v2_complete_guard' THEN 'public.jg_contract_archive_v2_complete_guard()'
    WHEN 'jg_contract_archive_v2_ownership_day' THEN 'public.jg_contract_archive_v2_ownership_day(text)'
    WHEN 'jg_contract_review_archive_v2_ownership_day' THEN 'public.jg_contract_review_archive_v2_ownership_day(public."OperatingFact")'
    WHEN 'jg_contract_direct_pending_binding_guard_v1' THEN 'public.jg_contract_direct_pending_binding_guard_v1()'
    WHEN 'jg_contract_direct_pending_version_guard_v1' THEN 'public.jg_contract_direct_pending_version_guard_v1()'
    WHEN 'jg_contract_direct_pending_input_v1' THEN 'public.jg_contract_direct_pending_input_v1(text)'
    WHEN 'jg_contract_direct_pending_attachment_guard_v1' THEN 'public.jg_contract_direct_pending_attachment_guard_v1()'
    WHEN 'jg_contract_direct_pending_file_guard_v1' THEN 'public.jg_contract_direct_pending_file_guard_v1()'
    ELSE NULL END) THEN RAISE EXCEPTION 'FROZEN_ACL204_ROUTINE'; END IF;
   IF item->>2=old->>'ownerOid' AND ((${stage}=204 AND name=ANY(ARRAY['jg_contract_archive_v2_parent_guard','jg_contract_archive_v2_evidence_guard','jg_assert_contract_archive_v2_manifest','jg_contract_archive_v2_complete_guard','jg_contract_archive_v2_ownership_day','jg_contract_review_archive_v2_ownership_day'])) OR (${stage}=205 AND name=ANY(ARRAY['jg_contract_direct_pending_binding_guard_v1','jg_contract_direct_pending_version_guard_v1','jg_contract_direct_pending_input_v1','jg_contract_direct_pending_attachment_guard_v1','jg_contract_direct_pending_file_guard_v1']))) THEN CONTINUE; END IF;
   IF ${stage}=204 AND name IN ('jg_assert_contract_archive_v2_manifest','jg_contract_archive_v2_ownership_day') AND (item->>2=old->>'appOid' OR (item->>2)::oid IN (SELECT p.proowner FROM pg_proc p WHERE p.oid IN (
    'public."appendOperatingFactThroughService"(public."OperatingLedgerFactWritePayload",text,text)'::regprocedure,
    'public."appendOperatingFactThroughService"(public."OperatingLedgerFactWritePayloadV2",text,text)'::regprocedure,
    'public."appendOperatingImpactThroughService"(public."OperatingLedgerImpactWritePayload",text,text)'::regprocedure,
    'public."appendOperatingImpactThroughService"(public."OperatingLedgerImpactWritePayloadV2",text,text)'::regprocedure))) THEN CONTINUE; END IF;
   IF ${stage}=204 AND name='jg_contract_review_archive_v2_ownership_day' AND (item->>2)::oid IN (SELECT p.proowner FROM pg_proc p WHERE p.oid IN (
    'public."appendOperatingFactThroughService"(public."OperatingLedgerFactWritePayload",text,text)'::regprocedure,
    'public."appendOperatingFactThroughService"(public."OperatingLedgerFactWritePayloadV2",text,text)'::regprocedure,
    'public."appendOperatingImpactThroughService"(public."OperatingLedgerImpactWritePayload",text,text)'::regprocedure,
    'public."appendOperatingImpactThroughService"(public."OperatingLedgerImpactWritePayloadV2",text,text)'::regprocedure)) THEN CONTINUE; END IF;
   IF ${stage}=205 AND name IN ('jg_contract_direct_pending_version_guard_v1','jg_contract_direct_pending_input_v1','jg_contract_direct_pending_attachment_guard_v1','jg_contract_direct_pending_file_guard_v1') AND (item->>2=old->>'appOid' OR (name='jg_contract_direct_pending_file_guard_v1' AND (item->>2)::oid=ANY(ARRAY[${fileCallers.map(n=>n+'::oid').join(',')}]::oid[]))) THEN CONTINUE; END IF;
   RAISE EXCEPTION 'FROZEN_ACL204_ROUTINE';
  END LOOP;
  IF ${stage}=204 THEN
   FOR item IN SELECT permission FROM jsonb_array_elements(old->'routines') previous
    JOIN LATERAL jsonb_array_elements(old->'routineAcl') permission ON permission->>0=previous->>0
    WHERE previous->>1='jg_file_business_binding_columns' LOOP
    IF NOT EXISTS(SELECT 1 FROM jsonb_array_elements(now_acl->'routineAcl') permission
      WHERE (permission->>0)::oid=to_regprocedure('public.jg_file_business_binding_columns()')
       AND permission->>1=item->>1 AND permission->>2=item->>2 AND permission->>3=item->>3 AND permission->>4=item->>4)
    THEN RAISE EXCEPTION 'FROZEN_ACL204_REGISTRY'; END IF;
   END LOOP;
  END IF;
  FOR item IN SELECT value FROM jsonb_array_elements(old->'effectiveTables') WHERE value->>2='true' LOOP IF NOT (now_acl->'effectiveTables' @> jsonb_build_array(item)) THEN RAISE EXCEPTION 'FROZEN_ACL204_EFFECTIVE'; END IF; END LOOP;
  FOR item IN SELECT value FROM jsonb_array_elements(old->'effectiveColumns') WHERE value->>3='true' LOOP IF NOT (now_acl->'effectiveColumns' @> jsonb_build_array(item)) THEN RAISE EXCEPTION 'FROZEN_ACL204_EFFECTIVE'; END IF; END LOOP;
  FOR item IN SELECT value FROM jsonb_array_elements(old->'effectiveSequences') WHERE value->>2='true' LOOP IF NOT (now_acl->'effectiveSequences' @> jsonb_build_array(item)) THEN RAISE EXCEPTION 'FROZEN_ACL204_EFFECTIVE'; END IF; END LOOP;
 END $acl204$;`;
}
function relativeAclDirect204GuardSql(preimage){return relativeAclDirectGuardSql(preimage,204);}
// The caller closure is meaningful only on the exact same synthetic target
// and ledger. A plain list is never accepted by this capability-bound wrapper.
function qualificationResource(source,baseline,identity){
 return baseline?.scope==='FROZEN_PEER_PREFIX_NOT_ADMISSION'
  ?require('./task16-production-archive-supervisor.cjs').frozenPeerPrefixResource(baseline,identity,source)
  :require('./task16-backup-acl-baseline.cjs');
}
function issueSyntheticCaller203Proof({source,baseline,identity,earlyReceipt}){
 require('./task16-frozen-prefix203.cjs').assertReleaseSource(source);
 const resource=qualificationResource(source,baseline,identity);
 require('./task16-early-roles.cjs').assertEarlyRoles(earlyReceipt);
 if(!baseline||!['SYNTHETIC_TEST_ONLY','FROZEN_PEER_PREFIX_NOT_ADMISSION'].includes(baseline.scope)||earlyReceipt.sourceSha!==source.candidateSha||
  !identity||!earlyReceipt.identity||['databaseOid','ownerOid','systemIdentifier','database'].some(k=>earlyReceipt.identity[k]!==identity[k]))throw Error('FROZEN_CALLER203_TARGET');
 resource.assertBackupAclTarget(baseline,identity);
 const read=sql=>JSON.parse(resource.runBackupAclTargetSql(baseline,identity,'owner',sql));
 const ledger=read(`BEGIN READ ONLY; SELECT coalesce(json_agg(json_build_object('name',migration_name,'sha256',checksum,'finished',finished_at IS NOT NULL,'rolledBack',rolled_back_at IS NOT NULL) ORDER BY migration_name COLLATE "C",started_at,id),'[]'::json) FROM public._prisma_migrations; ROLLBACK;`);
 const expectedLedger=baseline.syntheticExpenseMode==='recovery'?resource.syntheticRecoveryExpectedLedger(baseline,identity,source,203):source.profile.ledger.slice(0,203);
 if(JSON.stringify(ledger)!==JSON.stringify(expectedLedger))throw Error('FROZEN_CALLER203_LEDGER');
 const captureTriggerSql=`BEGIN READ ONLY; SELECT coalesce(json_agg(json_build_object('oid',t.oid::bigint,'relation',t.tgrelid::text,'function',t.tgfoid::text,'type',t.tgtype,'columns',t.tgattr::text,'enabled',t.tgenabled,'qual',t.tgqual::text,'args',encode(t.tgargs,'hex')) ORDER BY t.oid),'[]'::json) FROM pg_trigger t WHERE NOT t.tgisinternal AND t.tgenabled IN ('O','A') AND t.tgfoid IN ('public.jg_enforce_exclusive_file_business_binding()'::regprocedure,'public.jg_enforce_file_replacement_exclusive_binding()'::regprocedure); ROLLBACK;`;
 const triggers=read(captureTriggerSql),triggerOids=triggers.map(t=>t.oid);
 if(!Array.isArray(triggerOids)||triggerOids.length===0||triggerOids.length>4096||!triggerOids.every((n,i)=>Number.isInteger(n)&&n>0&&n<=0xffffffff&&(!i||triggerOids[i-1]<n)))throw Error('FROZEN_CALLER203_CLOSURE');
 const marker='); ROLLBACK;';if(captureTriggerSql.split(marker).length!==2)throw Error('FROZEN_CALLER203_CLOSURE');
 const triggerSql=captureTriggerSql.replace(marker,`) AND t.oid=ANY(ARRAY[${triggerOids.map(n=>n+'::oid').join(',')}]::oid[]); ROLLBACK;`);
 const closure=validateQualification203(read(qualification203Sql(baseline.runtimeName,identity.adminName,triggerOids)));
 const preimage=read(`BEGIN READ ONLY; ${relativeAclPreimage203Sql(String(closure.appOid),identity.ownerOid)} ROLLBACK;`);
 resource.assertBackupAclTarget(baseline,identity);
 const proof=Object.freeze({});callerProofs.set(proof,Object.freeze({source,baseline,identity,earlyReceipt,closure,preimage,triggerSql,triggers:Object.freeze(triggers.map(Object.freeze)),triggerOids:Object.freeze([...triggerOids]),expectedStage:204}));return proof;
}
function renderSyntheticAcl203Guards(proof,{source,baseline,identity,earlyReceipt,stage}){
 const record=callerProofs.get(proof),resource=qualificationResource(source,baseline,identity);
 if(!record||record.source!==source||record.baseline!==baseline||record.identity!==identity||record.earlyReceipt!==earlyReceipt||![204,205].includes(stage))throw Error('FROZEN_CALLER203_PROOF');
 resource.assertBackupAclTarget(baseline,identity);
 const triggers=JSON.parse(resource.runBackupAclTargetSql(baseline,identity,'owner',record.triggerSql));
 if(JSON.stringify(triggers)!==JSON.stringify(record.triggers))throw Error('FROZEN_CALLER203_CLOSURE');
 const observed=validateQualification203(JSON.parse(resource.runBackupAclTargetSql(baseline,identity,'owner',qualification203Sql(baseline.runtimeName,identity.adminName,record.triggerOids))));
 if(JSON.stringify(observed)!==JSON.stringify(record.closure))throw Error('FROZEN_CALLER203_CLOSURE');
 if(stage!==record.expectedStage)throw Error('FROZEN_CALLER203_STAGE_NOT_READY');
 return Object.freeze({before:relativeAclPreimageGuard203Sql(record.preimage),after:relativeAclDirectGuardSql(record.preimage,stage,record.closure.fileCallerOids)});
}
// Advance only after the exact 204 commit on the same isolated target.
function issueSyntheticCaller204Proof(previous,{source,baseline,identity,earlyReceipt}){
 const record=callerProofs.get(previous),resource=qualificationResource(source,baseline,identity);
 if(!record||record.expectedStage!==204||record.source!==source||record.baseline!==baseline||record.identity!==identity||record.earlyReceipt!==earlyReceipt)throw Error('FROZEN_CALLER203_PROOF');
 resource.assertBackupAclTarget(baseline,identity);
 const read=sql=>JSON.parse(resource.runBackupAclTargetSql(baseline,identity,'owner',sql));
 const ledger=read(`BEGIN READ ONLY; SELECT coalesce(json_agg(json_build_object('name',migration_name,'sha256',checksum,'finished',finished_at IS NOT NULL,'rolledBack',rolled_back_at IS NOT NULL) ORDER BY migration_name COLLATE "C",started_at,id),'[]'::json) FROM public._prisma_migrations; ROLLBACK;`);
 const expectedLedger=baseline.syntheticExpenseMode==='recovery'?resource.syntheticRecoveryExpectedLedger(baseline,identity,source,204):source.profile.ledger.slice(0,204);
 if(JSON.stringify(ledger)!==JSON.stringify(expectedLedger))throw Error('FROZEN_CALLER203_LEDGER');
 if(JSON.stringify(read(record.triggerSql))!==JSON.stringify(record.triggers))throw Error('FROZEN_CALLER203_CLOSURE');
 const closure=validateQualification203(read(qualification203Sql(baseline.runtimeName,identity.adminName,record.triggerOids)));
 if(JSON.stringify(closure)!==JSON.stringify(record.closure))throw Error('FROZEN_CALLER203_CLOSURE');
 const preimage=read(`BEGIN READ ONLY; ${relativeAclPreimage203Sql(String(closure.appOid),identity.ownerOid)} ROLLBACK;`);
 resource.assertBackupAclTarget(baseline,identity);
 const proof=Object.freeze({});callerProofs.set(proof,Object.freeze({source,baseline,identity,earlyReceipt,closure,preimage,triggerSql:record.triggerSql,triggers:record.triggers,triggerOids:record.triggerOids,expectedStage:205}));return proof;
}
// Project the original fixed caller grant function for a private synthetic
// control schema. This builds SQL only; no event trigger is installed here.
function renderSyntheticCallerAclFunction(proof,{source,baseline,identity,earlyReceipt,schema}){
 const record=callerProofs.get(proof);
 if(!record||record.source!==source||record.baseline!==baseline||record.identity!==identity||record.earlyReceipt!==earlyReceipt||!/^jg_acl203_[a-f0-9]{24}$/u.test(schema))throw Error('FROZEN_CALLER203_PROOF');
 qualificationResource(source,baseline,identity).assertBackupAclTarget(baseline,identity);
 const bytes=fs.readFileSync(path.join(__dirname,'local-staged-migration-acl.sql'));
 if(createHash('sha256').update(bytes).digest('hex')!=='9387eb975b1974089ce395488f58bde6191f93b0fa57820ccfa4a138d9dbad16')throw Error('FROZEN_CALLER203_SOURCE');
 const text=bytes.toString('utf8'),begin='CREATE FUNCTION __SCHEMA__.caller_acl_commands(',end='$caller_acl$;';
 if(text.split(begin).length!==2)throw Error('FROZEN_CALLER203_SOURCE');
 const tail=text.slice(text.indexOf(begin)),endAt=tail.indexOf(end);if(endAt<0||tail.slice(endAt+end.length).includes(end))throw Error('FROZEN_CALLER203_SOURCE');
 let body=tail.slice(0,endAt+end.length);
 const original='WHERE a.grantee <> c.relowner OR a.grantor <> c.relowner';
 const replacement=`WHERE a.grantor <> c.relowner OR (a.grantee <> c.relowner AND NOT (
   a.privilege_type='SELECT' AND NOT a.is_grantable AND EXISTS (
    SELECT 1 FROM pg_catalog.pg_default_acl d CROSS JOIN LATERAL pg_catalog.aclexplode(d.defaclacl) x
    WHERE d.defaclrole=c.relowner AND d.defaclobjtype='r' AND d.defaclnamespace IN (0,ctl.namespace_oid)
     AND x.grantor=a.grantor AND x.grantee=a.grantee AND x.privilege_type=a.privilege_type AND x.is_grantable=a.is_grantable)))`;
 if(body.split(original).length!==2)throw Error('FROZEN_CALLER203_SOURCE');
 body=body.replace(original,replacement).replaceAll('__SCHEMA__',schema);
 return body;
}
// Admin statements are emitted only for a capability-bound synthetic target.
// The owner creates the two fixed SECURITY INVOKER functions beforehand.
function renderSyntheticEventAdmin203(proof,{source,baseline,identity,earlyReceipt,schema,functionHashes}){
 const record=callerProofs.get(proof);
 if(!record||record.source!==source||record.baseline!==baseline||record.identity!==identity||record.earlyReceipt!==earlyReceipt||!/^jg_acl203_[a-f0-9]{24}$/u.test(schema)||
  (!functionHashes||!['start','end'].every(k=>/^[a-f0-9]{64}$/u.test(functionHashes[k])))||!/^[a-z_][a-z0-9_]{0,62}$/u.test(identity.adminName)||!/^[1-9][0-9]*$/u.test(identity.databaseOid)||!/^[1-9][0-9]*$/u.test(identity.ownerOid)||!/^[1-9][0-9]*$/u.test(identity.systemIdentifier))throw Error('FROZEN_CALLER203_PROOF');
 qualificationResource(source,baseline,identity).assertBackupAclTarget(baseline,identity);
 const start=schema+'_start',end=schema+'_end';
 const guard=`IF current_user IS DISTINCT FROM session_user OR current_user <> '${identity.adminName}' OR NOT (SELECT rolsuper FROM pg_roles WHERE rolname=current_user) OR
  (SELECT oid::text FROM pg_database WHERE datname=current_database()) IS DISTINCT FROM '${identity.databaseOid}' OR
  (SELECT datdba::text FROM pg_database WHERE datname=current_database()) IS DISTINCT FROM '${identity.ownerOid}' OR
  (SELECT system_identifier::text FROM pg_control_system()) IS DISTINCT FROM '${identity.systemIdentifier}' OR
  ${baseline.scope==='FROZEN_PEER_PREFIX_NOT_ADMISSION'?"(system_user IS DISTINCT FROM 'peer:'||current_user OR inet_client_addr() IS NOT NULL OR inet_server_addr() IS NOT NULL)":"NOT EXISTS(SELECT FROM pg_stat_ssl WHERE pid=pg_backend_pid() AND ssl)"} THEN RAISE EXCEPTION 'FROZEN_EVENT203_IDENTITY'; END IF;`;
 const functions=`IF EXISTS(SELECT 1 FROM (VALUES ('${schema}.observe_start()'),('${schema}.observe_end()')) x(signature)
  WHERE NOT EXISTS(SELECT FROM pg_proc p WHERE p.oid=to_regprocedure(x.signature) AND p.proowner=${identity.ownerOid}::oid
   AND p.prorettype='event_trigger'::regtype AND NOT p.prosecdef AND p.proconfig @> ARRAY['search_path=pg_catalog, pg_temp']
   AND encode(sha256(convert_to(p.prosrc,'UTF8')),'hex')=CASE x.signature WHEN '${schema}.observe_start()' THEN '${functionHashes.start}' ELSE '${functionHashes.end}' END))
  THEN RAISE EXCEPTION 'FROZEN_EVENT203_FUNCTION'; END IF;`;
 const create=`BEGIN; DO $event$ BEGIN ${guard} ${functions}
  IF EXISTS(SELECT FROM pg_event_trigger WHERE evtname IN ('${start}','${end}')) THEN RAISE EXCEPTION 'FROZEN_EVENT203_EXISTS'; END IF;
  CREATE EVENT TRIGGER ${start} ON ddl_command_start WHEN TAG IN ('ALTER TABLE','CREATE FUNCTION','ALTER FUNCTION') EXECUTE FUNCTION ${schema}.observe_start();
  CREATE EVENT TRIGGER ${end} ON ddl_command_end WHEN TAG IN ('ALTER TABLE','CREATE FUNCTION','ALTER FUNCTION') EXECUTE FUNCTION ${schema}.observe_end(); END $event$; COMMIT;`;
 const drop=`BEGIN; DO $event$ BEGIN ${guard} ${functions}
  IF NOT EXISTS(SELECT FROM pg_event_trigger WHERE evtname IN ('${start}','${end}')) THEN RETURN; END IF;
  IF (SELECT count(*) FROM pg_event_trigger WHERE evtname IN ('${start}','${end}'))<>2 THEN RAISE EXCEPTION 'FROZEN_EVENT203_BINDING'; END IF;
  IF (SELECT count(*) FROM pg_event_trigger WHERE evtname IN ('${start}','${end}') AND evtowner=current_user::regrole::oid AND evtenabled='O'
   AND ((evtname='${start}' AND evtevent='ddl_command_start' AND evtfoid=to_regprocedure('${schema}.observe_start()')) OR
        (evtname='${end}' AND evtevent='ddl_command_end' AND evtfoid=to_regprocedure('${schema}.observe_end()'))))<>2
   THEN RAISE EXCEPTION 'FROZEN_EVENT203_BINDING'; END IF;
  DROP EVENT TRIGGER ${start}; DROP EVENT TRIGGER ${end}; END $event$; COMMIT;`;
 return Object.freeze({create,drop});
}
// The production owner's table defaults give the API CRUD. These new archive
// tables each have a narrower, explicit grant in the original migration recipe.
function restrictNewArchiveTableDefaults(stage,appOid,ownerOid){
 const tables={
  204:['ContractArchiveEvidenceFile'],
  205:['jg_contract_direct_pending_binding_v1'],
  213:['jg_contract_direct_review_retention_binding_v1','jg_contract_direct_archive_binding_v1',
   'jg_contract_direct_archive_retention_binding_v1','ContractEconomicReviewFileReference'],
 }[stage];
 if(!tables||![appOid,ownerOid].every(oid=>/^[1-9][0-9]{0,9}$/u.test(String(oid))&&BigInt(oid)<=0xffffffffn)||String(appOid)===String(ownerOid))throw Error('FROZEN_ACL203_INPUT');
 return `DECLARE new_table text; target oid; BEGIN
  FOREACH new_table IN ARRAY ARRAY[${tables.map(name=>"'"+name+"'").join(',')}] LOOP
   target:=format('public.%I',new_table)::regclass;
   IF EXISTS (SELECT FROM pg_class c CROSS JOIN LATERAL aclexplode(c.relacl) a
     WHERE c.oid=target AND a.grantee=${appOid}::oid AND a.privilege_type IN ('INSERT','UPDATE','DELETE')) THEN
    IF EXISTS (SELECT FROM pg_class c CROSS JOIN LATERAL aclexplode(c.relacl) a
      WHERE c.oid=target AND a.grantee=${appOid}::oid AND
       (c.relowner<>${ownerOid}::oid OR a.grantor<>c.relowner OR a.is_grantable OR a.privilege_type NOT IN ('SELECT','INSERT','UPDATE','DELETE') OR NOT EXISTS
        (SELECT FROM pg_default_acl d CROSS JOIN LATERAL aclexplode(d.defaclacl) x WHERE d.defaclrole=c.relowner AND d.defaclobjtype='r'
          AND d.defaclnamespace IN (0,c.relnamespace) AND x.grantor=a.grantor AND x.grantee=a.grantee AND x.privilege_type=a.privilege_type AND NOT x.is_grantable)))
    THEN RAISE EXCEPTION 'FROZEN_ARCHIVE_TABLE_DEFAULT'; END IF;
    EXECUTE format('REVOKE SELECT, INSERT, UPDATE, DELETE ON TABLE public.%I FROM %I RESTRICT',new_table,pg_get_userbyid(${appOid}::oid));
   END IF;
  END LOOP;
 END;`;
}
// Fixed 204 transaction hooks. This is a renderer only; admission and
// installation require the caller to use the same synthetic capability.
function renderSyntheticOwnerWindow(proof,{source,baseline,identity,earlyReceipt,schema,stage}){
 const record=callerProofs.get(proof),migrationHash=stage===204?'6fe40b6d7777ad362c94e24f1681371e7581ec23106cb63058c800191c03baf7':stage===205?'6f93cf2d1f5516d1867aae5dc4d08edf06e132b35fffe6ed8a71a3f4db5bbdf7':null;
 const anchorHash=stage===204?'bf63fd6b2e56aa7d6562f0ab2793ee9f87fd3ffaacb03aee7f3f7162e34c5faa':'106f9ccc402e856a5057ed0d73f7b3336bbaacdd8ed2eebe0588efef97a14aa1';
 const anchorSignature=stage===204?'public."protectProjectParticipatingCompanyEndDate"()':'public.jg_contract_direct_pending_file_guard_v1()';
 const anchorTag=stage===204?'CREATE FUNCTION':'ALTER FUNCTION';
 if(!record||record.source!==source||record.baseline!==baseline||record.identity!==identity||record.earlyReceipt!==earlyReceipt||
  !/^jg_acl203_[a-f0-9]{24}$/u.test(schema)||(baseline.scope!=='FROZEN_PEER_PREFIX_NOT_ADMISSION'&&identity.database!=='rehearsal'&&!require('./task16-backup-acl-baseline.cjs').voucherShardHistoricalRoot(baseline,identity))||!migrationHash||record.expectedStage!==stage||source.profile.ledger[stage-1]?.sha256!==migrationHash||
  !/^[a-z_][a-z0-9_]{0,62}$/u.test(identity.ownerName)||!/^[1-9][0-9]*$/u.test(identity.databaseOid)||!/^[1-9][0-9]*$/u.test(identity.ownerOid)||
  typeof identity.started!=='string'||!/^\d+(?:\.\d+)?$/u.test(identity.started))throw Error('FROZEN_CALLER203_PROOF');
 const archive=record.preimage.relations.find(r=>r[1]==='ContractArchiveFile');
 const version=record.preimage.relations.find(r=>r[1]==='ContractVersion');
 if(!archive||!version||archive[3]!==identity.ownerOid||version[3]!==identity.ownerOid||![archive[0],version[0]].every(x=>/^[1-9][0-9]*$/u.test(x)))throw Error('FROZEN_CALLER203_PREIMAGE');
 const grants=renderSyntheticCallerAclFunction(proof,{source,baseline,identity,earlyReceipt,schema});
 const guards=renderSyntheticAcl203Guards(proof,{source,baseline,identity,earlyReceipt,stage});
 const newTable=stage===204?'ContractArchiveEvidenceFile':'jg_contract_direct_pending_binding_v1';
 if(record.preimage.relations.some(row=>row[1]===newTable))throw Error('FROZEN_CALLER203_PREIMAGE');
 const restrictNewTable=baseline.scope==='FROZEN_PEER_PREFIX_NOT_ADMISSION'
  ?restrictNewArchiveTableDefaults(stage,record.closure.appOid,identity.ownerOid):'';
 const binding=`IF session_user<>current_user OR current_user::regrole::oid<>${identity.ownerOid}::oid OR current_database()<>${JSON.stringify(identity.database).replaceAll('"',"'")} OR
  (SELECT oid FROM pg_database WHERE datname=current_database())<>${identity.databaseOid}::oid OR
  (SELECT datdba FROM pg_database WHERE datname=current_database())<>${identity.ownerOid}::oid OR
  extract(epoch from pg_postmaster_start_time())::numeric::text<>'${identity.started}' OR
  NOT EXISTS(SELECT FROM pg_stat_ssl WHERE pid=pg_backend_pid() AND ssl) OR
  encode(sha256(convert_to(current_query(),'UTF8')),'hex')<>'${migrationHash}'
  THEN RAISE EXCEPTION 'FROZEN_EVENT204_IDENTITY'; END IF;`;
 const fileList=JSON.stringify(record.closure.fileCallerOids);
 const setup=`BEGIN; SET LOCAL search_path=pg_catalog,pg_temp; ${guards.before}
 CREATE SCHEMA ${schema} AUTHORIZATION ${identity.ownerName}; REVOKE ALL ON SCHEMA ${schema} FROM PUBLIC;
 CREATE TYPE ${schema}.control AS (actor_oid oid,installer_oid oid,namespace_oid oid,application_oid oid,file_caller_setting text,archive_oid oid,version_oid oid);
 CREATE TABLE ${schema}.events(ordinal integer PRIMARY KEY CHECK(ordinal BETWEEN 0 AND 2),backend_pid integer NOT NULL,xid text NOT NULL);
 REVOKE ALL ON ${schema}.events FROM PUBLIC; ${grants}
 REVOKE ALL ON FUNCTION ${schema}.caller_acl_commands(integer,${schema}.control) FROM PUBLIC;
 CREATE FUNCTION ${schema}.observe_start() RETURNS event_trigger LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog,pg_temp AS $start$
 DECLARE previous record; BEGIN ${binding}
  SELECT * INTO previous FROM ${schema}.events WHERE ordinal=0;
  IF NOT FOUND THEN ${guards.before} INSERT INTO ${schema}.events VALUES(0,pg_backend_pid(),pg_current_xact_id()::text);
  ELSIF previous.backend_pid<>pg_backend_pid() OR previous.xid<>pg_current_xact_id()::text THEN RAISE EXCEPTION 'FROZEN_EVENT204_TRANSACTION'; END IF;
 END $start$;
 CREATE FUNCTION ${schema}.observe_end() RETURNS event_trigger LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog,pg_temp AS $end$
 DECLARE event_row record; ctl ${schema}.control; command text; BEGIN ${binding}
  IF NOT EXISTS(SELECT FROM ${schema}.events WHERE ordinal=0 AND backend_pid=pg_backend_pid() AND xid=pg_current_xact_id()::text) THEN RAISE EXCEPTION 'FROZEN_EVENT204_TRANSACTION'; END IF;
  IF NOT EXISTS(SELECT FROM ${schema}.events WHERE ordinal=1) THEN
   IF EXISTS(SELECT FROM pg_event_trigger_ddl_commands() d WHERE d.command_tag='ALTER TABLE' AND d.classid='pg_class'::regclass AND d.objid=${stage===204?archive[0]:version[0]}::oid AND d.objsubid=0 AND d.schema_name='public' AND NOT d.in_extension)
   THEN INSERT INTO ${schema}.events VALUES(1,pg_backend_pid(),pg_current_xact_id()::text); END IF; RETURN;
  END IF;
  IF EXISTS(SELECT FROM ${schema}.events WHERE ordinal=2) THEN RETURN; END IF;
  SELECT p.oid,p.prosrc,p.proowner INTO event_row FROM pg_event_trigger_ddl_commands() d JOIN pg_proc p ON d.classid='pg_proc'::regclass AND p.oid=d.objid
   WHERE d.command_tag='${anchorTag}' AND d.schema_name='public' AND d.objsubid=0 AND NOT d.in_extension AND p.oid=to_regprocedure('${anchorSignature}');
  IF NOT FOUND THEN RETURN; END IF;
  IF event_row.proowner<>${identity.ownerOid}::oid OR encode(sha256(convert_to(event_row.prosrc,'UTF8')),'hex')<>'${anchorHash}' THEN RAISE EXCEPTION 'FROZEN_EVENT204_ANCHOR'; END IF;
  ctl.actor_oid:=${identity.ownerOid}::oid;ctl.installer_oid:=${identity.ownerOid}::oid;ctl.namespace_oid:=to_regnamespace('public');ctl.application_oid:=${record.closure.appOid}::oid;
  ctl.file_caller_setting:='${fileList}';ctl.archive_oid:=${archive[0]}::oid;ctl.version_oid:=${version[0]}::oid;
  ${restrictNewTable}
  FOREACH command IN ARRAY ${schema}.caller_acl_commands(${stage},ctl) LOOP EXECUTE command; END LOOP; ${guards.after}
  INSERT INTO ${schema}.events VALUES(2,pg_backend_pid(),pg_current_xact_id()::text);
 END $end$;
 REVOKE ALL ON FUNCTION ${schema}.observe_start(),${schema}.observe_end() FROM PUBLIC; COMMIT;`;
 const hashes={};for(const key of ['start','end']){const marker='$'+key+'$',parts=setup.split(marker);if(parts.length!==3)throw Error('FROZEN_EVENT203_SOURCE');hashes[key]=createHash('sha256').update(parts[1]).digest('hex');}
 const cleanup=`BEGIN; SET LOCAL search_path=pg_catalog,pg_temp;
 DO $cleanup$ BEGIN IF current_user IS DISTINCT FROM session_user OR current_user::regrole::oid<>${identity.ownerOid}::oid OR
  (SELECT oid FROM pg_database WHERE datname=current_database())<>${identity.databaseOid}::oid OR
  EXISTS(SELECT FROM pg_event_trigger WHERE evtname IN ('${schema}_start','${schema}_end')) OR
  (SELECT count(*) FROM ${schema}.events)<>3 OR (SELECT count(DISTINCT backend_pid) FROM ${schema}.events)<>1 OR
  (SELECT count(DISTINCT xid) FROM ${schema}.events)<>1 THEN RAISE EXCEPTION 'FROZEN_EVENT203_CLEANUP'; END IF; END $cleanup$;
 DROP FUNCTION ${schema}.observe_start(),${schema}.observe_end(),${schema}.caller_acl_commands(integer,${schema}.control);
 DROP TABLE ${schema}.events; DROP TYPE ${schema}.control; DROP SCHEMA ${schema}; COMMIT;`;
 return Object.freeze({setup,cleanup,functionHashes:Object.freeze(hashes)});
}
function renderSyntheticOwner204(proof,input){return renderSyntheticOwnerWindow(proof,{...input,stage:204});}
function renderSyntheticOwner205(proof,input){return renderSyntheticOwnerWindow(proof,{...input,stage:205});}
module.exports=Object.freeze({restrictNewArchiveTableDefaults,qualification203Sql,validateQualification203,registryGrant203Sql,relativeAclPreimage203Sql,relativeAclPreimageGuard203Sql,relativeAclDirect204GuardSql,relativeAclDirectGuardSql,issueSyntheticCaller203Proof,issueSyntheticCaller204Proof,renderSyntheticAcl203Guards,renderSyntheticCallerAclFunction,renderSyntheticEventAdmin203,renderSyntheticOwner204,renderSyntheticOwner205});
