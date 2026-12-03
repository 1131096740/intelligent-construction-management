BEGIN;
SET LOCAL search_path = pg_catalog, pg_temp;

-- 04100 has installed the two hooks, so the old count guard cannot run until this succeeds.
DO $manifest$
DECLARE
  owner_oid oid := current_user::regrole::oid;
  expected record;
  actual record;
  definition text;
  successor text;
BEGIN
  IF current_user<>session_user OR current_setting('session_replication_role')<>'origin'
    OR NOT EXISTS (SELECT FROM pg_database WHERE datname=current_database() AND datdba=owner_oid)
    OR (SELECT count(*) FROM public.jg_contract_direct_upward_closure_v2)<>1 THEN
    RAISE EXCEPTION 'SIGNED_SETTLEMENT_FILE_TRIGGER_INSTALL_SCOPE' USING ERRCODE='55000';
  END IF;

  LOCK TABLE public."FileObject" IN ACCESS EXCLUSIVE MODE NOWAIT;

  FOR expected IN SELECT * FROM (VALUES
    ('public.jg_require_contract_direct_upward_source_v2()','a90189d9789c53eab90eeb7f95f36acc1a25c76665ae037b10746ac7dc508977','c23b785882a1260124226e2fd334304ce875773353985a68cc02d0b18e4b623f',
      $prior$  IF jsonb_array_length(binding."triggers")+4<>(SELECT count(*) FROM pg_catalog.pg_trigger t$prior$,$next$  -- Admit only the two fixed signed-settlement hooks in addition to the sealed set.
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
  IF jsonb_array_length(binding."triggers")+6<>(SELECT count(*) FROM pg_catalog.pg_trigger t$next$),
    ('public.jg_upward_archive_catalog_projection_v2()','8f8d4395e0d01cec65a3bc7db9b94380e86880903d02ad02a19e05ba15a35959','27a265f819ef142b4c9847e397b8753225548b70ee15b5be38f0990aca716b33',
      $prior$a90189d9789c53eab90eeb7f95f36acc1a25c76665ae037b10746ac7dc508977$prior$,$next$c23b785882a1260124226e2fd334304ce875773353985a68cc02d0b18e4b623f$next$),
    ('public.jg_upward_direct_archive_admission_v1()','deee5013edcc1d652faa1d1051cfc36a5fca3f975b993fae52a069c5486e4c06','7de4386edfbfb395f41e6c948bddd2383ba9c9107519bf43ed8737cc212040a0',
      $prior$8f8d4395e0d01cec65a3bc7db9b94380e86880903d02ad02a19e05ba15a35959$prior$,$next$27a265f819ef142b4c9847e397b8753225548b70ee15b5be38f0990aca716b33$next$)
  ) pins(signature,prior_sha,next_sha,anchor,replacement)
  LOOP
    SELECT p.oid,p.prosrc,to_jsonb(p)-'prosrc' AS metadata INTO STRICT actual
      FROM pg_proc p JOIN pg_language l ON l.oid=p.prolang AND l.lanname='plpgsql'
      WHERE p.oid=to_regprocedure(expected.signature) AND p.proowner=owner_oid
        AND p.pronamespace=to_regnamespace('public')
        AND encode(sha256(convert_to(p.prosrc,'UTF8')),'hex')=expected.prior_sha;
    definition:=pg_get_functiondef(actual.oid);
    IF cardinality(string_to_array(definition,actual.prosrc))<>2
      OR cardinality(string_to_array(actual.prosrc,expected.anchor))<>2 THEN
      RAISE EXCEPTION 'SIGNED_SETTLEMENT_FILE_TRIGGER_PREIMAGE' USING ERRCODE='55000';
    END IF;
    successor:=replace(actual.prosrc,expected.anchor,expected.replacement);
    IF encode(sha256(convert_to(successor,'UTF8')),'hex')<>expected.next_sha THEN
      RAISE EXCEPTION 'SIGNED_SETTLEMENT_FILE_TRIGGER_DIGEST' USING ERRCODE='55000';
    END IF;
    EXECUTE replace(definition,actual.prosrc,successor);
    IF NOT EXISTS(SELECT FROM pg_proc p WHERE p.oid=actual.oid AND p.prosrc=successor
      AND to_jsonb(p)-'prosrc'=actual.metadata) THEN
      RAISE EXCEPTION 'SIGNED_SETTLEMENT_FILE_TRIGGER_POSTIMAGE' USING ERRCODE='55000';
    END IF;
  END LOOP;

  IF public.jg_require_contract_direct_upward_source_v2() IS DISTINCT FROM (
    SELECT encode(public.digest(convert_to(to_jsonb(bound)::text,'UTF8'),'sha256'),'hex')
    FROM public.jg_contract_direct_upward_closure_v2 bound
  ) THEN
    RAISE EXCEPTION 'SIGNED_SETTLEMENT_FILE_TRIGGER_CLOSURE' USING ERRCODE='55000';
  END IF;
END;
$manifest$;

COMMIT;
