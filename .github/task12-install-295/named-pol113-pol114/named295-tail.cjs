'use strict';
const notice=require('./terminal.cjs');
const payout=require('./payout-terminal.cjs');
const multi=require('./multi-witness.cjs');
const fs=require('node:fs');
const path=require('node:path');
const {createHash}=require('node:crypto');

// Keep the named 290–292 business fixture bound to its original SQL while
// separately proving the exact candidate SQL and full candidate prefix.
function verifyCandidate292({source,sourceSha,migrations,proof}) {
  const profile=require('./voucher-354-profile.cjs');
  profile.assertSource(source,sourceSha);
  if(!proof || !Array.isArray(proof.tail) || proof.tail.length!==3) throw Error('NAMED_354_292_PROOF');
  const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
  if(hash(JSON.stringify(proof.tail))!=='37023f02dc20d85dea500fc55f2ba24f7775a282ff0d5e90705c32c3bdd34a7b')
    throw Error('NAMED_354_292_PROOF');
  for(let i=0;i<292;i++) {
    const row=source.ledger[i];
    const file=path.join(migrations,row.name,'migration.sql');
    const bytes=fs.readFileSync(file);
    if(hash(bytes)!==row.sha256) throw Error('NAMED_354_292_CANDIDATE_SOURCE');
    if(i>=289) {
      const old=proof.tail[i-289];
      if(old.name!==row.name) throw Error('NAMED_354_292_HISTORICAL_NAME');
      let text=bytes.toString('utf8');
      if(i===289 || i===291) {
        const marker='-- A pre-existing owner default may grant the bound application SELECT on new\n';
        const end='END $binding_inherited_acl$;\n\n';
        const begin=text.indexOf(marker), finish=text.indexOf(end,begin);
        if(begin<0 || finish<0 || text.indexOf(marker,begin+1)!==-1 || text.indexOf(end,finish+1)!==-1)
          throw Error('NAMED_354_292_ACL_PREIMAGE');
        text=text.slice(0,begin)+text.slice(finish+end.length);
      }
      if(hash(Buffer.from(text))!==old.sha256) throw Error('NAMED_354_292_HISTORICAL_SQL');
    }
  }
  profile.assertPrefix(292,source.ledger.slice(0,292));
  return source.ledger.slice(0,292);
}

async function assertPrivateAcl(jsonSql) {
  const acl=await jsonSql(`SELECT jsonb_build_object('valid',
  count(*)=2 AND count(DISTINCT c.oid)=2 AND bool_and(c.relowner=current_user::regrole::oid
    AND NOT has_table_privilege(b."applicationRoleOid",c.oid,'SELECT')
    AND NOT EXISTS(SELECT 1 FROM aclexplode(coalesce(c.relacl,acldefault('r',c.relowner))) a
      WHERE a.grantor<>c.relowner OR a.grantee<>c.relowner OR a.is_grantable)
    AND NOT EXISTS(SELECT 1 FROM pg_attribute col CROSS JOIN LATERAL aclexplode(col.attacl) a
      WHERE col.attrelid=c.oid AND col.attnum>0 AND NOT col.attisdropped
        AND (a.grantor<>c.relowner OR a.grantee<>c.relowner OR a.is_grantable))))
  FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
  CROSS JOIN public.jg_contract_direct_pending_binding_v1 b
  JOIN public.jg_contract_direct_upward_closure_v2 u ON u."applicationRoleOid"=b."applicationRoleOid"
    AND u."anchorOwnerOid"=b."anchorOwnerOid" AND u."databaseOid"=b."databaseOid"
  WHERE n.nspname='public' AND c.relkind='r' AND c.relname IN
    ('jg_company_transfer_loan_repayment_scope_v1','jg_fund_balance_correction_witness_key')
    AND b."protocolVersion"=1 AND u."protocolVersion"=2
    AND b."anchorOwnerOid"=current_user::regrole::oid
    AND b."databaseOid"=(SELECT oid FROM pg_database WHERE datname=current_database())
    AND u."namespaceOid"=n.oid;`);
  require('node:assert/strict').equal(acl.valid,true,'NAMED_354_290_292_PRIVATE_ACL');
}

