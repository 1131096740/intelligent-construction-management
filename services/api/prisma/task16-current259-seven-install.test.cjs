'use strict';
const {historicalQualificationSchemaHash,historicalMigrationCount,useHistoricalQualificationSchemaFile}=require('./testdata/historical-qualification-schema.cjs');
useHistoricalQualificationSchemaFile();
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync,readdirSync}=require('node:fs');
const {createHash}=require('node:crypto');
const path=require('node:path');
const {qualifyCurrent259Source,PAYMENT261_RUNTIME_PROFILE}=require('./task16-current259-profile.cjs');
const hash=value=>createHash('sha256').update(value).digest('hex');
const read=name=>readFileSync(path.join(__dirname,name),'utf8');
const model=new Function('require',read('task16-current259-seven-preimage.test.cjs')+'\nreturn syntheticObservation;')(name=>name==='node:test'?()=>{}:require(name));
const candidateSha='b'.repeat(40),sealSha256='a'.repeat(64);
const migrations=readdirSync(path.join(__dirname,'migrations')).filter(name=>/^\d{14}_/u.test(name)).sort().slice(0,historicalMigrationCount)
 .map(name=>({path:`services/api/prisma/migrations/${name}/migration.sql`,sha256:hash(read(`migrations/${name}/migration.sql`))}));
const sourceFor=rows=>({candidateSha,sourceSealSha256:sealSha256,profile:qualifyCurrent259Source({candidateSha,sealSha256,
 schemaSha256:historicalQualificationSchemaHash(),migrations:rows})});
const source=sourceFor(migrations.slice(0,259));
const payment261Source=sourceFor(migrations.slice(0,261));
const runId='12345678-1234-4234-8234-123456789012',database='jg_task01_'+runId.replaceAll('-','');
const containerId='c'.repeat(64),nonce='d'.repeat(64);
const identity={database,databaseOid:'90',namespaceOid:'2200',ownerOid:'10',systemIdentifier:'1234567890123456789'};
const roles=[{name:'jg_task01_runtime',oid:'110',xmin:'201',login:true,limit:1,password:'scram'},{name:'jg_task01_observer',oid:'111',xmin:'201',login:true,limit:1,password:'scram'}];
const ordinary={name:'jg_fixture_app_'+'e'.repeat(24),oid:'100',login:true,limit:0,password:'absent'};
const databaseAcl={after:[{name:database,oid:'90',owner:'10',acl:[['10','100','CONNECT',false]]}]};
const oldBody=read('migrations/20261108220000_contract_archive_v2_authority/migration.sql').match(/EXECUTE \$new_registry\$CREATE FUNCTION public\.jg_file_business_binding_columns\(\)[^\n]+? AS \$body\$(.*?)\$body\$\$new_registry\$/u)[1];
const registry={namespaceOid:'2200',ownerOid:'10',publicDefault:null,globalDefault:null,alias:null,publicRoutine:{
 oid:'800',name:'jg_file_business_binding_columns',config:null,rawAcl:['owner','ordinary'],acl:[['10','10','EXECUTE',false],['10','100','EXECUTE',false]],shapeVerified:true,
 definition:{pronamespace:'2200',proowner:'10',prosrc:oldBody},
}};
const roleCompletion=Object.freeze({status:'CURRENT259_ROLES_PROVISIONED_NOT_ADMISSION',sourceSha:candidateSha,runId,containerId,databaseIdentity:identity,ordinary,roles,databaseAcl,commitXid:'201'});
function fixture(mutate,competition=false,migrationDrift,{witness=source,paymentProfile}={}){
 const suppliedRoles=competition?{...roleCompletion,roles:[{...roles[0],limit:2},roles[1]]}:
  paymentProfile?{...roleCompletion,paymentProfile}:roleCompletion;
 const token=Object.freeze({}),metadata={parent:0};let forbidFull=false;
 const full=()=>{assert.equal(forbidFull,false);};
 const issuer=(t,h)=>{assert.equal(t,token);assert.equal(h,handle);};
 const calls=[],handle=Object.freeze({}),secretClaim={source:witness,completion:suppliedRoles,competition,paymentProfile,check:full,checkContinuity(t){issuer(t,handle);metadata.parent++;}};
 let closed=false,claimed=false;
 const view={source:witness,runId,verifyFull:full,check:full,checkLifetime(){assert.equal(closed,false);},resource:{containerId,databaseName:database,async execOwnerSql(sql,phase){
  const index=calls.length;calls.push({sql,phase});
  const row={nonce,phase,backendPid:11+index,backendStart:`2026-11-11T04:00:0${index}.000000Z`,
   pre:index===0?model():null,registry:index===0?registry:null,fileRoles:index===0?['10','100']:null,
   catalogSha256:(index?'6':'5').repeat(64),installXid:index?'202':null,commitStatus:index===2?'committed':null};
  mutate?.(row,index);
  return {stdout:JSON.stringify(row)+'\n'};
 }}};
 const imports={
  './task16-current259-business-continuity.cjs':{assertCurrent259BusinessIssuer:issuer},
  './task16-current259-role-provision.cjs':{claimCurrent259ProvisionedRoles(completion,owned){assert.equal(completion,suppliedRoles);assert.equal(owned,handle);assert.equal(claimed,false);claimed=true;return secretClaim;}},
  './task16-current259-owned-resource.cjs':{claimCurrent259TechnicalResource(owned){assert.equal(owned,handle);assert.equal(closed,false);return view;},async closeCurrent259OwnedResource(owned){assert.equal(owned,handle);closed=true;}},
  'node:crypto':{...require('node:crypto'),randomBytes:()=>Buffer.from(nonce,'hex')},
  'node:fs':{readFileSync(file){const bytes=readFileSync(file);
   return migrationDrift&&file.includes(migrationDrift)?Buffer.concat([bytes,Buffer.from('-- drift')]):bytes;}},

 };
 const holder={exports:{}};
 new Function('require','module','__dirname',read('task16-current259-seven-install.cjs'))(name=>imports[name]??require(name),holder,__dirname);
 return {api:holder.exports,handle,token,metadata,suppliedRoles,forbidFull(){forbidFull=true;},calls,closed:()=>closed};
}
test('standalone payment261 requires the private payment profile and attests both rows in all owner phases',async()=>{
 const witness=payment261Source;
 const archive=fixture(undefined,false,undefined,{witness});
 await assert.rejects(archive.api.installCurrent259SevenFragments(archive.suppliedRoles,archive.handle),/PRESTATE_REJECTED/u);
 assert.equal(archive.calls.length,0);
 const payment=fixture(undefined,false,undefined,{witness,paymentProfile:PAYMENT261_RUNTIME_PROFILE});
 const result=await payment.api.installCurrent259SevenFragments(payment.suppliedRoles,payment.handle);
 assert.equal(payment.calls.length,3);
 for(const {sql} of payment.calls){
  for(const row of witness.profile.ledger.slice(259)){
   assert.ok(sql.includes(row.name));assert.ok(sql.includes(row.sha256));
  }
 }
 assert.equal(payment.api.claimCurrent259SevenInstallation(result,payment.handle).paymentProfile,PAYMENT261_RUNTIME_PROFILE);
});

