from pathlib import Path
import sys


work = Path(sys.argv[1])
lane = sys.argv[2]
if lane not in {'standard', 'cash', 'company', 'browser-partial', 'browser-completion'}:
    raise SystemExit('TASK398_354_FIXTURE_LANE')


def replace(text, old, new, count=1):
    if text.count(old) != count:
        raise SystemExit('TASK398_354_FIXTURE_PREIMAGE')
    return text.replace(old, new)


api = work / 'services/api'
runner = api / 'prisma/run-task398-shared-standard-local.cjs'
text = runner.read_text()
# Clearing relations have a separate owner and are covered by the POL275 fixture.
clearing_tables = ('Item', 'Revision', 'Coverage', 'Resolution', 'DefinitionReversal', 'ResolutionLine', 'DecisionSeal')
read_tables = 'const excludedReadTables=['
text = replace(text, read_tables, read_tables+''.join(f'"ClearingReconciliation{table}",' for table in clearing_tables))
text = replace(text, 'p.proowner=10', 'p.proowner=current_user::regrole::oid', 4)
text = replace(text, 'grantee=10 AND grantor=10', 'grantee=p.proowner AND grantor=p.proowner', 2)
text = replace(text, "acldefault('f',10)", "acldefault('f',p.proowner)", 2)
text = replace(text, "AND a.grantor=10 AND a.privilege_type='EXECUTE'",
               "AND a.grantor=p.proowner AND a.privilege_type='EXECUTE'")
roles = ' const roleUrls={jg_task01_owner:context.ownerUrl,jg_task01_runtime:context.runtimeUrl,jg_task01_observer:context.observerUrl};'
text = replace(text, roles, ''' const runtimeEndpoint=new URL(context.runtimeUrl);
 runtimeEndpoint.searchParams.set("application_name","jg398_runtime");
''' + roles.replace('jg_task01_runtime:context.runtimeUrl', 'jg_task01_runtime:runtimeEndpoint.toString()'))
text = replace(text, """   ALTER DATABASE ${database} SET jg.task398_run_id='${short}';
   ALTER ROLE jg_task01_runtime SET application_name='jg398_runtime';
""", '')
# The registered database owns the marker. All three independent TLS clients read it back.
start = ' const protectedExec=await snapshotOwned280CashProfile(sql,fences);'
text = replace(text, start, start+'\n context.fixtureRoles.setTask398RunId();\n try {')
text = replace(text, ' return catalog;\n}\nlet', ' return catalog;\n } finally { context.fixtureRoles.clearTask398RunId(); }\n}\nlet')
# These two invokers retain the legacy default until the restricted fixture runs.
for variable, signature in (
    ('capacity', 'public.jg_registered_fund_transfer_capacity(text)'),
    ('successor', 'public.jg_public_cash_held_transfer_successor(text,text,text)'),
):
    entry = f" DECLARE {variable} oid := to_regprocedure('{signature}');\n BEGIN\n"
    text = replace(text, entry, entry+f'   REVOKE EXECUTE ON FUNCTION {signature} FROM PUBLIC RESTRICT;\n')
runner.write_text(text)

