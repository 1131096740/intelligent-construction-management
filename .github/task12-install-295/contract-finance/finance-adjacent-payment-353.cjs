'use strict';
const assert=require('node:assert/strict');
const {execFileSync}=require('node:child_process');
const fs=require('node:fs');
const {createHash}=require('node:crypto');
const {runPostBusinessChecks,runGuardedConsumer}=require('./issue-ordered/post-business-checks.cjs');

function getFixturePeer({database,ownerUrl,runId,workDir}) {
  const owner=new URL(ownerUrl);
  assert.equal(database,'jg_task01_'+runId.replaceAll('-',''));
  assert.equal(owner.pathname,'/'+database);
  assert.equal(owner.username,'jg_task01_owner');
  const peer=sql=>execFileSync('/usr/bin/psql',['-X','-w','-qAt','-v','ON_ERROR_STOP=1',
    '-h',workDir+'/socket','-p',owner.port,'-U','postgres','-d',database],{
    input:sql,encoding:'utf8',timeout:15_000,env:{PATH:'/usr/bin:/bin',LANG:'C'}
  }).trim();
  assert.equal(peer("SELECT system_user='peer:postgres' AND current_user::regrole::oid=10;"),'t');
  return peer;
}

async function withFixtureReplicationRole(context,business) {
  const peer=getFixturePeer(context);
  const access="SELECT has_parameter_privilege('jg_task01_owner','session_replication_role','SET');";
  assert.equal(peer(access),'f','FIXTURE_REPLICATION_ROLE_PREIMAGE');
  peer('GRANT SET ON PARAMETER session_replication_role TO jg_task01_owner;');
  try {
    return await business();
  } finally {
    peer('REVOKE SET ON PARAMETER session_replication_role FROM jg_task01_owner;');
    assert.equal(peer(access),'f','FIXTURE_REPLICATION_ROLE_RESTORED');
  }
}