test('installs the pinned seven fragments in one write and issues only a same-resource committed continuation',async()=>{
 const f=fixture();const result=await f.api.installCurrent259SevenFragments(roleCompletion,f.handle);
 assert.deepEqual(f.calls.map(x=>x.phase),['current259-seven-before','current259-seven-install','current259-seven-committed']);
 const write=f.calls[1].sql;
 const scopedRole="pg_catalog.set_config('jg.task16_runtime_role','jg_task01_runtime',true)";
 const roleSetting=write.indexOf(scopedRole);
 assert.ok(roleSetting>write.indexOf("RAISE EXCEPTION 'CURRENT259_SEVEN_INSTALL_SCOPE'")&&roleSetting<write.indexOf('ADD COLUMN "writeRevision"'),'binds the verified runtime role locally before the first fragment');
 assert.ok(f.calls.filter((_,index)=>index!==1).every(call=>!call.sql.includes(scopedRole)));
 const ordered=['ADD COLUMN "writeRevision"','CREATE TABLE public."RegisteredContractHistoryRevision"','jg_registered_timestamp_iso','jg_registered_payment_source_matches','CREATE FUNCTION public."jg_assert_registered_payment_relationship"','CREATE FUNCTION public."jg_registered_payment_fact_guard"','RENAME TO jg_file_business_binding_columns_before_registered_payment'];
 let position=-1;
 for(const marker of ordered){const next=write.indexOf(marker,position+1);assert.ok(next>position,marker);position=next;}
 assert.equal([...write.matchAll(/^COMMIT;/gmu)].length,1);
 assert.match(f.calls[2].sql,/pg_xact_status\('202'::xid8\)/u);
 assert.doesNotMatch(write,/REVOKE .*ON ALL|GRANT .* TO jg_task01_observer/u);
 assert.match(write,/OR EXISTS\(SELECT 1 FROM public\.jg_contract_direct_archive_intent_binding_v1\)/u);
 assert.match(write,/OR EXISTS\(SELECT 1 FROM public\.jg_contract_direct_upward_execution_binding_v2\)/u);
 assert.doesNotMatch(write,/jg_install_contract_direct_archive_outside_v1|jg_install_contract_direct_upward_v2/u);
 assert.ok(write.includes("((witness->'publicRoutine'->'definition')-'prosrc') IS DISTINCT FROM ((witness->'alias'->'definition')-'prosrc')"));
 assert.equal(result.nativeAdmission,false);
 assert.throws(()=>f.api.claimCurrent259SevenInstallation({...result},f.handle),/CURRENT259_SEVEN_INSTALL_HANDLE/u);
 const lease=f.api.claimCurrent259SevenInstallation(result,f.handle);
 assert.equal(lease.roleCompletion,roleCompletion);
 assert.equal(lease.source,source);
 assert.equal(lease.completion.installXid,'202');
 assert.throws(()=>f.api.claimCurrent259SevenInstallation(result,f.handle),/CURRENT259_SEVEN_INSTALL_HANDLE/u);
});


for(const [name,index,mutate,calls] of [
 ['preimage guard body drift',0,row=>{row.pre.guards[0].bodySha256='0'.repeat(64);},1],
 ['an unexpected global default ACL',0,row=>{row.registry={...row.registry,globalDefault:{oid:'401',rawAcl:['unexpected'],acl:[['10','222','EXECUTE',false]]}};},1],
 ['a Task16 login in the frozen file-callers closure',0,row=>{row.fileRoles=['10','100','110'];},1],
 ['role write XID reused',1,row=>{row.installXid='201';},2],
 ['committed connection reused',2,row=>{row.backendPid=12;row.backendStart='2026-11-11T04:00:01.000000Z';},3],
 ['postcommit catalog drift',2,row=>{row.catalogSha256='7'.repeat(64);},3],
 ['unconfirmed PostgreSQL transaction',2,row=>{row.commitStatus='aborted';},3],
])test(`does not issue seven-fragment continuation for ${name}`,async()=>{
 const f=fixture((row,phase)=>{if(phase===index)mutate(row);});
 const code=index===0?'PRESTATE_REJECTED':'COMMIT_UNCONFIRMED';
 await assert.rejects(f.api.installCurrent259SevenFragments(roleCompletion,f.handle),new RegExp(`CURRENT259_SEVEN_INSTALL_${code}`));
 assert.equal(f.calls.length,calls);
 assert.equal(f.closed(),true);
});

test('issued seven continuity retains the original role capability and rejects copied tokens without full work',async()=>{
 const f=fixture(),result=await f.api.installCurrent259SevenFragments(roleCompletion,f.handle),lease=f.api.claimCurrent259SevenInstallation(result,f.handle);
 f.forbidFull();lease.checkContinuity(f.token);assert.equal(f.metadata.parent,1);assert.throws(()=>lease.check());
 assert.throws(()=>lease.checkContinuity({...f.token}));
});

test('voucher seven claim supplies the exact installed stable catalog witness only once to the same handle',async()=>{
 const f=fixture(undefined,true);
 const result=await f.api.installCurrent259SevenFragments(f.suppliedRoles,f.handle);
 const claim=f.api.claimCurrent259VoucherSevenInstallation;
 assert.equal(typeof claim,'function');
 assert.throws(()=>claim(result,{}),/CURRENT259_SEVEN_INSTALL_HANDLE/u);
 assert.throws(()=>claim({...result},f.handle),/CURRENT259_SEVEN_INSTALL_HANDLE/u);
 const lease=claim(result,f.handle);
 assert.equal(lease.completion,result);
 assert.match(lease.voucherPreimageSql,/SET LOCAL search_path=pg_catalog,public,pg_temp;/u);
 assert.match(lease.voucherPreimageSql,/SET LOCAL quote_all_identifiers=off;/u);
 const original=f.calls[2].sql.split("'catalogSha256',")[1].split(",'installXid'")[0];
 assert.ok(lease.voucherPreimageSql.includes(original));
 assert.ok(lease.voucherPreimageSql.includes(result.catalogSha256));
 assert.match(lease.voucherPreimageSql,/pg_temp\.jg_c259_voucher_preimage/u);
 assert.throws(()=>f.api.claimCurrent259SevenInstallation(result,f.handle),/CURRENT259_SEVEN_INSTALL_HANDLE/u);
 assert.throws(()=>claim(result,f.handle),/CURRENT259_SEVEN_INSTALL_HANDLE/u);

 const single=fixture();
 const other=await single.api.installCurrent259SevenFragments(single.suppliedRoles,single.handle);
 assert.throws(()=>single.api.claimCurrent259VoucherSevenInstallation(other,single.handle),/CURRENT259_SEVEN_INSTALL_HANDLE/u);
 assert.equal(single.api.claimCurrent259SevenInstallation(other,single.handle).voucherPreimageSql,undefined);
});

test('keeps the same before failure and seals only fixed SQL diagnostics through cleanup',async()=>{
 const f=fixture((row,index)=>{
  assert.equal(index,0);
  const error=Object.assign(new Error('sensitive server detail'),{code:'TASK01_RESOURCE_COMMAND_FAILED'});
  Object.defineProperty(error,'sevenOwnerFailure',{value:{sqlState:'42703',guard:'private detail',raw:'secret'}});
  throw error;
 });
 await assert.rejects(f.api.installCurrent259SevenFragments(roleCompletion,f.handle),error=>{
  assert.equal(error.code,'CURRENT259_SEVEN_INSTALL_PRESTATE_REJECTED');
  assert.deepEqual(f.api.describeCurrent259SevenFailure(error),{
   phase:'current259-seven-before',boundary:'OWNER_SQL',causeCode:'TASK01_RESOURCE_COMMAND_FAILED',sqlState:'42703'
  });
  assert.equal(f.api.describeCurrent259SevenFailure({...error}),undefined);
  return true;
 });
 assert.equal(f.calls.length,1);
 assert.equal(f.closed(),true);
});

