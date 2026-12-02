from pathlib import Path
import sys


work = Path(sys.argv[1])
lane = sys.argv[2]
registered_runtime = len(sys.argv) == 4
if lane not in {'standard', 'cash', 'company', 'browser-partial', 'browser-completion'}:
    raise SystemExit('TASK398_354_FIXTURE_LANE')
if registered_runtime and lane not in {'standard', 'browser-completion'}:
    raise SystemExit('TASK398_354_VOUCHER_RUNTIME_LANE')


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
# Preserve the original clauses and report which permission invariant failed.
role_check = next(line for line in text.splitlines() if "THEN 'TASK398_ROLE_CHECK_OK'" in line)
prefix, checks = role_check.split('CASE WHEN ', 1)
base, *groups = checks.split(' AND (${')
groups[-1] = groups[-1].split(" THEN 'TASK398_ROLE_CHECK_OK'", 1)[0]
labels = ('DRAFT_DELETE', 'SIGNATURE_BINDING', 'APPROVAL_READ', 'SPOT_READ',
          'BUSINESS_READ', 'OBSERVER_READ', 'SENSITIVE_READ')
if len(groups) != len(labels) or any(not group.endswith('})') for group in groups):
    raise SystemExit('TASK398_354_ROLE_CHECK_PREIMAGE')
diagnosis = prefix + "CASE WHEN (" + base + ") IS NOT TRUE THEN 'ROLE_IDENTITY' "
diagnosis += ''.join("WHEN (${" + group + " IS NOT TRUE THEN '" + label + "' "
                     for group, label in zip(groups, labels))
diagnosis += "ELSE 'TASK398_ROLE_CHECK_OK' END;`);"
text = replace(text, role_check, diagnosis)
text = replace(text, 'if(!check.includes("TASK398_ROLE_CHECK_OK"))throw new Error("TASK398_ROLE_CHECK");', '''if(!check.includes("TASK398_ROLE_CHECK_OK")) {
  if (check.trim()==="BUSINESS_READ") {
   const differing = businessReadCheckSql(advanceExcludedReads,current280);
   const relations = differing.slice("NOT EXISTS(SELECT FROM ".length,-1);
   const detail = await sql("jiangkong",`SELECT coalesce(json_agg(row),'[]'::json) FROM (
     SELECT c.relname, pg_get_userbyid(c.relowner) AS owner,
       has_table_privilege('jg_task01_runtime',c.oid,'SELECT') AS can_read,
       has_table_privilege('jg_task01_runtime',c.oid,'SELECT WITH GRANT OPTION') AS can_delegate
     FROM ${relations} ORDER BY c.relname LIMIT 16) row;`);
   console.error("TASK398_BUSINESS_READ_FAILURE "+detail.trim());
  }
  throw new Error("TASK398_ROLE_CHECK_"+check.trim());
 }''')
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
if lane == 'standard' and not registered_runtime:
    finance_case = cases / 'task16-text-agreement-payments.http.pg.spec.ts'
    finance_case.write_text(replace(finance_case.read_text(),
        'process.env.TASK425_TEXT_FINANCE_353 === "1" ? 353',
        'process.env.TASK425_TEXT_FINANCE_353 === "1" ? 354'))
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
    if lane in {'standard', 'browser-completion'}:
        # 354 installs persistent runtime grants. The original fixture's
        # row and ACL checks are observations in this lane.
        insert = '''    const installed = await tx.$executeRaw`
      INSERT INTO public.jg_registered_payment_voucher_check_binding_v1 (
        database_oid, system_identifier, server_port, runtime_role_oid,
        execution_id, payment_id, project_id, actor_id, file_id, content_sha256, size_bytes, mime_type
      )
      SELECT d.oid, (SELECT system_identifier::text FROM pg_catalog.pg_control_system()), inet_server_port(),
        runtime.oid, execution.id, payment.id, payment."projectId", actor.id, file.id,
        file."contentSha256", file."sizeBytes", file."mimeType"
'''
        text = replace(text, insert, '    const [installed] = await tx.$queryRaw<Array<{ verified:boolean }>>`\n      SELECT EXISTS (SELECT 1\n')
        ledger = '257ea44623aee810067756893d93ba84769f1fce1581375e64457812fcd42ee2'
        text = replace(text, ledger, '886246f88c22ee6aca2a25c675f6f2e620d0b90725692aa7d56d1c2b895a7083')
        text = replace(text, '''        AND NOT has_function_privilege(runtime.oid,${signature},'EXECUTE');
    `;
    if (installed !== 1) throw new Error("TASK398_VOUCHER281_ACTIVATION");
    await tx.$executeRawUnsafe(
      "GRANT EXECUTE ON FUNCTION public.jg_check_registered_payment_voucher_binding_v1(text,text,text) TO jg_task01_runtime"
    );''', '''        AND has_function_privilege(runtime.oid,${signature},'EXECUTE')
        AND NOT EXISTS (SELECT FROM public.jg_registered_payment_voucher_check_binding_v1)
      ) AS verified;
    `;
    if (installed?.verified !== true) throw new Error("TASK398_VOUCHER354_UPLOAD_WITNESS");''')
        text = text[:text.index('export async function releaseOwned281VoucherCheck')] + '''export async function assertVoucherAcl354(owner: PrismaClient) {
  const [checks] = await owner.$queryRaw<Array<{ verified:boolean }>>`
    SELECT has_function_privilege('jg_task01_runtime',${signature},'EXECUTE')
      AND has_function_privilege('jg_task01_runtime','public.jg_read_registered_payment_voucher_binding_v1(text,text,text)','EXECUTE')
      AND NOT has_function_privilege('jg_task01_runtime','public.jg_project_owner_settlement_voucher_bound(text)','EXECUTE')
      AND NOT EXISTS (SELECT FROM public.jg_registered_payment_voucher_check_binding_v1) AS verified
  `;
  if (checks?.verified !== true) throw new Error("TASK398_VOUCHER354_ACL");
}

export async function assertOwnedVoucherRead354(owner: PrismaClient, executionId: string, fileId: string, actorId: string) {
  await assertVoucherAcl354(owner);
  const voucher = await owner.registeredPaymentVoucher.findUnique({where:{executionId}});
  if (voucher?.fileId !== fileId || voucher.uploadedByUserId !== actorId) throw new Error("TASK398_VOUCHER354_ATTACHMENT_WITNESS");
}
'''
        text = replace(text, 'activateOwned281VoucherCheck', 'assertOwnedVoucherUpload354')
    witness.write_text(text.replace('jg_task01_runtime', 'jg_fixture_runtime') if registered_runtime else text)

