-- Registered payment voucher runtime: preserve the database closure and validate the authenticated backend caller.
BEGIN;
SET LOCAL search_path=pg_catalog,pg_temp;
DO $preimage$
BEGIN
 IF current_user IS DISTINCT FROM session_user OR current_setting('session_replication_role')<>'origin'
   OR NOT EXISTS(SELECT 1 FROM pg_database d WHERE d.datname=current_database() AND d.datdba=current_user::regrole::oid)
   OR inet_client_addr() IS DISTINCT FROM '127.0.0.1'::inet OR inet_server_addr() IS DISTINCT FROM '127.0.0.1'::inet
   OR NOT EXISTS(SELECT 1 FROM pg_stat_ssl WHERE pid=pg_backend_pid() AND ssl)
   OR EXISTS(SELECT 1 FROM (VALUES ('public.jg_check_registered_payment_voucher_binding_v1(text,text,text)','fb6eae7151e69fa1742039f9633db994c3e66d558175bbd1ab9e5015bfb58bde'),('public.jg_read_registered_payment_voucher_binding_v1(text,text,text)','57d394ea66ab184740cb085f24cba133111c1f853ab07a168c108cba5445db82'),('public.jg_enforce_exclusive_file_business_binding()','30d0ba55bb974923629f652d55b12ddfe53735a6bebaa69132b1ae0044ad467c'),('public.jg_require_contract_direct_upward_source_v2()','cba2d8861a71bc7052083220abf2b99324873b76c4dccd6f0e5e06fccd66bdd4'),('public.jg_upward_archive_catalog_projection_v2()','cb1360f08667e0d3ea1b31ea300d1a89742151f937eb797853eadcd6ab0159a6'),('public.jg_upward_direct_archive_admission_v1()','1f41c32ddd9e84f214e89db2fd216775c49721a04485b79675ea605e6aadd9e9'),('public.jg_project_owner_settlement_voucher_bound(text)','fdeab4bf7fe58fc59edc88ed38ce5b2950b3f8ce049983d8b3521f219ec8da14')) e(signature,digest) WHERE NOT EXISTS(
      SELECT 1 FROM pg_proc p WHERE p.oid=to_regprocedure(e.signature) AND p.proowner=current_user::regrole::oid
       AND p.pronamespace=to_regnamespace('public') AND encode(sha256(convert_to(p.prosrc,'UTF8')),'hex')=e.digest))
   OR EXISTS(SELECT 1 FROM pg_proc p CROSS JOIN public.jg_contract_direct_upward_closure_v2 c
      CROSS JOIN LATERAL aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) acl
      WHERE c."protocolVersion"=2 AND p.oid IN (to_regprocedure('public.jg_check_registered_payment_voucher_binding_v1(text,text,text)'),
       to_regprocedure('public.jg_read_registered_payment_voucher_binding_v1(text,text,text)'))
       AND (acl.grantor<>p.proowner OR acl.grantee NOT IN (p.proowner,c."applicationRoleOid") OR acl.privilege_type<>'EXECUTE' OR acl.is_grantable))
   OR NOT EXISTS(SELECT 1 FROM pg_proc p JOIN pg_roles admin ON admin.oid=p.proowner
      CROSS JOIN public.jg_contract_direct_upward_closure_v2 c
      WHERE p.oid=to_regprocedure('public.jg_registered_voucher_session_tls_v2()')
       AND c."protocolVersion"=2 AND c."anchorOwnerOid"=current_user::regrole::oid
       AND admin.oid=10 AND admin.rolsuper AND p.prosecdef AND p.prokind='f'
       AND NOT(p.proisstrict OR p.proretset OR p.proleakproof) AND p.provolatile='s' AND p.proparallel='u'
       AND p.prorettype='pg_catalog.bool'::regtype AND p.pronargs=0 AND p.pronargdefaults=0 AND p.prosupport=0
       AND p.proconfig=ARRAY['search_path=pg_catalog, pg_temp']
       AND encode(sha256(convert_to(p.prosrc,'UTF8')),'hex')='4ef50377c073d291d110d3f22067ccc96c965f24c5419809168ae8c1f7dc1d6a'
       AND (SELECT count(*)=3 AND bool_and(a.grantor=p.proowner AND a.grantee IN(p.proowner,c."anchorOwnerOid",c."applicationRoleOid") AND a.privilege_type='EXECUTE' AND NOT a.is_grantable) FROM aclexplode(p.proacl) a)) THEN
   RAISE EXCEPTION 'REGISTERED_VOUCHER_RUNTIME_PREIMAGE' USING ERRCODE='55000';
 END IF;
END $preimage$;
CREATE OR REPLACE FUNCTION public.jg_check_registered_payment_voucher_binding_v1(p_execution text, p_file text, p_actor text)
 RETURNS boolean
 LANGUAGE plpgsql
 STRICT SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$DECLARE bound_file text;
BEGIN
  IF pg_trigger_depth() NOT IN (0,1) OR current_setting('session_replication_role')<>'origin'
    OR inet_client_addr() IS DISTINCT FROM '127.0.0.1'::inet
    OR inet_server_addr() IS DISTINCT FROM '127.0.0.1'::inet
    OR NOT EXISTS(SELECT 1 FROM public.jg_contract_direct_upward_closure_v2 c JOIN pg_database d ON d.oid=c."databaseOid"
      WHERE c."protocolVersion"=2 AND d.datname=current_database() AND d.datdba=c."anchorOwnerOid"
        AND c."applicationRoleOid"=session_user::regrole::oid)
    OR has_function_privilege(session_user::regrole,'public.jg_project_owner_settlement_voucher_bound(text)','EXECUTE')
    OR NOT public.jg_registered_voucher_session_tls_v2() THEN
    RAISE EXCEPTION 'REGISTERED_PAYMENT_VOUCHER_SCOPE' USING ERRCODE='42501';
  END IF;
  PERFORM 1 FROM public."PaymentExecution" e
  JOIN public."RegisteredPaymentFunding" funding ON funding."executionId"=e.id
  JOIN public."PaymentRequest" payment ON payment.id=e."paymentRequestId" AND payment."paymentSubjectType"='our_company'
  JOIN public."User" actor ON actor.id=p_actor AND actor."isActive"
  WHERE e.id=p_execution AND e."voucherFileId" IS NULL
    AND EXISTS (SELECT 1 FROM public."UserPosition" up JOIN public."Position" pos ON pos.id=up."positionId"
      WHERE up."userId"=actor.id AND up."projectId" IS NULL AND pos.key IN ('finance_staff','finance_director','comprehensive_director'))
    AND NOT EXISTS(SELECT 1 FROM public."RegisteredPaymentVoucher" v WHERE v."executionId"=e.id)
  FOR UPDATE OF e NOWAIT;
  IF NOT FOUND THEN RAISE EXCEPTION 'REGISTERED_PAYMENT_VOUCHER_BINDING' USING ERRCODE='55000'; END IF;
  IF NOT pg_try_advisory_xact_lock(190731,13) THEN RAISE EXCEPTION 'REGISTERED_PAYMENT_VOUCHER_BUSY' USING ERRCODE='55P03'; END IF;
  SELECT f.id INTO STRICT bound_file FROM public."FileObject" f
  WHERE f.id=p_file AND f."uploadedByUserId"=p_actor AND f."storageStatus"='active'
    AND f."purgeReceiptId" IS NULL AND f."supersedesFileObjectId" IS NULL
    AND f."contentSha256" ~ '^[a-f0-9]{64}$' AND f."sizeBytes">0 AND f."mimeType" IS NOT NULL
  FOR UPDATE OF f NOWAIT;
  RETURN public.jg_project_owner_settlement_voucher_bound(bound_file);
EXCEPTION WHEN no_data_found OR too_many_rows THEN
  RAISE EXCEPTION 'REGISTERED_PAYMENT_VOUCHER_BINDING' USING ERRCODE='55000';
END;
$function$
;
CREATE OR REPLACE FUNCTION public.jg_read_registered_payment_voucher_binding_v1(p_execution text, p_file text, p_actor text)
 RETURNS boolean
 LANGUAGE plpgsql
 STABLE STRICT SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$DECLARE bound_file text;
BEGIN
  IF pg_trigger_depth()<>0 OR current_setting('session_replication_role')<>'origin'
    OR inet_client_addr() IS DISTINCT FROM '127.0.0.1'::inet
    OR inet_server_addr() IS DISTINCT FROM '127.0.0.1'::inet
    OR NOT EXISTS(SELECT 1 FROM public.jg_contract_direct_upward_closure_v2 c JOIN pg_database d ON d.oid=c."databaseOid"
      WHERE c."protocolVersion"=2 AND d.datname=current_database() AND d.datdba=c."anchorOwnerOid"
        AND c."applicationRoleOid"=session_user::regrole::oid)
    OR has_function_privilege(session_user::regrole,'public.jg_project_owner_settlement_voucher_bound(text)','EXECUTE')
    OR NOT public.jg_registered_voucher_session_tls_v2() THEN
    RAISE EXCEPTION 'REGISTERED_PAYMENT_VOUCHER_READ_SCOPE' USING ERRCODE='42501';
  END IF;
  SELECT f.id INTO STRICT bound_file
  FROM public."PaymentExecution" e
  JOIN public."RegisteredPaymentFunding" funding ON funding."executionId"=e.id
  JOIN public."PaymentRequest" payment ON payment.id=e."paymentRequestId" AND payment."paymentSubjectType"='our_company'
  JOIN public."User" actor ON actor.id=p_actor AND actor."isActive"
  JOIN public."RegisteredPaymentVoucher" voucher ON voucher."executionId"=e.id AND voucher."fileId"=p_file
  JOIN public."FileObject" f ON f.id=voucher."fileId" AND f."uploadedByUserId"=voucher."uploadedByUserId"
    AND f."storageStatus"='active' AND f."purgeReceiptId" IS NULL AND f."supersedesFileObjectId" IS NULL
    AND f."contentSha256"=voucher."contentSha256"
  WHERE e.id=p_execution AND e."voucherFileId" IS NULL;
  RETURN public.jg_project_owner_settlement_voucher_bound(bound_file);
EXCEPTION WHEN no_data_found OR too_many_rows THEN
  RAISE EXCEPTION 'REGISTERED_PAYMENT_VOUCHER_READ_BINDING' USING ERRCODE='55000';
END;
$function$
;
CREATE OR REPLACE FUNCTION public.jg_enforce_exclusive_file_business_binding()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
DECLARE
  candidate_file_id TEXT;
  previous_file_id TEXT;
  current_binding RECORD;
  binding_exists BOOLEAN;
  current_is_exclusive BOOLEAN := TG_ARGV[1]::BOOLEAN;
  previous_is_exclusive BOOLEAN := TG_ARGV[1]::BOOLEAN;
BEGIN
  candidate_file_id := NULLIF(
    BTRIM(to_jsonb(NEW) ->> TG_ARGV[0]),
    ''
  );
  IF candidate_file_id IS NULL THEN
    RETURN NEW;
  END IF;

  IF TG_TABLE_NAME = 'ContractTakeoverCorrection' THEN
    current_is_exclusive :=
      NEW."correctionType" = 'company_entity'
      OR NEW."schemaVersion" = 2;
    IF TG_OP = 'UPDATE' THEN
      previous_is_exclusive :=
        OLD."correctionType" = 'company_entity'
        OR OLD."schemaVersion" = 2;
      IF previous_is_exclusive AND NOT current_is_exclusive THEN
        RAISE EXCEPTION '历史更正附件绑定类型不能变更'
          USING ERRCODE = '23514';
      END IF;
    END IF;
  END IF;

  IF TG_OP = 'UPDATE' THEN
    previous_file_id := NULLIF(
      BTRIM(to_jsonb(OLD) ->> TG_ARGV[0]),
      ''
    );
    IF previous_file_id IS NOT DISTINCT FROM candidate_file_id
       AND previous_is_exclusive = current_is_exclusive THEN
      RETURN NEW;
    END IF;
  END IF;

  PERFORM pg_advisory_xact_lock(190731, 13);

  IF current_is_exclusive THEN
    IF TG_TABLE_NAME = 'SpotProcurementReceiptPhoto'
       AND NULLIF(BTRIM(to_jsonb(NEW) ->> 'originalFileId'), '')
           IS NOT DISTINCT FROM
           NULLIF(BTRIM(to_jsonb(NEW) ->> 'watermarkedFileId'), '') THEN
      RAISE EXCEPTION '该文件已绑定其他业务记录，不能重复使用'
        USING
          ERRCODE = '23505',
          CONSTRAINT = 'exclusive_file_business_binding_guard';
    END IF;

    FOR current_binding IN
      SELECT * FROM jg_file_business_collision_columns()
    LOOP
      IF TG_TABLE_NAME = 'ContractTakeoverCorrection'
         AND current_binding."tableName" = 'ContractTakeoverCorrection'
         AND current_binding."columnName" = 'attachmentFileId' THEN
        SELECT EXISTS (
          SELECT 1
          FROM "ContractTakeoverCorrection"
          WHERE "attachmentFileId" = candidate_file_id
            AND "id" <> NEW."id"
        )
        INTO binding_exists;
      ELSIF current_binding."tableName" = 'ProjectOwnerSettlementEntry'
        AND current_binding."columnName" = 'voucherFileId' THEN
        IF TG_TABLE_SCHEMA='public' AND TG_TABLE_NAME='ContractArchiveEvidenceFile' AND TG_OP='INSERT'
          AND current_user=session_user AND current_user::text ~ '^jg_fixture_app_[a-f0-9]{24}$'
          AND pg_catalog.has_function_privilege(current_user,'public.jg_check_normal_archive_voucher_v1(text,text,text)','EXECUTE') THEN
          binding_exists := public.jg_check_normal_archive_voucher_v1(NEW."contractVersionId",candidate_file_id,NEW."archiveFileId");
        ELSIF TG_TABLE_SCHEMA='public' AND TG_TABLE_NAME='ContractDraftAttachment'
          AND TG_OP IN ('INSERT','UPDATE') AND to_jsonb(NEW)->>'slotKey'='direct_signed_originals_v1'
          AND current_user=session_user AND current_user::text ~ '^jg_fixture_app_[a-f0-9]{24}$'
          AND pg_catalog.has_function_privilege(current_user,'public.jg_check_a08_direct_original_voucher_v1(text,text)','EXECUTE') THEN
          binding_exists := public.jg_check_a08_direct_original_voucher_v1(NEW."contractVersionId",candidate_file_id);
        ELSIF TG_RELID='public."RegisteredPaymentVoucher"'::regclass AND TG_OP='INSERT'
          AND current_user=session_user
          AND pg_catalog.has_function_privilege(current_user,'public.jg_check_registered_payment_voucher_binding_v1(text,text,text)','EXECUTE') THEN
          binding_exists := public.jg_check_registered_payment_voucher_binding_v1(NEW."executionId",candidate_file_id,NEW."uploadedByUserId");
        ELSIF TG_RELID='public."ContractDraftAttachment"'::regclass AND TG_OP IN ('INSERT','UPDATE')
          AND to_jsonb(NEW)->>'slotKey'='direct_signed_originals_v1'
          AND current_user=session_user AND current_user::text ~ '^jg_fixture_app_[a-f0-9]{24}$'
          AND pg_catalog.has_function_privilege(current_user,'public.jg_check_a08_outside_original_pair_v1(text,text,text,integer)','EXECUTE') THEN
          binding_exists := public.jg_check_a08_outside_original_pair_v1(
            NEW."contractVersionId",candidate_file_id,NEW."createdByUserId",NEW."displayOrder");
        ELSIF TG_RELID='public."ContractArchiveEvidenceFile"'::regclass AND TG_OP='INSERT'
          AND current_user IS DISTINCT FROM session_user
          AND NULLIF(current_setting('app.jg_outside_archive_ordered_evidence',true),'') IS NOT NULL
          AND pg_catalog.has_function_privilege(current_user,'public.jg_check_outside_archive_evidence_v1(text,text,text,integer,text,integer,text)','EXECUTE') THEN
          binding_exists := public.jg_check_outside_archive_evidence_v1(
            NEW."archiveFileId",NEW."contractVersionId",candidate_file_id,
            NEW."displayOrder",NEW."mimeType",NEW."sizeBytes",NEW."contentSha256");
        ELSE
          binding_exists := public.jg_project_owner_settlement_voucher_bound(candidate_file_id);
        END IF;
      ELSE
        EXECUTE format(
          'SELECT EXISTS (SELECT 1 FROM %I WHERE %I = $1)',
          current_binding."tableName",
          current_binding."columnName"
        )
        INTO binding_exists
        USING candidate_file_id;
      END IF;

      IF binding_exists THEN
        RAISE EXCEPTION '该文件已绑定其他业务记录，不能重复使用'
          USING
            ERRCODE = '23505',
            CONSTRAINT = 'exclusive_file_business_binding_guard';
      END IF;
    END LOOP;

    SELECT EXISTS (
      SELECT 1
      FROM "FileObject"
      WHERE (
          "id" = candidate_file_id
          AND "supersedesFileObjectId" IS NOT NULL
        )
        OR "supersedesFileObjectId" = candidate_file_id
    )
    INTO binding_exists;

    IF binding_exists THEN
      RAISE EXCEPTION '该文件已接入文件替换链，不能再绑定独占业务事实'
        USING
          ERRCODE = '23505',
          CONSTRAINT = 'exclusive_file_business_binding_guard';
    END IF;
  ELSIF jg_has_exclusive_file_business_binding(candidate_file_id) THEN
    RAISE EXCEPTION '该文件已绑定独占业务事实，不能再用于其他业务'
      USING
        ERRCODE = '23505',
        CONSTRAINT = 'exclusive_file_business_binding_guard';
  END IF;

  RETURN NEW;
END;
$function$
;
CREATE OR REPLACE FUNCTION public.jg_require_contract_direct_upward_source_v2()
 RETURNS text
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
DECLARE binding public.jg_contract_direct_upward_closure_v2%ROWTYPE; execution RECORD; issuer RECORD; outside RECORD;
  item JSONB; actual RECORD; expected JSONB; role_oid OID; allowed OID[]; result TEXT;
