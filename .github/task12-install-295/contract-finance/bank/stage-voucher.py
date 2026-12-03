from pathlib import Path
import re
import subprocess
import sys
import tempfile


def replace(text, before, after, count=1):
    if text.count(before) != count:
        raise ValueError('BANK354_ROLE_SOURCE')
    return text.replace(before, after)


def stage_role_operator(text):
    for name, expression in [('bank-backup', 'contract_backup'), ('bank-runtime', '${role}')]:
        original = "    CREATE ROLE " + expression + " LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS NOINHERIT PASSWORD '${password}';"
        text = replace(text, "  await context.sql(`\n    BEGIN;\n" + original,
                       "  context.fixtureRoles.create('" + name + "',password);\n  await context.sql(`\n    BEGIN;")
    text = replace(text, '''    DROP OWNED BY ${roles};
    DROP ROLE ${roles};
    COMMIT;
  `);''', '''    COMMIT;
  `);
  const suffix=context.database.slice('jg_task01_'.length);
  const kinds=new Map([['contract_runtime','bank-runtime'],['finance_runtime_'+suffix,'bank-writer'],['finance_untrusted_'+suffix,'bank-untrusted']]);
  if(names.some(role=>!kinds.has(role)))throw Error('BANK354_ROLE_CLEANUP');
  for(const role of names)context.fixtureRoles.drop(kinds.get(role));''')
    return replace(text, '''    DROP OWNED BY contract_backup;
    DROP ROLE contract_backup;
    COMMIT;
  `);''', '''    COMMIT;
  `);
  context.fixtureRoles.drop('bank-backup');''')


def stage_file_guard_owner(text):
    owner = '(SELECT datdba FROM pg_catalog.pg_database WHERE datname=current_database())'
    text = replace(text, 'current_user::regrole::oid <> 10', 'current_user::regrole::oid <> '+owner+' OR current_user::regrole::oid = 10', 2)
    text = replace(text, '  const select = tables.filter(name => !protectedTables.has(name));', '''  const clearingOwnerTables = new Set(['Coverage','DecisionSeal','DefinitionReversal','Item','Resolution','ResolutionLine','Revision']
    .map(name => 'ClearingReconciliation'+name));
  const select = tables.filter(name => !protectedTables.has(name) && !clearingOwnerTables.has(name));''')
    return replace(text, 'p.proowner=10', 'p.proowner='+owner)