if lane in {'standard', 'browser-completion'}:
    voucher_spec = cases / ('task16-shared-standard.http.pg.spec.ts' if lane == 'standard' else 'task16-real-browser-completion.pg.spec.ts')
    text = voucher_spec.read_text()
    text = replace(text, 'activateOwned281VoucherCheck', 'assertOwnedVoucherUpload354', 2)
    text = replace(text, 'activateOwned282VoucherRead', 'assertOwnedVoucherRead354', 2)
    text = replace(text, 'releaseOwned281VoucherCheck', 'assertVoucherAcl354', 2)
    if lane == 'standard':
        text = replace(text, 'assertVoucherAcl354(owner,final.id,file.id)', 'assertVoucherAcl354(owner)')
        text = replace(text, '${file.id},${seeded.keeper})`).rejects.toMatchObject({meta:{code:"42501"}});\n     await expect(runtime.$queryRaw',
                       '${file.id},${seeded.keeper})`).rejects.toMatchObject({meta:{code:"55000"}});\n     await expect(runtime.$queryRaw')
        text = replace(text, '${file.id},${seeded.director})`).rejects.toMatchObject({meta:{code:"55000"}});',
                       '${file.id},${"missing-"+seeded.director})`).rejects.toMatchObject({meta:{code:"55000"}});')
        text = replace(text, '    await expect(runtime.$queryRaw`SELECT public.jg_read_registered_payment_voucher_binding_v1(${final.id},${file.id},${seeded.keeper})`).rejects.toMatchObject({meta:{code:"42501"}});\n', '')
    else:
        text = replace(text, 'assertVoucherAcl354(owner,voucherBinding.executionId,voucherBinding.fileId)', 'assertVoucherAcl354(owner)')
    voucher_spec.write_text(text.replace('jg_task01_runtime', 'jg_fixture_runtime') if registered_runtime else text)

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