test('the before transaction distinguishes the fixed scope reasons in predicate order',async()=>{
 const f=fixture();
 await f.api.installCurrent259SevenFragments(roleCompletion,f.handle);
 const reasons=['OWNER_SESSION','DATABASE_IDENTITY','CLUSTER_IDENTITY','TLS_ENDPOINT','TLS_SESSION',
  'SERVER_REPLICATION','TRANSACTION_MODE','ROLE_XID','ORDINARY_ROLE','RUNTIME_ROLE',
  'OBSERVER_ROLE','ROLE_SETTINGS','DATABASE_ACL','MIGRATION_LEDGER','PENDING_BINDING',
  'ARCHIVE_INTENT_BINDING','ARCHIVE_NATIVE_NONCE','UPWARD_ISSUER_BINDING','UPWARD_CLOSURE_BINDING','UPWARD_EXECUTION_BINDING',
  'SCHEMA205_ROUTINE','OPERATING_FACT_ROUTINE','OPERATING_IMPACT_ROUTINE','FUND_IMMUTABLE_ROUTINE'];
 assert.deepEqual([...f.calls[0].sql.matchAll(/USING DETAIL = 'CURRENT259_SEVEN_SCOPE_([A-Z0-9_]+)'/gu)].map(row=>row[1]),reasons);
 assert.ok(f.calls.slice(1).every(call=>!call.sql.includes('USING DETAIL = \'CURRENT259_SEVEN_SCOPE_')));
});

const factBefore='26a0fe0d77faa0cb21df9098d339f6350e45e9468504d1cc9d66afee4171a975';
const impactBefore='d6666bbad410b5f1cacc8e40fe29dbaea990e2e101f9857cb14585d6a6a9d92b';
const factArchiveMiddle='a9f2052a70675effdd906929c1b3490c4f4f81867b65b29ea13c9e3a935f7434';
const impactArchiveMiddle='e6d843c9d702ce00f88e79b1e7f83eac977df271c3962bb949b9299d78d9de3c';
const factAfter='bff34d39844c0dad082ec64b068c221585a3ac8d6dbd783af2a152835ac8516c';
const impactAfter='e54970be19b1d3d8a9dd58e4ed6d7f92777300a6b8fef6f8714ddd085f89ea7e';
const factArchiveAfter='a59d505c02c2e0ff453ed0ccf29b25909449aa9cf1149f4a414844abc0541e1b';
const impactArchiveAfter='78d1efbfb923ee5417b580e51e87dee29d33277fe510136c7f562e61007ae1da';
function includesOnly(sql,expected,rejected){
 assert.deepEqual(expected.filter(digest=>!sql.includes(digest)),[]);
 assert.deepEqual(rejected.filter(digest=>sql.includes(digest)),[]);
}

test('standalone scope uses only the two M234 bodies and the real seven dynamic successors',async()=>{
 const f=fixture();
 await f.api.installCurrent259SevenFragments(roleCompletion,f.handle);
 includesOnly(f.calls[0].sql,[factBefore,impactBefore],[factArchiveMiddle,impactArchiveMiddle]);
 includesOnly(f.calls[1].sql,[factBefore,impactBefore,factAfter,impactAfter],
  [factArchiveMiddle,impactArchiveMiddle,factArchiveAfter,impactArchiveAfter]);
});

