'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const predecessor=require('./exact-352.cjs');
const {fixtureSha,fixtureSourceSha256,hash,portableCatalog,assertRestoredCatalog,assertRestoredSignedCatalog}=predecessor;
const installerSha256='942bf9cb6d8bdb1b110169a3fa5b4264c669bc7da18a1c560a77185f0f87afa0';
function prior(source){return {...source,...source.predecessor352,tails:source.tails.slice(0,-1)};}
function assertLedger(ledger,source){
  assert.equal(ledger.length,353,'BACKUP353_LEDGER_COUNT');
  predecessor.assertLedger(ledger.slice(0,352),prior(source));
  assert.deepEqual(ledger.at(-1),source.tails.at(-1),'BACKUP353_LEDGER_TERMINAL');
  assert.equal(hash(JSON.stringify(ledger)),source.ledgerSha256,'BACKUP353_LEDGER_BYTES');
}
function assertMigrationBytes(root,source){
  const ledger=fs.readdirSync(root,{withFileTypes:true}).filter(entry=>entry.isDirectory()).map(entry=>entry.name).sort().map(name=>{
    const file=path.join(root,name,'migration.sql');assert.ok(fs.lstatSync(file).isFile(),'BACKUP353_MIGRATION_FILE');
    return {name,sha256:hash(fs.readFileSync(file)),finished:true,rolledBack:false};
  });
  assertLedger(ledger,source);
}
function forward(receipt,source,historical){
  const prefix=predecessor.forward(receipt,prior(source),historical);
  assert.deepEqual(receipt.paymentRefundForward,{count:353,ledgerSha256:source.ledgerSha256,sameIdentity:true,
    sourceTree:source.sourceTree,tails:source.tails.slice(-1).map(({name,sha256})=>({name,sha256}))},'BACKUP353_FORWARD_LEDGER');
  return {...receipt.paymentRefundForward,sameBaseB7:prefix.sameBaseB7};
}
const refundGuardCatalogSql=`SELECT json_build_object(
  'functions',(SELECT json_agg(json_build_object('name',p.proname,'definer',p.prosecdef,
    'digest',encode(public.digest(convert_to(pg_get_functiondef(p.oid),'UTF8'),'sha256'),'hex')) ORDER BY p.proname)
    FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='public'
      AND p.proname IN ('jg_payment_execution_refund_guard','jg_payment_refund_effective_capacity_v1','jg_payment_correction_refund_capacity')),
  'triggers',(SELECT json_agg(json_build_object('name',t.tgname,'function',p.proname,'enabled',t.tgenabled,'definition',pg_get_triggerdef(t.oid)) ORDER BY t.tgname)
    FROM pg_trigger t JOIN pg_proc p ON p.oid=t.tgfoid JOIN pg_namespace n ON n.oid=p.pronamespace
    WHERE NOT t.tgisinternal AND n.nspname='public' AND p.proname IN
      ('jg_payment_execution_refund_guard','jg_payment_refund_effective_capacity_v1','jg_payment_correction_refund_capacity')),
  'readers',(SELECT json_agg(json_build_object('name',p.proname,'definer',p.prosecdef,
    'digest',encode(public.digest(convert_to(pg_get_functiondef(p.oid),'UTF8'),'sha256'),'hex'),
    'publicExecute',EXISTS(SELECT 1 FROM aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a WHERE a.grantee=0 AND a.privilege_type='EXECUTE'),
    'acl',coalesce((SELECT json_agg(json_build_array(CASE WHEN a.grantee=0 THEN 'PUBLIC' ELSE pg_get_userbyid(a.grantee) END,
      pg_get_userbyid(a.grantor),a.privilege_type,a.is_grantable) ORDER BY a.grantee,a.grantor,a.privilege_type,a.is_grantable)
      FROM aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a),'[]'::json)) ORDER BY p.proname)
    FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='public' AND p.proname IN
      ('jg_read_payment_refund_capacity_v1','jg_read_payment_projection_corrections_v1','jg_find_payment_projection_correction_executions_v1')));`;
