from pathlib import Path
import subprocess, sys, tempfile
assert len(sys.argv)==3
base=Path(__file__).resolve().parent
with tempfile.TemporaryDirectory(prefix='jg426-legacy-fixture-') as work:
    file=Path(work)/'fixture.ts'
    subprocess.run([sys.executable,str(base/'build-435-fixture.py'),sys.argv[1],str(file),'issue435'],check=True)
    body=file.read_text()
first='  settledReturnCase("issue 435 posts pre-arrival and settled returns, restores both debts, and rolls back a failed posting"'
second='  settledReturnCase("issue 435 keeps the debt correction net and freezes the target for a later refund"'
assert body.count(first)==body.count(second)==1
body=body[:body.index(first)]+body[body.index(second):]
body=body.replace(second,'  settledReturnCase("issue 426 restricted legacy debt projection across correction and return"',1)
body=body.replace('  let prisma: PrismaClient;','  let prisma: PrismaClient;\n  let runtime: PrismaClient;',1)
marker='    prisma = new PrismaClient();'
assert body.count(marker)==1
body=body.replace(marker,marker+'''
    const runtimeUrl = process.env.ISSUE426_COMPANY_REFUND_APP_DATABASE_URL;
    if (!runtimeUrl) throw new Error("ISSUE426_RESTRICTED_DATABASE_REQUIRED");
    const runtimeTarget = new URL(runtimeUrl);
    if (runtimeTarget.username !== "jg_task01_runtime" || runtimeTarget.hostname !== target.hostname ||
        runtimeTarget.port !== target.port || runtimeTarget.pathname !== target.pathname ||
        runtimeTarget.searchParams.get("sslmode") !== "require" || runtimeTarget.searchParams.get("sslaccept") !== "strict" ||
        runtimeTarget.searchParams.get("sslcert") !== target.searchParams.get("sslcert")) throw new Error("ISSUE426_RESTRICTED_DATABASE_MISMATCH");
    runtime = new PrismaClient({ datasources: { db: { url: runtimeUrl } } });
    const identity = await runtime.$queryRaw<Array<{ current: string; session: string }>>`SELECT current_user AS current, session_user AS session`;
    expect(identity).toEqual([{ current: "jg_task01_runtime", session: "jg_task01_runtime" }]);''',1)
body=body.replace('      await prisma?.$disconnect();','      await runtime?.$disconnect();\n      await prisma?.$disconnect();',1)
marker='    const before = await refund(300n, new Date("2026-08-20"));'
assert body.count(marker)==1
body=body.replace(marker,'''    const readLegacy = async () => runtime.$transaction(tx => readCompanyTransferBalances(tx, [projectId], new Date("2026-12-31T23:00:00.000Z")));
    const assertLegacy = async (expected: string) => {
      const rows = await readLegacy();
      expect(rows.find(row => row.companyId === b.companyId && row.projectId === projectId)).toMatchObject({ legacyReceivableCents: expected });
      expect(rows.find(row => row.companyId === a.companyId && row.projectId === projectId)).toMatchObject({ legacyPayableCents: expected });
    };
    await assertLegacy("1000");
'''+marker,1)
marker='    const after = await refund(200n, new Date("2026-08-21"));'
assert body.count(marker)==1
body=body.replace(marker,'    await assertLegacy("500");\n'+marker+'\n    await assertLegacy("700");',1)
Path(sys.argv[2]).write_text(body)
