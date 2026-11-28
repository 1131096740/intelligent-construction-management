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
module.exports={fixtureSha,fixtureSourceSha256,installerSha256,hash,assertLedger,assertMigrationBytes,forward,portableCatalog,assertRestoredCatalog,assertRestoredSignedCatalog,refundGuardCatalogSql,assertRestoredRefundGuards};
