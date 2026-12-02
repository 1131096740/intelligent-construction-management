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