# The 354 installer retains the legacy registry ACL. Normalize it for the
# disposable fixture before the original restricted-writer check.
fixture = api / 'prisma/contract-bank-runtime-fixture.cjs'
text = replace(fixture.read_text(), '  routine_oid oid;\n', '  routine_oid oid;\n  file_caller name;\n')
guard = '    SELECT p.oid INTO STRICT routine_oid FROM pg_catalog.pg_proc p\n'
text = replace(text, guard, '''    ${owned280 ? `IF EXISTS (SELECT FROM pg_catalog.pg_proc p
      CROSS JOIN LATERAL pg_catalog.aclexplode(coalesce(p.proacl,pg_catalog.acldefault('f',p.proowner))) a
      WHERE p.oid=pg_catalog.to_regprocedure(signature) AND a.grantee=0) THEN
      SELECT p.oid INTO STRICT routine_oid FROM pg_catalog.pg_proc p
      WHERE p.oid=pg_catalog.to_regprocedure(signature) AND p.proowner=owner_oid
        AND p.pronamespace=pg_catalog.to_regnamespace('public') AND p.prokind='f' AND NOT p.prosecdef
        AND NOT EXISTS (SELECT FROM pg_catalog.aclexplode(coalesce(p.proacl,pg_catalog.acldefault('f',p.proowner))) a
          WHERE a.grantee=0 AND (a.grantor<>owner_oid OR a.privilege_type<>'EXECUTE' OR a.is_grantable));
      FOR file_caller IN
        SELECT DISTINCT r.rolname FROM public.jg_contract_direct_pending_binding_v1 b
        CROSS JOIN LATERAL pg_catalog.unnest(b."fileCallerOids") caller(oid)
        JOIN pg_catalog.pg_roles r ON r.oid=caller.oid
        WHERE b."protocolVersion"=1 AND b."recipeVersion"='contract-direct-pending-input-v1/1'
          AND r.oid<>owner_oid AND pg_catalog.has_function_privilege(r.oid,routine_oid,'EXECUTE')
      LOOP
        EXECUTE pg_catalog.format('GRANT EXECUTE ON FUNCTION %s TO %I',signature,file_caller);
      END LOOP;
      EXECUTE pg_catalog.format('REVOKE EXECUTE ON FUNCTION %s FROM PUBLIC RESTRICT',signature);
    END IF;` : ''}
''' + guard)
fixture.write_text(text)

cases = api / 'src/database'
restricted = """system_user=('scram-sha-256:'||session_user::text)
          AND EXISTS (SELECT FROM pg_catalog.pg_roles r WHERE r.oid=current_user::regrole::oid AND r.oid<>10
            AND r.rolcanlogin AND NOT (r.rolsuper OR r.rolcreatedb OR r.rolcreaterole OR r.rolreplication OR r.rolbypassrls))"""
if lane != 'browser-partial':
    witness = cases / 'task398-voucher281.test-support.ts'
    text = witness.read_text()
    text = replace(text, 'AND d.datdba=10', 'AND d.datdba=current_user::regrole::oid')
    text = replace(text, 'AND current_user::regrole::oid=10 AND inet_client_addr()',
                   'AND '+restricted+' AND inet_client_addr()')
    text = replace(text, 'WHERE datname=current_database() AND datdba=10)',
                   'WHERE datname=current_database() AND datdba=current_user::regrole::oid AND '+restricted+')')
    witness.write_text(text)

# The fixed users share the same database. Only the owner may own it.
observations = """, (SELECT datdba=current_user::regrole::oid FROM pg_catalog.pg_database
          WHERE datname=current_database()) AS "ownsDatabase",
          (current_user=session_user AND """ + restricted + """
          AND EXISTS (SELECT FROM pg_catalog.pg_stat_ssl WHERE pid=pg_backend_pid() AND ssl)) AS "restrictedTls" """
if lane in {'cash', 'company'}:
    handover = cases / 'task25-public-cash-handover.http.pg.spec.ts'
    text = handover.read_text()
    text = replace(text, 'AS superuser`', 'AS superuser'+observations+'`')
    text = replace(text, 'superuser: index === 0', 'superuser: false, ownsDatabase: index === 0, restrictedTls: true')
    handover.write_text(text)
if lane.startswith('browser-'):
    files = ['task16-real-browser.pg.spec.ts']
    if lane == 'browser-completion':
        files.append('task16-real-browser-completion.pg.spec.ts')
    for name in files:
        browser_case = cases / name
        text = browser_case.read_text()
        text = replace(text, 'AS superuser`', 'AS superuser'+observations+'`')
        text = replace(text, 'superuser:role==="jg_task01_owner"',
                       'superuser:false,ownsDatabase:role==="jg_task01_owner",restrictedTls:true')
        browser_case.write_text(text)
