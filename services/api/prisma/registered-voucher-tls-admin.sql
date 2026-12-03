-- Administrator-only TLS witness for the registered-payment voucher runtime migration.
BEGIN;
SET LOCAL search_path=pg_catalog,pg_temp;
DO $preimage$
BEGIN
 IF current_user IS DISTINCT FROM session_user OR current_user::regrole::oid<>10
   OR NOT EXISTS(SELECT 1 FROM pg_roles WHERE oid=current_user::regrole::oid AND rolsuper)
   OR NOT COALESCE(((inet_client_addr()='127.0.0.1'::inet AND inet_server_addr()='127.0.0.1'::inet
        AND EXISTS(SELECT 1 FROM pg_stat_ssl WHERE pid=pg_backend_pid() AND ssl))
     OR (inet_client_addr() IS NULL AND inet_server_addr() IS NULL AND system_user='peer:'||current_user)),false)
   OR NOT EXISTS(SELECT 1 FROM public.jg_contract_direct_upward_closure_v2 c
     JOIN pg_database d ON d.oid=c."databaseOid" AND d.datname=current_database()
       AND d.datdba=c."anchorOwnerOid"
     JOIN pg_roles r ON r.oid=c."applicationRoleOid" AND r.rolcanlogin
       AND NOT (r.rolinherit OR r.rolsuper OR r.rolcreaterole OR r.rolcreatedb OR r.rolreplication OR r.rolbypassrls)
     WHERE c."protocolVersion"=2 AND c."namespaceOid"=to_regnamespace('public')
       AND c."applicationRoleOid"<>c."anchorOwnerOid"
       AND NOT EXISTS(SELECT 1 FROM pg_auth_members m WHERE r.oid IN(m.member,m.roleid)))
   OR (SELECT count(*) FROM public.jg_contract_direct_upward_closure_v2)<>1 THEN
  RAISE EXCEPTION 'REGISTERED_VOUCHER_TLS_INSTALL_SCOPE' USING ERRCODE='55000';
 END IF;
END $preimage$;
DO $install_tls$
BEGIN
 IF to_regprocedure('public.jg_registered_voucher_session_tls_v2()') IS NULL THEN
  EXECUTE $create$CREATE FUNCTION public.jg_registered_voucher_session_tls_v2() RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $tls$ SELECT COALESCE((SELECT c."applicationRoleOid"=session_user::regrole::oid AND role.rolcanlogin AND NOT(role.rolinherit OR role.rolsuper OR role.rolcreaterole OR role.rolcreatedb OR role.rolreplication OR role.rolbypassrls) AND NOT EXISTS(SELECT 1 FROM pg_catalog.pg_auth_members m WHERE role.oid IN(m.member,m.roleid)) FROM public.jg_contract_direct_upward_closure_v2 c JOIN pg_catalog.pg_roles role ON role.oid=c."applicationRoleOid" WHERE c."protocolVersion"=2),false) AND EXISTS(SELECT 1 FROM pg_catalog.pg_stat_ssl WHERE pid=pg_catalog.pg_backend_pid() AND ssl) $tls$;$create$;
 ELSE
  IF NOT EXISTS(SELECT 1 FROM pg_proc p JOIN pg_roles admin ON admin.oid=p.proowner
    CROSS JOIN public.jg_contract_direct_upward_closure_v2 c
    WHERE p.oid=to_regprocedure('public.jg_registered_voucher_session_tls_v2()')
      AND admin.oid=10 AND admin.rolsuper AND p.prosecdef AND p.prokind='f'
      AND NOT(p.proisstrict OR p.proretset OR p.proleakproof) AND p.provolatile='s' AND p.proparallel='u'
      AND p.prorettype='pg_catalog.bool'::regtype AND p.pronargs=0 AND p.pronargdefaults=0 AND p.prosupport=0
      AND p.proconfig=ARRAY['search_path=pg_catalog, pg_temp']
      AND encode(sha256(convert_to(p.prosrc,'UTF8')),'hex')='4ef50377c073d291d110d3f22067ccc96c965f24c5419809168ae8c1f7dc1d6a'
      AND (SELECT count(*)=3 AND bool_and(a.grantor=p.proowner AND a.grantee IN(p.proowner,c."anchorOwnerOid",c."applicationRoleOid") AND a.privilege_type='EXECUTE' AND NOT a.is_grantable) FROM aclexplode(p.proacl) a)) THEN
    RAISE EXCEPTION 'REGISTERED_VOUCHER_TLS_INSTALL_DRIFT' USING ERRCODE='55000';
  END IF;
 END IF;
END $install_tls$;
REVOKE ALL ON FUNCTION public.jg_registered_voucher_session_tls_v2() FROM PUBLIC;
DO $g$ DECLARE app name; own name; BEGIN SELECT pg_get_userbyid(c."applicationRoleOid"),pg_get_userbyid(c."anchorOwnerOid") INTO STRICT app,own FROM public.jg_contract_direct_upward_closure_v2 c WHERE c."protocolVersion"=2; EXECUTE format('GRANT EXECUTE ON FUNCTION public.jg_registered_voucher_session_tls_v2() TO %I,%I',app,own); END $g$;

COMMIT;
