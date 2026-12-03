-- Migration-owner connection only. Run explicitly for the existing restricted
-- application role after the matching migration has been installed.
\getenv runtime_role OPERATING_LEDGER_RUNTIME_ROLE
BEGIN;
SELECT set_config('app.payment_financial_runtime_role', :'runtime_role', true);
DO $$
DECLARE
  target_role text := current_setting('app.payment_financial_runtime_role');
  routine text;
BEGIN
  IF target_role = current_user OR NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_roles WHERE rolname=target_role AND NOT rolsuper AND NOT rolcreaterole
      AND NOT rolcreatedb AND NOT rolreplication AND NOT rolbypassrls
  ) THEN RAISE EXCEPTION 'payment financial runtime must be a distinct restricted role'; END IF;
  IF NOT (has_column_privilege(target_role, 'public."PaymentRequest"', 'id', 'SELECT')
      AND has_column_privilege(target_role, 'public."PaymentRequest"', 'projectId', 'SELECT')
      AND has_column_privilege(target_role, 'public."PaymentExecution"', 'id', 'SELECT')
      AND has_column_privilege(target_role, 'public."PaymentExecution"', 'paymentRequestId', 'SELECT')
      AND has_column_privilege(target_role, 'public."PaymentExecutionRefund"', 'amountCents', 'SELECT')) THEN
    RAISE EXCEPTION 'payment financial runtime lacks existing payment read permissions';
  END IF;
  FOR routine IN SELECT unnest(ARRAY[
    'public.jg_read_payment_refund_capacity_v1(text,text)',
    'public.jg_read_payment_projection_corrections_v1(text,text[],timestamptz)',
    'public.jg_find_payment_projection_correction_executions_v1(text,timestamptz,text,integer)'
  ]) LOOP
    IF pg_catalog.to_regprocedure(routine) IS NULL THEN
      RAISE EXCEPTION 'payment financial routine missing: %', routine;
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_proc p,
        LATERAL pg_catalog.aclexplode(coalesce(p.proacl, pg_catalog.acldefault('f',p.proowner))) acl
        WHERE p.oid=pg_catalog.to_regprocedure(routine) AND acl.grantee=0 AND acl.privilege_type='EXECUTE') THEN
      RAISE EXCEPTION 'payment financial routine must not be public';
    END IF;
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO %I', routine, target_role);
    IF NOT has_function_privilege(target_role, routine, 'EXECUTE') OR
       has_function_privilege(target_role, routine, 'EXECUTE WITH GRANT OPTION') THEN
      RAISE EXCEPTION 'payment financial execute grant is not restricted';
    END IF;
  END LOOP;
END;
$$;
COMMIT;
