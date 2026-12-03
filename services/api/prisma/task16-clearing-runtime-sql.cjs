'use strict';

// The archive protocol has already bound the API login to this role OID.
// The caller adds its same-transaction peer/instance/354-ledger guard.
function clearingRuntimeSql(identity,runtimeName,runtimeOid) {
  const ident = value => typeof value === 'string' && /^[a-z_][a-z0-9_]{0,62}$/u.test(value);
  const oid = value => typeof value === 'string' && /^[1-9][0-9]{0,9}$/u.test(value) && BigInt(value) <= 0xffffffffn;
  if (!ident(runtimeName) || !oid(runtimeOid) || !ident(identity.database) ||
      !oid(identity.databaseOid) || !oid(identity.ownerOid) || !/^[0-9]+(?:\.[0-9]+)?$/u.test(identity.started) ||
      !Number.isInteger(identity.serverPort) || identity.serverPort < 1 || identity.serverPort > 65535) {
    throw new Error('PRODUCTION_CLEARING_RUNTIME_TARGET');
  }
  const tables = ['Item','Revision','Coverage','Resolution','DefinitionReversal','ResolutionLine','DecisionSeal']
    .map(suffix => 'public."ClearingReconciliation' + suffix + '"');
  const functions = ['public.pol275_active_coverage_occupancy(text)','public.pol275_append_reconciliation_set(text,text)'];
  const objects = (items, type) => 'ARRAY[' + items.map(name => "'" + name + "'::" + type).join(',') + ']';
  const actor = runtimeOid + '::oid', owner = "'jg_pol275_owner'::regrole";
  const bound = `EXISTS (SELECT FROM pg_roles r, pg_database d WHERE r.oid=${actor} AND r.rolname='${runtimeName}' AND r.rolcanlogin
    AND NOT (r.rolsuper OR r.rolcreatedb OR r.rolcreaterole OR r.rolreplication OR r.rolbypassrls)
    AND d.oid=${identity.databaseOid}::oid AND d.datname=current_database() AND d.datname='${identity.database}'
    AND d.datdba=${identity.ownerOid}::oid AND NOT pg_has_role(r.oid,d.datdba,'MEMBER')
    AND NOT pg_has_role(r.oid,${owner},'MEMBER') AND NOT pg_has_role(r.oid,'jg_pol275_runtime'::regrole,'MEMBER'))`;
  const legacyWrite = `(SELECT count(DISTINCT a.privilege_type)=3 FROM aclexplode(c.relacl) a WHERE a.grantee=${actor}
    AND a.grantor=c.relowner AND NOT a.is_grantable AND a.privilege_type IN ('INSERT','UPDATE','DELETE'))`;
  const afterWrite = `NOT has_table_privilege(${actor},c.oid,'INSERT,UPDATE,DELETE')
    AND NOT has_any_column_privilege(${actor},c.oid,'INSERT,UPDATE,REFERENCES')`;
  function verify(applied) {
    return `DO $clearing$ BEGIN IF NOT (${bound}
      AND NOT EXISTS (SELECT FROM pg_class c WHERE c.oid=ANY(${objects(tables,'regclass')})
        AND NOT (c.relkind='r' AND c.relowner=${owner} AND has_table_privilege(${actor},c.oid,'SELECT')
          AND NOT has_table_privilege(${actor},c.oid,'TRUNCATE,TRIGGER,REFERENCES') AND ${applied ? afterWrite : legacyWrite}))
      AND NOT EXISTS (SELECT FROM pg_proc p WHERE p.oid=ANY(${objects(functions,'regprocedure')})
        AND NOT (p.proowner=${owner} AND p.prosecdef AND has_function_privilege(${actor},p.oid,'EXECUTE')=${applied}
          AND NOT has_function_privilege(${actor},p.oid,'EXECUTE WITH GRANT OPTION'))))
      THEN RAISE EXCEPTION 'CLEARING_RUNTIME_ACL'; END IF; END $clearing$;`;
  }
  const login = `DO $login$ BEGIN IF current_user IS DISTINCT FROM session_user OR current_user::regrole::oid<>${actor}
    OR system_user IS DISTINCT FROM 'scram-sha-256:'||current_user OR current_setting('transaction_read_only')<>'on'
    OR inet_client_addr() IS DISTINCT FROM inet '127.0.0.1' OR inet_server_addr() IS DISTINCT FROM inet '127.0.0.1'
    OR inet_server_port() IS DISTINCT FROM ${identity.serverPort} OR NOT EXISTS(SELECT FROM pg_stat_ssl WHERE pid=pg_backend_pid() AND ssl)
    OR extract(epoch from pg_postmaster_start_time())::numeric::text IS DISTINCT FROM '${identity.started}'
    THEN RAISE EXCEPTION 'CLEARING_RUNTIME_LOGIN'; END IF; END $login$;`;
  const probe = `DO $probe$ BEGIN
    IF public.pol275_active_coverage_occupancy(NULL::text) IS DISTINCT FROM 0::bigint THEN RAISE EXCEPTION 'CLEARING_RUNTIME_OCCUPANCY'; END IF;
    BEGIN
      PERFORM public.pol275_append_reconciliation_set(NULL::text,'invalid-fingerprint');
      RAISE EXCEPTION 'CLEARING_RUNTIME_INVALID_FINGERPRINT_ACCEPTED';
    EXCEPTION WHEN check_violation THEN
      IF SQLERRM <> 'POL-275 事件版本指纹格式无效' THEN RAISE; END IF;
    END;
  END $probe$;`;
  return {
    before: `BEGIN READ ONLY; SET LOCAL search_path=pg_catalog; ${login} ${verify(false)} ROLLBACK;`,
    install: `BEGIN ISOLATION LEVEL SERIALIZABLE READ WRITE;
SET LOCAL search_path=pg_catalog;
DO $binding$ BEGIN IF NOT EXISTS (SELECT FROM public.jg_contract_direct_pending_binding_v1
  WHERE "protocolVersion"=1 AND "databaseOid"=${identity.databaseOid}::oid AND "applicationRoleOid"=${actor})
  THEN RAISE EXCEPTION 'CLEARING_RUNTIME_BINDING'; END IF; END $binding$;
${verify(false)}
SET LOCAL ROLE jg_pol275_owner;
REVOKE INSERT, UPDATE, DELETE ON TABLE ${tables.join(', ')} FROM "${runtimeName}" RESTRICT;
GRANT EXECUTE ON FUNCTION ${functions.join(', ')} TO "${runtimeName}";
RESET ROLE;
${verify(true)}
COMMIT;`,
    after: `BEGIN READ ONLY; SET LOCAL search_path=pg_catalog; ${login} ${verify(true)} ${probe} ROLLBACK;`,
  };
}

module.exports = Object.freeze({clearingRuntimeSql});
