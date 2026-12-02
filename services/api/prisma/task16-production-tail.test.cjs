'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const {createHash}=require('node:crypto'),{runInThisContext}=require('node:vm');
test('production window uses the same-connection witness and stops before writes on a failed read',async()=>{
 const root=__dirname,migrations=fs.readdirSync(path.join(root,'migrations')).filter(n=>/^\d{14}_/u.test(n)).sort().slice(0,262);
 const ledger=migrations.map(name=>({name,sha256:createHash('sha256').update(fs.readFileSync(path.join(root,'migrations',name,'migration.sql'))).digest('hex'),finished:true,rolledBack:false}));
 const candidateSha='a'.repeat(40),sourceSealSha256='b'.repeat(64),source={candidateSha,sourceSealSha256,profile:{candidateSha,sealSha256:sourceSealSha256,ledger,ledgerSha256:createHash('sha256').update(JSON.stringify(ledger)).digest('hex')}};
 const earlyReceipt={sourceSha:candidateSha,identity:{ownerName:'owner',ownerOid:'200',adminOid:'10',databaseOid:'90',database:'rehearsal',systemIdentifier:'12345',serverPort:5432}};
 const baseline={runtimeName:'app',databaseOwnerName:'owner',scope:'ONLINE_REHEARSAL_ONLY'},dumpSha256='c'.repeat(64);
 const app={oid:'201',name:'app',login:true,limit:1,passwordAbsent:false,superuser:false,inherit:false,createRole:false,createDb:false,replication:false,bypassRls:false,memberships:0,createSchema:false};
 const fakeRequire=name=>name==='./task16-current259-profile.cjs'?{isExactCurrentArchiveProfile:()=>true}:
  name==='./task16-early-roles.cjs'?{assertEarlyRoles:value=>assert.equal(value,earlyReceipt)}:
  name==='./task16-backup-acl-baseline.cjs'?{assertBackupAclBaseline:value=>assert.equal(value,baseline)}:require(name);
 const filename=path.join(root,'local-staged-tail-qualification.cjs'),module={exports:{}};
 runInThisContext(`(function(require,module,__dirname){${fs.readFileSync(filename,'utf8')}\n})`,{filename})(fakeRequire,module,root);
 let seen='',writes=0;
 const protocol=module.exports.createProductionTailQualification({source,earlyReceipt,baseline,dumpSha256,app,appOid:'201',namespaceOid:'2200',fileCallerOids:[201],allowedBefore:[[],[],[]]},
  {read:async(_phase,sql)=>{seen=sql;throw Error('stop');},write:async()=>{writes++;}});
 await assert.rejects(protocol.qualify(215),/TAIL215_BEFORE/u);
 assert.match(seen,/pg_temp\.jg_tail_app\(\)/u);assert.match(seen,/pg_temp\.jg_tail_role_digest\(\)/u);assert.match(seen,/pg_temp\.jg_tail_backend_start\(\)/u);
 assert.match(seen,/SET SESSION AUTHORIZATION "owner"/u);assert.match(seen,/TASK16_TAIL_WITNESS/u);assert.equal(writes,0);
 await assert.rejects(protocol.qualify(215),/TAIL_QUALIFICATION/u);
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