BEGIN
  SELECT b.* INTO STRICT binding FROM public.jg_contract_direct_upward_closure_v2 b
    JOIN pg_catalog.pg_database d ON d.oid=b."databaseOid" AND d.datname=current_database() AND d.datdba=b."anchorOwnerOid"
    WHERE b."protocolVersion"=2 AND b."recipeVersion"='contract-upward-direct-archive-v2/1'
      AND b."namespaceOid"=to_regnamespace('public') AND b."anchorOwnerOid"=current_user::regrole::oid;
  result:=encode(public.digest(convert_to(to_jsonb(binding)::text,'UTF8'),'sha256'),'hex');
  SELECT e.* INTO STRICT execution FROM public.jg_contract_direct_upward_execution_binding_v2 e
    WHERE e."protocolVersion"=2 AND e."databaseOid"=binding."databaseOid" AND e."namespaceOid"=binding."namespaceOid"
      AND e."anchorOwnerOid"=binding."anchorOwnerOid" AND e."applicationRoleOid"=binding."applicationRoleOid"
      AND e."runtimeSessionOid"=binding."runtimeSessionOid" AND e."issuerBindingOid"=binding."issuerBindingOid"
      AND e."issuerBindingSha256"=binding."issuerBindingSha256" AND e."sourceClosureSha256"=result;
  SELECT i.* INTO STRICT issuer FROM public.jg_contract_direct_upward_issuer_binding_v2 i
    WHERE i.tableoid=binding."issuerBindingOid" AND i."protocolVersion"=2 AND i."databaseOid"=binding."databaseOid"
      AND i."namespaceOid"=binding."namespaceOid" AND i."anchorOwnerOid"=binding."anchorOwnerOid"
      AND encode(public.digest(convert_to(to_jsonb(i)::text,'UTF8'),'sha256'),'hex')=binding."issuerBindingSha256";
  SELECT * INTO STRICT outside FROM public.jg_contract_direct_archive_intent_binding_v1 WHERE "protocolVersion"=1;
  allowed:=ARRAY[binding."applicationRoleOid",binding."runtimeSessionOid",issuer."issuerSessionOid",issuer."issuerOwnerOid"];
  IF NOT session_user::regrole::oid=ANY(allowed||ARRAY[outside."runtimeSessionOid",binding."anchorOwnerOid"])
    OR current_setting('session_replication_role')<>'origin'
    OR (SELECT count(DISTINCT id) FROM unnest(allowed||ARRAY[binding."anchorOwnerOid"]) id)<>5
    OR allowed[2:4] && ARRAY[outside."ordinaryApplicationRoleOid",outside."issuerSessionOid",outside."issuerOwnerOid",outside."runtimeSessionOid",outside."executorOwnerOid"]
    OR issuer."outsideBindingSha256" IS DISTINCT FROM encode(public.digest(convert_to(to_jsonb(outside)::text,'UTF8'),'sha256'),'hex') THEN
    RAISE EXCEPTION '对上后继连接与原角色绑定不匹配' USING ERRCODE='55000';
  END IF;
  FOREACH role_oid IN ARRAY allowed LOOP
    IF NOT EXISTS(SELECT 1 FROM pg_catalog.pg_roles r WHERE r.oid=role_oid
      AND r.rolcanlogin=(r.oid<>issuer."issuerOwnerOid")
      AND NOT(r.rolsuper OR r.rolcreaterole OR r.rolcreatedb OR r.rolreplication OR r.rolbypassrls)
      AND NOT has_schema_privilege(r.oid,binding."namespaceOid",'CREATE')
      AND NOT EXISTS(SELECT 1 FROM pg_catalog.pg_roles other WHERE other.oid<>r.oid
        AND (pg_has_role(r.oid,other.oid,'MEMBER') OR (NOT other.rolsuper AND other.oid<>binding."anchorOwnerOid" AND pg_has_role(other.oid,r.oid,'MEMBER'))))) THEN
      RAISE EXCEPTION '对上后继角色图已变化' USING ERRCODE='55000';
    END IF;
  END LOOP;
  IF 5<>(SELECT count(*) FROM pg_catalog.pg_class c WHERE c.oid IN (
      'public.jg_contract_direct_upward_closure_v2'::regclass,'public.jg_contract_direct_upward_execution_binding_v2'::regclass,
      'public.jg_contract_direct_upward_use_v2'::regclass,'public.jg_contract_direct_upward_issuer_binding_v2'::regclass,
      'public.jg_contract_direct_upward_intent_receipt_v2'::regclass)
      AND c.relowner=binding."anchorOwnerOid" AND c.relnamespace=binding."namespaceOid" AND c.relkind='r' AND c.relpersistence='p'
      AND NOT(c.relispartition OR c.relrowsecurity OR c.relforcerowsecurity)
      AND NOT EXISTS(SELECT 1 FROM pg_catalog.pg_inherits h WHERE h.inhrelid=c.oid OR h.inhparent=c.oid)
      AND NOT EXISTS(SELECT 1 FROM unnest(ARRAY[binding."applicationRoleOid",binding."runtimeSessionOid",issuer."issuerSessionOid"]) caller(id)
        WHERE has_table_privilege(caller.id,c.oid,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
          OR has_any_column_privilege(caller.id,c.oid,'SELECT,INSERT,UPDATE,REFERENCES'))) THEN
    RAISE EXCEPTION '对上登记技术凭据须保持私有不可改写' USING ERRCODE='55000';
  END IF;
  IF EXISTS(SELECT 1 FROM pg_catalog.pg_class relation_row CROSS JOIN LATERAL unnest(
      ARRAY[binding."runtimeSessionOid",issuer."issuerSessionOid",issuer."issuerOwnerOid"]) caller(id)
    WHERE relation_row.relnamespace=binding."namespaceOid" AND relation_row.relkind IN('r','p','v','m','f')
      AND (has_table_privilege(caller.id,relation_row.oid,'UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
        OR has_any_column_privilege(caller.id,relation_row.oid,'UPDATE,REFERENCES')
        OR ((has_table_privilege(caller.id,relation_row.oid,'SELECT') OR has_any_column_privilege(caller.id,relation_row.oid,'SELECT')) AND NOT(caller.id=issuer."issuerOwnerOid"
          AND relation_row.oid='public.jg_contract_direct_upward_issuer_binding_v2'::regclass))
        OR ((has_table_privilege(caller.id,relation_row.oid,'INSERT') OR has_any_column_privilege(caller.id,relation_row.oid,'INSERT')) AND NOT(caller.id=issuer."issuerOwnerOid"
          AND relation_row.oid='public.jg_contract_direct_upward_intent_receipt_v2'::regclass)))) THEN
    RAISE EXCEPTION '对上专用登录或发行所有者不得取得业务表权限' USING ERRCODE='55000';
  END IF;
  IF NOT has_table_privilege(issuer."issuerOwnerOid",'public.jg_contract_direct_upward_issuer_binding_v2','SELECT')
    OR NOT has_table_privilege(issuer."issuerOwnerOid",'public.jg_contract_direct_upward_intent_receipt_v2','INSERT')
    OR EXISTS(SELECT 1 FROM unnest(ARRAY[binding."runtimeSessionOid",issuer."issuerSessionOid",issuer."issuerOwnerOid"]) caller(id)
      WHERE has_function_privilege(caller.id,'public.jg_contract_upward_pending_read_v1(text,text)','EXECUTE')
        OR has_function_privilege(caller.id,'public.jg_contract_direct_archive_upward_intent_basis_v2(text,text,text,text,integer,text,text,jsonb)','EXECUTE')) THEN
    RAISE EXCEPTION '对上专用角色只能经固定发行桥接，不得直读业务来源' USING ERRCODE='55000';
  END IF;
  IF NOT EXISTS(SELECT 1 FROM pg_catalog.pg_proc p WHERE p.oid=to_regprocedure('public.jg_upward_archive_recipe_v2()')
    AND p.proowner=binding."anchorOwnerOid" AND p.pronamespace=binding."namespaceOid" AND p.prokind='f'
    AND NOT(p.prosecdef OR p.proretset OR p.proleakproof) AND p.provolatile='i' AND p.proparallel='u'
    AND p.prorettype='pg_catalog.jsonb'::regtype AND p.proconfig=ARRAY['search_path=pg_catalog, pg_temp']
    AND encode(public.digest(convert_to(p.prosrc,'UTF8'),'sha256'),'hex')='d14997577ec68a22102580e5b6a7e442946189184f822105068d252893ab0500') THEN
    RAISE EXCEPTION '对上登记有限源配方已变化' USING ERRCODE='55000';
  END IF;
  expected:=public.jg_upward_archive_recipe_v2();
  IF jsonb_array_length(binding."routines")<>jsonb_array_length(expected)
    OR (SELECT count(DISTINCT value->>'signature') FROM jsonb_array_elements(binding."routines"))<>jsonb_array_length(expected) THEN
    RAISE EXCEPTION '对上登记源码闭包不完整' USING ERRCODE='55000';
  END IF;
  FOR item IN SELECT value FROM jsonb_array_elements(binding."routines") LOOP
    SELECT p.*,to_jsonb(p)-'prosrc' AS metadata,l.lanname INTO STRICT actual FROM pg_catalog.pg_proc p
      JOIN pg_catalog.pg_language l ON l.oid=p.prolang WHERE p.oid=(item->>'oid')::oid;
    SELECT value INTO STRICT expected FROM jsonb_array_elements(public.jg_upward_archive_recipe_v2())
      WHERE value->>'signature'=item->>'signature';
    IF actual.oid IS DISTINCT FROM to_regprocedure(item->>'signature')::oid
      OR actual.proowner<>binding."anchorOwnerOid" OR actual.pronamespace<>binding."namespaceOid"
      OR actual.metadata IS DISTINCT FROM item->'metadata' OR actual.lanname IS DISTINCT FROM expected->>'language'
      OR actual.prokind<>'f' OR actual.proretset IS DISTINCT FROM (expected->>'returnsSet')::boolean OR actual.proleakproof OR actual.pronargdefaults<>0 OR actual.provariadic<>0
      OR actual.prorettype IS DISTINCT FROM to_regtype(expected->>'result')::oid
      OR actual.prosecdef IS DISTINCT FROM (expected->>'definer')::boolean
      OR actual.proisstrict IS DISTINCT FROM (expected->>'strict')::boolean
      OR actual.provolatile::text IS DISTINCT FROM expected->>'volatility' OR actual.proparallel<>'u'
      OR actual.proconfig IS DISTINCT FROM ARRAY[expected->>'path']
      OR encode(public.digest(convert_to(actual.prosrc,'UTF8'),'sha256'),'hex') IS DISTINCT FROM expected->>'sha256' THEN
      RAISE EXCEPTION '对上登记已绑定源码或元数据变化' USING ERRCODE='55000';
    END IF;
    IF expected ? 'callers' AND EXISTS(
      SELECT 1 FROM aclexplode(COALESCE(actual.proacl,acldefault('f',actual.proowner))) routine_acl
      WHERE routine_acl.grantor<>actual.proowner OR routine_acl.privilege_type<>'EXECUTE'
        OR routine_acl.grantee<>actual.proowner AND (routine_acl.is_grantable OR NOT EXISTS(
          SELECT 1 FROM jsonb_array_elements_text(expected->'callers') AS expected_callers(role_name)
          WHERE routine_acl.grantee=CASE expected_callers.role_name
            WHEN 'application' THEN binding."applicationRoleOid" WHEN 'runtime' THEN binding."runtimeSessionOid"
            WHEN 'issuer' THEN issuer."issuerSessionOid" WHEN 'issuer_owner' THEN issuer."issuerOwnerOid"
            WHEN 'outside_executor' THEN outside."executorOwnerOid" END))) THEN
      RAISE EXCEPTION '对上固定源码存在配方外执行权限' USING ERRCODE='55000';
    END IF;
  END LOOP;
  IF (SELECT array_agg(splice_rows.value->>'signature' ORDER BY splice_rows.value->>'signature' COLLATE "C") FROM jsonb_array_elements(binding."splices") AS splice_rows(value))
    IS DISTINCT FROM public.jg_upward_archive_splice_signatures_v2() THEN
    RAISE EXCEPTION '对上登记守卫闭包不完整或重复' USING ERRCODE='55000';
  END IF;
  FOR item IN SELECT value FROM jsonb_array_elements(binding."splices") LOOP
    SELECT p.*,to_jsonb(p)-'prosrc' AS metadata INTO STRICT actual FROM pg_catalog.pg_proc p
      WHERE p.oid=(item->>'oid')::oid AND p.oid=to_regprocedure(item->>'signature');
    SELECT value INTO STRICT expected FROM jsonb_array_elements(public.jg_upward_archive_splice_metadata_v2())
      WHERE value->>'signature'=item->>'signature';
    IF actual.metadata IS DISTINCT FROM item->'metadata' OR actual.prosecdef IS DISTINCT FROM (expected->>'definer')::boolean
      OR actual.proisstrict IS DISTINCT FROM (expected->>'strict')::boolean OR actual.provolatile::text IS DISTINCT FROM expected->>'volatility'
      OR actual.prorettype IS DISTINCT FROM to_regtype(expected->>'result')::oid OR actual.proconfig IS DISTINCT FROM ARRAY[expected->>'path']
      OR actual.prosrc IS DISTINCT FROM public.jg_upward_archive_transform_v2(item->>'signature',item->>'beforeBody') THEN
      RAISE EXCEPTION '对上登记精确后继与前态不一致' USING ERRCODE='55000';
    END IF;
  END LOOP;
  -- The three draft guards supplement the original sealed guard set.
  IF (SELECT count(*) FROM (VALUES
      ('public."Contract"'::regclass,'jg_project_scope_initial_contract_stable',27),
      ('public."ContractVersion"'::regclass,'jg_project_scope_initial_contract_version_stable',31),
      ('public."PaymentTermsVersion"'::regclass,'jg_project_scope_initial_contract_terms_stable',31)
    ) expected(relation_oid,trigger_name,trigger_type)
    JOIN pg_catalog.pg_trigger t ON t.tgrelid=expected.relation_oid AND t.tgname=expected.trigger_name
    JOIN pg_catalog.pg_proc f ON f.oid=t.tgfoid
    JOIN pg_catalog.pg_language l ON l.oid=f.prolang
    WHERE NOT t.tgisinternal AND t.tgconstraint=0 AND NOT t.tgdeferrable AND NOT t.tginitdeferred
      AND t.tgtype=expected.trigger_type AND t.tgenabled='O' AND t.tgnargs=0 AND t.tgattr=''::int2vector
      AND t.tgparentid=0 AND t.tgoldtable IS NULL AND t.tgnewtable IS NULL
      AND substring(pg_get_triggerdef(t.oid,true) FROM ' WHEN [(](.*)[)] EXECUTE FUNCTION [^()]+[(][)]$')
        IN ('SESSION_USER = ''project_business_scope_runtime''::name',
            'SESSION_USER = ''project_business_scope_runtime''::text',
            'SESSION_USER = ''project_business_scope_runtime''')
      AND f.oid=to_regprocedure('public.jg_guard_project_scope_initial_contract_footprint_v1()')
      AND f.proowner=binding."anchorOwnerOid" AND f.pronamespace=binding."namespaceOid"
      AND l.lanname='plpgsql' AND f.prosecdef AND f.prokind='f' AND f.provolatile='v' AND f.proparallel='u'
      AND f.prorettype='pg_catalog.trigger'::regtype AND f.pronargs=0 AND f.pronargdefaults=0
      AND NOT(f.proretset OR f.proisstrict OR f.proleakproof)
      AND f.proconfig=ARRAY['search_path=pg_catalog, pg_temp']
      AND encode(sha256(convert_to(f.prosrc,'UTF8')),'hex')='d2acc77ff836ab4e6b3573273d64c3191da92cd05a352549614e3d2d25c4d7a1'
      AND (SELECT count(*)=1 AND bool_and(a.grantee=f.proowner AND a.grantor=f.proowner
        AND a.privilege_type='EXECUTE' AND NOT a.is_grantable)
        FROM aclexplode(coalesce(f.proacl,acldefault('f',f.proowner))) a))<>3 THEN
    RAISE EXCEPTION 'PROJECT_SCOPE_DRAFT_ARCHIVE_TRIGGER_MANIFEST' USING ERRCODE='55000';
  END IF;
  IF NOT EXISTS(SELECT FROM pg_trigger t JOIN pg_proc f ON f.oid=t.tgfoid
    WHERE t.tgrelid='public."ContractDraftAttachment"'::regclass
      AND t.tgname='jg_a08_outside_original_pair_attachment_complete'
      AND t.tgtype=29 AND t.tgenabled='O' AND NOT t.tgisinternal
      AND t.tgconstraint<>0 AND t.tgdeferrable AND t.tginitdeferred
      AND t.tgqual IS NULL AND t.tgnargs=0 AND t.tgattr=''::int2vector
      AND t.tgparentid=0 AND t.tgoldtable IS NULL AND t.tgnewtable IS NULL
      AND f.oid=to_regprocedure('public.jg_confirm_a08_outside_original_pair_v1()')
      AND f.proowner=binding."anchorOwnerOid" AND f.pronamespace=binding."namespaceOid"
      AND f.prosecdef AND f.proconfig=ARRAY['search_path=pg_catalog, pg_temp']
      AND encode(sha256(convert_to(f.prosrc,'UTF8')),'hex')='98ee6ff313f930a2ca7bfb3e6a551c49ef493789328853e4fecf29c081c7f046'
      AND (SELECT count(*)=1 AND bool_and(a.grantor=f.proowner AND a.grantee=f.proowner
        AND a.privilege_type='EXECUTE' AND NOT a.is_grantable) FROM aclexplode(f.proacl) a)) THEN
    RAISE EXCEPTION 'A08_OUTSIDE_PAIR_ATTACHMENT_TRIGGER_MANIFEST' USING ERRCODE='55000';
  END IF;
  -- Admit only the two fixed signed-settlement hooks in addition to the sealed set.
  IF (SELECT count(*) FROM (VALUES
      ('FileObject_signed_settlement_retention', 19, '',
        $retention_when$old."objectKey" ~~ 'uploads/signed-contract-settlement/%'::text OR new."objectKey" ~~ 'uploads/signed-contract-settlement/%'::text$retention_when$,
        'public.jg_guard_signed_settlement_file_retention()', false,
        '078f598a7343d70b2742a19ed092183d280af21579668d08e3d1694bb074604f'),
      ('FileObject_signed_settlement_replacement_target', 23,
        (SELECT attnum::text FROM pg_catalog.pg_attribute
          WHERE attrelid='public."FileObject"'::regclass AND attname='supersedesFileObjectId' AND NOT attisdropped),
        $replacement_when$new."supersedesFileObjectId" IS NOT NULL$replacement_when$,
        'public.jg_guard_signed_settlement_replacement_target()', true,
        '1c2160e5528fcfe2cd824e6a85da80f441ee8ccd8caa4fb8473c21154c8ff03e')
    ) expected(trigger_name,trigger_type,trigger_columns,trigger_when,routine,definer,routine_sha)
    JOIN pg_catalog.pg_trigger t ON t.tgrelid='public."FileObject"'::regclass AND t.tgname=expected.trigger_name
    JOIN pg_catalog.pg_proc f ON f.oid=t.tgfoid
    JOIN pg_catalog.pg_language l ON l.oid=f.prolang
    WHERE NOT t.tgisinternal AND t.tgconstraint=0 AND t.tgconstrrelid=0 AND t.tgconstrindid=0
      AND NOT t.tgdeferrable AND NOT t.tginitdeferred AND t.tgparentid=0
      AND t.tgtype=expected.trigger_type AND t.tgenabled='O' AND t.tgnargs=0 AND t.tgargs=''::bytea
      AND t.tgattr::text=expected.trigger_columns AND t.tgoldtable IS NULL AND t.tgnewtable IS NULL
      AND substring(pg_catalog.pg_get_triggerdef(t.oid,true) FROM ' WHEN [(](.*)[)] EXECUTE FUNCTION [^()]+[(][)]$')
        =expected.trigger_when
      AND f.oid=pg_catalog.to_regprocedure(expected.routine)
      AND f.proowner=binding."anchorOwnerOid" AND f.pronamespace=binding."namespaceOid"
      AND l.lanname='plpgsql' AND f.prosecdef=expected.definer AND f.prokind='f'
      AND f.provolatile='v' AND f.proparallel='u' AND f.prorettype='pg_catalog.trigger'::regtype
      AND f.pronargs=0 AND f.pronargdefaults=0 AND f.provariadic=0 AND f.prosupport=0
      AND NOT(f.proretset OR f.proisstrict OR f.proleakproof)
      AND f.proconfig=ARRAY['search_path=pg_catalog, public']
      AND pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(f.prosrc,'UTF8')),'hex')=expected.routine_sha
      AND (SELECT count(*)=1
        AND bool_and(a.grantor=f.proowner AND a.privilege_type='EXECUTE' AND NOT a.is_grantable
          AND a.grantee=f.proowner)
        FROM pg_catalog.aclexplode(COALESCE(f.proacl,pg_catalog.acldefault('f',f.proowner))) a))<>2 THEN
    RAISE EXCEPTION 'SIGNED_SETTLEMENT_FILE_TRIGGER_MANIFEST' USING ERRCODE='55000';
  END IF;
  IF jsonb_array_length(binding."triggers")+6<>(SELECT count(*) FROM pg_catalog.pg_trigger t
    WHERE NOT t.tgisinternal AND t.tgrelid IN (
      'public."Contract"'::regclass,'public."ContractVersion"'::regclass,'public."Project"'::regclass,
      'public."PaymentTermsVersion"'::regclass,'public."ContractArchiveFile"'::regclass,
      'public."ContractArchiveEvidenceFile"'::regclass,'public."ContractDraftAttachment"'::regclass,'public."FileObject"'::regclass,
      'public.jg_contract_direct_upward_closure_v2'::regclass,'public.jg_contract_direct_upward_execution_binding_v2'::regclass,
      'public.jg_contract_direct_upward_use_v2'::regclass,'public.jg_contract_direct_upward_issuer_binding_v2'::regclass,
      'public.jg_contract_direct_upward_intent_receipt_v2'::regclass))
    OR (SELECT count(DISTINCT value->>'oid') FROM jsonb_array_elements(binding."triggers"))<>jsonb_array_length(binding."triggers")
    OR NOT (SELECT array_agg(value->'metadata'->>'tgname') FROM jsonb_array_elements(binding."triggers")) @> ARRAY[
      'jg_direct_pending_version_shape','jg_upward_pending_save_persistent_proof','jg_generated_upward_seal_version',
      'ContractArchiveFile_v2_immutable','ContractArchiveEvidenceFile_immutable','ContractArchiveFile_v2_complete',
      'ContractArchiveEvidenceFile_v2_complete','ContractArchiveFile_direct_complete_v1','ContractArchiveEvidenceFile_direct_complete_v1',
      'ContractArchiveFile_direct_generations_v1','ContractDraftAttachment_direct_archive_transfer_v1',
      'jg_direct_pending_file_retained','FileObject_contract_direct_archive_retention_v1'] THEN
    RAISE EXCEPTION '对上登记事务守卫集合不完整' USING ERRCODE='55000';
  END IF;
  FOR item IN SELECT value FROM jsonb_array_elements(binding."triggers") LOOP
    IF NOT EXISTS(SELECT 1 FROM pg_catalog.pg_trigger t JOIN pg_catalog.pg_proc p ON p.oid=t.tgfoid
      WHERE t.oid=(item->>'oid')::oid AND to_jsonb(t)=item->'metadata' AND t.tgenabled='O' AND NOT t.tgisinternal
        AND to_jsonb(p)-'prosrc'=item->'routineMetadata'
        AND (encode(public.digest(convert_to(p.prosrc,'UTF8'),'sha256'),'hex')=item->>'routineBodySha256'
          OR (t.tgname=ANY(ARRAY['jg_direct_pending_attachment_exclusive','jg_efb_17','jg_efb_4','jg_efb_contract_archive_v2_evidence','jg_efb_contract_draft_attachment'])
            AND p.oid=to_regprocedure('public.jg_enforce_exclusive_file_business_binding()')
            AND item->>'routineBodySha256'='e33a10adaef82631e34bc46708c1e91295ff75cc578c36592d59bd60959f2999'
            AND (encode(sha256(convert_to(p.prosrc,'UTF8')),'hex')='2525f5adb08dac1a782f8bb689c68fa2073f5b72c4cd13df26808fd4660e42b1' AND to_regprocedure('public.jg_check_normal_archive_voucher_v1(text,text,text)') IS NULL
              OR (encode(sha256(convert_to(p.prosrc,'UTF8')),'hex')='2743ad737af5f75986dd94508e6e0d8a998c8a78b3ce08f023db56b2e7324505' AND to_regprocedure('public.jg_check_a08_direct_original_voucher_v1(text,text)') IS NULL
              OR (((encode(sha256(convert_to(p.prosrc,'UTF8')),'hex')='c70ff547812539fabd41f9fb0dc65cbc79550992121cfd994a489895cb40fb8b') AND to_regprocedure('public.jg_check_a08_outside_original_pair_v1(text,text,text,integer)') IS NULL)
                OR (((encode(sha256(convert_to(p.prosrc,'UTF8')),'hex')='07f8e2f8755381eb12f7872828627d3a886afa8334d7ea40070f79d8acd9fd29' AND to_regprocedure('public.jg_check_outside_archive_evidence_v1(text,text,text,integer,text,integer,text)') IS NULL)
                  OR (encode(sha256(convert_to(p.prosrc,'UTF8')),'hex')='71cb4c01de9329c7ffbe5539b748e361cd2ecece656d8a0d5175a7bb5bb7c829'
                    AND EXISTS(SELECT FROM pg_proc check_evidence
                      WHERE check_evidence.oid=to_regprocedure('public.jg_check_outside_archive_evidence_v1(text,text,text,integer,text,integer,text)')
                        AND check_evidence.proowner=binding."anchorOwnerOid"
                        AND check_evidence.pronamespace=binding."namespaceOid"
                        AND check_evidence.prokind='f' AND check_evidence.prosecdef AND check_evidence.proisstrict
                        AND check_evidence.provolatile='v' AND check_evidence.proparallel='u'
                        AND NOT(check_evidence.proretset OR check_evidence.proleakproof)
                        AND check_evidence.prolang=(SELECT oid FROM pg_language WHERE lanname='plpgsql')
                        AND check_evidence.prorettype='pg_catalog.bool'::regtype AND check_evidence.pronargs=7
                        AND check_evidence.pronargdefaults=0
                        AND check_evidence.proconfig=ARRAY['search_path=pg_catalog, pg_temp']
                        AND encode(sha256(convert_to(check_evidence.prosrc,'UTF8')),'hex')='a750acd0ed0f370d90bb0106146185678c5eb60fa94e5cfdfa0794bf96ca1081'
                        AND (SELECT count(*)=2
                          AND count(*) FILTER(WHERE a.grantee=outside."executorOwnerOid" AND NOT a.is_grantable)=1
                          AND bool_and(a.grantor=check_evidence.proowner AND a.privilege_type='EXECUTE' AND NOT a.is_grantable
                            AND a.grantee IN(check_evidence.proowner,outside."executorOwnerOid"))
                          FROM aclexplode(check_evidence.proacl) a))))
                  AND EXISTS(SELECT FROM pg_proc pair JOIN pg_class cap
                    ON cap.oid=to_regclass('public.jg_a08_outside_original_pair_v1')
                    WHERE pair.oid=to_regprocedure('public.jg_check_a08_outside_original_pair_v1(text,text,text,integer)')
                      AND pair.proowner=binding."anchorOwnerOid" AND pair.pronamespace=binding."namespaceOid"
                      AND cap.relowner=pair.proowner AND cap.relnamespace=pair.pronamespace AND cap.relkind='r'
                      AND NOT (cap.relrowsecurity OR cap.relforcerowsecurity OR cap.relispartition)
                      AND NOT EXISTS(SELECT FROM aclexplode(coalesce(cap.relacl,acldefault('r',cap.relowner))) a
                        WHERE a.grantee<>cap.relowner OR a.grantor<>cap.relowner)
                      AND NOT EXISTS(SELECT FROM pg_attribute a WHERE a.attrelid=cap.oid AND a.attnum>0
                        AND NOT a.attisdropped AND a.attacl IS NOT NULL)
                      AND EXISTS(SELECT FROM pg_trigger t JOIN pg_proc completion ON completion.oid=t.tgfoid
                        WHERE t.tgrelid=cap.oid AND t.tgname='jg_a08_outside_original_pair_complete'
                          AND t.tgenabled='O' AND NOT t.tgisinternal AND t.tgdeferrable AND t.tginitdeferred
                          AND t.tgtype=17 AND t.tgconstraint<>0
                          AND t.tgnargs=0 AND t.tgattr=''::int2vector AND t.tgqual IS NOT NULL
                          AND t.tgparentid=0 AND t.tgoldtable IS NULL AND t.tgnewtable IS NULL
                          AND substring(pg_get_triggerdef(t.oid,true) FROM ' WHEN [(](.*)[)] EXECUTE FUNCTION [^()]+[(][)]$')
                            IN ('old.claim_xid IS NULL AND new.claim_xid IS NOT NULL',
                              '(old.claim_xid IS NULL) AND (new.claim_xid IS NOT NULL)')
                          AND t.tgfoid=to_regprocedure('public.jg_confirm_a08_outside_original_pair_v1()')
                          AND completion.proowner=pair.proowner AND completion.pronamespace=pair.pronamespace
                          AND completion.prosecdef AND completion.proconfig=ARRAY['search_path=pg_catalog, pg_temp']
                          AND encode(sha256(convert_to(completion.prosrc,'UTF8')),'hex')='98ee6ff313f930a2ca7bfb3e6a551c49ef493789328853e4fecf29c081c7f046'
                          AND (SELECT count(*)=1 AND bool_and(a.grantor=pair.proowner
                            AND a.grantee=pair.proowner AND a.privilege_type='EXECUTE' AND NOT a.is_grantable)
                            FROM aclexplode(completion.proacl) a))
                      AND pair.prosecdef AND pair.proisstrict AND pair.prokind='f' AND pair.provolatile='v'
                      AND pair.proparallel='u' AND NOT(pair.proleakproof OR pair.proretset)
                      AND pair.prolang=(SELECT oid FROM pg_language WHERE lanname='plpgsql')
                      AND pair.prorettype='pg_catalog.bool'::regtype AND pair.pronargs=4 AND pair.pronargdefaults=0
                      AND pair.proconfig=ARRAY['search_path=pg_catalog, pg_temp']
                      AND encode(sha256(convert_to(pair.prosrc,'UTF8')),'hex')='1e2a2c2eb9191178796cac4c10dad4f9c5a09403584fbe47d8e7be00a9b7f802'
                      AND (SELECT count(*) FILTER(WHERE a.grantee=pair.proowner)=1
                        AND bool_and(a.grantor=pair.proowner AND a.privilege_type='EXECUTE' AND NOT a.is_grantable
                          AND (a.grantee=pair.proowner OR EXISTS(SELECT FROM public.jg_a08_outside_original_pair_v1 s
                            WHERE s.singleton AND s.ordinary_role_oid=a.grantee AND a.grantee=binding."applicationRoleOid")))
                        FROM aclexplode(pair.proacl) a)))) AND EXISTS(SELECT FROM pg_proc h JOIN pg_language l ON l.oid=h.prolang
                  JOIN pg_class c ON c.oid=to_regclass('public.jg_registered_payment_voucher_check_binding_v1')
                  WHERE h.oid=to_regprocedure('public.jg_check_registered_payment_voucher_binding_v1(text,text,text)')
                    AND h.pronamespace=binding."namespaceOid" AND h.proowner=binding."anchorOwnerOid"
                    AND c.relowner=h.proowner AND c.relnamespace=h.pronamespace AND c.relkind='r'
                    AND NOT (c.relrowsecurity OR c.relforcerowsecurity OR c.relispartition)
                    AND NOT EXISTS(SELECT FROM aclexplode(coalesce(c.relacl,acldefault('r',c.relowner))) a
                      WHERE a.grantee<>c.relowner OR a.grantor<>c.relowner)
                    AND NOT EXISTS(SELECT FROM pg_attribute a WHERE a.attrelid=c.oid AND a.attnum>0
                      AND NOT a.attisdropped AND a.attacl IS NOT NULL)
                    AND h.prosecdef AND h.proisstrict AND h.prokind='f' AND h.provolatile='v' AND h.proparallel='u'
                    AND NOT (h.proleakproof OR h.proretset) AND l.lanname='plpgsql'
                    AND h.prorettype='pg_catalog.bool'::regtype AND h.pronargs=3 AND h.pronargdefaults=0
                    AND h.proargtypes='25 25 25'::oidvector AND h.proconfig=ARRAY['search_path=pg_catalog, pg_temp']
                    AND encode(sha256(convert_to(h.prosrc,'UTF8')),'hex')='b3e7b7a515ebc407feb5ed276c9b1ac29cd6a63b41f008fe238bebbe81828d52' AND EXISTS(SELECT 1 FROM pg_proc tls JOIN pg_roles admin ON admin.oid=tls.proowner WHERE tls.oid=to_regprocedure('public.jg_registered_voucher_session_tls_v2()') AND admin.rolsuper AND admin.oid=10 AND tls.prosecdef AND tls.prokind='f' AND NOT(tls.proisstrict OR tls.proretset OR tls.proleakproof) AND tls.provolatile='s' AND tls.proparallel='u' AND tls.prorettype='pg_catalog.bool'::regtype AND tls.pronargs=0 AND tls.pronargdefaults=0 AND tls.prosupport=0 AND tls.proconfig=ARRAY['search_path=pg_catalog, pg_temp'] AND encode(sha256(convert_to(tls.prosrc,'UTF8')),'hex')='4ef50377c073d291d110d3f22067ccc96c965f24c5419809168ae8c1f7dc1d6a' AND (SELECT count(*)=3 AND bool_and(a.grantor=tls.proowner AND a.grantee IN(tls.proowner,binding."anchorOwnerOid",binding."applicationRoleOid") AND a.privilege_type='EXECUTE' AND NOT a.is_grantable) FROM aclexplode(tls.proacl) a))
                    AND (SELECT count(*) FILTER(WHERE a.grantee=h.proowner)=1
                      AND bool_and(a.grantor=h.proowner AND a.privilege_type='EXECUTE' AND NOT a.is_grantable
                        AND (a.grantee=h.proowner OR a.grantee=binding."applicationRoleOid"))
                      FROM aclexplode(h.proacl) a))
                AND EXISTS(SELECT FROM pg_proc h JOIN pg_language l ON l.oid=h.prolang
                  JOIN pg_class c ON c.oid=to_regclass('public.jg_a08_direct_original_voucher_binding_v1')
                  WHERE h.oid=to_regprocedure('public.jg_check_a08_direct_original_voucher_v1(text,text)')
                    AND h.pronamespace=binding."namespaceOid" AND h.proowner=binding."anchorOwnerOid"
                    AND c.relowner=h.proowner AND c.relnamespace=h.pronamespace AND c.relkind='r'
                    AND NOT (c.relrowsecurity OR c.relforcerowsecurity OR c.relispartition)
                    AND NOT EXISTS(SELECT FROM aclexplode(coalesce(c.relacl,acldefault('r',c.relowner))) a
                      WHERE a.grantee<>c.relowner OR a.grantor<>c.relowner)
                    AND NOT EXISTS(SELECT FROM pg_attribute a WHERE a.attrelid=c.oid AND a.attnum>0
                      AND NOT a.attisdropped AND a.attacl IS NOT NULL)
                    AND h.prosecdef AND h.proisstrict AND h.prokind='f' AND h.provolatile='v' AND h.proparallel='u'
                    AND NOT(h.proleakproof OR h.proretset) AND l.lanname='plpgsql'
                    AND h.prorettype='pg_catalog.bool'::regtype AND h.pronargs=2 AND h.pronargdefaults=0
                    AND h.proargtypes='25 25'::oidvector AND h.proconfig=ARRAY['search_path=pg_catalog, pg_temp']
                    AND encode(sha256(convert_to(h.prosrc,'UTF8')),'hex')='d81674e3e0e51236d4927b11a3c90c59b1d385fd01044f0cde1604d05c115ab3'
                    AND (SELECT count(*) FILTER(WHERE a.grantee=h.proowner)=1
                      AND bool_and(a.grantor=h.proowner AND a.privilege_type='EXECUTE' AND NOT a.is_grantable
                        AND (a.grantee=h.proowner OR EXISTS(SELECT FROM public.jg_a08_direct_original_voucher_binding_v1 b
                          WHERE b.singleton AND b.ordinary_role_oid=a.grantee AND a.grantee=binding."applicationRoleOid")))
                      FROM aclexplode(h.proacl) a)))
                AND EXISTS(SELECT FROM pg_proc h JOIN pg_language language ON language.oid=h.prolang
                  WHERE h.oid=to_regprocedure('public.jg_check_normal_archive_voucher_v1(text,text,text)')
                    AND h.pronamespace=binding."namespaceOid" AND h.proowner=binding."anchorOwnerOid"
                    AND h.prosecdef AND h.prokind='f' AND h.provolatile='v' AND h.proparallel='u'
                    AND NOT(h.proisstrict OR h.proleakproof OR h.proretset) AND language.lanname='plpgsql'
                    AND h.prorettype='pg_catalog.bool'::regtype AND h.pronargs=3 AND h.pronargdefaults=1
                    AND h.proargtypes='25 25 25'::oidvector AND h.proconfig=ARRAY['search_path=pg_catalog, pg_temp']
                    AND encode(sha256(convert_to(h.prosrc,'UTF8')),'hex')='cca53e10d26887d7c6ad4314f1c35a159135696b39b8d73bb7ed8823bd85abbe'
                    AND (SELECT count(*) FILTER(WHERE a.grantee=h.proowner)=1
                      AND bool_and(a.grantor=h.proowner AND a.privilege_type='EXECUTE' AND NOT a.is_grantable
                        AND (a.grantee=h.proowner OR EXISTS(SELECT FROM public.jg_normal_generated_archive_activation_binding_v1 b
                          WHERE b.singleton AND b.ordinary_role_oid=a.grantee AND a.grantee=binding."applicationRoleOid")))
                      FROM aclexplode(h.proacl) a)))
            AND (SELECT count(*)=5 AND count(DISTINCT entry->'metadata'->>'tgname')=5
              AND bool_and(entry->'metadata'->>'tgname'=ANY(ARRAY['jg_direct_pending_attachment_exclusive','jg_efb_17','jg_efb_4','jg_efb_contract_archive_v2_evidence','jg_efb_contract_draft_attachment'])
                AND entry->>'routineBodySha256'='e33a10adaef82631e34bc46708c1e91295ff75cc578c36592d59bd60959f2999')
              FROM jsonb_array_elements(binding."triggers") entry
              WHERE (entry->'routineMetadata'->>'oid')::oid=p.oid))
          OR (t.tgrelid='public."ContractVersion"'::regclass AND p.proowner=binding."anchorOwnerOid"
            AND p.pronamespace=binding."namespaceOid" AND (
              (t.tgname='ContractVersion_require_active_participant'
                AND p.oid=to_regprocedure('public."requireActiveProjectParticipatingCompany"()')
                AND item->>'routineBodySha256'='ba713bc2f3d6c7faa9390f75fd9f459a7d2bd2791d62a39fa33a97b291f0ccfc'
                AND encode(sha256(convert_to(p.prosrc,'UTF8')),'hex')='1e5c1ae87f5227d928ce16e58d89334e60edfb3e3fcbb3648dd94893cc3daff6'
                AND EXISTS(SELECT 1 FROM pg_proc counterpart
                  WHERE counterpart.oid=to_regprocedure('public."lockProjectConstructionEnterpriseFromFormalFact"()')
                    AND encode(sha256(convert_to(counterpart.prosrc,'UTF8')),'hex') IN (
                      'c57288b55b9bac928d32850b0e3171d2089ab1b7f417eb85e7c1282b6d2d90ca',
                      'a2e4f66deffb69215b3be3301b361b4850c78b45f779b16c34f796179e0a126f',
                      '437dbc3b138068a70740aa9216b77d54a90e13f3b2c442f29e62abef2fb5ee4f')))
              OR (t.tgname='ContractVersion_lock_construction_enterprise'
                AND p.oid=to_regprocedure('public."lockProjectConstructionEnterpriseFromFormalFact"()')
                AND item->>'routineBodySha256'='e651e3554e2938ebaa2c07578e109b1ad049188d4984820fe3bc017ca1879839'
                AND EXISTS(SELECT 1 FROM pg_proc counterpart
                  WHERE counterpart.oid=to_regprocedure('public."requireActiveProjectParticipatingCompany"()')
                    AND encode(sha256(convert_to(counterpart.prosrc,'UTF8')),'hex')='1e5c1ae87f5227d928ce16e58d89334e60edfb3e3fcbb3648dd94893cc3daff6')
                AND (encode(sha256(convert_to(p.prosrc,'UTF8')),'hex')='c57288b55b9bac928d32850b0e3171d2089ab1b7f417eb85e7c1282b6d2d90ca'
                  OR ((encode(sha256(convert_to(p.prosrc,'UTF8')),'hex')='a2e4f66deffb69215b3be3301b361b4850c78b45f779b16c34f796179e0a126f' OR (encode(sha256(convert_to(p.prosrc,'UTF8')),'hex')='437dbc3b138068a70740aa9216b77d54a90e13f3b2c442f29e62abef2fb5ee4f'
                    AND EXISTS(SELECT 1 FROM pg_proc normal_lock
                      JOIN pg_language lang ON lang.oid=normal_lock.prolang AND lang.lanname='plpgsql'
                      WHERE normal_lock.oid=to_regprocedure('public.jg_lock_normal_generated_archive_assignment_v1(text)')
                        AND normal_lock.proowner=binding."anchorOwnerOid" AND normal_lock.pronamespace=binding."namespaceOid"
                        AND normal_lock.prokind='f' AND normal_lock.provolatile='v' AND normal_lock.proparallel='u'
                        AND normal_lock.prorettype='pg_catalog.void'::regtype AND normal_lock.prosecdef AND normal_lock.proisstrict
                        AND NOT(normal_lock.proretset OR normal_lock.proleakproof) AND normal_lock.pronargdefaults=0
                        AND normal_lock.provariadic=0 AND normal_lock.prosupport=0
                        AND normal_lock.proconfig=ARRAY['search_path=pg_catalog, pg_temp']
                        AND encode(sha256(convert_to(normal_lock.prosrc,'UTF8')),'hex')='49d8560d487e6ee6f3aafeb75ea1081c3bf6916f6ab1a88e08983487c9af5e16'
                        AND NOT EXISTS(SELECT 1 FROM aclexplode(normal_lock.proacl) acl
                          WHERE acl.grantor<>normal_lock.proowner OR acl.privilege_type<>'EXECUTE'
                            OR acl.grantee NOT IN(normal_lock.proowner,binding."applicationRoleOid")
                            OR acl.grantee<>normal_lock.proowner AND acl.is_grantable))))
                    AND EXISTS(SELECT 1 FROM pg_proc entry
                      WHERE entry.oid=to_regprocedure('public.jg_lock_direct_outside_non_operating_assignment_v1(text)')
                        AND entry.proowner=binding."anchorOwnerOid" AND entry.pronamespace=binding."namespaceOid"
                        AND entry.prosecdef AND entry.proisstrict AND entry.proconfig=ARRAY['search_path=pg_catalog, pg_temp']
                        AND encode(sha256(convert_to(entry.prosrc,'UTF8')),'hex')='22b310925d2630fb7408870030273fd3fd6c42ee0d507fb208cbefd750966af9'
                        AND (SELECT count(*)=2 AND count(*) FILTER(WHERE a.grantee=outside."executorOwnerOid" AND NOT a.is_grantable)=1
                          AND bool_and(a.grantor=entry.proowner AND a.privilege_type='EXECUTE'
                            AND a.grantee IN(entry.proowner,outside."executorOwnerOid"))
                          FROM aclexplode(entry.proacl) a))))))))
        AND (p.oid IS DISTINCT FROM to_regprocedure('public.jg_enforce_exclusive_file_business_binding()')
          OR (encode(sha256(convert_to(p.prosrc,'UTF8')),'hex')='e33a10adaef82631e34bc46708c1e91295ff75cc578c36592d59bd60959f2999'
            AND NOT EXISTS(SELECT 1 FROM public."_prisma_migrations"
              WHERE migration_name='20261118185000_project_owner_settlement_voucher_binding'))
          OR ((encode(sha256(convert_to(p.prosrc,'UTF8')),'hex')='2525f5adb08dac1a782f8bb689c68fa2073f5b72c4cd13df26808fd4660e42b1' AND to_regprocedure('public.jg_check_normal_archive_voucher_v1(text,text,text)') IS NULL
              OR (encode(sha256(convert_to(p.prosrc,'UTF8')),'hex')='2743ad737af5f75986dd94508e6e0d8a998c8a78b3ce08f023db56b2e7324505' AND to_regprocedure('public.jg_check_a08_direct_original_voucher_v1(text,text)') IS NULL
              OR (((encode(sha256(convert_to(p.prosrc,'UTF8')),'hex')='c70ff547812539fabd41f9fb0dc65cbc79550992121cfd994a489895cb40fb8b') AND to_regprocedure('public.jg_check_a08_outside_original_pair_v1(text,text,text,integer)') IS NULL)
                OR (((encode(sha256(convert_to(p.prosrc,'UTF8')),'hex')='07f8e2f8755381eb12f7872828627d3a886afa8334d7ea40070f79d8acd9fd29' AND to_regprocedure('public.jg_check_outside_archive_evidence_v1(text,text,text,integer,text,integer,text)') IS NULL)
                  OR (encode(sha256(convert_to(p.prosrc,'UTF8')),'hex')='71cb4c01de9329c7ffbe5539b748e361cd2ecece656d8a0d5175a7bb5bb7c829'
                    AND EXISTS(SELECT FROM pg_proc check_evidence
                      WHERE check_evidence.oid=to_regprocedure('public.jg_check_outside_archive_evidence_v1(text,text,text,integer,text,integer,text)')
                        AND check_evidence.proowner=binding."anchorOwnerOid"
                        AND check_evidence.pronamespace=binding."namespaceOid"
                        AND check_evidence.prokind='f' AND check_evidence.prosecdef AND check_evidence.proisstrict
                        AND check_evidence.provolatile='v' AND check_evidence.proparallel='u'
                        AND NOT(check_evidence.proretset OR check_evidence.proleakproof)
                        AND check_evidence.prolang=(SELECT oid FROM pg_language WHERE lanname='plpgsql')
                        AND check_evidence.prorettype='pg_catalog.bool'::regtype AND check_evidence.pronargs=7
                        AND check_evidence.pronargdefaults=0
                        AND check_evidence.proconfig=ARRAY['search_path=pg_catalog, pg_temp']
                        AND encode(sha256(convert_to(check_evidence.prosrc,'UTF8')),'hex')='a750acd0ed0f370d90bb0106146185678c5eb60fa94e5cfdfa0794bf96ca1081'
                        AND (SELECT count(*)=2
                          AND count(*) FILTER(WHERE a.grantee=outside."executorOwnerOid" AND NOT a.is_grantable)=1
                          AND bool_and(a.grantor=check_evidence.proowner AND a.privilege_type='EXECUTE' AND NOT a.is_grantable
                            AND a.grantee IN(check_evidence.proowner,outside."executorOwnerOid"))
                          FROM aclexplode(check_evidence.proacl) a))))
                  AND EXISTS(SELECT FROM pg_proc pair JOIN pg_class cap
                    ON cap.oid=to_regclass('public.jg_a08_outside_original_pair_v1')
                    WHERE pair.oid=to_regprocedure('public.jg_check_a08_outside_original_pair_v1(text,text,text,integer)')
                      AND pair.proowner=binding."anchorOwnerOid" AND pair.pronamespace=binding."namespaceOid"
                      AND cap.relowner=pair.proowner AND cap.relnamespace=pair.pronamespace AND cap.relkind='r'
                      AND NOT (cap.relrowsecurity OR cap.relforcerowsecurity OR cap.relispartition)
                      AND NOT EXISTS(SELECT FROM aclexplode(coalesce(cap.relacl,acldefault('r',cap.relowner))) a
                        WHERE a.grantee<>cap.relowner OR a.grantor<>cap.relowner)
                      AND NOT EXISTS(SELECT FROM pg_attribute a WHERE a.attrelid=cap.oid AND a.attnum>0
                        AND NOT a.attisdropped AND a.attacl IS NOT NULL)
                      AND EXISTS(SELECT FROM pg_trigger t JOIN pg_proc completion ON completion.oid=t.tgfoid
                        WHERE t.tgrelid=cap.oid AND t.tgname='jg_a08_outside_original_pair_complete'
                          AND t.tgenabled='O' AND NOT t.tgisinternal AND t.tgdeferrable AND t.tginitdeferred
                          AND t.tgtype=17 AND t.tgconstraint<>0
                          AND t.tgnargs=0 AND t.tgattr=''::int2vector AND t.tgqual IS NOT NULL
                          AND t.tgparentid=0 AND t.tgoldtable IS NULL AND t.tgnewtable IS NULL
                          AND substring(pg_get_triggerdef(t.oid,true) FROM ' WHEN [(](.*)[)] EXECUTE FUNCTION [^()]+[(][)]$')
                            IN ('old.claim_xid IS NULL AND new.claim_xid IS NOT NULL',
                              '(old.claim_xid IS NULL) AND (new.claim_xid IS NOT NULL)')
                          AND t.tgfoid=to_regprocedure('public.jg_confirm_a08_outside_original_pair_v1()')
                          AND completion.proowner=pair.proowner AND completion.pronamespace=pair.pronamespace
                          AND completion.prosecdef AND completion.proconfig=ARRAY['search_path=pg_catalog, pg_temp']
                          AND encode(sha256(convert_to(completion.prosrc,'UTF8')),'hex')='98ee6ff313f930a2ca7bfb3e6a551c49ef493789328853e4fecf29c081c7f046'
                          AND (SELECT count(*)=1 AND bool_and(a.grantor=pair.proowner
                            AND a.grantee=pair.proowner AND a.privilege_type='EXECUTE' AND NOT a.is_grantable)
                            FROM aclexplode(completion.proacl) a))
                      AND pair.prosecdef AND pair.proisstrict AND pair.prokind='f' AND pair.provolatile='v'
                      AND pair.proparallel='u' AND NOT(pair.proleakproof OR pair.proretset)
                      AND pair.prolang=(SELECT oid FROM pg_language WHERE lanname='plpgsql')
                      AND pair.prorettype='pg_catalog.bool'::regtype AND pair.pronargs=4 AND pair.pronargdefaults=0
                      AND pair.proconfig=ARRAY['search_path=pg_catalog, pg_temp']
                      AND encode(sha256(convert_to(pair.prosrc,'UTF8')),'hex')='1e2a2c2eb9191178796cac4c10dad4f9c5a09403584fbe47d8e7be00a9b7f802'
                      AND (SELECT count(*) FILTER(WHERE a.grantee=pair.proowner)=1
                        AND bool_and(a.grantor=pair.proowner AND a.privilege_type='EXECUTE' AND NOT a.is_grantable
                          AND (a.grantee=pair.proowner OR EXISTS(SELECT FROM public.jg_a08_outside_original_pair_v1 s
                            WHERE s.singleton AND s.ordinary_role_oid=a.grantee AND a.grantee=binding."applicationRoleOid")))
                        FROM aclexplode(pair.proacl) a)))) AND EXISTS(SELECT FROM pg_proc h JOIN pg_language l ON l.oid=h.prolang
                  JOIN pg_class c ON c.oid=to_regclass('public.jg_registered_payment_voucher_check_binding_v1')
                  WHERE h.oid=to_regprocedure('public.jg_check_registered_payment_voucher_binding_v1(text,text,text)')
                    AND h.pronamespace=binding."namespaceOid" AND h.proowner=binding."anchorOwnerOid"
                    AND c.relowner=h.proowner AND c.relnamespace=h.pronamespace AND c.relkind='r'
                    AND NOT (c.relrowsecurity OR c.relforcerowsecurity OR c.relispartition)
                    AND NOT EXISTS(SELECT FROM aclexplode(coalesce(c.relacl,acldefault('r',c.relowner))) a
                      WHERE a.grantee<>c.relowner OR a.grantor<>c.relowner)
                    AND NOT EXISTS(SELECT FROM pg_attribute a WHERE a.attrelid=c.oid AND a.attnum>0
                      AND NOT a.attisdropped AND a.attacl IS NOT NULL)
                    AND h.prosecdef AND h.proisstrict AND h.prokind='f' AND h.provolatile='v' AND h.proparallel='u'
                    AND NOT (h.proleakproof OR h.proretset) AND l.lanname='plpgsql'
                    AND h.prorettype='pg_catalog.bool'::regtype AND h.pronargs=3 AND h.pronargdefaults=0
                    AND h.proargtypes='25 25 25'::oidvector AND h.proconfig=ARRAY['search_path=pg_catalog, pg_temp']
                    AND encode(sha256(convert_to(h.prosrc,'UTF8')),'hex')='b3e7b7a515ebc407feb5ed276c9b1ac29cd6a63b41f008fe238bebbe81828d52' AND EXISTS(SELECT 1 FROM pg_proc tls JOIN pg_roles admin ON admin.oid=tls.proowner WHERE tls.oid=to_regprocedure('public.jg_registered_voucher_session_tls_v2()') AND admin.rolsuper AND admin.oid=10 AND tls.prosecdef AND tls.prokind='f' AND NOT(tls.proisstrict OR tls.proretset OR tls.proleakproof) AND tls.provolatile='s' AND tls.proparallel='u' AND tls.prorettype='pg_catalog.bool'::regtype AND tls.pronargs=0 AND tls.pronargdefaults=0 AND tls.prosupport=0 AND tls.proconfig=ARRAY['search_path=pg_catalog, pg_temp'] AND encode(sha256(convert_to(tls.prosrc,'UTF8')),'hex')='4ef50377c073d291d110d3f22067ccc96c965f24c5419809168ae8c1f7dc1d6a' AND (SELECT count(*)=3 AND bool_and(a.grantor=tls.proowner AND a.grantee IN(tls.proowner,binding."anchorOwnerOid",binding."applicationRoleOid") AND a.privilege_type='EXECUTE' AND NOT a.is_grantable) FROM aclexplode(tls.proacl) a))
                    AND (SELECT count(*) FILTER(WHERE a.grantee=h.proowner)=1
                      AND bool_and(a.grantor=h.proowner AND a.privilege_type='EXECUTE' AND NOT a.is_grantable
                        AND (a.grantee=h.proowner OR a.grantee=binding."applicationRoleOid"))
                      FROM aclexplode(h.proacl) a))
                AND EXISTS(SELECT FROM pg_proc h JOIN pg_language l ON l.oid=h.prolang
                  JOIN pg_class c ON c.oid=to_regclass('public.jg_a08_direct_original_voucher_binding_v1')
                  WHERE h.oid=to_regprocedure('public.jg_check_a08_direct_original_voucher_v1(text,text)')
                    AND h.pronamespace=binding."namespaceOid" AND h.proowner=binding."anchorOwnerOid"
                    AND c.relowner=h.proowner AND c.relnamespace=h.pronamespace AND c.relkind='r'
                    AND NOT (c.relrowsecurity OR c.relforcerowsecurity OR c.relispartition)
                    AND NOT EXISTS(SELECT FROM aclexplode(coalesce(c.relacl,acldefault('r',c.relowner))) a
                      WHERE a.grantee<>c.relowner OR a.grantor<>c.relowner)
                    AND NOT EXISTS(SELECT FROM pg_attribute a WHERE a.attrelid=c.oid AND a.attnum>0
                      AND NOT a.attisdropped AND a.attacl IS NOT NULL)
                    AND h.prosecdef AND h.proisstrict AND h.prokind='f' AND h.provolatile='v' AND h.proparallel='u'
                    AND NOT(h.proleakproof OR h.proretset) AND l.lanname='plpgsql'
                    AND h.prorettype='pg_catalog.bool'::regtype AND h.pronargs=2 AND h.pronargdefaults=0
                    AND h.proargtypes='25 25'::oidvector AND h.proconfig=ARRAY['search_path=pg_catalog, pg_temp']
                    AND encode(sha256(convert_to(h.prosrc,'UTF8')),'hex')='d81674e3e0e51236d4927b11a3c90c59b1d385fd01044f0cde1604d05c115ab3'
                    AND (SELECT count(*) FILTER(WHERE a.grantee=h.proowner)=1
                      AND bool_and(a.grantor=h.proowner AND a.privilege_type='EXECUTE' AND NOT a.is_grantable
                        AND (a.grantee=h.proowner OR EXISTS(SELECT FROM public.jg_a08_direct_original_voucher_binding_v1 b
                          WHERE b.singleton AND b.ordinary_role_oid=a.grantee AND a.grantee=binding."applicationRoleOid")))
                      FROM aclexplode(h.proacl) a)))
                AND EXISTS(SELECT FROM pg_proc h JOIN pg_language language ON language.oid=h.prolang
                  WHERE h.oid=to_regprocedure('public.jg_check_normal_archive_voucher_v1(text,text,text)')
                    AND h.pronamespace=binding."namespaceOid" AND h.proowner=binding."anchorOwnerOid"
                    AND h.prosecdef AND h.prokind='f' AND h.provolatile='v' AND h.proparallel='u'
                    AND NOT(h.proisstrict OR h.proleakproof OR h.proretset) AND language.lanname='plpgsql'
                    AND h.prorettype='pg_catalog.bool'::regtype AND h.pronargs=3 AND h.pronargdefaults=1
                    AND h.proargtypes='25 25 25'::oidvector AND h.proconfig=ARRAY['search_path=pg_catalog, pg_temp']
                    AND encode(sha256(convert_to(h.prosrc,'UTF8')),'hex')='cca53e10d26887d7c6ad4314f1c35a159135696b39b8d73bb7ed8823bd85abbe'
                    AND (SELECT count(*) FILTER(WHERE a.grantee=h.proowner)=1
                      AND bool_and(a.grantor=h.proowner AND a.privilege_type='EXECUTE' AND NOT a.is_grantable
                        AND (a.grantee=h.proowner OR EXISTS(SELECT FROM public.jg_normal_generated_archive_activation_binding_v1 b
                          WHERE b.singleton AND b.ordinary_role_oid=a.grantee AND a.grantee=binding."applicationRoleOid")))
                      FROM aclexplode(h.proacl) a)))
            AND (SELECT count(*)=1 AND count(*) FILTER(WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL
              AND checksum='b47da44e7716d1509bc1b9d82a42a269f86a3fb8df33c435891f12925cf40ebf')=1
              FROM public."_prisma_migrations" WHERE migration_name='20261118185000_project_owner_settlement_voucher_binding')
            AND (SELECT count(*)=3 AND bool_and(f.pronamespace=binding."namespaceOid"
                AND f.proowner=binding."anchorOwnerOid" AND f.prosecdef=x.definer
                AND f.prorettype=x.result::regtype AND f.provolatile=x.volatility::"char" AND f.proparallel=x.parallel::"char"
                AND f.proconfig=ARRAY['search_path=pg_catalog, public'] AND NOT(f.proisstrict OR f.proleakproof)
                AND encode(sha256(convert_to(f.prosrc,'UTF8')),'hex')=x.body_sha
                AND (NOT x.definer OR NOT EXISTS(SELECT 1 FROM aclexplode(COALESCE(f.proacl,acldefault('f',f.proowner))) acl
                  WHERE acl.grantor<>f.proowner OR acl.grantee<>f.proowner OR acl.privilege_type<>'EXECUTE')))
              FROM (VALUES
               ('public.jg_project_owner_settlement_voucher_bound(text)',true,'pg_catalog.bool','s','u','fdeab4bf7fe58fc59edc88ed38ce5b2950b3f8ce049983d8b3521f219ec8da14'),
               ('public.jg_file_business_binding_columns()',false,'pg_catalog.record','s','s','2a2b941651afd8763a7932f8ea110e845eb0851783ea86726b1da78ed20ded85'),
               ('public.jg_guard_project_owner_settlement_voucher()',true,'pg_catalog.trigger','v','u','4f94fad240e5fbc3cdaf23f93823ec61fa586a893108421e32db12b4e0978788')
              ) x(signature,definer,result,volatility,parallel,body_sha)
              JOIN pg_proc f ON f.oid=to_regprocedure(x.signature))
            AND EXISTS(SELECT 1 FROM pg_trigger voucher
              WHERE voucher.tgrelid=to_regclass('public."ProjectOwnerSettlementEntry"')
                AND voucher.tgname='jg_efb_project_owner_settlement_voucher'
                AND voucher.tgfoid=to_regprocedure('public.jg_guard_project_owner_settlement_voucher()')
                AND voucher.tgtype=7 AND voucher.tgenabled='O'
                AND NOT(voucher.tgisinternal OR voucher.tgdeferrable OR voucher.tginitdeferred)
                AND voucher.tgqual IS NULL AND voucher.tgnargs=0 AND voucher.tgattr::text='')))) THEN
      RAISE EXCEPTION '对上登记原守卫接线或源码已变化' USING ERRCODE='55000';
    END IF;
  END LOOP;
  IF NOT EXISTS(SELECT 1 FROM pg_catalog.pg_constraint c WHERE c.oid=binding."constraintOid"
    AND c.conrelid='public."ContractVersion"'::regclass AND c.conname='ContractVersion_upward_draft_source_check'
    AND c.contype='c' AND c.convalidated AND c.conislocal
    AND pg_get_constraintdef(c.oid,false)=binding."constraintDefinition")
    OR binding."constraintOid"=binding."priorConstraintOid"
    OR NOT EXISTS(SELECT 1 FROM public.jg_contract_generated_archive_version_transition_v1 prior_binding
      WHERE prior_binding."protocolVersion"=1 AND prior_binding."upwardConstraintOid"=binding."priorConstraintOid"
        AND prior_binding."upwardConstraintSha256"=encode(public.digest(convert_to(binding."priorConstraintDefinition",'UTF8'),'sha256'),'hex')) THEN
    RAISE EXCEPTION '对上生效来源约束后继已变化' USING ERRCODE='55000';
  END IF;
  IF NOT EXISTS(SELECT 1 FROM pg_catalog.pg_proc predicate JOIN pg_catalog.pg_language l ON l.oid=predicate.prolang
    JOIN pg_catalog.pg_class version_table ON version_table.oid='public."ContractVersion"'::regclass
    JOIN pg_catalog.pg_constraint constrained ON constrained.oid=binding."constraintOid"
    WHERE predicate.oid=to_regprocedure('public.jg_upward_archive_constraint_v2(public."ContractVersion")')
      AND predicate.proowner=binding."anchorOwnerOid" AND predicate.pronamespace=binding."namespaceOid"
      AND predicate.prokind='f' AND predicate.pronargs=1 AND predicate.proargtypes[0]=version_table.reltype
      AND predicate.prorettype='pg_catalog.bool'::regtype AND predicate.provolatile='i' AND predicate.proparallel='u'
      AND NOT(predicate.prosecdef OR predicate.proisstrict OR predicate.proretset OR predicate.proleakproof)
      AND predicate.proargnames=ARRAY['p_candidate']::text[] AND predicate.pronargdefaults=0 AND predicate.provariadic=0 AND predicate.prosupport=0 AND l.lanname='sql'
      AND predicate.proconfig=ARRAY['search_path=pg_catalog, pg_temp']
      AND predicate.prosrc=public.jg_upward_archive_constraint_body_v2(binding."priorConstraintDefinition")
      AND constrained.conkey=ARRAY[0]::smallint[]
      AND pg_get_expr(constrained.conbin,constrained.conrelid,false) IN(
        'public.jg_upward_archive_constraint_v2("ContractVersion".*)',
        'public.jg_upward_archive_constraint_v2("ContractVersion")',
        '(public.jg_upward_archive_constraint_v2("ContractVersion".*))',
        '(public.jg_upward_archive_constraint_v2("ContractVersion"))')
      AND EXISTS(SELECT 1 FROM pg_catalog.pg_depend dep WHERE dep.classid='pg_catalog.pg_constraint'::regclass
        AND dep.objid=constrained.oid AND dep.refclassid='pg_catalog.pg_proc'::regclass
        AND dep.refobjid=predicate.oid AND dep.deptype='n')
      AND has_function_privilege(binding."applicationRoleOid",predicate.oid,'EXECUTE')
      AND EXISTS(SELECT 1 FROM pg_catalog.pg_roles executor
        WHERE executor.oid=outside."executorOwnerOid" AND executor.oid NOT IN(predicate.proowner,binding."applicationRoleOid")
          AND NOT(executor.rolcanlogin OR executor.rolsuper OR executor.rolinherit OR executor.rolcreatedb
            OR executor.rolcreaterole OR executor.rolreplication OR executor.rolbypassrls)
          AND NOT EXISTS(SELECT 1 FROM pg_catalog.pg_auth_members m WHERE executor.oid IN(m.member,m.roleid)))
      AND has_function_privilege(outside."executorOwnerOid",predicate.oid,'EXECUTE')
      AND NOT EXISTS(SELECT 1 FROM aclexplode(COALESCE(predicate.proacl,acldefault('f',predicate.proowner))) acl
        WHERE acl.grantor<>predicate.proowner OR acl.grantee NOT IN(predicate.proowner,binding."applicationRoleOid",outside."executorOwnerOid")
          OR acl.privilege_type<>'EXECUTE' OR acl.grantee<>predicate.proowner AND acl.is_grantable)) THEN
    RAISE EXCEPTION '对上来源约束必须独立重建原表达式与固定Q2后继' USING ERRCODE='55000';
  END IF;
  -- 07500: the signed-change appendix trigger is additionally sealed as the
  -- sixth central file-binding caller. The immutable 292 trigger array cannot
  -- be extended, so register its exact wiring here.
  IF NOT EXISTS (
    SELECT 1
    FROM pg_catalog.pg_trigger t
    JOIN pg_catalog.pg_proc p ON p.oid=t.tgfoid
    WHERE t.tgrelid='public."ContractSignedChange"'::regclass
      AND t.tgname='jg_efb_contract_signed_change_appendix'
      AND t.tgenabled='O' AND NOT t.tgisinternal
      AND t.tgtype=23 AND t.tgnargs=2
      AND encode(t.tgargs,'hex')='617070656e646978466f726d616c46696c654964007472756500'
      AND t.tgattr::text=(SELECT a.attnum::text FROM pg_catalog.pg_attribute a
        WHERE a.attrelid='public."ContractSignedChange"'::regclass
          AND a.attname='appendixFormalFileId' AND a.attnum>0 AND NOT a.attisdropped)
      AND NOT(t.tgdeferrable OR t.tginitdeferred) AND t.tgconstraint=0
      AND t.tgconstrrelid=0 AND t.tgconstrindid=0 AND t.tgparentid=0
      AND t.tgqual IS NULL AND t.tgoldtable IS NULL AND t.tgnewtable IS NULL
      AND p.oid=to_regprocedure('public.jg_enforce_exclusive_file_business_binding()')
      AND p.proowner=binding."anchorOwnerOid" AND p.pronamespace=binding."namespaceOid"
      AND p.prokind='f' AND p.prorettype='pg_catalog.trigger'::regtype
      AND p.provolatile='v' AND p.proparallel='u'
      AND NOT(p.prosecdef OR p.proisstrict OR p.proleakproof OR p.proretset)
      AND EXISTS (
        SELECT 1 FROM jsonb_array_elements(binding."triggers") entry
        WHERE (entry->'routineMetadata'->>'oid')::oid=p.oid
      )
  ) THEN
    RAISE EXCEPTION '对上登记原守卫接线或源码已变化' USING ERRCODE='55000';
  END IF;
  RETURN result;
