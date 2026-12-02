BEGIN;

CREATE TABLE public.jg_signed_settlement_attachment_witness_key (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  "key" bytea NOT NULL CHECK (pg_catalog.octet_length("key") = 32)
);
REVOKE ALL ON TABLE public.jg_signed_settlement_attachment_witness_key FROM PUBLIC;

-- A pre-existing owner default may grant the bound application SELECT on new
-- tables. This private binding must retain the original owner-only ACL.
DO $binding_inherited_acl$
DECLARE app_oid oid; app_name name; owner_oid oid := current_user::regrole::oid;
BEGIN
  SELECT u."applicationRoleOid",r.rolname INTO STRICT app_oid,app_name
  FROM public.jg_contract_direct_upward_closure_v2 u
  JOIN public.jg_contract_direct_pending_binding_v1 p ON p."applicationRoleOid"=u."applicationRoleOid"
    AND p."anchorOwnerOid"=u."anchorOwnerOid" AND p."databaseOid"=u."databaseOid" AND p."protocolVersion"=1
  JOIN pg_catalog.pg_roles r ON r.oid=u."applicationRoleOid"
  JOIN pg_catalog.pg_database d ON d.oid=u."databaseOid" AND d.datname=current_database() AND d.datdba=owner_oid
  WHERE u."protocolVersion"=2 AND u."anchorOwnerOid"=owner_oid AND u."namespaceOid"=to_regnamespace('public')
    AND r.oid<>owner_oid AND r.rolcanlogin AND NOT(r.rolsuper OR r.rolcreatedb OR r.rolcreaterole OR r.rolreplication OR r.rolbypassrls);
  IF EXISTS(SELECT 1 FROM pg_catalog.pg_class c CROSS JOIN LATERAL pg_catalog.aclexplode(coalesce(c.relacl,pg_catalog.acldefault('r',c.relowner))) a
    WHERE c.oid='public.jg_signed_settlement_attachment_witness_key'::regclass
      AND (c.relowner<>owner_oid OR a.grantor<>owner_oid OR a.is_grantable OR (a.grantee<>owner_oid AND NOT(a.grantee=app_oid AND a.privilege_type='SELECT'))))
    OR (pg_catalog.has_table_privilege(app_oid,'public.jg_signed_settlement_attachment_witness_key','SELECT') AND NOT EXISTS(
      SELECT 1 FROM pg_catalog.pg_default_acl d CROSS JOIN LATERAL pg_catalog.aclexplode(d.defaclacl) a
      WHERE d.defaclrole=owner_oid AND d.defaclobjtype='r' AND d.defaclnamespace IN (0,to_regnamespace('public'))
        AND a.grantor=owner_oid AND a.grantee=app_oid AND a.privilege_type='SELECT' AND NOT a.is_grantable)) THEN
    RAISE EXCEPTION 'SETTLEMENT_KEY_INHERITED_ACL' USING ERRCODE='55000';
  END IF;
  EXECUTE pg_catalog.format('REVOKE SELECT ON TABLE public.jg_signed_settlement_attachment_witness_key FROM %I',app_name);
  IF pg_catalog.has_table_privilege(app_oid,'public.jg_signed_settlement_attachment_witness_key','SELECT') THEN
    RAISE EXCEPTION 'SETTLEMENT_KEY_INHERITED_ACL' USING ERRCODE='55000';
  END IF;
END $binding_inherited_acl$;

-- The application receives only the fields shown in the attachment dialog.
CREATE FUNCTION public.jg_read_signed_settlement_attachment_metadata_v1(
  p_project text, p_settlement text, p_file text, p_actor text, p_expiry text, p_proof text
)
RETURNS TABLE ("fileId" text, "originalName" text, "mimeType" text)
LANGUAGE plpgsql VOLATILE STRICT SECURITY DEFINER
SET search_path = pg_catalog, pg_temp AS $read$
DECLARE
  key_bytes bytea;
  payload text;
  now_seconds bigint := floor(extract(epoch FROM clock_timestamp()))::bigint;
BEGIN
  IF current_setting('session_replication_role') <> 'origin'
    OR p_expiry !~ '^[0-9]{10}$' OR p_proof !~ '^[0-9a-f]{64}$' THEN
    RAISE EXCEPTION 'SIGNED_SETTLEMENT_ATTACHMENT_WITNESS_INVALID' USING ERRCODE = '42501';
  END IF;
  IF p_expiry::bigint NOT BETWEEN now_seconds AND now_seconds + 30 THEN
    RAISE EXCEPTION 'SIGNED_SETTLEMENT_ATTACHMENT_WITNESS_EXPIRED' USING ERRCODE = '42501';
  END IF;
  SELECT "key" INTO key_bytes FROM public.jg_signed_settlement_attachment_witness_key WHERE singleton;
  SELECT string_agg(encode(convert_to(value, 'UTF8'), 'hex'), ':' ORDER BY ordinal)
  INTO payload
  FROM unnest(ARRAY[
    'signed_settlement_attachment_metadata_v1', current_database()::text, session_user::text,
    pg_current_xact_id()::text, pg_backend_pid()::text, p_expiry, p_project, p_settlement, p_file, p_actor
  ]) WITH ORDINALITY fields(value, ordinal);
  IF key_bytes IS NULL OR encode(public.hmac(convert_to(payload, 'UTF8'), key_bytes, 'sha256'), 'hex') IS DISTINCT FROM p_proof THEN
    RAISE EXCEPTION 'SIGNED_SETTLEMENT_ATTACHMENT_WITNESS_MISMATCH' USING ERRCODE = '42501';
  END IF;

  RETURN QUERY
    SELECT f.id, f."originalName", f."mimeType"
    FROM public."SignedContractSettlement" s
    JOIN public."SignedContractSettlementAttachment" a ON a."settlementId"=s.id
    JOIN public."FileObject" f ON f.id=a."fileId"
    JOIN public."Project" project ON project.id=s."projectId" AND project."isActive"
    JOIN public."User" actor ON actor.id=p_actor AND actor."isActive"
    WHERE s.id=p_settlement AND project.id=p_project AND f.id=p_file
      AND f."uploadedByUserId"=s."ownerUserId" AND f."storageStatus"='active'
      AND f."contentSha256"=a.sha256 AND f."supersedesFileObjectId" IS NULL
      AND f."mimeType" IN ('application/pdf','image/jpeg','image/png')
      AND starts_with(f."objectKey", 'uploads/signed-contract-settlement/'
        || encode(sha256(convert_to(project.id, 'UTF8')), 'hex') || '/')
      AND (
        EXISTS (
          SELECT FROM public."UserPosition" up JOIN public."Position" pos ON pos.id=up."positionId"
          WHERE up."userId"=actor.id AND (up."projectId" IS NULL OR up."projectId"=project.id)
            AND (pos.key='contract_director' OR (pos.key='contract_staff' AND (s."ownerUserId"=actor.id OR s.state='confirmed')))
          FOR SHARE OF up,pos
        ) OR EXISTS (
          SELECT FROM public."ProjectMember" member WHERE member."userId"=actor.id AND member."projectId"=project.id
            AND (member."positionKey"='contract_director' OR (member."positionKey"='contract_staff' AND (s."ownerUserId"=actor.id OR s.state='confirmed')))
          FOR SHARE OF member
        )
      )
    FOR SHARE OF s,a,f,project,actor;
END;
$read$;

REVOKE ALL ON FUNCTION public.jg_read_signed_settlement_attachment_metadata_v1(text,text,text,text,text,text) FROM PUBLIC;

COMMIT;
