'use strict';

const assert = require('node:assert/strict');
const path = require('node:path');
const history = require('./historical-settlement-334-profile.cjs');
const profile = require('./payment-refund-353-profile.cjs');

const catalogSql=`SELECT json_build_object(
  'functions',(SELECT json_agg(json_build_object('name',p.proname,'definer',p.prosecdef,
    'digest',encode(public.digest(convert_to(pg_get_functiondef(p.oid),'UTF8'),'sha256'),'hex')) ORDER BY p.proname)
    FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='public' AND p.proname IN
      ('jg_payment_execution_refund_guard','jg_payment_refund_effective_capacity_v1','jg_payment_correction_refund_capacity')),
  'triggers',(SELECT json_agg(json_build_object('name',t.tgname,'function',p.proname,'enabled',t.tgenabled) ORDER BY t.tgname)
    FROM pg_trigger t JOIN pg_proc p ON p.oid=t.tgfoid JOIN pg_namespace n ON n.oid=p.pronamespace
    WHERE NOT t.tgisinternal AND n.nspname='public' AND p.proname IN
      ('jg_payment_execution_refund_guard','jg_payment_refund_effective_capacity_v1','jg_payment_correction_refund_capacity')),
  'readers',(SELECT json_agg(json_build_object('name',p.proname,'definer',p.prosecdef,
    'digest',encode(public.digest(convert_to(pg_get_functiondef(p.oid),'UTF8'),'sha256'),'hex'),
    'acl',coalesce((SELECT json_agg(json_build_array(a.grantee,a.privilege_type,a.is_grantable) ORDER BY a.grantee,a.privilege_type,a.is_grantable)
      FROM aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a),'[]'::json)) ORDER BY p.proname)
    FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='public' AND p.proname IN
      ('jg_read_payment_refund_capacity_v1','jg_read_payment_projection_corrections_v1','jg_find_payment_projection_correction_executions_v1')));`;
function assertCatalog(catalog){
 const names=['jg_payment_execution_refund_guard','jg_payment_refund_effective_capacity_v1','jg_payment_correction_refund_capacity'];
 assert.equal(catalog?.functions?.length,3,'PAYMENT_353_GUARDS');
 for(const name of names){assert.equal(catalog.functions.filter(row=>row.name===name).length,1,'PAYMENT_353_GUARDS');assert.ok(catalog.triggers?.some(row=>row.function===name&&row.enabled==='O'),'PAYMENT_353_TRIGGER');}
 const readers=['jg_read_payment_refund_capacity_v1','jg_read_payment_projection_corrections_v1','jg_find_payment_projection_correction_executions_v1'];
 assert.equal(catalog?.readers?.length,3,'PAYMENT_353_READERS');
 for(const name of readers) assert.equal(catalog.readers.filter(row=>row.name===name&&row.definer===true&&Array.isArray(row.acl)&&!row.acl.some(a=>a[0]===0&&a[1]==='EXECUTE')).length,1,'PAYMENT_353_READER_ACL');
}
async function install(receipt, consume, source) {
  const api = '/qualification/workspace/services/api';
  profile.assertSource(source, require('./multi-witness.cjs').final);
  profile.assertRuntimeBaseline(require(path.join(api, 'prisma/migration-baseline.cjs')));
  const { withCombinedPaymentRefund353 } = require('./installer.cjs');
  await withCombinedPaymentRefund353(receipt, context=>require('./finance-adjacent-payment-353.cjs').withPaymentRefund353(context,receipt,profile,async()=>{
    const read=async()=>JSON.parse((await context.sql(catalogSql)).stdout.trim());
    const before=await read(); assertCatalog(before);
    let businessFailure;
    try { await consume(context); } catch (error) { businessFailure=error; }
    try {
      const after=await read(); assertCatalog(after); assert.deepEqual(after,before,'PAYMENT_353_CATALOG_CHANGED');
      receipt.payment353CatalogPreserved=true;
    } catch (error) {
      receipt.payment353CatalogFailure=String(error);
      if (!businessFailure) throw error;
    }
    if (businessFailure) throw businessFailure;
  }), {
    ...source, migrations: path.join(api, 'prisma/migrations'),
  });
}

function assertInstallation(receipt, source) {
  const baseCount = source.predecessor.migrationCount;
  const historicalCount = source.predecessor334.migrationCount;
  const { migrationCount: witnessCount, ledgerSha256 } = source.predecessor346;
  history.assertFinanceInstallation(receipt, { ...source, tails: source.tails.slice(0, historicalCount - baseCount) });
  assert.deepEqual(receipt.expenseWitnessForward, {
    count: witnessCount, ledgerSha256, sameIdentity: true, sourceTree: source.sourceTree,
    tails: source.tails.slice(historicalCount - baseCount, witnessCount - baseCount)
      .map(({ name, sha256 }) => ({ name, sha256 })),
  });
  profile.assertInstallation(receipt, source);
  assert.equal(receipt.payment353CatalogPreserved,true,'PAYMENT_353_CATALOG');
  assert.equal(receipt.consumerFailure,undefined,'PAYMENT_REFUND_353_CONSUMER_FAILURE');
  assert.equal(receipt.consumerCleanupFailure,undefined,'PAYMENT_REFUND_353_CLEANUP_FAILURE');
  assert.ok(receipt.postBusinessChecks.every(check=>check.status==='passed'),'PAYMENT_REFUND_353_POST_CHECK_FAILURE');
  for (const field of ['multiWitnessCatalogAfterBusiness', 'historicalTakeoverCatalogAfterBusiness',
    'historicalSettlementCatalogAfterBusiness', 'expenseWitnessCatalogAfterBusiness',
    'expenseWitnessPrecisionCatalogAfterBusiness']) {
    assert.equal(receipt[field], true, 'PAYMENT_353_POST_BUSINESS_CATALOG ' + field);
  }
}

module.exports = { install, assertInstallation, assertCatalog, catalogSql };