async function withPaymentRefund353(context,receipt,profile,business) {
  const sql=context.sql;
  let roleMayExist=false, grantsBefore, guardsBefore;
  const paymentGuardsSql = `SELECT json_build_object(
    'functions', (SELECT json_agg(json_build_object('name',p.proname,'definer',p.prosecdef,
      'digest',encode(public.digest(convert_to(pg_get_functiondef(p.oid),'UTF8'),'sha256'),'hex')) ORDER BY p.proname)
      FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='public'
      AND p.proname IN ('jg_payment_execution_refund_guard','jg_payment_refund_effective_capacity_v1','jg_payment_correction_refund_capacity')),
    'triggers', (SELECT json_agg(json_build_object('name',t.tgname,'function',p.proname,'enabled',t.tgenabled) ORDER BY t.tgname)
      FROM pg_trigger t JOIN pg_proc p ON p.oid=t.tgfoid JOIN pg_namespace n ON n.oid=p.pronamespace
      WHERE NOT t.tgisinternal AND n.nspname='public' AND p.proname IN
        ('jg_payment_execution_refund_guard','jg_payment_refund_effective_capacity_v1','jg_payment_correction_refund_capacity')));`;
  const paymentGrantsSql = `SELECT json_build_object(
    'restricted', NOT rolsuper AND NOT rolcreaterole AND NOT rolcreatedb AND NOT rolreplication AND NOT rolbypassrls,
    'functionCount', (SELECT count(*) FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
      WHERE n.nspname='public' AND p.oid IN (to_regprocedure('public.jg_read_payment_refund_capacity_v1(text,text)'),
        to_regprocedure('public.jg_read_payment_projection_corrections_v1(text,text[],timestamptz)'),
        to_regprocedure('public.jg_find_payment_projection_correction_executions_v1(text,timestamptz,text,integer)'))
      AND has_function_privilege('jg_payment_refund_353_runtime',p.oid,'EXECUTE')
      AND NOT has_function_privilege('jg_payment_refund_353_runtime',p.oid,'EXECUTE WITH GRANT OPTION')
      AND NOT EXISTS (SELECT 1 FROM aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a WHERE a.grantee=0 AND a.privilege_type='EXECUTE')))
    FROM pg_roles WHERE rolname='jg_payment_refund_353_runtime';`;
  await runGuardedConsumer(receipt,async()=>{
    const bytes=fs.readFileSync('/qualification/workspace/services/api/prisma/payment-financial-runtime-grants.sql');
    assert.equal(createHash('sha256').update(bytes).digest('hex'),profile.grantsSha256,'PAYMENT_REFUND_353_GRANTS_SOURCE');
    const script=bytes.toString('utf8').replace('\\getenv runtime_role OPERATING_LEDGER_RUNTIME_ROLE','\\set runtime_role jg_payment_refund_353_runtime');
    assert.notEqual(script,bytes.toString('utf8'),'PAYMENT_REFUND_353_GRANTS_BINDING');
    assert.equal((await sql("SELECT NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='jg_payment_refund_353_runtime');")).stdout.trim(),'t','PAYMENT_REFUND_353_ROLE_ABSENT');
    roleMayExist=true;
    const createRole = 'CREATE ROLE jg_payment_refund_353_runtime NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;';
    if (context.fixtureRoles) await context.fixtureRoles.create('payment-refund');
    await sql(`${context.fixtureRoles ? '' : createRole}
      GRANT SELECT (id, "projectId") ON public."PaymentRequest" TO jg_payment_refund_353_runtime;
      GRANT SELECT (id, "paymentRequestId") ON public."PaymentExecution" TO jg_payment_refund_353_runtime;
      GRANT SELECT ("amountCents") ON public."PaymentExecutionRefund" TO jg_payment_refund_353_runtime;`);
    await sql(script);
    grantsBefore=JSON.parse((await sql(paymentGrantsSql)).stdout.trim());
    assert.deepEqual(grantsBefore,{restricted:true,functionCount:3},'PAYMENT_REFUND_353_GRANTS_BEFORE');
    guardsBefore=JSON.parse((await sql(paymentGuardsSql)).stdout.trim());
    assert.equal(guardsBefore.functions?.length,3,'PAYMENT_REFUND_353_GUARD_FUNCTIONS');
    for(const name of ['jg_payment_execution_refund_guard','jg_payment_refund_effective_capacity_v1','jg_payment_correction_refund_capacity'])
      assert.ok(guardsBefore.triggers?.some(row=>row.function===name&&row.enabled==='O'),'PAYMENT_REFUND_353_GUARD_TRIGGER');
    await business();
  },async()=>{
    const checks=[];
    if(grantsBefore) checks.push(['grants',async()=>assert.deepEqual(JSON.parse((await sql(paymentGrantsSql)).stdout.trim()),grantsBefore)]);
    if(guardsBefore) checks.push(['guards',async()=>{assert.deepEqual(JSON.parse((await sql(paymentGuardsSql)).stdout.trim()),guardsBefore);receipt.paymentRefundGuardsAfterBusiness=true;}]);
    if(roleMayExist) {
      checks.push(['revoke',async()=>sql(`REVOKE EXECUTE ON FUNCTION public.jg_read_payment_refund_capacity_v1(text,text), public.jg_read_payment_projection_corrections_v1(text,text[],timestamptz), public.jg_find_payment_projection_correction_executions_v1(text,timestamptz,text,integer) FROM jg_payment_refund_353_runtime;`)]);
      checks.push(['revoked',async()=>{assert.deepEqual(JSON.parse((await sql(paymentGrantsSql)).stdout.trim()),{restricted:true,functionCount:0});receipt.paymentRefundRestrictedGrants=profile.grantsSha256;}]);
      checks.push(['role_cleanup',async()=>{
        if (context.fixtureRoles) await context.fixtureRoles.drop('payment-refund');
        else await sql('DROP OWNED BY jg_payment_refund_353_runtime; DROP ROLE jg_payment_refund_353_runtime;');
        receipt.paymentRefundRoleRemoved=true;
      }]);
    }
    await runPostBusinessChecks(receipt,checks,()=>{});
  });
}
module.exports={getFixturePeer,withFixtureReplicationRole,withPaymentRefund353};