if registered_runtime:
    # The permanently granted voucher routines apply to the application role
    # recorded by the archive migration. Bind that role's isolated TLS session.
    source = Path(sys.argv[3])
    text = source.read_text()
    text = replace(text, 'hostssl all ${owner} 127.0.0.1/32 scram-sha-256\n',
                   'hostssl ${database} jg_fixture_runtime 127.0.0.1/32 scram-sha-256\n'
                   'hostssl all ${owner} 127.0.0.1/32 scram-sha-256\n')
    text = replace(text, '      let active = true;',
                   '      let active = true, task398RuntimeUrl;')
    text = replace(text, "runtimeUrl:connection('jg_task01_runtime', credentials.runtime),",
                   "runtimeUrl:task398RuntimeUrl ?? connection('jg_task01_runtime', credentials.runtime),")
    clearing_relations = ', '.join(f'public."ClearingReconciliation{name}"' for name in clearing_tables)
    before = '        await consume(context(forward320?.sourceTree ?? originalTree,restore && !forward320));'
    text = replace(text, before, '''        need(candidate354&&qualifiedLedger.length===354&&
          ['TASK398_STANDARD_EXACT_354','TASK398_BROWSER_COMPLETION_EXACT_354'].includes(receipt.purpose),
          'TASK398_354_VOUCHER_RUNTIME_SCOPE');
        const secret=randomBytes(48).toString('hex');
        const verified=await jsonSql(`SELECT to_json(c."applicationRoleOid"='jg_fixture_runtime'::regrole::oid)
          FROM public.jg_contract_direct_upward_closure_v2 c WHERE c."protocolVersion"=2;`);
        need(verified===true,'TASK398_354_VOUCHER_APP_ROLE');
        const clearingTables = ''' + repr(clearing_relations) + ''';
        const clearingGrants = await jsonSql(`SELECT to_json(count(*)=7)
          FROM unnest(string_to_array('${clearingTables}', ', ')) names(relation)
          JOIN pg_class c ON c.oid=names.relation::regclass
          CROSS JOIN LATERAL aclexplode(c.relacl) a
          WHERE c.relowner='jg_pol275_owner'::regrole AND a.grantor=c.relowner
            AND a.grantee='jg_fixture_runtime'::regrole AND a.privilege_type='SELECT' AND NOT a.is_grantable;`);
        need(clearingGrants===true,'TASK398_354_CLEARING_SELECT_PREIMAGE');
        await sql(`BEGIN;
          SET LOCAL ROLE jg_pol275_owner;
          REVOKE SELECT ON TABLE ${clearingTables} FROM jg_fixture_runtime RESTRICT;
          RESET ROLE;
          ALTER ROLE jg_fixture_runtime CONNECTION LIMIT 2 PASSWORD '${secret}';
          COMMIT;`,{extra:adminPeer});
        try {
          const url=new URL(endpoint);
          url.username='jg_fixture_runtime';url.password=secret;
          task398RuntimeUrl=url.toString();
''' + before + '''
        } finally {
          await sql(`BEGIN;
            ALTER ROLE jg_fixture_runtime CONNECTION LIMIT 0 PASSWORD NULL;
            SET LOCAL ROLE jg_pol275_owner;
            GRANT SELECT ON TABLE ${clearingTables} TO jg_fixture_runtime;
            COMMIT;`,{extra:adminPeer});
        }''')
    source.with_name('task398-voucher-installer.cjs').write_text(text)
    # The restored application role starts with historical table-level reads.
    # Close those reads before the original fixture snapshots and grants columns.
    text = runner.read_text()
    anchor = ' const storage=mkdtempSync(path.join(workDir,"cash-storage-"));'
    text = replace(text, anchor, ''' await sql("jg_task01_owner",`DO $narrow$ DECLARE r record; BEGIN
  FOR r IN SELECT c.relname FROM pg_catalog.pg_class c
    JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace
    WHERE n.nspname='public' AND c.relkind IN ('r','p') AND c.relowner=current_user::regrole::oid
      AND has_table_privilege('jg_task01_runtime',c.oid,'SELECT')
      AND ${sensitiveReadTableSql(options.advanceExcludedReads,true)}
  LOOP EXECUTE format('REVOKE SELECT ON TABLE public.%I FROM jg_task01_runtime',r.relname); END LOOP;
END $narrow$;`);
''' + anchor)
    runner.write_text(text)
    for staged in (runner, fixture):
        staged.write_text(staged.read_text().replace('jg_task01_runtime', 'jg_fixture_runtime'))