async function installNamed295({receipt,folder,enter,deploy,verifyLedger,jsonSql,sql,credentials,ledger,need,equal,candidateSource}) {
  const candidate=candidateSource && require('./voucher-354-profile.cjs');
  let checkPrivateAcl;
  if(candidate) {
    const candidateLedger=verifyCandidate292({source:candidateSource,sourceSha:process.env.JG_NAMED_CANDIDATE_SHA,
      migrations:'/qualification/workspace/services/api/prisma/migrations',proof:require('./named292/tree-proof.json')});
    need(equal(ledger,candidateLedger),'NAMED_354_292_LIVE_LEDGER');
    checkPrivateAcl=()=>assertPrivateAcl(jsonSql);
    await checkPrivateAcl();
    receipt.named354PrivateAcl=true;
  }
  const next=(rows,count,name,sha256,legacy)=>{
    if(!candidate) return legacy(rows);
    candidate.assertPrefix(count-1,rows);
    const row=candidateSource.ledger[count-1];
    need(row.name===name&&row.sha256===sha256&&row.finished===true&&row.rolledBack===false,'NAMED_354_TAIL_SOURCE');
    const result=[...rows,row];
    candidate.assertPrefix(count,result);
    return result;
  };
  const ledger293=next(ledger,293,notice.name,notice.sha256,notice.expected);
  enter('NAMED_INSTALL_293_NOTICE_LOCK');
  notice.stage(folder,'/qualification/terminal.sql');
  await deploy();
  await verifyLedger(ledger293);
  const noticeCatalog=await jsonSql(notice.catalogSql);
  need(notice.exact(noticeCatalog),'NAMED_293_NOTICE_CATALOG');
  receipt.installOnly293={count:ledger293.length,ledgerSha256:notice.ledgerSha256,catalog:noticeCatalog};

  const ledger294=next(ledger293,294,payout.name,payout.digest,payout.expected);
  enter('NAMED_INSTALL_294_ORDINARY_PAYOUT');
  payout.stage(folder);
  await deploy();
  await verifyLedger(ledger294);
  const payoutCatalog=await jsonSql(payout.catalogSql);
  need(payout.valid(payoutCatalog),'NAMED_294_PAYOUT_CATALOG');
  need(equal(await jsonSql(notice.catalogSql),noticeCatalog),'NAMED_294_NOTICE_CONTINUITY');
  receipt.installOnly294={count:ledger294.length,ledgerSha256:payout.ledgerHash(ledger294),catalog:payoutCatalog};

  const before=await jsonSql(multi.catalogSql);
  need(multi.valid(before,false),'NAMED_294_MULTI_WITNESS_PREIMAGE');
  const ledger295=next(ledger294,295,multi.name,multi.digest,multi.expected);
  enter('NAMED_INSTALL_295_MULTI_WITNESS');
  multi.stage(folder);
  await deploy();
  await verifyLedger(ledger295);
  const after=await jsonSql(multi.catalogSql);
  need(multi.valid(after,true),'NAMED_295_MULTI_WITNESS_CATALOG');
  const checkTailCatalogs=async()=>{
    if(checkPrivateAcl) await checkPrivateAcl();
    need(equal(await jsonSql(notice.catalogSql),noticeCatalog),'NAMED_295_NOTICE_CONTINUITY');
    need(equal(await jsonSql(payout.catalogSql),payoutCatalog),'NAMED_295_PAYOUT_CONTINUITY');
    need(equal(await jsonSql(multi.catalogSql),after),'NAMED_295_MULTI_WITNESS_CONTINUITY');
  };
  const rollback=await jsonSql(multi.twoRowRollbackSql);
  need(equal(rollback,{twoSameLoanRows:true,duplicateRequestRejected:true}),'NAMED_295_MULTI_WITNESS_ROLLBACK');
  await checkTailCatalogs();

  for (const role of ['runtime','observer']) {
    const denied=await sql('SELECT request_key FROM '+multi.relation+';',{
      extra:{PGUSER:'jg_task01_'+role,PGPASSWORD:credentials[role]},allowFailure:true,
    });
    need(denied.code===3&&denied.scopePermissionDenied===true,'NAMED_295_MULTI_WITNESS_NON_OWNER_DENIAL');
  }
  receipt.installOnly295={count:ledger295.length,ledgerSha256:multi.ledgerHash(ledger295),
    sameIdentity:true,exactB7:true,before,after,rollback,nonOwnerDenied:true};
  return {ledger:ledger295,checkTailCatalogs};
}

module.exports={installNamed295,verifyCandidate292,assertPrivateAcl};