def stage_restore_loan(overlay, ledger295):
    support = 'services/api/src/database/contract-finance-owned.test-support.ts'
    spec = 'services/api/src/database/project-affiliate-company-contract-db.spec.ts'
    seed = 'services/api/src/database/ordinary-original-loan-seed.test-support.ts'
    fixture = 'services/api/prisma/contract-bank-runtime-fixture.cjs'
    runner = 'services/api/prisma/contract-finance-owned-ci.cjs'

    text = (overlay/support).read_text()
    text = replace(text, 'current_user::regrole::oid = 10', '''current_user::regrole::oid <> 10
      AND system_user = ('scram-sha-256:' || session_user::text)
      AND EXISTS (SELECT FROM pg_catalog.pg_roles WHERE oid = current_user::regrole::oid
        AND NOT (rolsuper OR rolcreatedb OR rolcreaterole OR rolreplication OR rolbypassrls))''')
    text = replace(text, 'AND datdba = 10)', 'AND datdba = current_user::regrole::oid)')
    text = replace(text, 'be6d9aed22658af5e273010a2e1e839544fa27e74e998701fb3d9e9248f88cfc',
                   '1b46492acd3d2f2d2e69ee193c69232b217e33b4b57c8fe23de0adc8d571df8b')
    text = replace(text, 'b0d398a46c4c6a3209e1448ddd415938ea95425c3d823f1f8a77d81dde396f2d', ledger295)
    (overlay/support).write_text(text)

    text = (overlay/seed).read_text()
    text = replace(text, '8ea8b2a9c78210a7c4e42f4ddf7224fada84b2c4692dfbecc41477d3a8704f60',
                   '4c1a7530158511dde1b94db4dbbc1d2830bfd3ca683ff7e48320ffb9e513c6ed')
    text = replace(text, '7f5c8dad87e8ee600ff0d7c8dde2f0aff9ca4028979387b754f18d0242cb4dfe',
                   'aa71e660bcdb29f66a95f77100707b870e241fdb4a93326c82d1f8b0b3992986')
    (overlay/seed).write_text(text)

    text = (overlay/spec).read_text()
    text = replace(text, '''    const role = `finance_runtime_${randomUUID().replaceAll("-", "")}`;
    const password = randomUUID();
    await prisma.$executeRawUnsafe(`CREATE ROLE ${role} LOGIN PASSWORD '${password}' NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS NOINHERIT`);''', '''    const role = `finance_runtime_${database.slice("jg_task01_".length)}`;
    const password = process.env.JG_RESTORE_295_LOAN_PASSWORD!;''')
    text = replace(text, '''    const untrusted = `finance_untrusted_${randomUUID().replaceAll("-", "")}`;
    await prisma.$executeRawUnsafe(`CREATE ROLE ${untrusted} NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS NOINHERIT`);''', '''    const database = new URL(databaseUrl!).pathname.slice(1);
    const untrusted = `finance_untrusted_${database.slice("jg_task01_".length)}`;''')
    (overlay/spec).write_text(text)
    (overlay/fixture).write_text(stage_file_guard_owner((overlay/fixture).read_text()))

    text = (overlay/runner).read_text()
    text = replace(text, 'const message = first?.failureMessages?.[0] ?? result.stderr ?? "";',
                   'const message = first?.failureMessages?.[0] ?? summary?.testResults?.[0]?.message ?? result.stderr ?? "";')
    text = replace(text, '        failedTest: first ?', '''        compilerCode: /\\bTS[0-9]{4}\\b/u.exec(message)?.[0],
        fixtureCode: /\\b(?:CONTRACT_FINANCE|ORDINARY_LOAN|AFFILIATE)_[A-Z0-9_]+\\b/u.exec(message)?.[0],
        failedTest: first ?''')
    start = text.index('  for (const [file, count, pattern] of profile.specs) {')
    end = text.index('  const closed = await context.sql(noRolesSql);', start)
    role_cleanup = '''  await context.sql(`BEGIN;
    DROP OWNED BY ${roles.join(',')};
    DROP ROLE ${roles.join(',')};
    COMMIT;
  `);
'''
    business = replace(text[start:end], role_cleanup, '')
    text = text[:start]+'''  env.JG_RESTORE_295_LOAN_PASSWORD = randomUUID();
  await context.withLoanRoles(env.JG_RESTORE_295_LOAN_PASSWORD, async () => {
'''+''.join('  '+line for line in business.splitlines(keepends=True))+'''  });
'''+text[end:]
    (overlay/runner).write_text(text)
    return {support, spec, seed, fixture, runner}