function assertRestoredRefundGuards(source,restored){
  const names=['jg_payment_execution_refund_guard','jg_payment_refund_effective_capacity_v1','jg_payment_correction_refund_capacity'];
  assert.equal(source?.functions?.length,3,'BACKUP353_SOURCE_GUARDS');
  for(const name of names){
    assert.equal(source.functions.filter(row=>row.name===name).length,1,'BACKUP353_SOURCE_GUARDS');
    assert.ok(source.triggers?.some(row=>row.function===name&&row.enabled==='O'&&typeof row.definition==='string'&&row.definition.length>0),'BACKUP353_SOURCE_TRIGGER');
  }
  const readers=['jg_read_payment_refund_capacity_v1','jg_read_payment_projection_corrections_v1','jg_find_payment_projection_correction_executions_v1'];
  assert.equal(source?.readers?.length,3,'BACKUP353_SOURCE_READERS');
  for(const name of readers) assert.equal(source.readers.filter(row=>row.name===name&&row.definer===true&&row.publicExecute===false&&Array.isArray(row.acl)&&row.acl.every(a=>Array.isArray(a)&&a.length===4&&a[0]!=='PUBLIC')).length,1,'BACKUP353_SOURCE_READER_ACL');
  assert.deepEqual(restored,source,'BACKUP353_RESTORED_GUARDS');
}
// Candidate 354 keeps the historical fixture and validates the complete
// candidate ledger, including its fixed 353 predecessor and terminal entry.
function candidate354(profile){
  assert.equal(profile.count,354,'BACKUP354_PROFILE');
  function ledger354(ledger,source){
    profile.assertSource(source,source.sourceSha);
    profile.assertPrefix(354,ledger);
    assert.deepEqual(ledger,source.ledger,'BACKUP354_LEDGER_BYTES');
    assert.equal(hash(JSON.stringify(ledger.slice(0,353))),source.predecessor353.ledgerSha256,'BACKUP354_PREDECESSOR');
  }
  function migrationBytes354(root,source){
    const ledger=fs.readdirSync(root,{withFileTypes:true}).filter(entry=>entry.isDirectory()).map(entry=>entry.name).sort().map(name=>{
      const file=path.join(root,name,'migration.sql');assert.ok(fs.lstatSync(file).isFile(),'BACKUP354_MIGRATION_FILE');
      return {name,sha256:hash(fs.readFileSync(file)),finished:true,rolledBack:false};
    });
    ledger354(ledger,source);
  }
  function forward354(receipt,source,historical){
    profile.assertSource(source,source.sourceSha);
    assert.ok(historical && typeof historical.assertFinanceInstallation==='function','BACKUP354_HISTORICAL_PROFILE');
    historical.assertFinanceInstallation(receipt,{...source,tails:source.tails.slice(0,39)});
    for(const [field,end,start] of [['expenseWitnessForward',346,334],['expenseWitnessPrecisionForward',349,346],['signedSettlementForward',350,349],['companyHistoryForward',352,350]]) {
      assert.deepEqual(receipt[field],{count:end,ledgerSha256:source['predecessor'+end].ledgerSha256,sameIdentity:true,
        sourceTree:source.sourceTree,tails:source.ledger.slice(start,end).map(({name,sha256})=>({name,sha256}))},'BACKUP354_FORWARD_'+end);
    }
    assert.deepEqual(receipt.paymentRefundForward,{count:353,ledgerSha256:source.predecessor353.ledgerSha256,sameIdentity:true,
      sourceTree:source.sourceTree,tails:source.ledger.slice(352,353).map(({name,sha256})=>({name,sha256}))},'BACKUP354_PRIOR_FORWARD');
    assert.deepEqual(receipt.voucher354Forward,{count:354,ledgerSha256:source.ledgerSha256,sameIdentity:true,
      sourceTree:source.sourceTree,tails:source.tails.slice(-1).map(({name,sha256})=>({name,sha256}))},'BACKUP354_FORWARD_LEDGER');
    assert.equal(receipt.forward320?.sameBaseB7,true,'BACKUP354_BASE_B7');
    return {...receipt.voucher354Forward,sameBaseB7:true};
  }
  const upwardPostimages={jg_upward_archive_catalog_projection_v2:'76fce2bd6539726d814729fb1f573ea636cfd083e82a720ba474ad2c8f66c7f5',jg_upward_direct_archive_admission_v1:'890eef9a48268108be97ae86791d1e46ac28c6d1667622df20e02b302bf20b90'};
  return {upwardPostimages,fixtureSha,fixtureSourceSha256,installerSha256:'1aa422290416a3ad7d8defffefbdda9c7ddafe939966937a5d1c72771a7f7f63',hash,assertLedger:ledger354,assertMigrationBytes:migrationBytes354,forward:forward354,
    portableCatalog,assertRestoredCatalog,assertRestoredSignedCatalog,refundGuardCatalogSql,assertRestoredRefundGuards};
}
module.exports={fixtureSha,fixtureSourceSha256,installerSha256,hash,assertLedger,assertMigrationBytes,forward,portableCatalog,assertRestoredCatalog,assertRestoredSignedCatalog,refundGuardCatalogSql,assertRestoredRefundGuards,candidate354};
