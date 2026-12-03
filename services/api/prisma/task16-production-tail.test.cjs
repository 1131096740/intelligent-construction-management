'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const {createHash}=require('node:crypto'),{runInThisContext}=require('node:vm');
test('215 binds the exact two-transaction owner observation to its frozen peer and preserves rehearsal TLS',async()=>{
 const root=__dirname,migrations=fs.readdirSync(path.join(root,'migrations')).filter(n=>/^\d{14}_/u.test(n)).sort().slice(0,262);
 const ledger=migrations.map(name=>({name,sha256:createHash('sha256').update(fs.readFileSync(path.join(root,'migrations',name,'migration.sql'))).digest('hex'),finished:true,rolledBack:false}));
 const candidateSha='a'.repeat(40),sourceSealSha256='b'.repeat(64),source={candidateSha,sourceSealSha256,profile:{candidateSha,sealSha256:sourceSealSha256,ledger,ledgerSha256:createHash('sha256').update(JSON.stringify(ledger)).digest('hex')}};
 const id={ownerName:'owner',ownerOid:'200',adminName:'postgres',adminOid:'10',databaseOid:'90',database:'rehearsal',systemIdentifier:'12345',serverPort:5432,started:'123.000000'};
 const earlyReceipt={sourceSha:candidateSha,identity:id},dumpSha256='c'.repeat(64);
 const app={oid:'201',name:'app',login:true,limit:1,passwordAbsent:false,superuser:false,inherit:false,createRole:false,createDb:false,replication:false,bypassRls:false,memberships:0,createSchema:false};
 for(const scope of ['ONLINE_REHEARSAL_ONLY','FROZEN_BACKUP']){
  const baseline={runtimeName:'app',databaseOwnerName:'owner',scope},peerTarget={};
  const fakeRequire=name=>name==='./task16-current259-profile.cjs'?{isExactCurrentArchiveProfile:()=>true}:
   name==='./task16-early-roles.cjs'?{assertEarlyRoles:value=>assert.equal(value,earlyReceipt)}:
   name==='./task16-backup-acl-baseline.cjs'?{assertBackupAclBaseline:value=>assert.equal(value,baseline),
    frozenArchiveIsolation:(value,identity)=>{assert.equal(value,baseline);assert.equal(identity,id);return {baseline:peerTarget,identity:id};}}:require(name);
  const filename=path.join(root,'local-staged-tail-qualification.cjs'),tail={exports:{}};
  runInThisContext(`(function(require,module,__dirname){${fs.readFileSync(filename,'utf8')}\n})`,{filename})(fakeRequire,tail,root);
  const supervisorFile=path.join(root,'task16-production-archive-supervisor.cjs'),supervisor={exports:{}};
  runInThisContext(`(function(require,module,__dirname){${fs.readFileSync(supervisorFile,'utf8')}\nmodule.exports=bindFrozenPrefixTransaction;})`,
   {filename:supervisorFile})(name=>name==='./local-staged-tail-qualification.cjs'?tail.exports:require(name),supervisor,root);
  let seen='',guarded='',writes=0,assertionError;
  const bind=(text,target)=>supervisor.exports(text,id,'admin',ledger.slice(0,215),false,target);
  const protocol=tail.exports.createProductionTailQualification({source,earlyReceipt,baseline,dumpSha256,app,appOid:'201',namespaceOid:'2200',fileCallerOids:[201],allowedBefore:[[],[],[]]},
   {read:async(_phase,sql)=>{
    seen=sql;
    try{
     assert.throws(()=>bind(sql,{}),/PRODUCTION_PREFIX_TARGET/u);
     assert.throws(()=>supervisor.exports(sql,id,'admin',ledger.slice(0,214),false,peerTarget),/PRODUCTION_PREFIX_TARGET/u);
     assert.throws(()=>bind(sql+'\nSELECT 1;',peerTarget),/PRODUCTION_PREFIX_TARGET/u);
     if(scope==='FROZEN_BACKUP')guarded=bind(sql,peerTarget);
     assert.throws(()=>bind(sql,peerTarget),/PRODUCTION_PREFIX_TARGET/u);
    }catch(error){assertionError=error;}
    throw Error('stop before write');
   },write:async()=>{writes++;}});
  await assert.rejects(protocol.qualify(215),/TAIL215_BEFORE/u);
  if(assertionError)throw assertionError;
  assert.match(seen,/pg_temp\.jg_tail_app\(\)/u);assert.match(seen,/pg_temp\.jg_tail_role_digest\(\)/u);assert.match(seen,/pg_temp\.jg_tail_backend_start\(\)/u);
  assert.match(seen,/SET SESSION AUTHORIZATION "owner"/u);assert.match(seen,/TASK16_TAIL_WITNESS/u);assert.equal(writes,0);
  if(scope==='FROZEN_BACKUP'){
   assert.equal(guarded.split('DO $jg_frozen_prefix$').length-1,2);
   assert.match(guarded,/READ ONLY;\s*DO \$jg_frozen_prefix\$ BEGIN IF current_user IS DISTINCT FROM session_user OR current_user::regrole::oid<>200::oid/u);
   assert.match(seen,/system_user IS DISTINCT FROM 'peer:postgres'/u);
  }else{assert.equal(guarded,'');assert.match(seen,/inet_server_port\(\) IS DISTINCT FROM 5432/u);}
  await assert.rejects(protocol.qualify(215),/TAIL_QUALIFICATION/u);
 }
});

test('local tail qualification binds each candidate to its exact prefix and full ledger',()=>{
 const migrations=fs.readdirSync(path.join(__dirname,'migrations')).filter(n=>/^\d{14}_/u.test(n)).sort().map(name=>({
  name,sha256:createHash('sha256').update(fs.readFileSync(path.join(__dirname,'migrations',name,'migration.sql'))).digest('hex')
 }));
 const runId='01234567-89ab-cdef-0123-456789abcdef';
 const setup={runId,qualified:true,appOid:'30001',schemaOid:'31001',controlOid:'31002',eventOid:'31003',fileCallerOids:[10]};
 const ports={read:async()=>{},write:async()=>{},recordMaterial:()=>{}};
 const qualify=(rows,technical)=>{
  const plan={database:technical?'jg_task01_'+runId.replaceAll('-',''):'jiangkong_line_a_real_db',
   databaseOid:'16384',namespaceOid:'2200',actorOid:'10',ownerOid:'10',systemIdentifier:'12345',runId,
   nonce:'a'.repeat(64),appName:'jg_fixture_app_'+'b'.repeat(24),schemaName:'jg_fixture_'+'b'.repeat(24),
   migrations:rows.slice(0,205),...(technical?{technicalProfile:'CURRENT259_OWNED_TECHNICAL_V1',resourceRunId:runId}:
    {ciFixture:'DYNAMIC_LINE_A_V1'})};
  return require('./local-staged-tail-qualification.cjs').createLocalTailQualification({plan,setup,migrations:rows},
   technical?ports:{read:ports.read,write:ports.write});
 };
 for(const [count,technical] of [[354,false],[262,true]]){
  const rows=migrations.slice(0,count);
  assert.equal(rows.length,count);
  assert.doesNotThrow(()=>qualify(rows,technical));
  for(const index of [220,count-1]){
   const altered=rows.map(row=>({...row}));altered[index].sha256='0'.repeat(64);
   assert.throws(()=>qualify(altered,technical),/LOCAL_MIGRATION_TAIL_QUALIFICATION/u);
  }
 }
});