END;
$function$
;
CREATE OR REPLACE FUNCTION public.jg_upward_archive_catalog_projection_v2()
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
DECLARE closure_row public.jg_contract_direct_upward_closure_v2%ROWTYPE; issuer_row RECORD; closure_sha TEXT; routine_map JSONB; definers JSONB;
BEGIN
  IF NOT EXISTS(SELECT 1 FROM pg_catalog.pg_proc p JOIN pg_catalog.pg_database d ON d.datname=current_database()
    WHERE p.oid=to_regprocedure('public.jg_require_contract_direct_upward_source_v2()') AND p.proowner=d.datdba
      AND p.pronamespace=to_regnamespace('public') AND p.prokind='f' AND NOT p.prosecdef AND p.provolatile='v'
      AND p.prorettype='pg_catalog.text'::regtype AND p.proconfig=ARRAY['search_path=pg_catalog, pg_temp']
      AND encode(public.digest(convert_to(p.prosrc,'UTF8'),'sha256'),'hex')='97cee702ca64976fc3f44485a2d2849d90d5e5a1d47388fb14603df3c35980af') THEN
    RAISE EXCEPTION '对上登记来源核对器已变化' USING ERRCODE='55000';
  END IF;
  closure_sha:=public.jg_require_contract_direct_upward_source_v2();
  SELECT b.* INTO STRICT closure_row FROM public.jg_contract_direct_upward_closure_v2 b
    WHERE b."protocolVersion"=2 AND b."anchorOwnerOid"=current_user::regrole::oid
      AND b."applicationRoleOid"=session_user::regrole::oid;
  SELECT i.* INTO STRICT issuer_row FROM public.jg_contract_direct_upward_issuer_binding_v2 i
    WHERE i.tableoid=closure_row."issuerBindingOid" AND i."protocolVersion"=2;
  SELECT jsonb_agg(jsonb_build_object('signature',item->>'signature','oid',item->>'oid',
    'ownerOid',item->'metadata'->>'proowner','namespaceOid',item->'metadata'->>'pronamespace',
    'beforeSha256',encode(public.digest(convert_to(item->>'beforeBody','UTF8'),'sha256'),'hex'),
    'afterSha256',encode(public.digest(convert_to(public.jg_upward_archive_transform_v2(item->>'signature',item->>'beforeBody'),'UTF8'),'sha256'),'hex'))
    ORDER BY item->>'signature' COLLATE "C") INTO routine_map FROM jsonb_array_elements(closure_row."splices") item;
  SELECT jsonb_agg(jsonb_build_object('oid',p.oid::text,'signature',target.signature,
    'bodySha256',encode(public.digest(convert_to(p.prosrc,'UTF8'),'sha256'),'hex')) ORDER BY target.signature COLLATE "C") INTO definers
    FROM (VALUES('public.jg_upward_archive_catalog_projection_v2()'),('public.jg_read_upward_direct_archive_v1(text)'),
      ('public.jg_upward_archive_ownership_day_v2(text)')) target(signature)
    JOIN pg_catalog.pg_proc p ON p.oid=to_regprocedure(target.signature) AND p.proowner=closure_row."anchorOwnerOid"
      AND p.pronamespace=closure_row."namespaceOid" AND p.prosecdef;
  RETURN jsonb_build_object('protocolVersion',2,'recipeVersion','contract-upward-direct-archive-v2/1','sourceClosureSha256',closure_sha,
    'databaseOid',closure_row."databaseOid"::text,'namespaceOid',closure_row."namespaceOid"::text,'anchorOwnerOid',closure_row."anchorOwnerOid"::text,
    'currentRoleOid',session_user::regrole::oid::text,'sessionRoleOid',session_user::regrole::oid::text,
    'backendPid',pg_backend_pid(),'transactionId',txid_current()::text,'nonce',issuer_row."channelNonce"::text,
    'routines',routine_map,'constraint',jsonb_build_object('beforeOid',closure_row."priorConstraintOid"::text,'afterOid',closure_row."constraintOid"::text,
      'beforeSha256',encode(public.digest(convert_to(closure_row."priorConstraintDefinition",'UTF8'),'sha256'),'hex'),
      'afterSha256',encode(public.digest(convert_to(closure_row."constraintDefinition",'UTF8'),'sha256'),'hex')),'definers',definers);
