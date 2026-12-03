'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const {createEarlyRoles}=require('./task16-early-roles.cjs');
test('early roles refuse to connect without an isolated target capability',()=>{
 const identity={adminOid:'10',adminName:'admin',ownerOid:'200',ownerName:'owner',databaseOid:'90',database:'fixture',systemIdentifier:'12345',serverPort:5432};
 assert.throws(()=>createEarlyRoles({identity,sourceSha:'a'.repeat(40)}),/EARLY_ROLES_INPUT/u);
});
test('early peer provisioning is confined to the validated synthetic target',()=>{
 const fs=require('node:fs'),vm=require('node:vm'),path=require('node:path');
 const filename=path.join(__dirname,'task16-early-roles.cjs'),source=fs.readFileSync(filename,'utf8'),module={exports:{}};
 const identity={adminOid:'10',adminName:'admin',ownerOid:'200',ownerName:'owner',databaseOid:'90',database:'fixture',systemIdentifier:'12345',serverPort:5432};
 const baseline={scope:'SYNTHETIC_TEST_ONLY'},calls=[];
 const resource={assertBackupAclTarget:(b,id)=>{assert.equal(b,baseline);assert.equal(id,identity);calls.push('checked');},
  runBackupAclTargetSql:(b,id,actor,sql,options)=>{assert.equal(b,baseline);assert.equal(id,identity);assert.equal(actor,'admin');assert.deepEqual(options,{adminPeer:true});assert.match(sql,/EARLY_ROLES_LEDGER/u);assert.ok(sql.indexOf('EARLY_ROLES_LEDGER')<sql.indexOf('CREATE ROLE'));calls.push('peer');throw Error('fixture stop');}};
 const fakeRequire=name=>name==='./task16-backup-acl-baseline.cjs'?resource:name==='./task16-frozen-prefix203.cjs'?{verifiedReleaseRows:()=>Array.from({length:354},(_,i)=>({name:String(i),sha256:'a'.repeat(64),finished:true,rolledBack:false}))}:require(name);
 vm.runInThisContext(`(function(require,module){${source}\n})`,{filename})(fakeRequire,module);
 assert.throws(()=>module.exports.createEarlyRoles({identity,sourceSha:'a'.repeat(40),source:{candidateSha:'a'.repeat(40)},isolation:{baseline,identity},syntheticAdminPeer:true}),/EARLY_ROLES_WRITE_UNKNOWN/u);
 assert.deepEqual(calls,['checked','peer']);
 calls.length=0;
 assert.throws(()=>module.exports.createEarlyRoles({identity,sourceSha:'a'.repeat(40),isolation:{baseline:{scope:'ONLINE_REHEARSAL_ONLY'},identity},syntheticAdminPeer:true}),/EARLY_ROLES_INPUT/u);
 assert.deepEqual(calls,[]);
});
