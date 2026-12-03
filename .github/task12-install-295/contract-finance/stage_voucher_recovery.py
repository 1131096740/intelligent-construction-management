"""Bind a retained, originally failed Prisma migration to the 354 installer."""


def bind_recovery(installer: str) -> str:
    changes = [
        ("checkLedger(before,197);", """if(plan.shardRecovery){
     const resource=fromHistory('./task16-backup-acl-baseline.cjs');
     need(equal(before.ledger,resource.voucherShardRecoveryLedger(plan.shardRecoveryLane,ledger,197)),'VOUCHER_354_RECOVERY_LEDGER');
    }else checkLedger(before,197);"""),
        ("createVoucherShard197({root,database,source,password,adminPassword})",
         "createVoucherShard197({root,database,source,password,adminPassword,recovery:plan.shardRecovery})"),
        ("return {voucherShard:{source,isolation:{baseline,identity:registered}}};", """const isolation={baseline,identity:registered};
   if(plan.shardRecovery){
    const token=await resources.issueSyntheticExpenseRecoveryProof(baseline,registered,source);
    await resources.consumeSyntheticExpenseRecoveryProof(token,baseline,registered,source);
    isolation.syntheticRecoverySource=source;
   }
   return {voucherShard:{source,isolation}};"""),
        ("const jsonSql = async (text, options) => JSON.parse((await sql(text, options)).stdout.trim());",
         """const jsonSql = async (text, options) => {
      const row=JSON.parse((await sql(text,options)).stdout.trim());
      if(plan.shardRecovery && receipt.databaseIdentity && text===control.inspectSql()){
        const rows=require('/qualification/contract-finance-source.json').ledger;
        const count=row.ledger.length-1, resource=fromHistory('./task16-backup-acl-baseline.cjs');
        need(count>=262&&count<=354 && row.databaseOid===receipt.databaseIdentity.databaseOid &&
          row.systemIdentifier===receipt.databaseIdentity.systemIdentifier &&
          equal(row.ledger,resource.voucherShardRecoveryLedger(plan.shardRecoveryLane,rows,count)),'VOUCHER_354_RECOVERY_LEDGER');
        plan.shardRecoveryObserved??=new Map();
        plan.shardRecoveryObserved.set(count,{count:row.ledger.length,sha256:hash(JSON.stringify(row.ledger))});
        row.ledger=row.ledger.filter(entry=>entry.finished&&!entry.rolledBack);
      }
      return row;
    };"""),
        ("receipt.combinedAfterBusiness={count:afterConsumer.ledger.length,",
         """if(plan.shardRecovery){
          await plan.shardRecovery.verify();
          receipt.forward320.recoveryLedger=plan.shardRecoveryObserved.get(354);
        }
        receipt.combinedAfterBusiness={count:afterConsumer.ledger.length,"""),
    ]
    for old, new in changes:
        if installer.count(old) != 1:
            raise SystemExit('VOUCHER_354_ORIGINAL_RECOVERY_ANCHOR ' + old)
        installer = installer.replace(old, new, 1)
    return installer