END;
$function$
;
CREATE OR REPLACE FUNCTION public.jg_upward_direct_archive_admission_v1()
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
DECLARE projected JSONB;
BEGIN
  IF current_user IS DISTINCT FROM session_user OR current_setting('session_replication_role')<>'origin'
    OR NOT EXISTS(SELECT 1 FROM pg_catalog.pg_proc p JOIN pg_catalog.pg_database d ON d.datname=current_database()
      WHERE p.oid=to_regprocedure('public.jg_upward_archive_catalog_projection_v2()') AND p.proowner=d.datdba
        AND p.pronamespace=to_regnamespace('public') AND p.prokind='f' AND p.prosecdef AND p.provolatile='v'
        AND p.prorettype='pg_catalog.jsonb'::regtype AND p.proconfig=ARRAY['search_path=pg_catalog, pg_temp']
        AND encode(public.digest(convert_to(p.prosrc,'UTF8'),'sha256'),'hex')='76fce2bd6539726d814729fb1f573ea636cfd083e82a720ba474ad2c8f66c7f5') THEN
    RAISE EXCEPTION '对上登记来源投影尚未完整核对' USING ERRCODE='55000';
  END IF;
  projected:=public.jg_upward_archive_catalog_projection_v2();
  RETURN jsonb_build_object('nonce',projected->>'nonce','databaseOid',projected->>'databaseOid','roleOid',current_user::regrole::oid::text,
    'backendPid',pg_backend_pid(),'transactionId',txid_current()::text);