def stage(overlay):
    plan = Path(__file__).resolve().parent.parent
    repo = plan.parents[2]
    originals = {}

    def read(relative):
        name = 'services/api/' + relative
        originals[name] = (overlay/name).read_bytes()
        return originals[name].decode()

    def write(relative, data):
        (overlay/'services/api'/relative).write_text(data)

    # Keep the original bank-only activation and use the bank's exact candidate database witness.
    support = 'src/database/contract-finance-owned.test-support.ts'
    old = read(support)
    with tempfile.TemporaryDirectory(prefix='jg-bank-354-') as tmp:
        out = Path(tmp)/'material'
        subprocess.run([sys.executable, str(plan/'stage-payment-execution.py'),
                        str(repo/'.github/task12-install-290/payment'), str(plan/'common'), str(out), '--voucher-354'], check=True)
        candidate = (out/'contract-finance-owned.test-support.ts').read_text()
    query = '  const [observed] = await client.$queryRaw'
    bank_flags='  const profiles = '
    base=r'const ledgerSha256 = "[a-f0-9]{64}";'
    if (old.count(query)!=1 or candidate.count(query)!=1 or old.count(bank_flags)!=1 or
        re.sub(base,'',old.split(bank_flags)[0])!=re.sub(base,'',candidate.split(query)[0]) or
        len(re.findall(base,candidate))!=1 or len(re.findall(base,old))!=1):
        raise ValueError('BANK354_LEDGER_SOURCE')
    configured = candidate.index('  const configured = process.env.JG_CONTRACT_FINANCE_LEDGER;')
    count = candidate.index('  const count = Number(configured ?? 295);',configured)
    candidate = candidate[:configured] + '  const count = Number("354");' + candidate[count+len('  const count = Number(configured ?? 295);'):]
    write(support,candidate[:candidate.index(query)]+old[old.index(bank_flags):old.index(query)]+candidate[candidate.index(query):])

    owner = '(SELECT datdba FROM pg_catalog.pg_database WHERE datname=current_database())'
    fixture = 'prisma/contract-bank-runtime-fixture.cjs'
    write(fixture,stage_file_guard_owner(read(fixture)))

    spec = 'src/database/project-affiliate-company-contract-db.spec.ts'
    text = read(spec)
    for before, after, times in (
        ('p.proowner=10', 'p.proowner='+owner, 2),
        ('current_user::regrole::oid=10', 'current_user::regrole::oid='+owner+' AND current_user::regrole::oid<>10', 2),
        ('a.grantee<>10','a.grantee<>'+owner,1),
        ('a.grantor=10 AND a.privilege_type=', 'a.grantor=p.proowner AND a.privilege_type=', 1),
    ):
        text=replace(text,before,after,times)
    first=text.index('    const role = `finance_runtime_')
    end=text.index('    if (owned)',first)
    if text[first:end].count('CREATE ROLE')!=1:raise ValueError('BANK354_WRITER_SETUP')
    text=text[:first]+'''    const role = "finance_runtime_"+database.slice("jg_task01_".length);
    const password = process.env.JG_BANK_354_WRITER_SECRET!;
    const [registered] = await prisma.$queryRaw<Array<{oid:string}>>`SELECT to_regrole(${role})::oid::text AS oid`;
    expect(registered.oid).toBe(process.env.JG_BANK_354_WRITER_OID);
'''+text[end:]
    first=text.index('    const untrusted = `finance_untrusted_')
    end=text.index('    for (const command of [',first)
    if text[first:end].count('CREATE ROLE')!=1:raise ValueError('BANK354_DENIAL_SETUP')
    text=text[:first]+'''    const deniedUrl = new URL(databaseUrl!);
    const untrusted = "finance_untrusted_"+deniedUrl.pathname.slice("/jg_task01_".length);
    deniedUrl.username = untrusted;
    deniedUrl.password = process.env.JG_BANK_354_DENIAL_SECRET!;
    const deniedClient = new PrismaClient({datasources:{db:{url:deniedUrl.toString()}}});
    try {
      const [identity] = await deniedClient.$queryRaw<Array<{role:string; oid:string}>>`SELECT current_user AS role,current_user::regrole::oid::text AS oid`;
      expect(identity).toEqual({role:untrusted,oid:process.env.JG_BANK_354_DENIAL_OID});
'''+text[end:]
    before='''    ]) await expect(prisma.$transaction(async tx => {
      await tx.$executeRawUnsafe(`SET LOCAL ROLE ${untrusted}`);
      await tx.$queryRaw(command);
    })).rejects.toThrow("permission denied for function");'''
    text=replace(text,before,'''    ]) await expect(deniedClient.$queryRaw(command)).rejects.toThrow("permission denied for function");
    } finally { await deniedClient.$disconnect(); }''')
    write(spec,text)

    runner = 'prisma/contract-finance-owned-ci.cjs'
    text=stage_role_operator(read(runner))
    text=replace(text,'[count===353?"JG_BANK_EXACT_353"', '[(count===354||count===353)?"JG_BANK_EXACT_353"')
    anchor="    receipt.stages.push('BANK_295_ORIGINAL_FULL_JEST');"
    text=replace(text,anchor,anchor+'''
    env.JG_BANK_354_WRITER_SECRET=randomUUID();
    env.JG_BANK_354_DENIAL_SECRET=randomUUID();
    env.JG_BANK_354_WRITER_OID=context.fixtureRoles.create('bank-writer',env.JG_BANK_354_WRITER_SECRET);
    env.JG_BANK_354_DENIAL_OID=context.fixtureRoles.create('bank-untrusted',env.JG_BANK_354_DENIAL_SECRET);
    await context.sql(`GRANT CONNECT ON DATABASE ${context.database} TO finance_untrusted_${context.database.slice('jg_task01_'.length)};`);''')
    failure = '      receipt.namedBank.failures=projectJestFailures(cases,expectedTitles,finiteRows);'
    text=replace(text,failure,failure+'''
      const guards = context.readPostgresLog().match(/company_transfer_(?:loan_repayment_(?:insert|approval)_(?:scope|binding)|ordinary_payout_(?:session|binding))/gu);
      if (guards) receipt.namedBank.failures.repaymentGuards = [...new Set(guards)];''')
    write(runner,text)
    return originals