test('registered archive switches the two exact bodies only inside its proven writer middle',()=>{
 const f=fixture();
 const executor={name:'jg_c259_outside_executor_owner',oid:'220',login:false};
 const lease={source,completion:{...roleCompletion,roles:[...roles,executor]}};
 const view={source,runId,resource:{containerId,databaseName:database}};
 const bundle=f.api.archiveSevenMaterial(lease,view,nonce);
 const {writerBefore,writerMiddle}=bundle.readBefore({stdout:JSON.stringify({nonce,phase:'current259-seven-before',
  backendPid:11,backendStart:'2026-11-11T04:00:00.000000Z',pre:model(),registry,fileRoles:['10','100'],
  catalogSha256:'5'.repeat(64),installXid:null,commitStatus:null})});
 for(const sql of [bundle.beforeSql,writerBefore])includesOnly(sql,[factBefore,impactBefore],[factArchiveMiddle,impactArchiveMiddle]);
 includesOnly(writerMiddle,[factArchiveMiddle,impactArchiveMiddle,factArchiveAfter,impactArchiveAfter],
  [factAfter,impactAfter]);
 const binding=writerMiddle.indexOf('FROM public.jg_contract_direct_archive_intent_binding_v1) IS DISTINCT FROM true');
 assert.ok(binding>=0&&binding<writerMiddle.indexOf(factArchiveMiddle));
 assert.match(writerMiddle,/jsonb_set\(to_jsonb\(p\),'\{prosrc\}',to_jsonb\(/u);
 assert.ok(writerMiddle.indexOf(factArchiveMiddle)<writerMiddle.indexOf('CURRENT259_SEVEN_INSTALL_ARCHIVE_PREIMAGE_DRIFT'));
 const archiveMid=writerMiddle.split('DO $current259_seven_archive_mid$')[1].split('END $current259_seven_archive_mid$;')[0];
 const projection=archiveMid.match(/CASE WHEN p\.oid IN \(([^\n]+)\) THEN \(\n\s+SELECT pg_catalog\.array_agg\(u\.entry ORDER BY u\.ord\)/u);
 assert.deepEqual([...projection?.[1].matchAll(/pg_catalog\.to_regprocedure\('([^']+)'\)/gu)??[]].map(row=>row[1]),[
  'public.jg_has_exclusive_file_business_binding(pg_catalog.text)',
  'public.jg_enforce_exclusive_file_business_binding()',
  'public.jg_contract_direct_pending_input_v1(pg_catalog.text)',
 ]);
 assert.match(archiveMid,/count\(\*\)=1 AND bool_and\(a\.grantor=p\.proowner AND a\.privilege_type='EXECUTE' AND NOT a\.is_grantable\)/u);
 assert.match(archiveMid,/WHERE a\.grantee=220::oid\) IS TRUE\) IS DISTINCT FROM true/u);
 assert.match(archiveMid,/a\.grantee=220::oid AND a\.grantor=p\.proowner AND a\.privilege_type='EXECUTE' AND NOT a\.is_grantable/u);
 assert.deepEqual([...archiveMid.matchAll(/RAISE EXCEPTION 'CURRENT259_SEVEN_INSTALL_ARCHIVE_PREIMAGE_DRIFT ([A-Z_]+)'/gu)].map(row=>row[1]),
  ['REGISTRY','FILE_ROLES','DIGEST']);
});

test('does not render owner SQL when either exact migration source changes',async()=>{
 for(const migration of ['20261110140000','20261111082000']){
  const f=fixture(undefined,false,migration);
  await assert.rejects(f.api.installCurrent259SevenFragments(roleCompletion,f.handle),error=>{
   assert.equal(error.code,'CURRENT259_SEVEN_INSTALL_PRESTATE_REJECTED');
   assert.deepEqual(f.api.describeCurrent259SevenFailure(error),{
    phase:'current259-seven-before',boundary:'INPUT',causeCode:'CURRENT259_SEVEN_INSTALL_ROUTINE_SOURCE'
   });
   return true;
  });
  assert.equal(f.calls.length,0);
  assert.equal(f.closed(),true);
 }
});

test('all current259 seven catalog readbacks skip empty ACL inputs without changing raw Voucher ACL',async()=>{
 const f=fixture();
 await f.api.installCurrent259SevenFragments(roleCompletion,f.handle);
 for(const {sql} of f.calls){
  assert.match(sql,/pg_catalog\.aclexplode\(CASE WHEN pg_catalog\.cardinality\(coalesce\(a\.attacl,'\{\}'::aclitem\[\]\)\)>0 THEN coalesce\(a\.attacl,'\{\}'::aclitem\[\]\) END\)/u);
  assert.match(sql,/pg_catalog\.aclexplode\(CASE WHEN pg_catalog\.cardinality\(coalesce\(d\.defaclacl,CASE WHEN scope\.namespace=0 THEN pg_catalog\.acldefault\(scope\.kind,owner\.oid\) ELSE '\{\}'::aclitem\[\] END\)\)>0 THEN/u);
  assert.doesNotMatch(sql,/pg_catalog\.aclexplode\(coalesce\((?:a\.attacl|d\.defaclacl),/u);
  assert.match(sql,/jsonb_build_array\(a\.attnum,a\.attacl\)/u);
 }
});

test('failed before readback retains the parser field from its genuine exception only',async()=>{
 const f=fixture((row,index)=>{
  assert.equal(index,0);
  row.pre.actual.checks[0].expression='private unexpected expression';
 });
 await assert.rejects(f.api.installCurrent259SevenFragments(f.suppliedRoles,f.handle),error=>{
  assert.equal(error.code,'CURRENT259_SEVEN_INSTALL_PRESTATE_REJECTED');
  assert.deepEqual(f.api.describeCurrent259SevenFailure(error),{
   phase:'current259-seven-before',boundary:'READBACK',causeCode:'TASK16_CURRENT259_SEVEN_PREIMAGE',
   preimageField:'InterEntityRelationshipEntry_reference_check'
  });
  assert.doesNotMatch(JSON.stringify(f.api.describeCurrent259SevenFailure(error)),/private/u);
  return true;
 });
 assert.equal(f.calls.length,1);
 assert.equal(f.closed(),true);
 const forged=Object.assign(new Error('private'),{code:'TASK16_CURRENT259_SEVEN_PREIMAGE',field:'InterEntityRelationshipEntry_reference_check'});
 assert.deepEqual(f.api.describeCurrent259SevenPrestateReadbackFailure(forged),
  {phase:'current259-seven-before',boundary:'READBACK'});
});

test('an oversized nested preimage retains the size category without raw bytes',async()=>{
 const f=fixture(row=>{row.pre.actual.checks[0].tree+='x'.repeat(128*1024);});
 await assert.rejects(f.api.installCurrent259SevenFragments(f.suppliedRoles,f.handle),error=>{
  assert.deepEqual(f.api.describeCurrent259SevenFailure(error),{
   phase:'current259-seven-before',boundary:'READBACK',causeCode:'TASK16_CURRENT259_SEVEN_PREIMAGE',
   preimageField:'observation',preimageReason:'SIZE_LIMIT'
  });
  return true;
 });
 assert.equal(f.calls.length,1);
 assert.equal(f.closed(),true);
});

test('standalone and archive writers give the temporary checks every referenced column',async()=>{
 const f=fixture();
 await f.api.installCurrent259SevenFragments(f.suppliedRoles,f.handle);
 const executor={name:'jg_c259_outside_executor_owner',oid:'220',login:false};
 const lease={source,completion:{...roleCompletion,roles:[...roles,executor]}};
 const view={source,runId,resource:{containerId,databaseName:database}};
 const archive=f.api.archiveSevenMaterial(lease,view,nonce);
 const {writerBefore,writerMiddle}=archive.readBefore({stdout:JSON.stringify({nonce,phase:'current259-seven-before',
  backendPid:11,backendStart:'2026-11-11T04:00:00.000000Z',pre:model(),registry,fileRoles:['10','100'],
  catalogSha256:'5'.repeat(64),installXid:null,commitStatus:null})});
 const fragment=read('prepared/task16/registered-intercompany.sql');
 const closedShape=fragment.match(/^\s*closed_shape := (.+);$/mu)?.[1];
 const constraintFormat=fragment.match(/^.*ADD CONSTRAINT %I CHECK \((.+)\)%s',constraint_name.*$/mu)?.[1];
 assert.ok(closedShape&&constraintFormat);
 const referenced=new Set([...closedShape.matchAll(/"([A-Za-z][A-Za-z0-9]*)"/gu),
  ...constraintFormat.matchAll(/"([A-Za-z][A-Za-z0-9]*)"/gu)].map(match=>match[1]));
 const actualTable=read('migrations/20260828070000_pol13b_inter_entity_relationship/migration.sql');
 assert.match(actualTable,/"status" TEXT NOT NULL DEFAULT 'draft'/u);
 for(const sql of [f.calls[1].sql,writerBefore+'\n'+writerMiddle]){
  const original=sql.match(/CREATE TEMP TABLE pg_temp\."jg_current259_seven_reference" \(([\s\S]*?)\n\) ON COMMIT DROP;/u);
  const addition=sql.match(/ALTER TABLE pg_temp\."jg_current259_seven_reference" (ADD COLUMN [^;]+);/u);
  assert.ok(original&&addition);
  const supplied=new Set([...(original[1]+addition[1]).matchAll(/"([A-Za-z][A-Za-z0-9]*)"\s+\w/gu)].map(match=>match[1]));
  assert.deepEqual([...referenced].filter(name=>!supplied.has(name)),[]);
  assert.match(addition[1],/ADD COLUMN "status" text NOT NULL\b/u);
  assert.ok(sql.includes(fragment));
  const rewrite=sql.indexOf('DECLARE constraint_name TEXT; definition TEXT; closed_shape TEXT;',sql.indexOf(addition[0]));
  assert.ok(rewrite>sql.indexOf(addition[0])&&rewrite<sql.indexOf('DECLARE observation jsonb; item jsonb;'));
 }
 assert.doesNotMatch(f.calls[0].sql,/ADD COLUMN "status"/u);
});

test('pure auth archive material uses identical SQL with fixed distinct status and cannot authorize an old claim',()=>{
 const f=fixture(),executor={name:'jg_c259_outside_executor_owner',oid:'220',login:false},view={source,runId,resource:{containerId,databaseName:database}};
 const full={source,completion:{...roleCompletion,roles:[...roles,executor]}},auth={...full,executionPurpose:'AUTH_ONLY_DIAGNOSTIC',completion:{...full.completion,status:'CURRENT261_AUTH_ONLY_ROLES_PROVISIONED_NOT_ADMISSION'}};
 const original=f.api.archiveSevenMaterial(full,view,nonce),diagnostic=f.api.archiveSevenAuthOnlyDiagnosticMaterial(auth,view,nonce);assert.equal(diagnostic.beforeSql,original.beforeSql);
 assert.throws(()=>f.api.archiveSevenMaterial(auth,view,nonce));assert.throws(()=>f.api.archiveSevenAuthOnlyDiagnosticMaterial(full,view,nonce));
 assert.throws(()=>f.api.claimCurrent259SevenInstallation(diagnostic,f.handle));assert.equal(f.calls.length,0);
 let getters=0;const hostile={...auth};Object.defineProperty(hostile,'executionPurpose',{get(){getters++;return 'AUTH_ONLY_DIAGNOSTIC';}});assert.throws(()=>f.api.archiveSevenAuthOnlyDiagnosticMaterial(hostile,view,nonce));assert.equal(getters,0);
});

test('native contract archive material binds the exact 262 ledger without admitting payments', () => {
 const api=require('./task16-current259-seven-install.cjs'),witness=sourceFor(migrations);
 const serverPort=54204;
 const id={...identity,tls:true,clientAddress:'127.0.0.1',serverAddress:'127.0.0.1',serverPort,actorOid:'10',actor:'jg_task01_owner',sessionActor:'jg_task01_owner'};
 const archiveRoles=['jg_c259_outside_issuer_login','jg_c259_outside_issuer_owner','jg_c259_outside_executor_login',
  'jg_c259_outside_executor_owner','jg_c259_upward_issuer_login','jg_c259_upward_issuer_owner','jg_c259_upward_runtime_login']
  .map((name,index)=>({name,oid:String(220+index),login:name.endsWith('_login'),xmin:String(BigInt(roleCompletion.commitXid)%4294967296n)}));
 const completion={...roleCompletion,databaseIdentity:id,roles:[...roles,...archiveRoles]};
 const input={source:witness,completion,serverPort};
 assert.equal(witness.profile.profile,'TASK12_ARCHIVE262_SOURCE_V1');
 const {beforeSql}=api.createNativeTask12ArchiveSevenMaterial(JSON.stringify(input),nonce);
 const terminal=witness.profile.ledger.at(-1);
 assert.ok(beforeSql.includes(terminal.name)&&beforeSql.includes(terminal.sha256));
 assert.match(beforeSql,/inet_server_port\(\) IS DISTINCT FROM 54204/u);
 const payment={source:witness,id,ordinary,runtime:roles[0],observer:roles[1],roleCommitXid:completion.commitXid,databaseAclAfter:databaseAcl.after};
 assert.throws(()=>api.renderNativeTask16Seven(JSON.stringify(payment),0,nonce,null),/CURRENT259_SEVEN_INSTALL_QUALIFICATION/u);
 const faultBefore=api.renderNativeTask16Fault262Seven(JSON.stringify(payment),0,nonce,null);
 assert.ok(faultBefore.includes(terminal.name)&&faultBefore.includes(terminal.sha256));
 assert.match(faultBefore,/inet_server_port\(\) IS DISTINCT FROM 54204/u);
 assert.throws(()=>api.renderNativeTask16Fault262Seven(JSON.stringify({...payment,source:payment261Source}),0,nonce,null),/CURRENT259_SEVEN_INSTALL_QUALIFICATION/u);
});

test('production archive renderer binds owner and administrator witnesses without weakening fixture entry', () => {
 const api=require('./task16-current259-seven-install.cjs'),witness=sourceFor(migrations),serverPort=5432;
 const id={...identity,database:'prod_db',ownerOid:'16384',ownerName:'prod_owner',adminOid:'10',tls:true,clientAddress:'127.0.0.1',serverAddress:'127.0.0.1',serverPort,actorOid:'16384',actor:'prod_owner',sessionActor:'prod_owner'};
 const archiveRoles=['jg_c259_outside_issuer_login','jg_c259_outside_issuer_owner','jg_c259_outside_executor_login',
  'jg_c259_outside_executor_owner','jg_c259_upward_issuer_login','jg_c259_upward_issuer_owner','jg_c259_upward_runtime_login']
  .map((name,index)=>({name,oid:String(220+index),login:name.endsWith('_login'),xmin:String(BigInt(roleCompletion.commitXid)%4294967296n)}));
 const completion={...roleCompletion,databaseIdentity:id,roles:[...roles,...archiveRoles],runtimeRoleName:'jg_task01_runtime',observerRoleName:'jg_task01_observer',executorRoleName:'jg_c259_outside_executor_owner',outsideIssuerOwnerRoleName:'jg_c259_outside_issuer_owner',upwardIssuerOwnerRoleName:'jg_c259_upward_issuer_owner',upwardIssuerLoginRoleName:'jg_c259_upward_issuer_login',channelNonce:'11111111-1111-4111-8111-111111111111'};
 const input={source:witness,completion,serverPort};
 const material=api.createProductionArchiveSevenMaterial(JSON.stringify(input),nonce);
 assert.match(material.identityWitnessSql,/datdba=16384::oid/u);
 assert.match(material.upwardTransferSql,/jg_transfer_upward_issuer_owner/u);
 assert.match(material.cleanupUpwardTransferSql,/DROP FUNCTION pg_temp\.jg_transfer_upward_issuer_owner/u);
 for(const role of archiveRoles) assert.ok(material.identityWitnessSql.includes(role.name));
 assert.match(material.beforeSql,/CURRENT259_SEVEN_SCOPE_WITNESS_IDENTITY/u);
 assert.match(material.beforeSql,/aclexplode\(coalesce\(p\.proacl,acldefault\('f',p\.proowner\)\)\).*a\.grantee=0\) AND NOT/u);
 assert.match(material.beforeSql,/CURRENT259_SEVEN_SCOPE_REGISTRY_DEFAULT_PROVENANCE/u);
 const roleChecks=[...material.beforeSql.matchAll(/pg_temp\.jg_roles_mismatch\('([^']+)'::jsonb\)/gu)].map(match=>JSON.parse(match[1]));
 assert.equal(roleChecks.length,3);
 for(const [row] of roleChecks)assert.deepEqual(Object.keys(row).sort(),['limit','login','name','oid','password','xmin']);
 const expectedRole=roleChecks[0][0];
 assert.equal(expectedRole.name,completion.ordinary.name);
 assert.equal(expectedRole.xmin,null);
 assert.notDeepEqual({...expectedRole,unlimitedValidity:true},expectedRole);

 assert.match(material.beforeSql,/p\.proowner=16384/u);
 assert.match(material.beforeSql,/p\.proowner=10::oid AND r\.rolsuper/u);
 assert.match(material.beforeSql,/inet_server_port\(\) IS DISTINCT FROM 5432/u);
 assert.throws(()=>api.createProductionArchiveSevenMaterial(JSON.stringify({...input,completion:{...completion,roles:completion.roles.map((role,index)=>index===2?{...role,oid:completion.roles[0].oid}:role)}}),nonce),/CURRENT259_SEVEN_INSTALL_PRODUCTION_INPUT/u);
 assert.throws(()=>api.createProductionArchiveSevenMaterial(JSON.stringify({...input,completion:{...completion,databaseIdentity:{...id,actorOid:'10'}}}),nonce),/CURRENT259_SEVEN_INSTALL_PRODUCTION_INPUT/u);
 assert.throws(()=>api.createNativeTask12ArchiveSevenMaterial(JSON.stringify(input),nonce),/CURRENT259_SEVEN_INSTALL_NATIVE_INPUT/u);
});

test('native pure seven protocol retains the original qualified before SQL and rejects a different source',async()=>{
 const api=require('./task16-current259-seven-install.cjs'),witness=payment261Source;
 const f=fixture(undefined,false,undefined,{witness,paymentProfile:PAYMENT261_RUNTIME_PROFILE});
 await f.api.installCurrent259SevenFragments(f.suppliedRoles,f.handle);
 const input={source:witness,id:{...identity,tls:true,clientAddress:'127.0.0.1',serverAddress:'127.0.0.1',serverPort:54204},ordinary,roleCommitXid:f.suppliedRoles.commitXid,databaseAclAfter:f.suppliedRoles.databaseAcl.after,runtime:f.suppliedRoles.roles.find(r=>r.name==='jg_task01_runtime'),observer:f.suppliedRoles.roles.find(r=>r.name==='jg_task01_observer')};
 const sql=api.renderNativeTask16Seven(JSON.stringify(input),0,nonce,null);
 assert.equal(sql.replaceAll('inet_server_port() IS DISTINCT FROM 54204','inet_server_port() IS DISTINCT FROM 5432'),f.calls[0].sql);
 assert.ok(sql.includes('inet_server_port() IS DISTINCT FROM 54204'));assert.ok(!sql.includes('inet_server_port() IS DISTINCT FROM 5432'));
 const raw=phase=>JSON.stringify({nonce,phase:['current259-seven-before','current259-seven-install','current259-seven-committed'][phase],backendPid:11+phase,backendStart:`2026-11-11T04:00:0${phase}.000000Z`,pre:phase===0?model():null,registry:phase===0?registry:null,fileRoles:phase===0?['10','100']:null,catalogSha256:(phase?'6':'5').repeat(64),installXid:phase?'202':null,commitStatus:phase===2?'committed':null})+'\n';
 for(const phase of [1,2]){const rendered=api.renderNativeTask16Seven(JSON.stringify(input),phase,nonce,raw(phase-1));assert.equal(rendered.replaceAll('inet_server_port() IS DISTINCT FROM 54204','inet_server_port() IS DISTINCT FROM 5432'),f.calls[phase].sql);assert.ok(rendered.includes('inet_server_port() IS DISTINCT FROM 54204'));assert.ok(!rendered.includes('inet_server_port() IS DISTINCT FROM 5432'));}

 for(const id of [{...input.id,serverPort:undefined},{...input.id,tls:undefined},{...input.id,serverPort:5432},{...input.id,serverPort:'54204'},{...input.id,serverPort:65536},{...input.id,serverPort:1024},{...input.id,tls:false},{...input.id,clientAddress:'127.0.0.2'},{...input.id,serverAddress:'0.0.0.0'}])assert.throws(()=>api.renderNativeTask16Seven(JSON.stringify({...input,id}),0,nonce,null),error=>error.code==='CURRENT259_SEVEN_INSTALL_NATIVE_INPUT');
 assert.throws(()=>api.renderNativeTask16Seven(JSON.stringify({...input,source:{...witness,candidateSha:'0'.repeat(40)}}),0,nonce,null));
 assert.throws(()=>api.renderNativeTask16Seven(JSON.stringify(input),3,nonce,null));
});

test('native competition261 seven protocol preserves all three original SQL stages with exactly two runtime lanes',async()=>{
 const api=require('./task16-current259-seven-install.cjs'),witness=payment261Source,paymentProfile='TASK16_PAYMENT261_COMPETITION_RUNTIME_V1';
 const f=fixture(undefined,true,undefined,{witness,paymentProfile});f.suppliedRoles.paymentProfile=paymentProfile;
 await f.api.installCurrent259SevenFragments(f.suppliedRoles,f.handle);
 const input={source:witness,id:{...identity,tls:true,clientAddress:'127.0.0.1',serverAddress:'127.0.0.1',serverPort:54204},ordinary,
  roleCommitXid:f.suppliedRoles.commitXid,databaseAclAfter:f.suppliedRoles.databaseAcl.after,runtime:f.suppliedRoles.roles.find(r=>r.name==='jg_task01_runtime'),observer:f.suppliedRoles.roles.find(r=>r.name==='jg_task01_observer')};
 const raw=phase=>JSON.stringify({nonce,phase:['current259-seven-before','current259-seven-install','current259-seven-committed'][phase],backendPid:11+phase,backendStart:`2026-11-11T04:00:0${phase}.000000Z`,pre:phase===0?model():null,registry:phase===0?registry:null,fileRoles:phase===0?['10','100']:null,catalogSha256:(phase?'6':'5').repeat(64),installXid:phase?'202':null,commitStatus:phase===2?'committed':null})+'\n';
 assert.equal(api.renderNativeTask16CompetitionSeven.length,4);assert.equal(api.parseNativeTask16CompetitionSeven.length,4);
 for(const phase of [0,1,2]){
  const sql=api.renderNativeTask16CompetitionSeven(JSON.stringify(input),phase,nonce,phase===0?null:raw(phase-1));
  assert.equal(sql.replaceAll('inet_server_port() IS DISTINCT FROM 54204','inet_server_port() IS DISTINCT FROM 5432'),f.calls[phase].sql);
  assert.match(sql,/inet_server_port\(\) IS DISTINCT FROM 54204/u);assert.doesNotMatch(sql,/inet_server_port\(\) IS DISTINCT FROM 5432/u);
  assert.equal(api.parseNativeTask16CompetitionSeven(JSON.stringify(input),phase,nonce,raw(phase)).catalogSha256,(phase?'6':'5').repeat(64));
 }
 for(const patch of [{runtime:{...input.runtime,limit:1}},{runtime:{...input.runtime,limit:3}},{observer:{...input.observer,limit:2}},...[
  {serverPort:5432},{serverPort:'54204'},{serverPort:65536},{serverPort:1024},{tls:false},{clientAddress:'127.0.0.2'},{serverAddress:'0.0.0.0'}].map(id=>({id:{...input.id,...id}}))]){
  for(const fn of ['renderNativeTask16CompetitionSeven','parseNativeTask16CompetitionSeven'])assert.throws(()=>api[fn](JSON.stringify({...input,...patch}),0,nonce,fn.startsWith('render')?null:raw(0)),error=>error.code==='CURRENT259_SEVEN_INSTALL_NATIVE_INPUT');
 }
 assert.throws(()=>api.renderNativeTask16Seven(JSON.stringify(input),0,nonce,null));
 assert.throws(()=>api.renderNativeTask16CompetitionSeven(JSON.stringify({...input,source:{...witness,candidateSha:'0'.repeat(40)}}),0,nonce,null));
 assert.throws(()=>api.parseNativeTask16CompetitionSeven(JSON.stringify(input),1,nonce,raw(1).replace(nonce,'e'.repeat(64))));
 assert.throws(()=>api.renderNativeTask16CompetitionSeven(JSON.stringify({...input,arbitraryProfile:paymentProfile}),0,nonce,null));
});

test('native gap261 seven protocol binds exact gap profile and one runtime lane',async()=>{
 const api=require('./task16-current259-seven-install.cjs'),witness=payment261Source,paymentProfile='TASK16_PAYMENT261_ATTRIBUTION_GAP_RUNTIME_V1';
 const f=fixture(undefined,false,undefined,{witness,paymentProfile});
 await f.api.installCurrent259SevenFragments(f.suppliedRoles,f.handle);
 const input={source:witness,id:{...identity,tls:true,clientAddress:'127.0.0.1',serverAddress:'127.0.0.1',serverPort:54204},ordinary,roleCommitXid:f.suppliedRoles.commitXid,databaseAclAfter:f.suppliedRoles.databaseAcl.after,runtime:f.suppliedRoles.roles.find(r=>r.name==='jg_task01_runtime'),observer:f.suppliedRoles.roles.find(r=>r.name==='jg_task01_observer')};
 const sql=api.renderNativeTask16GapSeven(JSON.stringify(input),0,nonce,null);
 assert.equal(sql.replaceAll('inet_server_port() IS DISTINCT FROM 54204','inet_server_port() IS DISTINCT FROM 5432'),f.calls[0].sql);
 assert.ok(sql.includes('inet_server_port() IS DISTINCT FROM 54204'));assert.ok(!sql.includes('inet_server_port() IS DISTINCT FROM 5432'));
 const raw=phase=>JSON.stringify({nonce,phase:['current259-seven-before','current259-seven-install','current259-seven-committed'][phase],backendPid:11+phase,backendStart:`2026-11-11T04:00:0${phase}.000000Z`,pre:phase===0?model():null,registry:phase===0?registry:null,fileRoles:phase===0?['10','100']:null,catalogSha256:(phase?'6':'5').repeat(64),installXid:phase?'202':null,commitStatus:phase===2?'committed':null})+'\n';
 for(const phase of [1,2]){const rendered=api.renderNativeTask16GapSeven(JSON.stringify(input),phase,nonce,raw(phase-1));assert.equal(api.parseNativeTask16GapSeven(JSON.stringify(input),phase,nonce,raw(phase)).catalogSha256,(phase?'6':'5').repeat(64));assert.equal(rendered.replaceAll('inet_server_port() IS DISTINCT FROM 54204','inet_server_port() IS DISTINCT FROM 5432'),f.calls[phase].sql);assert.ok(rendered.includes('inet_server_port() IS DISTINCT FROM 54204'));assert.ok(!rendered.includes('inet_server_port() IS DISTINCT FROM 5432'));}

 for(const id of [{...input.id,serverPort:undefined},{...input.id,tls:undefined},{...input.id,serverPort:5432},{...input.id,serverPort:'54204'},{...input.id,serverPort:65536},{...input.id,serverPort:1024},{...input.id,tls:false},{...input.id,clientAddress:'127.0.0.2'},{...input.id,serverAddress:'0.0.0.0'}])assert.throws(()=>api.renderNativeTask16GapSeven(JSON.stringify({...input,id}),0,nonce,null),error=>error.code==='CURRENT259_SEVEN_INSTALL_NATIVE_INPUT');
 assert.throws(()=>api.renderNativeTask16GapSeven(JSON.stringify({...input,source:{...witness,candidateSha:'0'.repeat(40)}}),0,nonce,null));
 assert.throws(()=>api.renderNativeTask16GapSeven(JSON.stringify(input),3,nonce,null));
 assert.throws(()=>api.renderNativeTask16GapSeven(JSON.stringify({...input,runtime:{...input.runtime,limit:2}}),0,nonce,null));
 assert.throws(()=>api.renderNativeTask16GapSeven(JSON.stringify({...input,paymentProfile:PAYMENT261_RUNTIME_PROFILE}),0,nonce,null));
});

test('native voucher261 seven protocol preserves all three original SQL stages with exactly two runtime lanes',async()=>{
 const api=require('./task16-current259-seven-install.cjs'),witness=payment261Source,paymentProfile='TASK16_PAYMENT261_COMPETITION_RUNTIME_V1';
 const f=fixture(undefined,true,undefined,{witness,paymentProfile});f.suppliedRoles.paymentProfile=paymentProfile;
 await f.api.installCurrent259SevenFragments(f.suppliedRoles,f.handle);
 const input={source:witness,id:{...identity,tls:true,clientAddress:'127.0.0.1',serverAddress:'127.0.0.1',serverPort:54204},ordinary,
  roleCommitXid:f.suppliedRoles.commitXid,databaseAclAfter:f.suppliedRoles.databaseAcl.after,runtime:f.suppliedRoles.roles.find(r=>r.name==='jg_task01_runtime'),observer:f.suppliedRoles.roles.find(r=>r.name==='jg_task01_observer')};
 const raw=phase=>JSON.stringify({nonce,phase:['current259-seven-before','current259-seven-install','current259-seven-committed'][phase],backendPid:11+phase,backendStart:`2026-11-11T04:00:0${phase}.000000Z`,pre:phase===0?model():null,registry:phase===0?registry:null,fileRoles:phase===0?['10','100']:null,catalogSha256:(phase?'6':'5').repeat(64),installXid:phase?'202':null,commitStatus:phase===2?'committed':null})+'\n';
 const preimage=api.renderNativeTask16VoucherSevenPreimage(JSON.stringify(input),nonce,raw(2));
 assert.match(preimage,/CREATE TEMP TABLE pg_temp.jg_c259_voucher_preimage/u);
 assert.match(preimage,/catalog_sha256='6666666666666666666666666666666666666666666666666666666666666666'/u);
 for(const phase of [0,1])assert.throws(()=>api.renderNativeTask16VoucherSevenPreimage(JSON.stringify(input),nonce,raw(phase)));
 assert.throws(()=>api.renderNativeTask16VoucherSevenPreimage(JSON.stringify(input),'e'.repeat(64),raw(2)));
 assert.equal(api.renderNativeTask16VoucherSeven.length,4);assert.equal(api.parseNativeTask16VoucherSeven.length,4);
 for(const phase of [0,1,2]){
  const sql=api.renderNativeTask16VoucherSeven(JSON.stringify(input),phase,nonce,phase===0?null:raw(phase-1));
  assert.equal(sql.replaceAll('inet_server_port() IS DISTINCT FROM 54204','inet_server_port() IS DISTINCT FROM 5432'),f.calls[phase].sql);
  assert.match(sql,/inet_server_port\(\) IS DISTINCT FROM 54204/u);assert.doesNotMatch(sql,/inet_server_port\(\) IS DISTINCT FROM 5432/u);
  assert.equal(api.parseNativeTask16VoucherSeven(JSON.stringify(input),phase,nonce,raw(phase)).catalogSha256,(phase?'6':'5').repeat(64));
 }
 for(const patch of [{runtime:{...input.runtime,limit:1}},{runtime:{...input.runtime,limit:3}},{observer:{...input.observer,limit:2}},...[
  {serverPort:5432},{serverPort:'54204'},{serverPort:65536},{serverPort:1024},{tls:false},{clientAddress:'127.0.0.2'},{serverAddress:'0.0.0.0'}].map(id=>({id:{...input.id,...id}}))]){
  for(const fn of ['renderNativeTask16VoucherSeven','parseNativeTask16VoucherSeven'])assert.throws(()=>api[fn](JSON.stringify({...input,...patch}),0,nonce,fn.startsWith('render')?null:raw(0)),error=>error.code==='CURRENT259_SEVEN_INSTALL_NATIVE_INPUT');
 }
 assert.throws(()=>api.renderNativeTask16Seven(JSON.stringify(input),0,nonce,null));
 assert.throws(()=>api.renderNativeTask16VoucherSeven(JSON.stringify({...input,source:{...witness,candidateSha:'0'.repeat(40)}}),0,nonce,null));
 assert.throws(()=>api.parseNativeTask16VoucherSeven(JSON.stringify(input),1,nonce,raw(1).replace(nonce,'e'.repeat(64))));
 assert.throws(()=>api.renderNativeTask16VoucherSeven(JSON.stringify({...input,arbitraryProfile:paymentProfile}),0,nonce,null));
});

test('native cash261 seven protocol preserves all three original SQL stages with exactly two runtime lanes',async()=>{
 const api=require('./task16-current259-seven-install.cjs'),witness=payment261Source,paymentProfile='TASK16_PAYMENT261_PUBLIC_CASH_RUNTIME_V1';
 const f=fixture(undefined,true,undefined,{witness,paymentProfile});f.suppliedRoles.paymentProfile=paymentProfile;
 await f.api.installCurrent259SevenFragments(f.suppliedRoles,f.handle);
 const input={source:witness,id:{...identity,tls:true,clientAddress:'127.0.0.1',serverAddress:'127.0.0.1',serverPort:54204},ordinary,
  roleCommitXid:f.suppliedRoles.commitXid,databaseAclAfter:f.suppliedRoles.databaseAcl.after,runtime:f.suppliedRoles.roles.find(r=>r.name==='jg_task01_runtime'),observer:f.suppliedRoles.roles.find(r=>r.name==='jg_task01_observer')};
 const raw=phase=>JSON.stringify({nonce,phase:['current259-seven-before','current259-seven-install','current259-seven-committed'][phase],backendPid:11+phase,backendStart:`2026-11-11T04:00:0${phase}.000000Z`,pre:phase===0?model():null,registry:phase===0?registry:null,fileRoles:phase===0?['10','100']:null,catalogSha256:(phase?'6':'5').repeat(64),installXid:phase?'202':null,commitStatus:phase===2?'committed':null})+'\n';
 assert.equal(api.renderNativeTask16CashSeven.length,4);assert.equal(api.parseNativeTask16CashSeven.length,4);
 for(const phase of [0,1,2]){
  const sql=api.renderNativeTask16CashSeven(JSON.stringify(input),phase,nonce,phase===0?null:raw(phase-1));
  assert.equal(sql.replaceAll('inet_server_port() IS DISTINCT FROM 54204','inet_server_port() IS DISTINCT FROM 5432'),f.calls[phase].sql);
  assert.match(sql,/inet_server_port\(\) IS DISTINCT FROM 54204/u);assert.doesNotMatch(sql,/inet_server_port\(\) IS DISTINCT FROM 5432/u);
  assert.equal(api.parseNativeTask16CashSeven(JSON.stringify(input),phase,nonce,raw(phase)).catalogSha256,(phase?'6':'5').repeat(64));
 }
 for(const patch of [{runtime:{...input.runtime,limit:1}},{runtime:{...input.runtime,limit:3}},{observer:{...input.observer,limit:2}},...[
  {serverPort:5432},{serverPort:'54204'},{serverPort:65536},{serverPort:1024},{tls:false},{clientAddress:'127.0.0.2'},{serverAddress:'0.0.0.0'}].map(id=>({id:{...input.id,...id}}))]){
  for(const fn of ['renderNativeTask16CashSeven','parseNativeTask16CashSeven'])assert.throws(()=>api[fn](JSON.stringify({...input,...patch}),0,nonce,fn.startsWith('render')?null:raw(0)),error=>error.code==='CURRENT259_SEVEN_INSTALL_NATIVE_INPUT');
 }
 assert.throws(()=>api.renderNativeTask16Seven(JSON.stringify(input),0,nonce,null));
 assert.throws(()=>api.renderNativeTask16CashSeven(JSON.stringify({...input,source:{...witness,candidateSha:'0'.repeat(40)}}),0,nonce,null));
 assert.throws(()=>api.parseNativeTask16CashSeven(JSON.stringify(input),1,nonce,raw(1).replace(nonce,'e'.repeat(64))));
 assert.throws(()=>api.renderNativeTask16CashSeven(JSON.stringify({...input,arbitraryProfile:paymentProfile}),0,nonce,null));
});

test('native revocation261 seven protocol preserves all three original SQL stages with exactly two runtime lanes',async()=>{
 const api=require('./task16-current259-seven-install.cjs'),witness=payment261Source,paymentProfile='TASK16_PAYMENT261_COMPETITION_RUNTIME_V1';
 const f=fixture(undefined,true,undefined,{witness,paymentProfile});f.suppliedRoles.paymentProfile=paymentProfile;
 await f.api.installCurrent259SevenFragments(f.suppliedRoles,f.handle);
 const input={source:witness,id:{...identity,tls:true,clientAddress:'127.0.0.1',serverAddress:'127.0.0.1',serverPort:54204},ordinary,
  roleCommitXid:f.suppliedRoles.commitXid,databaseAclAfter:f.suppliedRoles.databaseAcl.after,runtime:f.suppliedRoles.roles.find(r=>r.name==='jg_task01_runtime'),observer:f.suppliedRoles.roles.find(r=>r.name==='jg_task01_observer')};
 const raw=phase=>JSON.stringify({nonce,phase:['current259-seven-before','current259-seven-install','current259-seven-committed'][phase],backendPid:11+phase,backendStart:`2026-11-11T04:00:0${phase}.000000Z`,pre:phase===0?model():null,registry:phase===0?registry:null,fileRoles:phase===0?['10','100']:null,catalogSha256:(phase?'6':'5').repeat(64),installXid:phase?'202':null,commitStatus:phase===2?'committed':null})+'\n';
 const preimage=api.renderNativeTask16RevocationSevenPreimage(JSON.stringify(input),nonce,raw(2));
 assert.match(preimage,/CREATE TEMP TABLE pg_temp.jg_c259_voucher_preimage/u);
 assert.match(preimage,/catalog_sha256='6666666666666666666666666666666666666666666666666666666666666666'/u);
 for(const phase of [0,1])assert.throws(()=>api.renderNativeTask16RevocationSevenPreimage(JSON.stringify(input),nonce,raw(phase)));
 assert.throws(()=>api.renderNativeTask16RevocationSevenPreimage(JSON.stringify(input),'e'.repeat(64),raw(2)));
 assert.equal(api.renderNativeTask16RevocationSeven.length,4);assert.equal(api.parseNativeTask16RevocationSeven.length,4);
 for(const phase of [0,1,2]){
  const sql=api.renderNativeTask16RevocationSeven(JSON.stringify(input),phase,nonce,phase===0?null:raw(phase-1));
  assert.equal(sql.replaceAll('inet_server_port() IS DISTINCT FROM 54204','inet_server_port() IS DISTINCT FROM 5432'),f.calls[phase].sql);
  assert.match(sql,/inet_server_port\(\) IS DISTINCT FROM 54204/u);assert.doesNotMatch(sql,/inet_server_port\(\) IS DISTINCT FROM 5432/u);
  assert.equal(api.parseNativeTask16RevocationSeven(JSON.stringify(input),phase,nonce,raw(phase)).catalogSha256,(phase?'6':'5').repeat(64));
 }
 for(const patch of [{runtime:{...input.runtime,limit:1}},{runtime:{...input.runtime,limit:3}},{observer:{...input.observer,limit:2}},...[
  {serverPort:5432},{serverPort:'54204'},{serverPort:65536},{serverPort:1024},{tls:false},{clientAddress:'127.0.0.2'},{serverAddress:'0.0.0.0'}].map(id=>({id:{...input.id,...id}}))]){
  for(const fn of ['renderNativeTask16RevocationSeven','parseNativeTask16RevocationSeven'])assert.throws(()=>api[fn](JSON.stringify({...input,...patch}),0,nonce,fn.startsWith('render')?null:raw(0)),error=>error.code==='CURRENT259_SEVEN_INSTALL_NATIVE_INPUT');
 }
 assert.throws(()=>api.renderNativeTask16Seven(JSON.stringify(input),0,nonce,null));
 assert.throws(()=>api.renderNativeTask16RevocationSeven(JSON.stringify({...input,source:{...witness,candidateSha:'0'.repeat(40)}}),0,nonce,null));
 assert.throws(()=>api.parseNativeTask16RevocationSeven(JSON.stringify(input),1,nonce,raw(1).replace(nonce,'e'.repeat(64))));
 assert.throws(()=>api.renderNativeTask16RevocationSeven(JSON.stringify({...input,arbitraryProfile:paymentProfile}),0,nonce,null));
});
test('production registry accepts only exact default ACL after SQL provenance checks',()=>{
 const {runInThisContext}=require('node:vm'),filename=path.join(__dirname,'task16-current259-seven-install.cjs'),module={exports:{}};
 const fake=name=>name==='./task16-registered-object-witness.cjs'?{...require(name),schema205RegistryValid:()=>true}:name==='./task16-current259-seven-preimage.cjs'?{...require(name),parseCurrent259SevenPreimage:()=>({})}:require(name);
 runInThisContext(`(function(require,module,__dirname){${readFileSync(filename,'utf8')}\nmodule.exports={...module.exports,readResult};})`,{filename})(fake,module,__dirname);
 const input={production:true,id:{ownerOid:'10',namespaceOid:'2200'},ordinary:{oid:'100'},runtime:{oid:'110'},observer:{oid:'111'}};
 const row={nonce,phase:'current259-seven-before',backendPid:12,backendStart:'2026-11-11T04:00:00.000000Z',pre:{},registry:{namespaceOid:'2200',publicDefault:null,globalDefault:null,publicRoutine:{acl:[['10','0','EXECUTE',false],['10','10','EXECUTE',false]]}},fileRoles:['10','100'],catalogSha256:'a'.repeat(64),installXid:null,commitStatus:null};
 const parse=(r,ctx=input)=>module.exports.readResult({stdout:JSON.stringify(r)},ctx,0,nonce);
 assert.doesNotThrow(()=>parse(row));
 for(const acl of [[...row.registry.publicRoutine.acl,['10','120','EXECUTE',false]],[['10','0','EXECUTE',true],['10','10','EXECUTE',false]],[['11','0','EXECUTE',false],['10','10','EXECUTE',false]]]){
  assert.throws(()=>parse({...row,registry:{...row.registry,publicRoutine:{acl}}}),/REGISTRY/u);
 }
 assert.throws(()=>parse(row,{...input,production:false}),/REGISTRY/u);
});