END;
$function$
;
DO $payment_proofs$ BEGIN IF NOT (NOT EXISTS(SELECT 1 FROM pg_catalog.jsonb_array_elements('[{"signature":"public.jg_assert_registered_payment_intercompany_complete(TEXT)","owner":"jg_task01_owner","body":"\nDECLARE e public.\"PaymentExecution\"; f public.\"RegisteredPaymentFunding\"; request public.\"PaymentRequest\";\n root public.\"InterEntityRelationshipEntry\"; fact public.\"OperatingFact\"; effect public.\"OperatingImpactEntry\";\n frozen_source_type TEXT; cross_company BOOLEAN; root_count BIGINT; fact_count BIGINT; impact_count BIGINT;\n due_count BIGINT; due_total NUMERIC; expected_payables JSONB; snapshot_payables JSONB; expected_payable_count BIGINT;\n payable_count BIGINT := 0; funds_count BIGINT := 0; proxy_count BIGINT := 0; source_id TEXT; funds_kind TEXT;\nBEGIN\n SELECT * INTO STRICT e FROM public.\"PaymentExecution\" WHERE \"id\" = execution_id;\n SELECT * INTO STRICT f FROM public.\"RegisteredPaymentFunding\" WHERE \"executionId\" = execution_id;\n SELECT * INTO STRICT request FROM public.\"PaymentRequest\" WHERE \"id\" = e.\"paymentRequestId\";\n SELECT event.\"payload\"->''writeAuthority''->>''sourceType'' INTO STRICT frozen_source_type\n FROM public.\"RegisteredPaymentEvent\" event WHERE event.\"executionId\"=execution_id;\n IF frozen_source_type NOT IN (''settlement'',''signed_settlement'',''contract_due'',''contract_advance'') OR frozen_source_type IS NULL THEN\n   RAISE EXCEPTION ''registered payment requires its frozen source applicability'';\n END IF;\n cross_company := f.\"actualPayerKind\"=''participating_company'' AND f.\"actualPayerId\"<>e.\"companyEntityIdSnapshot\";\n SELECT pg_catalog.count(*) INTO root_count FROM public.\"InterEntityRelationshipEntry\"\n WHERE \"paymentExecutionId\"=execution_id AND \"entryKind\"=''proxy_payment'' AND \"direction\"=''increase'';\n IF cross_company THEN\n   IF root_count<>1 THEN RAISE EXCEPTION ''registered cross-company payment requires exactly one debt root''; END IF;\n   SELECT * INTO STRICT root FROM public.\"InterEntityRelationshipEntry\"\n   WHERE \"paymentExecutionId\"=execution_id AND \"entryKind\"=''proxy_payment'' AND \"direction\"=''increase'';\n   PERFORM public.\"jg_assert_registered_payment_relationship\"(root);\n ELSIF root_count<>0 THEN\n   RAISE EXCEPTION ''same-company or public-cash payment cannot create an intercompany debt root'';\n END IF;\n -- Adapter''s payable basis is immutable Execution.settlementId plus positive\n -- immutable due-payment allocation rows, never a guessed zero or future request.\n SELECT pg_catalog.count(*),coalesce(pg_catalog.sum(a.\"amountCents\"),0) INTO due_count,due_total\n FROM public.\"PaymentExecutionAllocation\" a WHERE a.\"paymentExecutionId\"=execution_id AND a.\"allocationType\"=''contract_due_payment'';\n IF EXISTS(SELECT 1 FROM public.\"PaymentExecutionAllocation\" a WHERE a.\"paymentExecutionId\"=execution_id AND a.\"allocationType\"=''contract_due_payment''\n   AND (a.\"paymentRequestId\"<>e.\"paymentRequestId\" OR a.\"projectId\"<>request.\"projectId\" OR a.\"contractId\"<>request.\"contractId\"\n        OR a.\"amountCents\"<=0 OR coalesce(pg_catalog.length(pg_catalog.btrim(coalesce(a.\"settlementId\",a.\"sourceRowId\"))),0)=0)) THEN\n   RAISE EXCEPTION ''registered due allocation must belong to its frozen payment source'';\n END IF;\n IF frozen_source_type=''contract_due'' AND e.\"settlementId\" IS NULL THEN\n   IF due_count=0 OR due_total<>e.\"amountCents\" THEN RAISE EXCEPTION ''registered contract-due payment requires its full immutable payable allocation basis''; END IF;\n ELSIF due_count<>0 THEN\n   RAISE EXCEPTION ''registered payment cannot add a due allocation outside its application source path'';\n END IF;\n SELECT coalesce(pg_catalog.jsonb_object_agg(grouped.source_id,grouped.amount::TEXT),''{}''::JSONB) INTO expected_payables\n FROM (SELECT pg_catalog.btrim(coalesce(a.\"settlementId\",a.\"sourceRowId\")) AS source_id,pg_catalog.sum(a.\"amountCents\") AS amount\n       FROM public.\"PaymentExecutionAllocation\" a WHERE a.\"paymentExecutionId\"=execution_id AND a.\"allocationType\"=''contract_due_payment''\n       GROUP BY pg_catalog.btrim(coalesce(a.\"settlementId\",a.\"sourceRowId\"))) grouped;\n IF due_count=0 AND (e.\"settlementId\" IS NOT NULL OR frozen_source_type=''signed_settlement'') THEN\n   source_id := CASE WHEN frozen_source_type=''signed_settlement'' THEN request.\"signedSettlementId\" ELSE e.\"settlementId\" END;\n   IF source_id IS NULL OR pg_catalog.length(pg_catalog.btrim(source_id))=0 THEN RAISE EXCEPTION ''registered settlement source is empty''; END IF;\n   expected_payables:=pg_catalog.jsonb_build_object(pg_catalog.btrim(source_id),e.\"amountCents\"::TEXT);\n END IF;\n SELECT pg_catalog.count(*) INTO fact_count FROM public.\"OperatingFact\" WHERE \"sourceType\"=''payment_execution'' AND \"sourceBusinessId\"=execution_id;\n SELECT pg_catalog.count(*) INTO impact_count FROM public.\"OperatingImpactEntry\" WHERE \"sourceType\"=''payment_execution'' AND \"sourceBusinessId\"=execution_id;\n -- NULL frozen scope permits no projection at all. Once any projection exists,\n -- including a later legitimate append, it must be the complete same graph.\n IF f.\"operatingLedgerEffectiveDateAtRegistration\" IS NULL AND fact_count=0 AND impact_count=0 THEN RETURN; END IF;\n IF fact_count<>1 THEN RAISE EXCEPTION ''registered projected payment requires exactly one canonical fact''; END IF;\n SELECT * INTO STRICT fact FROM public.\"OperatingFact\" WHERE \"sourceType\"=''payment_execution'' AND \"sourceBusinessId\"=execution_id;\n IF NOT coalesce(fact.\"projectId\"=request.\"projectId\" AND fact.\"sourceVersion\"=1 AND fact.\"entryKind\"=''original'' AND fact.\"status\"=''confirmed''\n   AND fact.\"factKind\"=''downstream_payment'' AND fact.\"operatingLevel\"=CASE WHEN cross_company THEN ''inter_subject'' ELSE ''project'' END\n   AND fact.\"amountCents\"=e.\"amountCents\" AND fact.\"currencyCode\"=''CNY'' AND fact.\"direction\"=''outflow'' AND fact.\"evidenceLevel\"=''A''\n   AND fact.\"occurredAt\"=e.\"paidAt\" AND fact.\"confirmedAt\"=e.\"createdAt\" AND fact.\"confirmedByUserId\"=e.\"executedByUserId\" AND fact.\"recordedByUserId\"=e.\"executedByUserId\"\n   AND fact.\"idempotencyKey\"=''payment_execution:''||execution_id\n   AND fact.\"debtorSubjectKind\"=''participating_company'' AND fact.\"debtorSubjectId\"=e.\"companyEntityIdSnapshot\"\n   AND fact.\"approvedPayerSubjectKind\"=''participating_company'' AND fact.\"approvedPayerSubjectId\"=e.\"companyEntityIdSnapshot\"\n   AND fact.\"actualPayerSubjectKind\"=f.\"actualPayerKind\" AND fact.\"actualPayerSubjectId\"=f.\"actualPayerId\"\n   AND fact.\"payeeSubjectKind\"=''downstream_counterparty'' AND pg_catalog.length(pg_catalog.btrim(fact.\"payeeSubjectId\"))>0\n   AND fact.\"sourceSnapshot\"->>''payeeVersionId''=fact.\"payeeSubjectId\"\n   AND fact.\"sourceSnapshot\"->>''paymentSourceType''=frozen_source_type\n   AND fact.\"sourceSnapshot\"->''settlementId''=coalesce(pg_catalog.to_jsonb(e.\"settlementId\"),''null''::JSONB)\n   AND (f.\"operatingLedgerEffectiveDateAtRegistration\" IS NULL OR fact.\"operatingLedgerEffectiveDateSnapshot\"=f.\"operatingLedgerEffectiveDateAtRegistration\")\n   AND public.\"jg_registered_payment_source_matches\"(execution_id,request.\"projectId\",e.\"amountCents\",f.\"actualPayerKind\",f.\"actualPayerId\"),FALSE) THEN\n   RAISE EXCEPTION ''registered canonical fact must match its exact frozen payment subjects and applicability'';\n END IF;\n IF pg_catalog.jsonb_typeof(fact.\"sourceSnapshot\"->''payableAllocations'') IS DISTINCT FROM ''array'' THEN RAISE EXCEPTION ''registered canonical fact requires its payable source set''; END IF;\n IF EXISTS(SELECT 1 FROM pg_catalog.jsonb_array_elements(fact.\"sourceSnapshot\"->''payableAllocations'') item\n   WHERE pg_catalog.jsonb_typeof(item) IS DISTINCT FROM ''object'' OR pg_catalog.jsonb_typeof(item->''sourceId'') IS DISTINCT FROM ''string''\n     OR coalesce(pg_catalog.length(pg_catalog.btrim(item->>''sourceId'')),0)=0 OR pg_catalog.jsonb_typeof(item->''amountCents'') IS DISTINCT FROM ''string''\n     OR NOT coalesce(item->>''amountCents'' ~ ''^[1-9][0-9]*$'',FALSE)) THEN RAISE EXCEPTION ''registered canonical payable source is invalid''; END IF;\n SELECT coalesce(pg_catalog.jsonb_object_agg(grouped.source_id,grouped.amount::TEXT),''{}''::JSONB) INTO snapshot_payables\n FROM (SELECT pg_catalog.btrim(item->>''sourceId'') AS source_id,pg_catalog.sum((item->>''amountCents'')::NUMERIC) AS amount\n       FROM pg_catalog.jsonb_array_elements(fact.\"sourceSnapshot\"->''payableAllocations'') item GROUP BY pg_catalog.btrim(item->>''sourceId'')) grouped;\n IF snapshot_payables<>expected_payables THEN RAISE EXCEPTION ''registered canonical payable snapshot must match its immutable execution allocations''; END IF;\n funds_kind:=CASE WHEN f.\"actualPayerKind\"=''public_cash'' THEN ''public_cash_funds_decrease'' ELSE ''company_project_funds_decrease'' END;\n FOR effect IN SELECT * FROM public.\"OperatingImpactEntry\" WHERE \"sourceType\"=''payment_execution'' AND \"sourceBusinessId\"=execution_id LOOP\n   IF effect.\"factId\"<>fact.\"id\" OR effect.\"projectId\"<>fact.\"projectId\" THEN RAISE EXCEPTION ''registered impact must belong to its one canonical fact''; END IF;\n   IF effect.\"sourceImpactKey\" LIKE ''payable:%'' THEN\n     source_id:=pg_catalog.substr(effect.\"sourceImpactKey\",9);\n     IF NOT coalesce(expected_payables ? source_id AND effect.\"impactKind\"=''payable_decrease'' AND effect.\"direction\"=''decrease''\n       AND effect.\"idempotencyKey\"=''payment_execution:''||execution_id||'':payable:''||source_id\n       AND effect.\"amountCents\"=(expected_payables->>source_id)::BIGINT AND effect.\"subjectRole\"=''payee''\n       AND effect.\"subjectKind\"=fact.\"payeeSubjectKind\" AND effect.\"subjectId\"=fact.\"payeeSubjectId\",FALSE) THEN\n       RAISE EXCEPTION ''registered payable impact must match its exact immutable allocation and frozen fact payee''; END IF;\n     payable_count:=payable_count+1;\n   ELSIF effect.\"sourceImpactKey\"=funds_kind THEN\n     IF NOT coalesce(f.\"openingTreatment\"=''not_included'' AND effect.\"impactKind\"=funds_kind AND effect.\"direction\"=''decrease''\n       AND effect.\"idempotencyKey\"=''payment_execution:''||execution_id||'':funds'' AND effect.\"amountCents\"=e.\"amountCents\"\n       AND effect.\"subjectRole\"=''actual_payer'' AND effect.\"subjectKind\"=f.\"actualPayerKind\" AND effect.\"subjectId\"=f.\"actualPayerId\",FALSE) THEN\n       RAISE EXCEPTION ''registered funds impact must match the unpaid-in-opening frozen actual payer''; END IF;\n     funds_count:=funds_count+1;\n   ELSIF effect.\"sourceImpactKey\"=''inter_subject_proxy_payment'' THEN\n     IF NOT coalesce(cross_company AND effect.\"impactKind\"=''inter_subject_balance_increase'' AND effect.\"direction\"=''increase''\n       AND effect.\"idempotencyKey\"=''payment_execution:''||execution_id||'':proxy'' AND effect.\"amountCents\"=e.\"amountCents\"\n       AND effect.\"subjectRole\"=''actual_payer'' AND effect.\"subjectKind\"=''participating_company'' AND effect.\"subjectId\"=f.\"actualPayerId\"\n       AND effect.\"impactSnapshot\"->''debtor''=pg_catalog.jsonb_build_object(''kind'',''participating_company'',''id'',e.\"companyEntityIdSnapshot\")\n       AND effect.\"impactSnapshot\"->''approvedPayer''=pg_catalog.jsonb_build_object(''kind'',''participating_company'',''id'',e.\"companyEntityIdSnapshot\")\n       AND effect.\"impactSnapshot\"->''actualPayer''=pg_catalog.jsonb_build_object(''kind'',''participating_company'',''id'',f.\"actualPayerId\"),FALSE) THEN\n       RAISE EXCEPTION ''registered proxy impact must match its one frozen debt root''; END IF;\n     proxy_count:=proxy_count+1;\n   ELSE RAISE EXCEPTION ''registered canonical graph cannot contain an extra unrecognized impact''; END IF;\n END LOOP;\n SELECT pg_catalog.count(*) INTO expected_payable_count FROM pg_catalog.jsonb_object_keys(expected_payables);\n IF payable_count<>expected_payable_count OR funds_count<>(CASE WHEN f.\"openingTreatment\"=''not_included'' THEN 1 ELSE 0 END)\n   OR proxy_count<>(CASE WHEN cross_company THEN 1 ELSE 0 END) THEN\n   RAISE EXCEPTION ''registered canonical graph is missing an applicable payable, funds or proxy consequence'';\n END IF;\nEND ","bodySha256":"db3187e7bf952ec534f4b9d427553f36d8b0cfd23a7dbcd389e9b5dcfcc3c15c","language":"plpgsql","securityDefiner":false,"strict":false,"volatility":"v","parallel":"u","returnType":"void","returnsSet":false,"searchPath":"pg_catalog,public,pg_temp","provenance":{"name":"jg_assert_registered_payment_intercompany_complete","declaredArguments":"execution_id TEXT","source":"services/api/prisma/prepared/task16/registered-intercompany.sql","line":36,"prosrcSha256":"a743f1b702fd4d48767d857f35485c3642b08271a72d9c365d0cb835d513d1a1","signature":"public.jg_assert_registered_payment_intercompany_complete(TEXT)"},"interface":{"argumentNames":["execution_id"],"inputArgumentTypes":["text"],"allArgumentTypes":null,"argumentModes":null,"defaultArgumentCount":0,"variadicType":null,"kind":"f","leakproof":false,"support":null}},{"signature":"public.jg_assert_registered_payment_relationship(public.\"InterEntityRelationshipEntry\")","owner":"jg_task01_owner","body":"\nDECLARE e public.\"PaymentExecution\"; f public.\"RegisteredPaymentFunding\"; request public.\"PaymentRequest\";\nBEGIN\n SELECT * INTO STRICT e FROM public.\"PaymentExecution\" WHERE \"id\" = entry.\"paymentExecutionId\";\n SELECT * INTO STRICT f FROM public.\"RegisteredPaymentFunding\" WHERE \"executionId\" = e.\"id\";\n SELECT * INTO STRICT request FROM public.\"PaymentRequest\" WHERE \"id\" = e.\"paymentRequestId\";\n IF NOT coalesce(\n   entry.\"sourceType\" = ''registered_payment_execution'' AND entry.\"sourceAggregateId\" = e.\"id\"\n   AND entry.\"entryKind\" = ''proxy_payment'' AND entry.\"direction\" = ''increase'' AND entry.\"status\" = ''confirmed''\n   AND entry.\"adjustsEntryId\" IS NULL AND entry.\"settlementCaseId\" IS NULL\n   AND entry.\"fundExecutionId\" IS NULL AND entry.\"fundExecutionCaseId\" IS NULL AND entry.\"executionAllocationLineId\" IS NULL\n   AND entry.\"evidenceFileId\" IS NULL AND entry.\"evidenceClaimId\" IS NULL AND entry.\"evidenceUploadedByUserId\" IS NULL AND entry.\"evidenceContentSha256\" IS NULL\n   AND entry.\"authorizationEvidenceFileId\" IS NULL AND entry.\"authorizationEvidenceContentSha256\" IS NULL\n   AND entry.\"reauthorizationReference\" IS NULL AND entry.\"reauthorizedByUserId\" IS NULL AND entry.\"reauthorizedAt\" IS NULL\n   AND entry.\"actualPayerVerificationEvidenceFileId\" IS NULL AND entry.\"actualPayerVerificationContentSha256\" IS NULL\n   AND entry.\"projectId\" = request.\"projectId\" AND entry.\"contractId\" = request.\"contractId\" AND entry.\"contractVersionId\" = request.\"contractVersionId\"\n   AND entry.\"originalDebtorCompanyId\" = e.\"companyEntityIdSnapshot\" AND entry.\"approvedPayerCompanyId\" = e.\"companyEntityIdSnapshot\"\n   AND entry.\"creditorCompanyId\" = f.\"actualPayerId\" AND entry.\"creditorCompanyId\" <> entry.\"originalDebtorCompanyId\"\n   AND entry.\"debtorSnapshot\" = pg_catalog.jsonb_build_object(''companyEntityId'',e.\"companyEntityIdSnapshot\",''name'',e.\"companyEntityNameSnapshot\",''creditCode'',e.\"companyEntityCreditCodeSnapshot\")\n   AND entry.\"approvedPayerSnapshot\" = entry.\"debtorSnapshot\" AND entry.\"creditorSnapshot\" = f.\"actualPayerSnapshot\"\n   AND entry.\"amountCents\" = e.\"amountCents\" AND entry.\"currencyCode\" = ''CNY''\n   AND entry.\"sourceAllocationCount\" = 1 AND entry.\"sourceAllocationAmountCents\" = e.\"amountCents\"\n   AND entry.\"idempotencyKey\" = ''registered-payment:'' || e.\"id\" || '':intercompany'' AND entry.\"payloadFingerprint\" = f.\"payloadFingerprint\"\n   AND entry.\"createdByUserId\" = e.\"executedByUserId\" AND entry.\"confirmedByUserId\" = e.\"executedByUserId\" AND entry.\"confirmedAt\" IS NOT NULL\n   AND pg_catalog.length(pg_catalog.btrim(entry.\"reason\")) > 0\n   AND public.\"jg_registered_payment_source_matches\"(e.\"id\",request.\"projectId\",e.\"amountCents\",''participating_company'',entry.\"creditorCompanyId\"),FALSE)\n THEN RAISE EXCEPTION ''registered intercompany root does not match its one canonical payment and frozen container''; END IF;\nEND ","bodySha256":"19dce206cfcdeb1f5e8cfd9f72abc4c11daf8207d003f8e81fac9dc7f72cad90","language":"plpgsql","securityDefiner":false,"strict":false,"volatility":"v","parallel":"u","returnType":"void","returnsSet":false,"searchPath":"pg_catalog,public,pg_temp","provenance":{"name":"jg_assert_registered_payment_relationship","declaredArguments":"entry public.\"InterEntityRelationshipEntry\"","source":"services/api/prisma/prepared/task16/registered-intercompany.sql","line":5,"prosrcSha256":"19dce206cfcdeb1f5e8cfd9f72abc4c11daf8207d003f8e81fac9dc7f72cad90","signature":"public.jg_assert_registered_payment_relationship(public.\"InterEntityRelationshipEntry\")"},"interface":{"argumentNames":["entry"],"inputArgumentTypes":["public.\"InterEntityRelationshipEntry\""],"allArgumentTypes":null,"argumentModes":null,"defaultArgumentCount":0,"variadicType":null,"kind":"f","leakproof":false,"support":null}},{"signature":"public.jg_assert_registered_payment_write_authority(TEXT,JSONB,BOOLEAN)","owner":"jg_task01_owner","body":"\nDECLARE e public.\"PaymentExecution\"; request public.\"PaymentRequest\"; version public.\"ContractVersion\"; round public.\"ApprovalInstance\";\n frozen_round JSONB; newest_time TIMESTAMP(3); newest_count BIGINT; marker_revision BIGINT; history_basis JSONB; history_confirmation JSONB; company public.\"CompanyEntity\"; frozen_company public.\"CompanyEntityVersion\"; payer_company_id TEXT; project_effective_date DATE; frozen_effective_date DATE;\nBEGIN\n IF pg_catalog.current_setting(''transaction_isolation'') <> ''serializable'' THEN RAISE EXCEPTION ''registered payment requires Serializable authority read-set''; END IF;\n SELECT * INTO STRICT e FROM public.\"PaymentExecution\" WHERE \"id\" = execution_id;\n SELECT * INTO STRICT request FROM public.\"PaymentRequest\" WHERE \"id\" = e.\"paymentRequestId\" FOR UPDATE;\n SELECT scope.\"effectiveDate\" INTO STRICT project_effective_date FROM public.\"jg_registered_operating_scope_lock\"(request.\"projectId\") scope;\n SELECT \"operatingLedgerEffectiveDateAtRegistration\" INTO STRICT frozen_effective_date FROM public.\"RegisteredPaymentFunding\" WHERE \"executionId\"=execution_id;\n IF frozen_effective_date IS DISTINCT FROM project_effective_date THEN RAISE EXCEPTION ''registered project operating scope changed before commit''; END IF;\n SELECT * INTO STRICT version FROM public.\"ContractVersion\" WHERE \"id\" = request.\"contractVersionId\" FOR SHARE;\n marker_revision := public.\"jg_registered_history_lock_revision\"(request.\"contractId\");\n IF marker_revision IS NULL OR pg_catalog.jsonb_typeof(authority->''contractHistoryRevision'') IS DISTINCT FROM ''string''\n   OR authority->>''contractHistoryRevision'' IS DISTINCT FROM marker_revision::TEXT THEN\n   RAISE EXCEPTION ''registered payment event has a missing or stale complete history revision'';\n END IF;\n history_basis := public.\"jg_registered_contract_history_basis\"(request.\"contractId\");\n SELECT \"contractHistoryConfirmation\" INTO history_confirmation FROM public.\"RegisteredPaymentFunding\" WHERE \"executionId\" = execution_id;\n IF (history_basis->>''required'')::BOOLEAN OR history_confirmation IS NOT NULL THEN\n   IF NOT coalesce(history_confirmation->>''treatment'' = ''not_included'' AND history_confirmation->''basis'' = history_basis\n     AND pg_catalog.jsonb_typeof(history_confirmation->''reason'') = ''string'' AND pg_catalog.length(pg_catalog.btrim(history_confirmation->>''reason'')) BETWEEN 1 AND 500\n     AND pg_catalog.jsonb_typeof(history_confirmation->''evidence'') = ''string'' AND pg_catalog.length(pg_catalog.btrim(history_confirmation->>''evidence'')) BETWEEN 1 AND 1000,FALSE) THEN\n     RAISE EXCEPTION ''registered payment history set changed before commit'';\n   END IF;\n END IF;\n IF NOT EXISTS(SELECT 1 FROM public.\"PaymentExecution\" WHERE \"id\" = execution_id AND xmin::TEXT = (pg_catalog.txid_current() % 4294967296)::TEXT)\n OR request.\"paymentSubjectType\" <> ''our_company'' OR e.\"paymentSubjectType\" <> ''our_company''\n OR request.\"sourceType\" NOT IN (''settlement'',''signed_settlement'',''contract_due'',''contract_advance'') OR version.\"contractId\" <> request.\"contractId\"\n OR version.\"signingSubjectType\" IS DISTINCT FROM ''our_company'' OR NOT public.\"jg_registered_payment_actor_current\"(e.\"executedByUserId\")\n OR NOT EXISTS(SELECT 1 FROM public.\"Contract\" contract WHERE contract.\"id\" = request.\"contractId\" AND contract.\"projectId\" = request.\"projectId\")\n OR e.\"companyEntityIdSnapshot\" IS DISTINCT FROM version.\"companyEntityIdSnapshot\"\n OR e.\"companyEntityNameSnapshot\" IS DISTINCT FROM version.\"companyEntityNameSnapshot\"\n OR e.\"companyEntityCreditCodeSnapshot\" IS DISTINCT FROM version.\"companyEntityCreditCodeSnapshot\"\n OR EXISTS(SELECT 1 FROM public.\"PaymentExecution\" prior JOIN public.\"PaymentExecutionWagePayableBinding\" wage ON wage.\"paymentExecutionId\" = prior.\"id\" WHERE prior.\"paymentRequestId\" = request.\"id\")\n OR EXISTS(SELECT 1 FROM public.\"PaymentExecution\" prior JOIN public.\"HistoricalWageSummaryPaymentExecutionLink\" wage ON wage.\"paymentExecutionId\" = prior.\"id\" WHERE prior.\"paymentRequestId\" = request.\"id\")\n THEN RAISE EXCEPTION ''registered payment current domain or actor authority is invalid''; END IF;\n IF before_update AND request.\"status\" NOT IN (''approved_pending_payment'',''partially_paid'') THEN RAISE EXCEPTION ''registered payment request is not awaiting execution''; END IF;\n PERFORM 1 FROM public.\"User\" WHERE \"id\" = e.\"executedByUserId\" FOR SHARE;\n PERFORM 1 FROM public.\"UserPosition\" WHERE \"userId\" = e.\"executedByUserId\" AND \"projectId\" IS NULL ORDER BY \"id\" FOR SHARE;\n SELECT pg_catalog.max(\"createdAt\") INTO newest_time FROM public.\"ApprovalInstance\" WHERE \"businessType\" = ''payment_request'' AND \"businessId\" = request.\"id\" AND \"flowType\" = ''payment.approve'';\n SELECT pg_catalog.count(*) INTO newest_count FROM public.\"ApprovalInstance\" WHERE \"businessType\" = ''payment_request'' AND \"businessId\" = request.\"id\" AND \"flowType\" = ''payment.approve'' AND \"createdAt\" = newest_time;\n IF newest_count <> 1 THEN RAISE EXCEPTION ''registered payment latest approval round is missing or ambiguous''; END IF;\n SELECT * INTO STRICT round FROM public.\"ApprovalInstance\" WHERE \"businessType\" = ''payment_request'' AND \"businessId\" = request.\"id\" AND \"flowType\" = ''payment.approve'' AND \"createdAt\" = newest_time FOR SHARE;\n frozen_round := pg_catalog.jsonb_build_object(''id'',round.\"id\",''businessType'',round.\"businessType\",''businessId'',round.\"businessId\",''flowType'',round.\"flowType\",''status'',round.\"status\",''createdAt'',public.\"jg_registered_timestamp_iso\"(round.\"createdAt\"));\n IF round.\"status\" <> ''approved'' OR NOT coalesce(pg_catalog.jsonb_typeof(authority) = ''object'' AND authority->''schemaVersion'' = ''1''::JSONB\n   AND authority->>''paymentRequestId'' = request.\"id\" AND authority->>''projectId'' = request.\"projectId\"\n   AND authority->>''contractId'' = request.\"contractId\" AND authority->>''contractVersionId'' = version.\"id\"\n   AND authority->>''sourceType'' = request.\"sourceType\" AND authority->>''paymentSubjectType'' = ''our_company''\n   AND authority->>''signingSubjectType'' = ''our_company'' AND authority->''approvalRound'' = frozen_round\n   AND authority->>''requestStatusBeforeExecution'' IN (''approved_pending_payment'',''partially_paid''),FALSE)\n THEN RAISE EXCEPTION ''registered payment event cannot self-assert approval or domain coordinates''; END IF;\n IF before_update AND authority->>''requestStatusBeforeExecution'' IS DISTINCT FROM request.\"status\" THEN RAISE EXCEPTION ''registered payment event has a different original status''; END IF;\n IF NOT coalesce(pg_catalog.jsonb_typeof(authority->''paidAmountBeforeExecution'') = ''string'' AND pg_catalog.jsonb_typeof(authority->''approvedAmountCents'') = ''string''\n   AND authority->>''paidAmountBeforeExecution'' ~ ''^[0-9]+$'' AND authority->>''approvedAmountCents'' ~ ''^[0-9]+$''\n   AND authority->>''approvedAmountCents'' = coalesce(request.\"approvedAmountCents\",request.\"requestedAmountCents\")::TEXT,FALSE) THEN\n   RAISE EXCEPTION ''registered payment event requires server request capacity coordinates'';\n END IF;\n IF before_update THEN\n   IF authority->>''paidAmountBeforeExecution'' IS DISTINCT FROM request.\"paidAmountCents\"::TEXT OR\n      request.\"paidAmountCents\"::NUMERIC + e.\"amountCents\" > coalesce(request.\"approvedAmountCents\",request.\"requestedAmountCents\")::NUMERIC THEN\n     RAISE EXCEPTION ''registered payment exceeds original approved request capacity'';\n   END IF;\n ELSE\n   IF request.\"paidAmountCents\"::NUMERIC <> (authority->>''paidAmountBeforeExecution'')::NUMERIC + e.\"amountCents\" OR\n      request.\"paidAmountCents\" > coalesce(request.\"approvedAmountCents\",request.\"requestedAmountCents\") OR\n      request.\"status\" IS DISTINCT FROM (CASE WHEN request.\"paidAmountCents\" >= coalesce(request.\"approvedAmountCents\",request.\"requestedAmountCents\") THEN ''paid'' ELSE ''partially_paid'' END) THEN\n     RAISE EXCEPTION ''registered payment must commit exactly one matching request paid consequence'';\n   END IF;\n END IF;\n -- Preserve task07''s frozen original inactive company continuation. A new\n -- inactive payer cannot become eligible merely by appearing in earlier rows.\n SELECT * INTO STRICT company FROM public.\"CompanyEntity\" WHERE \"id\" = version.\"companyEntityIdSnapshot\" FOR SHARE;\n IF NOT company.\"isActive\" THEN\n   SELECT * INTO frozen_company FROM public.\"CompanyEntityVersion\" WHERE \"id\" = version.\"companyEntityVersionId\" FOR SHARE;\n   IF version.\"status\" NOT IN (''effective'',''superseded'') OR frozen_company.\"id\" IS NULL OR NOT frozen_company.\"isActive\"\n      OR pg_catalog.length(pg_catalog.btrim(version.\"companyEntityNameSnapshot\")) = 0 OR pg_catalog.length(pg_catalog.btrim(version.\"companyEntityCreditCodeSnapshot\")) = 0\n      OR frozen_company.\"companyEntityId\" <> company.\"id\" OR frozen_company.\"name\" IS DISTINCT FROM version.\"companyEntityNameSnapshot\"\n      OR frozen_company.\"unifiedSocialCreditCode\" IS DISTINCT FROM version.\"companyEntityCreditCodeSnapshot\"\n   THEN RAISE EXCEPTION ''registered payment inactive original company lacks frozen continuation proof''; END IF;\n END IF;\n SELECT account.\"companyEntityId\" INTO payer_company_id FROM public.\"RegisteredPaymentFunding\" funding JOIN public.\"RegisteredFundAccount\" account ON account.\"id\" = funding.\"accountId\" WHERE funding.\"executionId\" = execution_id;\n IF payer_company_id IS NOT NULL AND payer_company_id IS DISTINCT FROM version.\"companyEntityIdSnapshot\" AND EXISTS(SELECT 1 FROM public.\"CompanyEntity\" WHERE \"id\" = payer_company_id AND NOT \"isActive\") THEN\n   RAISE EXCEPTION ''registered payment cannot newly choose an inactive proxy payer'';\n END IF;\nEND ","bodySha256":"77e9f30198e54d26be841f10ebb3094fdadc9ab7f5a0852dd32504d20eb455ec","language":"plpgsql","securityDefiner":false,"strict":false,"volatility":"v","parallel":"u","returnType":"void","returnsSet":false,"searchPath":"pg_catalog,public,pg_temp","provenance":{"name":"jg_assert_registered_payment_write_authority","declaredArguments":"execution_id TEXT, authority JSONB, before_update BOOLEAN","source":"services/api/prisma/prepared/task16/registered-write-authority.sql","line":94,"prosrcSha256":"f7610bde1935af21a6b641242433f149b755f50bcb7e982fef36bf4e22c5518d","signature":"public.jg_assert_registered_payment_write_authority(TEXT,JSONB,BOOLEAN)"},"interface":{"argumentNames":["execution_id","authority","before_update"],"inputArgumentTypes":["text","jsonb","bool"],"allArgumentTypes":null,"argumentModes":null,"defaultArgumentCount":0,"variadicType":null,"kind":"f","leakproof":false,"support":null}},{"signature":"public.jg_registered_contract_history_basis(TEXT)","owner":"jg_task01_owner","body":"\n WITH records AS (\n   SELECT t.\"id\", t.\"historicalPaidCents\" <> 0 OR t.\"historicalProxyPaidCents\" <> 0 OR t.\"historicalAdvancePaidCents\" <> 0 AS has_paid,\n     ''{\"id\":'' || pg_catalog.to_json(t.\"id\")::TEXT || '',\"contractId\":'' || pg_catalog.to_json(t.\"contractId\")::TEXT ||\n     '',\"contractVersionId\":'' || pg_catalog.to_json(t.\"contractVersionId\")::TEXT || '',\"paymentTermsVersionId\":'' || pg_catalog.to_json(t.\"paymentTermsVersionId\")::TEXT ||\n     '',\"updatedAt\":'' || pg_catalog.to_json(public.\"jg_registered_timestamp_iso\"(t.\"updatedAt\"))::TEXT ||\n     '',\"confirmedAt\":'' || pg_catalog.to_json(public.\"jg_registered_timestamp_iso\"(t.\"historicalBalanceConfirmedAt\"))::TEXT ||\n     '',\"activatedAt\":'' || coalesce(pg_catalog.to_json(public.\"jg_registered_timestamp_iso\"(t.\"activatedAt\"))::TEXT,''null'') ||\n     '',\"historicalPaidCents\":'' || pg_catalog.to_json(t.\"historicalPaidCents\"::TEXT)::TEXT ||\n     '',\"historicalProxyPaidCents\":'' || pg_catalog.to_json(t.\"historicalProxyPaidCents\"::TEXT)::TEXT ||\n     '',\"historicalAdvancePaidCents\":'' || pg_catalog.to_json(t.\"historicalAdvancePaidCents\"::TEXT)::TEXT || ''}'' AS canonical\n   FROM public.\"ContractTakeover\" t WHERE t.\"contractId\" = contract_id AND t.\"takeoverStatus\" = ''confirmed'' AND t.\"historicalBalanceConfirmedAt\" IS NOT NULL\n ), revision_state AS (\n   SELECT public.\"jg_registered_history_read_revision\"(contract_id) AS value\n ), grouped AS (\n   SELECT coalesce(pg_catalog.bool_or(has_paid),FALSE) AS required,\n     ''['' || coalesce(pg_catalog.string_agg(canonical,'','' ORDER BY \"id\"),'''') || '']'' AS canonical_records FROM records\n )\n SELECT pg_catalog.jsonb_build_object(''required'',required,''revision'',revision_state.value::TEXT,''records'',canonical_records::JSONB,\n   ''fingerprint'',pg_catalog.encode(public.digest(pg_catalog.convert_to(''{\"contractId\":'' || pg_catalog.to_json(contract_id)::TEXT || '',\"revision\":'' || pg_catalog.to_json(revision_state.value::TEXT)::TEXT || '',\"records\":'' || canonical_records || ''}'',''UTF8''),''sha256''),''hex''))\n FROM grouped CROSS JOIN revision_state;\n","bodySha256":"1b74d23ad6f2dd7b6a036c24c95e517b6d3f71bd2d48f225ee95d1e2385f007e","language":"sql","securityDefiner":false,"strict":false,"volatility":"s","parallel":"u","returnType":"jsonb","returnsSet":false,"searchPath":"pg_catalog,public,pg_temp","provenance":{"name":"jg_registered_contract_history_basis","declaredArguments":"contract_id TEXT","source":"services/api/prisma/prepared/task16/registered-write-authority.sql","line":37,"prosrcSha256":"1b74d23ad6f2dd7b6a036c24c95e517b6d3f71bd2d48f225ee95d1e2385f007e","signature":"public.jg_registered_contract_history_basis(TEXT)"},"interface":{"argumentNames":["contract_id"],"inputArgumentTypes":["text"],"allArgumentTypes":null,"argumentModes":null,"defaultArgumentCount":0,"variadicType":null,"kind":"f","leakproof":false,"support":null}},{"signature":"public.jg_registered_history_lock_revision(TEXT)","owner":"jg_task01_owner","body":"\nBEGIN\n IF pg_catalog.current_setting(''transaction_isolation'') <> ''serializable'' THEN RAISE EXCEPTION USING ERRCODE=''40001'',MESSAGE=''registered payment history basis requires Serializable transaction''; END IF;\n RETURN public.\"jg_registered_history_try_lock_internal\"(contract_id);\nEND ","bodySha256":"a7ef2d13cc02644149a0b291ded20f68b4ccb0320065f2d93b741db5d8f169e7","language":"plpgsql","securityDefiner":true,"strict":false,"volatility":"v","parallel":"u","returnType":"int8","returnsSet":false,"searchPath":"pg_catalog,public,pg_temp","provenance":{"name":"jg_registered_history_lock_revision","declaredArguments":"contract_id TEXT","source":"services/api/prisma/prepared/task16/registered-history-revision.sql","line":54,"prosrcSha256":"a7ef2d13cc02644149a0b291ded20f68b4ccb0320065f2d93b741db5d8f169e7","signature":"public.jg_registered_history_lock_revision(TEXT)"},"interface":{"argumentNames":["contract_id"],"inputArgumentTypes":["text"],"allArgumentTypes":null,"argumentModes":null,"defaultArgumentCount":0,"variadicType":null,"kind":"f","leakproof":false,"support":null}},{"signature":"public.jg_registered_history_read_revision(TEXT)","owner":"jg_task01_owner","body":"\n SELECT \"revision\" FROM public.\"RegisteredContractHistoryRevision\" WHERE \"contractId\" = contract_id;\n","bodySha256":"8290a6ccaea0f1ff808bc927d4cd32b50052e856925088ad110bbe911b75959a","language":"sql","securityDefiner":true,"strict":false,"volatility":"s","parallel":"u","returnType":"int8","returnsSet":false,"searchPath":"pg_catalog,public,pg_temp","provenance":{"name":"jg_registered_history_read_revision","declaredArguments":"contract_id TEXT","source":"services/api/prisma/prepared/task16/registered-history-revision.sql","line":50,"prosrcSha256":"8290a6ccaea0f1ff808bc927d4cd32b50052e856925088ad110bbe911b75959a","signature":"public.jg_registered_history_read_revision(TEXT)"},"interface":{"argumentNames":["contract_id"],"inputArgumentTypes":["text"],"allArgumentTypes":null,"argumentModes":null,"defaultArgumentCount":0,"variadicType":null,"kind":"f","leakproof":false,"support":null}},{"signature":"public.jg_registered_operating_scope_lock(TEXT)","owner":"jg_task01_owner","body":"\nBEGIN\n RETURN QUERY SELECT p.\"id\",p.\"operatingLedgerEffectiveDate\" FROM public.\"Project\" p WHERE p.\"id\"=project_id FOR UPDATE NOWAIT;\n IF NOT FOUND THEN RAISE EXCEPTION ''registered payment requires an existing project scope''; END IF;\nEND ","bodySha256":"85d573b7cd9e5569b67ff695eb9aa3f336396eb3ff9e8cae1fe97da5c5e4b947","language":"plpgsql","securityDefiner":true,"strict":false,"volatility":"v","parallel":"u","returnType":"record","returnsSet":true,"searchPath":"pg_catalog,public,pg_temp","provenance":{"name":"jg_registered_operating_scope_lock","declaredArguments":"project_id TEXT","source":"services/api/prisma/prepared/task16/registered-funding.sql","line":19,"prosrcSha256":"85d573b7cd9e5569b67ff695eb9aa3f336396eb3ff9e8cae1fe97da5c5e4b947","signature":"public.jg_registered_operating_scope_lock(TEXT)"},"interface":{"argumentNames":["project_id","projectId","effectiveDate"],"inputArgumentTypes":["text"],"allArgumentTypes":["text","text","date"],"argumentModes":["i","t","t"],"defaultArgumentCount":0,"variadicType":null,"kind":"f","leakproof":false,"support":null}},{"signature":"public.jg_registered_payment_actor_current(TEXT)","owner":"jg_task01_owner","body":"\n SELECT EXISTS(SELECT 1 FROM public.\"User\" WHERE \"id\" = actor_id AND \"isActive\")\n AND EXISTS(SELECT 1 FROM public.\"UserPosition\" assignment JOIN public.\"Position\" pos ON pos.\"id\" = assignment.\"positionId\"\n   WHERE assignment.\"userId\" = actor_id AND assignment.\"projectId\" IS NULL AND pos.\"key\" IN (''finance_staff'',''finance_director'',''comprehensive_director''))\n AND NOT EXISTS(SELECT 1 FROM public.\"UserPosition\" assignment LEFT JOIN public.\"Position\" pos ON pos.\"id\" = assignment.\"positionId\"\n   WHERE assignment.\"userId\" = actor_id AND assignment.\"projectId\" IS NULL AND\n   (pos.\"id\" IS NULL OR pos.\"key\" NOT IN (''chairman'',''general_manager'',''engineering_department_director'',''finance_staff'',''finance_director'',''contract_director'',''contract_staff'',''budget_director'',''material_director'',''comprehensive_director'',''super_admin'')));\n","bodySha256":"f249ecd2ebc423ba1fef7c6ad8f69be9cd9828ee31d30bbd3543492c1d9c861e","language":"sql","securityDefiner":false,"strict":false,"volatility":"s","parallel":"u","returnType":"bool","returnsSet":false,"searchPath":"pg_catalog,public,pg_temp","provenance":{"name":"jg_registered_payment_actor_current","declaredArguments":"actor_id TEXT","source":"services/api/prisma/prepared/task16/registered-write-authority.sql","line":84,"prosrcSha256":"f249ecd2ebc423ba1fef7c6ad8f69be9cd9828ee31d30bbd3543492c1d9c861e","signature":"public.jg_registered_payment_actor_current(TEXT)"},"interface":{"argumentNames":["actor_id"],"inputArgumentTypes":["text"],"allArgumentTypes":null,"argumentModes":null,"defaultArgumentCount":0,"variadicType":null,"kind":"f","leakproof":false,"support":null}},{"signature":"public.jg_registered_payment_source_matches(TEXT,TEXT,BIGINT,TEXT,TEXT)","owner":"jg_task01_owner","body":"\n SELECT EXISTS (\n   SELECT 1 FROM public.\"PaymentExecution\" e\n     JOIN public.\"PaymentRequest\" request ON request.\"id\" = e.\"paymentRequestId\"\n     JOIN public.\"RegisteredPaymentFunding\" f ON f.\"executionId\" = e.\"id\"\n     JOIN public.\"RegisteredFundAccount\" a ON a.\"id\" = f.\"accountId\"\n     JOIN public.\"FundAccountBalanceRegistration\" r ON r.\"id\" = f.\"balanceRegistrationId\" AND r.\"accountId\" = a.\"id\"\n   WHERE e.\"id\" = execution_id AND e.\"paymentSubjectType\" = ''our_company''\n     AND request.\"projectId\" = project_id AND e.\"amountCents\" = amount_cents AND amount_cents > 0\n     AND f.\"actualPayerKind\" = payer_kind AND f.\"actualPayerId\" = payer_id\n     AND r.\"status\" = ''confirmed''\n     AND ((a.\"kind\" = ''company'' AND payer_kind = ''participating_company'' AND a.\"companyEntityId\" = payer_id\n           AND f.\"actualPayerSnapshot\"->>''companyEntityId'' = payer_id AND pg_catalog.length(pg_catalog.btrim(f.\"actualPayerSnapshot\"->>''name'')) > 0)\n       OR (a.\"kind\" = ''public_cash'' AND a.\"companyEntityId\" IS NULL AND payer_kind = ''public_cash'' AND payer_id = ''public_cash''\n           AND f.\"actualPayerSnapshot\"->>''scopeKey'' = ''public_cash''))\n     AND ((f.\"openingTreatment\" = ''included'' AND NOT EXISTS(SELECT 1 FROM public.\"RegisteredFundPaymentAllocation\" p WHERE p.\"executionId\" = e.\"id\"))\n       OR (f.\"openingTreatment\" = ''not_included'' AND (SELECT coalesce(pg_catalog.sum(p.\"amountCents\"),0) FROM public.\"RegisteredFundPaymentAllocation\" p WHERE p.\"executionId\" = e.\"id\") = amount_cents))\n     AND NOT EXISTS(SELECT 1 FROM public.\"RegisteredFundPaymentAllocation\" p JOIN public.\"FundAccountSourceBatch\" s ON s.\"id\" = p.\"sourceBatchId\" WHERE p.\"executionId\" = e.\"id\" AND (p.\"accountId\" <> a.\"id\" OR s.\"registrationId\" <> r.\"id\"))\n     -- Permanent provenance freezes the round seen at successful insertion.\n     -- Deliberately no current role/latest round/history-basis status here.\n     AND EXISTS(SELECT 1 FROM public.\"RegisteredPaymentEvent\" event\n       JOIN public.\"ContractVersion\" version ON version.\"id\" = event.\"payload\"->''writeAuthority''->>''contractVersionId''\n       JOIN public.\"ApprovalInstance\" approved_round ON approved_round.\"id\" = event.\"payload\"->''writeAuthority''->''approvalRound''->>''id''\n       WHERE event.\"executionId\" = e.\"id\" AND event.\"payload\"->>''executionId'' = e.\"id\"\n       AND event.\"payload\"->>''accountId'' = a.\"id\" AND event.\"payload\"->>''balanceRegistrationId'' = r.\"id\"\n       AND event.\"payload\"->''writeAuthority''->>''schemaVersion'' = ''1''\n       AND pg_catalog.jsonb_typeof(event.\"payload\"->''writeAuthority''->''contractHistoryRevision'') = ''string''\n       AND event.\"payload\"->''writeAuthority''->>''contractHistoryRevision'' ~ ''^[0-9]+$''\n       AND (f.\"contractHistoryConfirmation\" IS NULL OR f.\"contractHistoryConfirmation\"->''basis''->>''revision'' = event.\"payload\"->''writeAuthority''->>''contractHistoryRevision'')\n       AND event.\"payload\"->''writeAuthority''->>''paymentRequestId'' = e.\"paymentRequestId\"\n       AND event.\"payload\"->''writeAuthority''->>''projectId'' = request.\"projectId\"\n       AND event.\"payload\"->''writeAuthority''->>''contractId'' = request.\"contractId\"\n       AND version.\"id\" = request.\"contractVersionId\" AND version.\"contractId\" = request.\"contractId\"\n       AND event.\"payload\"->''writeAuthority''->>''sourceType'' = request.\"sourceType\"\n       AND event.\"payload\"->''writeAuthority''->>''sourceType'' IN (''settlement'',''signed_settlement'',''contract_due'',''contract_advance'')\n       AND event.\"payload\"->''writeAuthority''->>''paymentSubjectType'' = ''our_company''\n       AND event.\"payload\"->''writeAuthority''->>''signingSubjectType'' = ''our_company''\n       AND event.\"payload\"->''writeAuthority''->>''requestStatusBeforeExecution'' IN (''approved_pending_payment'',''partially_paid'')\n       AND event.\"payload\"->''writeAuthority''->''approvalRound''->>''businessType'' = ''payment_request''\n       AND event.\"payload\"->''writeAuthority''->''approvalRound''->>''businessId'' = e.\"paymentRequestId\"\n       AND event.\"payload\"->''writeAuthority''->''approvalRound''->>''flowType'' = ''payment.approve''\n       AND event.\"payload\"->''writeAuthority''->''approvalRound''->>''status'' = ''approved''\n       AND approved_round.\"businessType\" = ''payment_request'' AND approved_round.\"businessId\" = e.\"paymentRequestId\" AND approved_round.\"flowType\" = ''payment.approve''\n       AND event.\"payload\"->''writeAuthority''->''approvalRound''->>''createdAt'' = public.\"jg_registered_timestamp_iso\"(approved_round.\"createdAt\"))\n );\n","bodySha256":"fb22af5b80541a1f2f779a08c0f351d7109a04013239274a949eeac0f540813a","language":"sql","securityDefiner":false,"strict":false,"volatility":"s","parallel":"u","returnType":"bool","returnsSet":false,"searchPath":"pg_catalog,public,pg_temp","provenance":{"name":"jg_registered_payment_source_matches","declaredArguments":"execution_id TEXT, project_id TEXT, amount_cents BIGINT, payer_kind TEXT, payer_id TEXT","source":"services/api/prisma/prepared/task16/registered-canonical-proof.sql","line":4,"prosrcSha256":"559912af7f1fb7ceca8e108cedc10e9e9c973c089e0d367a4e37e0f5e1a42d74","signature":"public.jg_registered_payment_source_matches(TEXT,TEXT,BIGINT,TEXT,TEXT)"},"interface":{"argumentNames":["execution_id","project_id","amount_cents","payer_kind","payer_id"],"inputArgumentTypes":["text","text","int8","text","text"],"allArgumentTypes":null,"argumentModes":null,"defaultArgumentCount":0,"variadicType":null,"kind":"f","leakproof":false,"support":null}},{"signature":"public.jg_registered_timestamp_iso(TIMESTAMP WITHOUT TIME ZONE)","owner":"jg_task01_owner","body":"\nBEGIN\n IF NOT pg_catalog.isfinite(p_value) OR extract(year FROM p_value) NOT BETWEEN 1 AND 9999 THEN RAISE EXCEPTION ''registered payment timestamp is outside reviewed ISO encoding''; END IF;\n RETURN pg_catalog.to_char(p_value,''YYYY-MM-DD\"T\"HH24:MI:SS.MS\"Z\"'');\nEND ","bodySha256":"1a8c52fca68dea1184c84f964a2ad872a7a9319f7d8eef236ec4f9bde1782b23","language":"plpgsql","securityDefiner":false,"strict":true,"volatility":"i","parallel":"u","returnType":"text","returnsSet":false,"searchPath":"pg_catalog,public,pg_temp","provenance":{"name":"jg_registered_timestamp_iso","declaredArguments":"p_value TIMESTAMP WITHOUT TIME ZONE","source":"services/api/prisma/prepared/task16/registered-write-authority.sql","line":9,"prosrcSha256":"1a8c52fca68dea1184c84f964a2ad872a7a9319f7d8eef236ec4f9bde1782b23","signature":"public.jg_registered_timestamp_iso(TIMESTAMP WITHOUT TIME ZONE)"},"interface":{"argumentNames":["p_value"],"inputArgumentTypes":["timestamp without time zone"],"allArgumentTypes":null,"argumentModes":null,"defaultArgumentCount":0,"variadicType":null,"kind":"f","leakproof":false,"support":null}}]'::jsonb) proof WHERE NOT EXISTS(SELECT 1 FROM pg_catalog.pg_proc p JOIN pg_catalog.pg_roles r ON r.oid=p.proowner JOIN pg_catalog.pg_language l ON l.oid=p.prolang WHERE p.oid=pg_catalog.to_regprocedure(proof->>'signature') AND p.proowner=current_user::regrole::oid AND p.prosrc=proof->>'body' AND p.prosecdef=(proof->>'securityDefiner')::boolean AND p.proisstrict=(proof->>'strict')::boolean AND p.provolatile::text=proof->>'volatility' AND p.proparallel::text=proof->>'parallel' AND l.lanname=proof->>'language' AND p.prorettype=pg_catalog.to_regtype('pg_catalog.'||(proof->>'returnType')) AND p.proretset=(proof->>'returnsSet')::boolean AND p.prokind='f' AND NOT p.proleakproof AND p.prosupport=0 AND p.pronargdefaults=0 AND p.proargdefaults IS NULL AND p.provariadic=0 AND p.proargnames IS NOT DISTINCT FROM (CASE WHEN pg_catalog.jsonb_typeof(proof->'interface'->'argumentNames')='array' THEN ARRAY(SELECT value FROM pg_catalog.jsonb_array_elements_text(proof->'interface'->'argumentNames') WITH ORDINALITY metadata(value,ordinal) ORDER BY ordinal) ELSE NULL::text[] END) AND p.proallargtypes IS NOT DISTINCT FROM (CASE WHEN pg_catalog.jsonb_typeof(proof->'interface'->'allArgumentTypes')='array' THEN ARRAY(SELECT pg_catalog.to_regtype(value)::oid FROM pg_catalog.jsonb_array_elements_text(proof->'interface'->'allArgumentTypes') WITH ORDINALITY metadata(value,ordinal) ORDER BY ordinal) ELSE NULL::oid[] END) AND p.proargmodes IS NOT DISTINCT FROM (CASE WHEN pg_catalog.jsonb_typeof(proof->'interface'->'argumentModes')='array' THEN ARRAY(SELECT value::"char" FROM pg_catalog.jsonb_array_elements_text(proof->'interface'->'argumentModes') WITH ORDINALITY metadata(value,ordinal) ORDER BY ordinal) ELSE NULL::"char"[] END) AND p.proargtypes::text=coalesce((SELECT pg_catalog.string_agg(pg_catalog.to_regtype(value)::oid::text,' ' ORDER BY ordinal) FROM pg_catalog.jsonb_array_elements_text(proof->'interface'->'inputArgumentTypes') WITH ORDINALITY arg(value,ordinal)),'') AND (CASE WHEN proof->'searchPath'='null'::jsonb THEN p.proconfig IS NULL ELSE pg_catalog.cardinality(p.proconfig)=1 AND pg_catalog.regexp_replace(p.proconfig[1],'[[:space:]]','','g')='search_path='||(proof->>'searchPath') END)))) THEN RAISE EXCEPTION 'REGISTERED_VOUCHER_PAYMENT_PROOF'; END IF; END $payment_proofs$;
DO $grants$ DECLARE app name; e record; BEGIN SELECT pg_get_userbyid("applicationRoleOid") INTO STRICT app FROM public.jg_contract_direct_upward_closure_v2 WHERE "protocolVersion"=2;
REVOKE EXECUTE ON FUNCTION public.jg_read_registered_payment_voucher_binding_v1(text,text,text) FROM PUBLIC;
EXECUTE format('GRANT EXECUTE ON FUNCTION public.jg_check_registered_payment_voucher_binding_v1(text,text,text), public.jg_read_registered_payment_voucher_binding_v1(text,text,text) TO %I',app);
FOR e IN SELECT signature FROM jsonb_to_recordset('[{"signature":"public.jg_assert_registered_payment_intercompany_complete(TEXT)","sha":"db3187e7bf952ec534f4b9d427553f36d8b0cfd23a7dbcd389e9b5dcfcc3c15c"},{"signature":"public.jg_assert_registered_payment_relationship(public.\"InterEntityRelationshipEntry\")","sha":"19dce206cfcdeb1f5e8cfd9f72abc4c11daf8207d003f8e81fac9dc7f72cad90"},{"signature":"public.jg_assert_registered_payment_write_authority(TEXT,JSONB,BOOLEAN)","sha":"77e9f30198e54d26be841f10ebb3094fdadc9ab7f5a0852dd32504d20eb455ec"},{"signature":"public.jg_registered_contract_history_basis(TEXT)","sha":"1b74d23ad6f2dd7b6a036c24c95e517b6d3f71bd2d48f225ee95d1e2385f007e"},{"signature":"public.jg_registered_history_lock_revision(TEXT)","sha":"a7ef2d13cc02644149a0b291ded20f68b4ccb0320065f2d93b741db5d8f169e7"},{"signature":"public.jg_registered_history_read_revision(TEXT)","sha":"8290a6ccaea0f1ff808bc927d4cd32b50052e856925088ad110bbe911b75959a"},{"signature":"public.jg_registered_operating_scope_lock(TEXT)","sha":"85d573b7cd9e5569b67ff695eb9aa3f336396eb3ff9e8cae1fe97da5c5e4b947"},{"signature":"public.jg_registered_payment_actor_current(TEXT)","sha":"f249ecd2ebc423ba1fef7c6ad8f69be9cd9828ee31d30bbd3543492c1d9c861e"},{"signature":"public.jg_registered_payment_source_matches(TEXT,TEXT,BIGINT,TEXT,TEXT)","sha":"fb22af5b80541a1f2f779a08c0f351d7109a04013239274a949eeac0f540813a"},{"signature":"public.jg_registered_timestamp_iso(TIMESTAMP WITHOUT TIME ZONE)","sha":"1a8c52fca68dea1184c84f964a2ad872a7a9319f7d8eef236ec4f9bde1782b23"}]'::jsonb) r(signature text,sha text) LOOP EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO %I',to_regprocedure(e.signature),app); END LOOP;
EXECUTE format('GRANT SELECT ("contentSha256","createdAt","executionId","uploadedByUserId"), INSERT ("executionId","fileId","uploadedByUserId","contentSha256","createdAt") ON public."RegisteredPaymentVoucher" TO %I',app);
END $grants$;
DO $closure_verify$ BEGIN IF public.jg_require_contract_direct_upward_source_v2() IS NULL THEN RAISE EXCEPTION 'PROTOTYPE_CLOSURE_NULL'; END IF; END $closure_verify$;

COMMIT;
