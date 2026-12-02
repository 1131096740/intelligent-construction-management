'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),{spawnSync}=require('node:child_process');
test('voucher helpers bind the app session and reject stale named execution grants in isolated PG16',()=>{
 const migration=fs.readFileSync(path.join(__dirname,'migrations/20261130010000_registered_payment_voucher_runtime_v2/migration.sql'),'utf8');
 function definition(name){const re=new RegExp(`CREATE OR REPLACE FUNCTION public\\.${name}\\([^\\n]*\\)[\\s\\S]*?AS \\$function\\$[\\s\\S]*?\\$function\\$\\s*;`,'u');const m=migration.match(re);assert.ok(m);return m[0];}
 const start=migration.indexOf('   OR EXISTS(SELECT 1 FROM pg_proc p CROSS JOIN public.jg_contract_direct_upward_closure_v2 c');
 const end=migration.indexOf('   OR NOT EXISTS(SELECT 1 FROM pg_proc p JOIN pg_roles admin',start);assert.ok(start>=0&&end>start);
 const aclExpression=migration.slice(start,end).trim().replace(/^OR /u,'');
 const docker=['/usr/local/bin/docker','/usr/bin/docker'].find(fs.existsSync);assert.ok(docker);let cid;
 function run(args,input){const p=spawnSync(docker,args,{input,encoding:'utf8',timeout:60000,maxBuffer:1024*1024});if(p.status!==0)throw Error('isolated voucher boundary operation failed');return p.stdout.trim();}
 try{
  const startup="openssl req -x509 -newkey rsa:2048 -nodes -keyout /tmp/key -out /tmp/cert -days 1 -subj /CN=localhost >/dev/null 2>&1; chmod 600 /tmp/key; chown postgres:postgres /tmp/key /tmp/cert; docker-entrypoint.sh postgres -c ssl=on -c ssl_cert_file=/tmp/cert -c ssl_key_file=/tmp/key -c listen_addresses=127.0.0.1";
  cid=run(['run','-d','--rm','--network','none','-e','POSTGRES_HOST_AUTH_METHOD=trust','postgres:16','sh','-c',startup]);
  let ready=false;for(let i=0;i<30;i++){if(spawnSync(docker,['exec',cid,'pg_isready','-q']).status===0){ready=true;break;}spawnSync('sleep',['1']);}assert.ok(ready);
  const psql=['exec','-i','-e','PGSSLMODE=require',cid,'psql','-X','-qAt','-v','ON_ERROR_STOP=1','-h','127.0.0.1','-U','postgres','-d','postgres'];
  const setup=`CREATE ROLE fixture_app LOGIN NOINHERIT; CREATE ROLE fixture_other LOGIN NOINHERIT;
   CREATE TABLE public.jg_contract_direct_upward_closure_v2("protocolVersion" int,"databaseOid" oid,"anchorOwnerOid" oid,"applicationRoleOid" oid);
   INSERT INTO public.jg_contract_direct_upward_closure_v2 SELECT 2,d.oid,d.datdba,'fixture_app'::regrole::oid FROM pg_database d WHERE d.datname=current_database();
   CREATE TABLE public."PaymentExecution"(id text,"paymentRequestId" text,"voucherFileId" text);
   CREATE TABLE public."RegisteredPaymentFunding"("executionId" text); CREATE TABLE public."PaymentRequest"(id text,"paymentSubjectType" text);
   CREATE TABLE public."User"(id text,"isActive" boolean); CREATE TABLE public."UserPosition"("userId" text,"projectId" text,"positionId" text);
   CREATE TABLE public."Position"(id text,key text); CREATE TABLE public."RegisteredPaymentVoucher"("executionId" text,"fileId" text,"uploadedByUserId" text,"contentSha256" text);
   CREATE TABLE public."FileObject"(id text,"uploadedByUserId" text,"storageStatus" text,"purgeReceiptId" text,"supersedesFileObjectId" text,"contentSha256" text,"sizeBytes" bigint,"mimeType" text);
   CREATE FUNCTION public.jg_registered_voucher_session_tls_v2() RETURNS boolean LANGUAGE sql AS $$ SELECT true $$;
   CREATE FUNCTION public.jg_project_owner_settlement_voucher_bound(text) RETURNS boolean LANGUAGE sql AS $$ SELECT true $$;
   REVOKE ALL ON FUNCTION public.jg_project_owner_settlement_voucher_bound(text) FROM PUBLIC;
   ${definition('jg_check_registered_payment_voucher_binding_v1')}
   ${definition('jg_read_registered_payment_voucher_binding_v1')}
   REVOKE ALL ON FUNCTION public.jg_check_registered_payment_voucher_binding_v1(text,text,text), public.jg_read_registered_payment_voucher_binding_v1(text,text,text) FROM PUBLIC;
   GRANT EXECUTE ON FUNCTION public.jg_check_registered_payment_voucher_binding_v1(text,text,text), public.jg_read_registered_payment_voucher_binding_v1(text,text,text) TO fixture_app,fixture_other;
   INSERT INTO public."PaymentExecution" VALUES('execution','request',NULL); INSERT INTO public."RegisteredPaymentFunding" VALUES('execution');
   INSERT INTO public."PaymentRequest" VALUES('request','our_company'); INSERT INTO public."User" VALUES('actor',true);
   INSERT INTO public."UserPosition" VALUES('actor',NULL,'position'); INSERT INTO public."Position" VALUES('position','finance_staff');
   INSERT INTO public."FileObject" VALUES('file','actor','active',NULL,NULL,repeat('a',64),1,'application/pdf');`;
  run(psql,setup);
  assert.equal(run(psql,`SELECT ${aclExpression};`),'t');
  run(psql,`REVOKE EXECUTE ON FUNCTION public.jg_check_registered_payment_voucher_binding_v1(text,text,text), public.jg_read_registered_payment_voucher_binding_v1(text,text,text) FROM fixture_other;`);
  assert.equal(run(psql,`SELECT ${aclExpression};`),'f');
  run(psql,`GRANT EXECUTE ON FUNCTION public.jg_check_registered_payment_voucher_binding_v1(text,text,text), public.jg_read_registered_payment_voucher_binding_v1(text,text,text) TO fixture_other;`);
  const app=['exec','-i','-e','PGSSLMODE=require',cid,'psql','-X','-qAt','-v','ON_ERROR_STOP=1','-h','127.0.0.1','-U','fixture_app','-d','postgres'];
  const other=[...app];other[other.indexOf('fixture_app')]='fixture_other';
  assert.equal(run(app,"SELECT public.jg_check_registered_payment_voucher_binding_v1('execution','file','actor');"),'t');
  run(psql,"INSERT INTO public.\"RegisteredPaymentVoucher\" VALUES('execution','file','actor',repeat('a',64));");
  assert.equal(run(app,"SELECT public.jg_read_registered_payment_voucher_binding_v1('execution','file','actor');"),'t');
  for(const fn of ['jg_check_registered_payment_voucher_binding_v1','jg_read_registered_payment_voucher_binding_v1'])
   run(other,`DO $$ BEGIN PERFORM public.${fn}('execution','file','actor'); RAISE EXCEPTION 'unexpected authorization'; EXCEPTION WHEN insufficient_privilege THEN NULL; END $$;`);
 }finally{if(cid)spawnSync(docker,['stop',cid],{timeout:30000});}
});
