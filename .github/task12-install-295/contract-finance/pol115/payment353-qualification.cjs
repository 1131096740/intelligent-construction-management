'use strict';
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {createHash}=require('node:crypto');
const ROLE='jg_pol115_refund_353';
const functions=['jg_payment_execution_refund_guard','jg_payment_refund_effective_capacity_v1','jg_payment_correction_refund_capacity'];
const guardSql=`SELECT json_build_object('functions',(SELECT json_agg(json_build_object('name',p.proname,'definer',p.prosecdef,'digest',encode(public.digest(convert_to(pg_get_functiondef(p.oid),'UTF8'),'sha256'),'hex')) ORDER BY p.proname) FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='public' AND p.proname IN ('${functions.join("','")}')),'triggers',(SELECT json_agg(json_build_object('name',t.tgname,'function',p.proname,'enabled',t.tgenabled) ORDER BY t.tgname) FROM pg_trigger t JOIN pg_proc p ON p.oid=t.tgfoid JOIN pg_namespace n ON n.oid=p.pronamespace WHERE NOT t.tgisinternal AND n.nspname='public' AND p.proname IN ('${functions.join("','")}')));`;
const signatures=['public.jg_read_payment_refund_capacity_v1(text,text)','public.jg_read_payment_projection_corrections_v1(text,text[],timestamptz)','public.jg_find_payment_projection_correction_executions_v1(text,timestamptz,text,integer)'];
async function qualify({context,receipt,consume,grantBytes,expectedHash,voucherShard=false}){
 assert.match(context.database,/^jg_task01_[a-f0-9]{32}$/u);
 assert.equal(createHash('sha256').update(grantBytes).digest('hex'),expectedHash);
 const sql=async text=>(await context.sql(text)).stdout.trim();
 const before=JSON.parse(await sql(guardSql));
 assert.equal(before.functions?.length,3);
 for(const name of functions)assert.ok(before.triggers?.some(row=>row.function===name&&row.enabled==='O'));
 let created=false,primary;
 try {
  if(voucherShard)await context.fixtureRoles.create('line-a-refund');
  else await sql(`CREATE ROLE ${ROLE} NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS;`);
  created=true;
  await sql(`GRANT SELECT (id,"projectId") ON public."PaymentRequest" TO ${ROLE}; GRANT SELECT (id,"paymentRequestId") ON public."PaymentExecution" TO ${ROLE}; GRANT SELECT ("amountCents") ON public."PaymentExecutionRefund" TO ${ROLE};`);
  const bytes=grantBytes.toString('utf8');const grant=bytes.replace('\\getenv runtime_role OPERATING_LEDGER_RUNTIME_ROLE',`\\set runtime_role ${ROLE}`);
  assert.notEqual(grant,bytes);await sql(grant);
  const count=await sql(`SELECT count(*) FROM pg_proc WHERE oid IN (${signatures.map(s=>`to_regprocedure('${s}')`).join(',')}) AND has_function_privilege('${ROLE}',oid,'EXECUTE');`);
  assert.equal(count,'3');
  return await consume();
 }catch(error){primary=error;throw error;}
 finally {
  let cleanup;
  if(created)try {
   await sql(`REVOKE EXECUTE ON FUNCTION ${signatures.join(',')} FROM ${ROLE};`);
   const count=await sql(`SELECT count(*) FROM pg_proc WHERE oid IN (${signatures.map(s=>`to_regprocedure('${s}')`).join(',')}) AND has_function_privilege('${ROLE}',oid,'EXECUTE');`);
   assert.equal(count,'0');
   if(voucherShard)await context.fixtureRoles.drop('line-a-refund');
   else await sql(`DROP OWNED BY ${ROLE}; DROP ROLE ${ROLE};`);
   assert.equal(await sql(`SELECT count(*) FROM pg_roles WHERE rolname='${ROLE}';`),'0');
   receipt.refund353GrantsRestored=true;receipt.paymentRefundRestrictedGrants=expectedHash;receipt.paymentRefundRoleRemoved=true;
  }catch(error){cleanup=error;}
  try {assert.deepEqual(JSON.parse(await sql(guardSql)),before);receipt.refund353GuardsPreserved=true;receipt.paymentRefundGuardsAfterBusiness=true;}catch(error){cleanup??=error;}
  if(cleanup&&!primary)throw cleanup;
 }
}
module.exports={qualify};
