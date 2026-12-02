'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {join}=require('node:path');
const {runInThisContext}=require('node:vm');

test('frozen peer prefix target rejects changed identity and an unbound ledger',()=>{
 const file=join(__dirname,'task16-production-archive-supervisor.cjs'),module={exports:{}};
 const original=readFileSync(file,'utf8'),needle=' observeProductionTargetPeer(identity,ownerEnv,source);';
 assert.equal(original.split(needle).length,2);
 const sourceText=original.replace(needle,' /* fixture: the live peer observation is tested separately */')
  .replace('module.exports=Object.freeze({','module.exports=Object.freeze({createFrozenPeerPrefixTarget,');
 runInThisContext(`(function(require,module){${sourceText}\n})`,{filename:file})(require,module);
 const identity={database:'fixture',serverPort:5432},source={candidateSha:'a'.repeat(40)},env={PGHOST:'127.0.0.1',PGPORT:'5432',PGDATABASE:'fixture',PGUSER:'owner',PGPASSWORD:'fixture',PGSSLMODE:'require'};
 const baseline=module.exports.createFrozenPeerPrefixTarget(identity,env,source,'fixture_app');
 assert.throws(()=>module.exports.frozenPeerPrefixResource({...baseline},identity,source),/PRODUCTION_PREFIX_TARGET/u);
 assert.throws(()=>module.exports.frozenPeerPrefixResource(baseline,{...identity,serverPort:5433},source),/PRODUCTION_PREFIX_TARGET/u);
 assert.throws(()=>module.exports.frozenPeerPrefixResource(baseline,identity,{...source,candidateSha:'b'.repeat(40)}),/PRODUCTION_PREFIX_TARGET/u);
 const resource=module.exports.frozenPeerPrefixResource(baseline,identity,source);
 resource.assertBackupAclTarget(baseline,identity);
 assert.throws(()=>resource.runBackupAclTargetSql(baseline,identity,'admin','SELECT 1'),/PRODUCTION_PREFIX_TARGET/u);
 assert.throws(()=>resource.runBackupAclTargetPrisma(baseline,identity,'/tmp/stage','postgresql://owner:fixture@127.0.0.1/fixture?sslmode=require'),/PRODUCTION_PREFIX_TARGET/u);
 identity.serverPort=5433;
 assert.throws(()=>resource.assertBackupAclTarget(baseline,identity),/PRODUCTION_PREFIX_TARGET/u);
});

test('production target, credentials and phase callback are not public APIs',()=>{
 const api=require('./task16-production-archive-supervisor.cjs');
 assert.equal(api.createFrozenPeerPrefixTarget,undefined);assert.equal(api.bindFrozenArchivePasswords,undefined);assert.equal(api.runFrozenPeerCutover,undefined);
 assert.throws(()=>api.frozenPeerPrefixResource({scope:'FROZEN_PEER_PREFIX_NOT_ADMISSION'},{},{}),/PRODUCTION_PREFIX_TARGET/u);
 const child=require('node:child_process').spawnSync(process.execPath,[join(__dirname,'task16-production-archive-supervisor.cjs'),'--frozen-peer'],
  {input:JSON.stringify({candidate:'a'.repeat(40),capture:{},session:{identity:{},ownerEnv:{},databaseUrl:'',runtimeName:'',certificatePath:'',phaseGate:'fake'}})+'\n',encoding:'utf8',timeout:10000});
 assert.notEqual(child.status,0);assert.equal(child.stdout,'');
});

test('copy entry refuses a caller-selected target and emits no private input',()=>{
 const copy=require('./task16-peer-copy-rehearsal.cjs');
 assert.deepEqual(Object.keys(copy),['runPeerCopy']);
 const result=require('node:child_process').spawnSync(process.execPath,[join(__dirname,'task16-production-archive-supervisor.cjs'),
  '--rehearse-peer-copy','a'.repeat(40),'unexpected-target'],{input:'{"private":"fixture-private-value"}',encoding:'utf8',timeout:10000});
 assert.equal(result.status,1);assert.equal(result.stdout,'');assert.equal(result.stderr,'PEER_COPY_INPUT\n');
});

test('copy failure reports only a recognized original class and preserves it across cleanup errors',async()=>{
 const file=join(__dirname,'task16-peer-copy-rehearsal.cjs'),mod={exports:{}};
 const fs={readFileSync:()=>'postgres:x:999:999::/fixture:/bin/false\n',mkdtempSync:()=>'/tmp/fictional',
  chownSync(){throw Error('PEER_COPY_TARGET');},existsSync:()=>false,rmSync(){throw Error('fixture private cleanup details');}};
 const source=readFileSync(file,'utf8');
 runInThisContext(`(function(require,module){${source}\nmodule.exports={withCopyDatabase,failureAt};})`,{filename:file})(name=>name==='node:fs'?fs:require(name),mod);
 const {failureAt,withCopyDatabase}=mod.exports;
 assert.equal(failureAt('PREFIX203',Error('FROZEN_PREFIX203_LEDGER_OR_IDENTITY')).message,'PEER_COPY_FAILED_AT_PREFIX203_CLASS_FROZEN_PREFIX203_LEDGER_OR_IDENTITY');
 for(const privateText of ['ERROR: fixture contents','FROZEN_PREFIX203_PRIVATE_VALUE','PEER_COPY_PRIVATE_VALUE'])
  assert.equal(failureAt('PREFIX203',Error(privateText)).message,'PEER_COPY_FAILED_AT_PREFIX203');
 const catalog={owner:'fixture_owner',runtime:'fixture_runtime',apiRole:'fixture_runtime',runtimeExists:true,apiExists:true,
  aclIsNull:false,acl:[['PUBLIC','fixture_owner','CONNECT',false]]};
 await assert.rejects(withCopyDatabase({globals:Buffer.from('CREATE ROLE postgres;'),catalog},()=>{}),
  {message:'PEER_COPY_FAILED_AT_START_CLASS_PEER_COPY_TARGET_CLEANUP_UNCONFIRMED'});
});

test('copy and frozen production compare business facts once across the upgrade; the copy verifies its final grants',async()=>{
 const file=join(__dirname,'task16-production-archive-supervisor.cjs'),mod={exports:{}};
 const code=readFileSync(file,'utf8')
  .replace(' observeProductionTargetPeer(identity,ownerEnv,source);',' /* covered by peer and owner tests */')
  .replace('const defaults=frozenProtocolTableDefaults(', 'const defaults=fixture.defaults(')
  .replace('installed=runProductionArchiveProtocol(', 'installed=fixture.archive(')
  .replace('const tls=bindFrozenArchivePasswords(', 'const tls=fixture.tls(');
 const source={candidateSha:'a'.repeat(40),profile:{ledger:Array.from({length:262},(_,i)=>({name:String(i)}))}};
 const identity={database:'rehearsal',databaseOid:'100',ownerOid:'101',adminOid:'10',systemIdentifier:'999',started:'123.000',serverPort:55432};
 const ownerEnv={PGHOST:'127.0.0.1',PGPORT:'55432',PGDATABASE:'rehearsal',PGUSER:'fixture_owner',PGPASSWORD:'fictional',PGSSLMODE:'require'};
 const calls=[],baseline={},proof={},tls={status:'ARCHIVE_SECRETS_TLS_VERIFIED_NOT_ADMISSION',executionAllowed:false};
 let drift=false,nonceReadable=false;
 const resource={
  createFrozenAclBaseline:()=>baseline,createFrozenBackupReader:()=>({}),requireBackupReaderOid:()=>'202',
  bindFrozenAclPrefixLedger(b,i,ledger){assert.equal(b,baseline);assert.equal(i,identity);assert.equal(ledger.length,197);calls.push('197');},
  runBackupAclTargetSql(b,i,actor,sql,options){
   assert.equal(b,baseline);assert.equal(i,identity);
   if(actor==='admin')assert.equal(sql,'clearing install');
   else {assert.equal(actor,'owner');assert.equal(options.runtimeRole,true);}
   calls.push(sql);
  }
 };
 const selected={
  captureReadonlyCutover(isolation,options){assert.deepEqual(options,{business:true});assert.equal(isolation.baseline,baseline);assert.equal(isolation.identity,identity);calls.push('capture');return proof;},
  verifyReadonlyCutover(value,isolation){assert.equal(value,proof);assert.equal(isolation.baseline,baseline);assert.equal(isolation.identity,identity);
   if(drift)throw Error('TASK16_READONLY_DEBT');calls.push('compared');return {tables:5,baselineTables:4,newEmptyTables:1};}
 };
 const modules={'./task16-early-roles.cjs':{createEarlyRoles:()=>({})},'./task16-backup-acl-baseline.cjs':resource,
  './task16-frozen-prefix203.cjs':{run197To203(){},run203To213(){},run213To262(){},run262ToTarget(){calls.push('354');}},
  './task16-current259-role-provision.cjs':{provisionProductionArchiveRoles:()=>({})},
  './task16-readonly-cutover.cjs':selected,'./task16-isolated-cutover.cjs':{releaseRuntimeGrantSql:()=>({business:['a','b','c'],fence:'fence',ledger:'v2',verify:'verify'})},
  './task16-clearing-runtime-sql.cjs':{clearingRuntimeSql(target,name,oid){
   assert.equal(target,identity);assert.equal(name,'fixture_runtime');assert.equal(oid,'204');
   return {before:'clearing before',install:'clearing install',after:'clearing after'};
  }},
  'node:child_process':{spawnSync(_cmd,_args,{input,env}){
   if(input==='clearing before'||input==='clearing after'){assert.equal(env.PGUSER,'fixture_runtime');assert.equal(env.PGPASSWORD,'fixture-only');calls.push(input);}
   const stdout=input==='nonce readback'?(nonceReadable?'f':'t'):input.includes('FROM pg_authid r')?'{"name":"fixture_runtime","oid":"204"}':'{}';
   return {status:0,stdout};
  }}};
 const fakeRequire=name=>modules[name]??require(name);
 const fixture={defaults:()=>({install:'SELECT 1',cleanup:'SELECT 1',nonceReadback:'nonce readback'}),archive:()=>({}),tls:()=>{calls.push('tls');return tls;}};
 runInThisContext(`(function(require,module,fixture){${code}\nmodule.exports={runFrozenPeerCutover,peerCopyInvocation};})`,{filename:file})(fakeRequire,mod,fixture);
 const args={source,identity,ownerEnv,databaseUrl:'',runtimeName:'fixture_runtime',capture:{},certificatePath:'/fixture/cert',phaseGate:async phase=>phase==='grants'?'fixture-only':undefined};
 assert.deepEqual(await mod.exports.runFrozenPeerCutover(args),tls);
 assert.deepEqual(calls,['197','capture','354','tls','clearing before','clearing install','clearing after','compared']);
 calls.length=0;
 const result=await mod.exports.runFrozenPeerCutover(args,mod.exports.peerCopyInvocation);
 assert.deepEqual(result,{status:'ISOLATED_PEER_DATABASE_UPGRADE_VERIFIED',sourceSha:source.candidateSha,completedMigrations:354,
  archiveTlsRoles:4,clearingRuntimeReadOnlyTables:7,clearingRuntimeFunctionsProbed:2,readonlyTables:5,readonlyBaselineTables:4,newlyInstalledEmptyTables:1,productionReady:false,executionAllowed:false});
 assert.deepEqual(calls,['197','capture','354','tls','a','b','c','BEGIN;\nfence\nCOMMIT;','v2','BEGIN READ ONLY;\nverify\nROLLBACK;','clearing before','clearing install','clearing after','compared']);
 drift=true;
 await assert.rejects(mod.exports.runFrozenPeerCutover(args,mod.exports.peerCopyInvocation),/TASK16_READONLY_DEBT/u);
 await assert.rejects(mod.exports.runFrozenPeerCutover(args),/TASK16_READONLY_DEBT/u);
 drift=false;nonceReadable=true;
 await assert.rejects(mod.exports.runFrozenPeerCutover(args),/PRODUCTION_ARCHIVE_ROLE_UNCONFIRMED/u);
});

test('frozen trigger cleanup accepts only the exact prior or committed ledger',()=>{
 const file=join(__dirname,'task16-production-archive-supervisor.cjs'),module={exports:{}};
 const text=readFileSync(file,'utf8')
  .replace(' observeProductionTargetPeer(identity,ownerEnv,source);',' /* fixture */')
  .replace('module.exports=Object.freeze({','module.exports=Object.freeze({createFrozenPeerPrefixTarget,');
 const identity={database:'fixture',databaseOid:'100',ownerOid:'101',adminOid:'10',systemIdentifier:'123456',started:'123.000',serverPort:5432};
 const ledger=Array.from({length:205},(_,i)=>({name:String(i),sha256:'a'.repeat(64),finished:true,rolledBack:false}));
 const source={candidateSha:'a'.repeat(40),profile:{ledger}},env={PGHOST:'127.0.0.1',PGPORT:'5432',PGDATABASE:'fixture',PGUSER:'owner',PGPASSWORD:'fixture',PGSSLMODE:'require'};
 let actual=ledger.slice(0,203),observedSql='';
 const fakeRequire=name=>name==='node:child_process'?{spawnSync(_cmd,_args,opts){observedSql=opts.input;return {status:0,stdout:JSON.stringify(actual)};}}:require(name);
 runInThisContext(`(function(require,module){${text}\n})`,{filename:file})(fakeRequire,module);
 const baseline=module.exports.createFrozenPeerPrefixTarget(identity,env,source,'fixture_app'),resource=module.exports.frozenPeerPrefixResource(baseline,identity,source);
 for(const count of [203,204]){actual=ledger.slice(0,count);resource.reconcilePrefixLedger(baseline,identity,203,204);assert.match(observedSql,/PRODUCTION_PREFIX_IDENTITY_OR_LEDGER/u);}
 actual=[...ledger.slice(0,203),{name:'failed',finished:false,rolledBack:false}];
 assert.throws(()=>resource.reconcilePrefixLedger(baseline,identity,203,204),/CLEANUP_UNCONFIRMED/u);
 assert.throws(()=>resource.reconcilePrefixLedger(baseline,identity,202,203),/CLEANUP_UNCONFIRMED/u);
});

test('frozen Prisma only executes the fixed stage material',()=>{
 const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),{createHash}=require('node:crypto');
 const file=join(__dirname,'task16-production-archive-supervisor.cjs'),mod={exports:{}};
 const text=readFileSync(file,'utf8')
  .replace(' observeProductionTargetPeer(identity,ownerEnv,source);',' /* fixture */')
  .replace('module.exports=Object.freeze({','module.exports=Object.freeze({createFrozenPeerPrefixTarget,');
 let executions=0;const fakeRequire=name=>name==='node:child_process'?{spawnSync(){executions++;return {status:0};}}:require(name);
 runInThisContext(`(function(require,module,__dirname){${text}\n})`,{filename:file})(fakeRequire,mod,__dirname);
 const identity={database:'fixture',serverPort:5432},env={PGHOST:'127.0.0.1',PGPORT:'5432',PGDATABASE:'fixture',PGUSER:'owner',PGPASSWORD:'fixture',PGSSLMODE:'require'};
 const bytes=Buffer.from('SELECT 1;'),hash=createHash('sha256').update(bytes).digest('hex');
 const rows=[1,2].map(n=>({name:`2026010100000${n}_fixture`,sha256:hash})),source={candidateSha:'a'.repeat(40),profile:{ledger:rows}};
 const baseline=mod.exports.createFrozenPeerPrefixTarget(identity,env,source,'app'),resource=mod.exports.frozenPeerPrefixResource(baseline,identity,source);
 resource.bindPrefixLedger(baseline,identity,rows.slice(0,1));
 const stage=fs.mkdtempSync(path.join(os.tmpdir(),'jg-frozen-prefix203-')),dir=path.join(stage,'migrations'),url='postgresql://owner:fixture@127.0.0.1/fixture?sslmode=require';
 try{
  fs.mkdirSync(dir);fs.copyFileSync(path.join(__dirname,'schema.prisma'),path.join(stage,'schema.prisma'));
  fs.copyFileSync(path.join(__dirname,'migrations/migration_lock.toml'),path.join(dir,'migration_lock.toml'));
  for(const row of rows){fs.mkdirSync(path.join(dir,row.name));fs.writeFileSync(path.join(dir,row.name,'migration.sql'),bytes);}
  assert.throws(()=>resource.runBackupAclTargetPrisma(baseline,identity,stage,url),/PRODUCTION_PREFIX_TARGET/u);
  resource.bindPrefixStage(baseline,identity,stage);assert.equal(resource.runBackupAclTargetPrisma(baseline,identity,stage,url),true);assert.equal(executions,1);
  fs.writeFileSync(path.join(dir,rows[1].name,'migration.sql'),'changed');
  resource.bindPrefixStage(baseline,identity,stage);
  assert.throws(()=>resource.runBackupAclTargetPrisma(baseline,identity,stage,url),/PRODUCTION_PREFIX_TARGET/u);
  resource.bindPrefixStage(baseline,identity,os.tmpdir());
  assert.throws(()=>resource.runBackupAclTargetPrisma(baseline,identity,os.tmpdir(),url),/PRODUCTION_PREFIX_TARGET/u);
  assert.equal(executions,1);
 }finally{fs.rmSync(stage,{recursive:true,force:true});}
});

test('frozen archive uses a real owner observation without relabelling the peer receipt',()=>{
 const file=join(__dirname,'task16-production-archive-supervisor.cjs'),mod={exports:{}},calls=[];
 const sourceText=readFileSync(file,'utf8')
  .replace(' observeProductionTargetPeer(identity,ownerEnv,source);',' /* fixture: live endpoint observed in separate test */')
  .replace('module.exports=Object.freeze({','module.exports=Object.freeze({createFrozenPeerPrefixTarget,');
 const identity={database:'fixture',databaseOid:'100',ownerOid:'101',ownerName:'owner',adminOid:'10',adminName:'postgres',systemIdentifier:'123456',started:'123.000',serverPort:5432};
 const source={candidateSha:'a'.repeat(40),profile:{ledger:[{name:'fixture',sha256:'b'.repeat(64),finished:true,rolledBack:false}]}},env={PGHOST:'127.0.0.1',PGPORT:'5432',PGDATABASE:'fixture',PGUSER:'owner',PGPASSWORD:'fixture',PGSSLMODE:'require'};
 const receipt={databaseIdentity:{...identity,actor:'postgres',sessionActor:'postgres',actorOid:'10',tls:false,clientAddress:null,serverAddress:null,serverPort:null},roles:[]};
 const protocol={beforeSql:'BEGIN; SELECT 1; COMMIT;\nBEGIN; SELECT 2; COMMIT;',acceptBefore(){return {beforeSql:'BEGIN; SELECT 1; COMMIT;',acceptBefore(){return {sql:'BEGIN; SELECT 1; COMMIT;',acceptWritten(){return {sql:'BEGIN; SELECT 1; COMMIT;',acceptCommitted(){return {};}};}};}};}};
 const fakeRequire=name=>name==='node:child_process'?{spawnSync(cmd,args,options){
   if(cmd==='/usr/bin/psql'){calls.push('owner');assert.match(options.input,/BEGIN READ ONLY;/u);return {status:0,stdout:JSON.stringify({actor:'owner',sessionActor:'owner',actorOid:'101',tls:true,clientAddress:'127.0.0.1',serverAddress:'127.0.0.1',serverPort:5432})};}
   calls.push('peer');assert.match(options.input,/PRODUCTION_PREFIX_IDENTITY_OR_LEDGER/u);return {status:0,stdout:'fixture'};
  }}:name==='./task16-current259-role-provision.cjs'?{claimProductionRoleReceipt:()=>{}}:
  name==='./task16-current259-archive-install.cjs'?{beginProductionTask12ArchiveProtocol(text){const input=JSON.parse(text);assert.equal(input.completion.databaseIdentity.tls,true);assert.equal(input.completion.databaseIdentity.actor,'owner');return protocol;}}:require(name);
 runInThisContext(`(function(require,module){${sourceText}\n})`,{filename:file})(fakeRequire,mod);
 const baseline=mod.exports.createFrozenPeerPrefixTarget(identity,env,source,'fixture_app'),isolation={baseline,identity};
 mod.exports.runProductionArchiveProtocol(JSON.stringify({source,completion:receipt,serverPort:5432}),{},receipt,isolation);
 assert.equal(receipt.databaseIdentity.tls,false);assert.equal(receipt.databaseIdentity.actor,'postgres');
 assert.deepEqual(calls,['owner','peer','peer','peer','peer']);
});

test('frozen archive secret receipt uses fixed peer and CA-verified instance-bound TLS',()=>{
 const fs=require('node:fs'),file=join(__dirname,'task16-production-archive-supervisor.cjs');
 const source=readFileSync(file,'utf8')
  .replace('module.exports=Object.freeze({',`function fixtureProof(result,baseline,identity,roles,source){
    frozenPeerPrefixTargets.set(baseline,{identity,snapshot:{...identity},ownerEnv:{PGHOST:'127.0.0.1'}});
    frozenInstallationProofs.set(result,{baseline,identity,roles,source});
   }\nmodule.exports=Object.freeze({fixtureProof,bindFrozenArchivePasswords,`);
 const names=['jg_c259_outside_issuer_login','jg_c259_outside_executor_login','jg_c259_upward_issuer_login','jg_c259_upward_runtime_login'];
 const roles=names.map((name,i)=>({name,oid:String(200+i),xmin:String(300+i),login:true,password:'absent',limit:1,superuser:false,createRole:false,createDb:false,inherit:false,replication:false,bypassRls:false,unlimitedValidity:true}));
 const identity={database:'fixture',databaseOid:'100',ownerOid:'101',ownerName:'owner',adminOid:'10',adminName:'postgres',systemIdentifier:'123456',started:'123.000',serverPort:5432};
 const rows=Array.from({length:354},(_,i)=>({name:String(i),sha256:'a'.repeat(64),finished:true,rolledBack:false}));
 const passwords=names.map((_,i)=>String(i).repeat(96)),calls=[];let failTls=false;
 const fakeRequire=name=>name==='node:child_process'?{spawnSync(cmd,args,options){
   if(cmd==='/usr/sbin/runuser'&&options.input.startsWith('BEGIN READ ONLY')){calls.push('peer');return {status:0,stdout:JSON.stringify({...identity,peer:true,otherClients:0})};}
   if(cmd==='/usr/sbin/runuser'){calls.push('write');return {status:0,stdout:''};}
   assert.equal(cmd,'/usr/bin/psql');calls.push('tls');assert.equal(options.env.PGSSLMODE,'verify-ca');assert.equal(options.env.PGSSLROOTCERT,'/fixture/ca.pem');
   assert.match(options.input,/pg_postmaster_start_time\(\)/u);assert.match(options.input,/pg_database WHERE oid=100::oid/u);assert.ok(!JSON.stringify(args).includes(passwords[0]));
   return failTls?{status:1,stdout:''}:{status:0,stdout:'true'};
  }}:name==='node:fs'?{...fs,statSync:()=>({isFile:()=>true}),accessSync:()=>{}}:
  name==='./task16-frozen-prefix203.cjs'?{verifiedReleaseRows:()=>rows}:require(name);
 const mod={exports:{}};runInThisContext(`(function(require,module){${source}\n})`,{filename:file})(fakeRequire,mod);
 const baseline={scope:'FROZEN_PEER_PREFIX_NOT_ADMISSION'},result={},candidate={candidateSha:'a'.repeat(40)};
 mod.exports.fixtureProof(result,baseline,identity,roles,candidate);
 assert.equal(mod.exports.bindFrozenArchivePasswords(result,{baseline,identity},passwords,'/fixture/ca.pem').executionAllowed,false);
 assert.deepEqual(calls,['peer','write','tls','tls','tls','tls','peer']);
 assert.throws(()=>mod.exports.bindFrozenArchivePasswords(result,{baseline,identity},passwords,'/fixture/ca.pem'),/PRODUCTION_ARCHIVE_SECRETS/u);
 const second={};mod.exports.fixtureProof(second,baseline,identity,roles,candidate);calls.length=0;failTls=true;
 assert.throws(()=>mod.exports.bindFrozenArchivePasswords(second,{baseline,identity},passwords,'/fixture/ca.pem'),/COMMITTED_TLS_UNCONFIRMED/u);
 assert.deepEqual(calls,['peer','write','tls']);
});

function harness({failure,parseWrite=false,synthetic=false,drift=false}={}) {
 const calls=[];
 const transports=[];
 const protocol={beforeSql:'before',acceptBefore(raw){assert.equal(raw,'before-result');return {beforeSql:'seven',acceptBefore(next){assert.equal(next,'seven-result');return {sql:'write',acceptWritten(write){if(parseWrite)throw Error('private');assert.equal(write,'write-result');return {sql:'readback',acceptCommitted(last){assert.equal(last,'readback-result');return {status:'PRODUCTION_ARCHIVE_SOURCE_MATCHED_NOT_ADMISSION',executionAllowed:false};}};}};}};}};
 const path=join(__dirname,'task16-production-archive-supervisor.cjs'),module={exports:{}};
 runInThisContext(`(function(require,module){${readFileSync(path,'utf8')}\n})`,{filename:path})(name=>name==='./task16-backup-acl-baseline.cjs'?{assertBackupAclTarget:()=>true,runBackupAclTargetSql(_b,_i,_actor,sql,options){if(sql.startsWith('BEGIN READ ONLY'))return JSON.stringify(receipt.roles.map(({name,...r},i)=>drift&&i===0?{...r,xmin:'999'}:r));transports.push(options?.adminPeer===true);calls.push(sql);if(sql===failure)throw Error('private');return sql+'-result';}}:name==='./task16-current259-archive-install.cjs'?{beginProductionTask12ArchiveProtocol:()=>protocol}:name==='./task16-current259-role-provision.cjs'?{claimProductionRoleReceipt:value=>{assert.equal(value,receipt);}}:require(name),module);
 const roles=['jg_c259_outside_issuer_login','jg_c259_outside_executor_login','jg_c259_upward_issuer_login','jg_c259_upward_runtime_login'].map((name,i)=>({name,oid:String(20+i),xmin:'42',login:true,password:'absent',limit:1,superuser:false,createRole:false,createDb:false,inherit:false,replication:false,bypassRls:false,unlimitedValidity:true}));
 const receipt={databaseIdentity:{database:'testdb'},...(synthetic?{roles}:{})},input=JSON.stringify({serverPort:5432,completion:receipt,...(synthetic?{source:{candidateSha:'a'.repeat(40)}}:{})});
 const env={PGHOST:'127.0.0.1',PGPORT:'5432',PGDATABASE:'testdb',PGUSER:'admin',PGSSLMODE:'require',PGPASSWORD:'test-secret',UNRELATED:'not-forwarded'};
 return {api:module.exports,input,env,calls,transports,receipt,isolation:{baseline:synthetic?{scope:'SYNTHETIC_TEST_ONLY',syntheticSourceSha:'a'.repeat(40)}:{},identity:{}}};
}

test('admin TLS observation is fixed read-only, bound to the target and never authorizes writes',()=>{
 const file=join(__dirname,'task16-production-archive-supervisor.cjs'),module={exports:{}},calls=[];
 const identity={database:'fixturedb',databaseOid:'123',ownerOid:'456',adminOid:'789',systemIdentifier:'987654',started:'123.0',serverPort:5432};
 let row={...identity,sameSession:true,superuser:true,tls:true,otherClients:0};delete row.database;
 const fakeRequire=name=>name==='node:child_process'?{spawnSync:(cmd,args,options)=>{calls.push({cmd,args,options});return {status:0,stdout:JSON.stringify(row)};}}:require(name);
 runInThisContext(`(function(require,module){${readFileSync(file,'utf8')}\n})`,{filename:file})(fakeRequire,module);
 const env={PGHOST:'127.0.0.1',PGPORT:'5432',PGDATABASE:'fixturedb',PGUSER:'fixture_admin',PGSSLMODE:'require',PGPASSWORD:'fixture-password',PGOPTIONS:'unsafe'};
 const result=module.exports.observeProductionAdminTls(identity,env);assert.equal(result.executionAllowed,false);
 assert.equal(calls.length,1);assert.equal(calls[0].cmd,'/usr/bin/psql');assert.ok(calls[0].options.input.includes('BEGIN READ ONLY'));
 assert.ok(!JSON.stringify(calls[0].args).includes('fixture-password'));assert.equal(calls[0].options.env.PGPASSWORD,'fixture-password');assert.equal(calls[0].options.env.PGOPTIONS,undefined);
 for(const changed of [{tls:false},{sameSession:false},{superuser:false},{otherClients:1},{databaseOid:'999'},{adminOid:'999'},{started:'other'}]){
  row={...identity,sameSession:true,superuser:true,tls:true,otherClients:0,...changed};delete row.database;
  assert.throws(()=>module.exports.observeProductionAdminTls(identity,env),/PRODUCTION_ARCHIVE_CONNECTION/u);
 }
 const before=calls.length;
 for(const changed of [{PGSSLMODE:'disable'},{PGHOST:'127.0.0.2'},{PGDATABASE:'other'},{PGPORT:'0'}])
  assert.throws(()=>module.exports.observeProductionAdminTls(identity,{...env,...changed}),/PRODUCTION_ARCHIVE_CONNECTION/u);
 assert.equal(calls.length,before);
});

test('owner TLS observation compares the fixed candidate prefix and rejects identity, TLS and ledger drift',()=>{
 const file=join(__dirname,'task16-production-archive-supervisor.cjs'),module={exports:{}},rows=Array.from({length:354},(_,i)=>({name:String(i),sha256:'a'.repeat(64),finished:true,rolledBack:false}));
 const identity={database:'fixturedb',databaseOid:'1',ownerOid:'2',started:'3',serverPort:5432},source={fixed:true};
 const env={PGHOST:'127.0.0.1',PGPORT:'5432',PGDATABASE:'fixturedb',PGUSER:'fixture_owner',PGPASSWORD:'fixture-password',PGSSLMODE:'require'};
 let row={databaseOid:'1',ownerOid:'2',actorOid:'2',started:'3',serverPort:5432,sameSession:true,safe:true,tls:true,ledger:rows.slice(0,197)};
 const fakeRequire=name=>name==='node:child_process'?{spawnSync:(_cmd,args,options)=>{assert.ok(!JSON.stringify(args).includes(env.PGPASSWORD));assert.match(options.input,/BEGIN READ ONLY/u);return {status:0,stdout:JSON.stringify(row)};}}:name==='./task16-frozen-prefix203.cjs'?{verifiedReleaseRows:s=>{assert.equal(s,source);return rows;}}:require(name);
 runInThisContext(`(function(require,module){${readFileSync(file,'utf8')}\n})`,{filename:file})(fakeRequire,module);
 assert.equal(module.exports.observeProductionOwnerTls(identity,env,source).executionAllowed,false);
 for(const changed of [{tls:false},{sameSession:false},{safe:false},{actorOid:'9'},{databaseOid:'9'},{started:'4'},{ledger:rows.slice(0,196)}]){
  const saved=row;row={...row,...changed};assert.throws(()=>module.exports.observeProductionOwnerTls(identity,env,source),/PRODUCTION_OWNER_CONNECTION/u);row=saved;
 }
 assert.throws(()=>module.exports.observeProductionOwnerTls(identity,{...env,PGSSLMODE:'disable'},source),/PRODUCTION_OWNER_CONNECTION/u);
});

test('production target observation brackets the owner check with administrator checks',()=>{
 const file=join(__dirname,'task16-production-archive-supervisor.cjs'),module={exports:{}},rows=Array.from({length:354},(_,i)=>({name:String(i),sha256:'a'.repeat(64),finished:true,rolledBack:false})),calls=[];
 const identity={database:'fixturedb',databaseOid:'1',ownerOid:'2',adminOid:'3',systemIdentifier:'4',started:'5',serverPort:5432};
 const common={PGHOST:'127.0.0.1',PGPORT:'5432',PGDATABASE:'fixturedb',PGPASSWORD:'fixture-password',PGSSLMODE:'require'},owner={...common,PGUSER:'fixture_owner'},admin={...common,PGUSER:'fixture_admin'};
 let lastOtherClients=0;
 const fakeRequire=name=>name==='node:child_process'?{spawnSync:(_cmd,_args,options)=>{const adminCall=options.env.PGUSER===admin.PGUSER;calls.push(adminCall?'admin':'owner');return {status:0,stdout:JSON.stringify(adminCall?{databaseOid:'1',ownerOid:'2',adminOid:'3',systemIdentifier:'4',started:'5',serverPort:5432,sameSession:true,superuser:true,tls:true,otherClients:calls.length===3?lastOtherClients:0}:{databaseOid:'1',ownerOid:'2',actorOid:'2',started:'5',serverPort:5432,sameSession:true,safe:true,tls:true,ledger:rows.slice(0,197)})};}}:name==='./task16-frozen-prefix203.cjs'?{verifiedReleaseRows:()=>rows}:require(name);
 runInThisContext(`(function(require,module){${readFileSync(file,'utf8')}\n})`,{filename:file})(fakeRequire,module);
 assert.equal(module.exports.observeProductionTarget(identity,owner,admin,{}).executionAllowed,false);assert.deepEqual(calls,['admin','owner','admin']);
 calls.length=0;lastOtherClients=1;assert.throws(()=>module.exports.observeProductionTarget(identity,owner,admin,{}),/PRODUCTION_ARCHIVE_CONNECTION/u);
});

test('peer administrator observation requires native same-session authentication and fixed instance',()=>{
 const file=join(__dirname,'task16-production-archive-supervisor.cjs'),module={exports:{}},calls=[];
 const identity={database:'fixturedb',databaseOid:'1',ownerOid:'2',adminOid:'10',systemIdentifier:'4',started:'5',serverPort:5432};
 let row={databaseOid:'1',ownerOid:'2',adminOid:'10',systemIdentifier:'4',started:'5',serverPort:5432,peer:true,otherClients:0};
 const fakeRequire=name=>name==='node:child_process'?{spawnSync:(cmd,args,options)=>{calls.push({cmd,args,options});return {status:0,stdout:JSON.stringify(row)};}}:require(name);
 runInThisContext(`(function(require,module){${readFileSync(file,'utf8')}\n})`,{filename:file})(fakeRequire,module);
 assert.equal(module.exports.observeProductionAdminPeer(identity).executionAllowed,false);
 assert.equal(calls[0].cmd,'/usr/sbin/runuser');assert.match(calls[0].options.input,/system_user='peer:'\|\|current_user/u);
 for(const change of [{peer:false},{otherClients:1},{databaseOid:'9'},{systemIdentifier:'9'},{started:'9'}]){
  const original=row;row={...row,...change};assert.throws(()=>module.exports.observeProductionAdminPeer(identity),/PRODUCTION_ARCHIVE_PEER/u);row=original;
 }
 assert.throws(()=>module.exports.observeProductionAdminPeer({...identity,adminOid:'11'}),/PRODUCTION_ARCHIVE_PEER/u);
});

test('runs four separate psql stages and forwards credentials only in memory',()=>{
 const f=harness(),result=f.api.runProductionArchiveProtocol(f.input,f.env,f.receipt,f.isolation);
 assert.equal(result.executionAllowed,false);
 assert.deepEqual(f.calls,['before','seven','write','readback']);
});
test('write errors and unparseable write receipts stop without retry',()=>{
 for(const options of [{failure:'write'},{parseWrite:true}]){const f=harness(options);assert.throws(()=>f.api.runProductionArchiveProtocol(f.input,f.env,f.receipt,f.isolation),/PRODUCTION_ARCHIVE_WRITE_UNKNOWN/u);assert.deepEqual(f.calls,['before','seven','write']);}
});
test('peer transport is available only for synthetic targets and is used for each fixed stage',()=>{
 const f=harness({synthetic:true});f.isolation.syntheticAdminPeer=true;
 f.api.runProductionArchiveProtocol(f.input,f.env,f.receipt,f.isolation);
 assert.deepEqual(f.transports,[true,true,true,true]);
 const outside=harness();outside.isolation.syntheticAdminPeer=true;
 assert.throws(()=>outside.api.runProductionArchiveProtocol(outside.input,outside.env,outside.receipt,outside.isolation),/ISOLATION_REQUIRED/u);
 assert.deepEqual(outside.calls,[]);
});
test('synthetic peer rollback must reach the injected fault and preserve the guarded preimage before installation',()=>{
 for(const drift of [false,true]){
  const file=join(__dirname,'task16-production-archive-supervisor.cjs'),m={exports:{}},calls=[];
  const receipt={databaseIdentity:{database:'fixture'}},isolation={baseline:{scope:'SYNTHETIC_TEST_ONLY'},identity:{},syntheticAdminPeer:true,syntheticPeerRollback:true};
  const input=JSON.stringify({serverPort:5432,completion:receipt}),env={PGHOST:'127.0.0.1',PGPORT:'5432',PGDATABASE:'fixture',PGUSER:'admin',PGSSLMODE:'require'};
  let reads=0;
  const protocol=()=>({beforeSql:'before',acceptBefore(){
   return {beforeSql:'seven',acceptBefore(){
    return {sql:'BEGIN; COMMIT;',acceptWritten(){return {sql:'readback',acceptCommitted(){return {executionAllowed:false};}};}};
   }};
  }});
  const resource={assertBackupAclTarget(){},runBackupAclTargetSql(_b,_i,_actor,sql,opts){
   if(opts.expectedPeerRollback){calls.push('fault');assert.match(sql,/SYNTHETIC_PEER_FORCED_ROLLBACK[\s\S]*COMMIT;/u);return '';}
   calls.push(sql);if(sql==='before'){reads++;return JSON.stringify({catalogSha256:drift&&reads===2?'changed':'a',registrySha256:'b',pendingSha256:'c'});}return sql+'-result';
  }};
  runInThisContext(`(function(require,module){${readFileSync(file,'utf8')}\n})`,{filename:file})(name=>name==='./task16-backup-acl-baseline.cjs'?resource:name==='./task16-current259-archive-install.cjs'?{beginProductionTask12ArchiveProtocol:protocol}:name==='./task16-current259-role-provision.cjs'?{claimProductionRoleReceipt:r=>assert.equal(r,receipt)}:require(name),m);
  if(drift){assert.throws(()=>m.exports.runProductionArchiveProtocol(input,env,receipt,isolation),/ROLLBACK_CHECK/u);assert.deepEqual(calls,['before','seven','fault','before']);}
  else {m.exports.runProductionArchiveProtocol(input,env,receipt,isolation);assert.deepEqual(calls,['before','seven','fault','before','BEGIN; COMMIT;','readback']);}
 }
});
test('readback failure reports that the write may already be committed',()=>{
 const f=harness({failure:'readback'});assert.throws(()=>f.api.runProductionArchiveProtocol(f.input,f.env,f.receipt,f.isolation),/PRODUCTION_ARCHIVE_WRITE_COMMITTED_READBACK_UNCONFIRMED/u);assert.equal(f.calls.length,4);
});
test('rejects unbound or non-TLS connection before launching psql',()=>{
 for(const change of [env=>{env.PGHOST='remote';},env=>{env.PGDATABASE='other';},env=>{env.PGSSLMODE='disable';}]){const f=harness();change(f.env);assert.throws(()=>f.api.runProductionArchiveProtocol(f.input,f.env,f.receipt,f.isolation),/PRODUCTION_ARCHIVE_CONNECTION/u);assert.equal(f.calls.length,0);}
});
test('rejects missing or altered provision receipt before launching psql',()=>{
 const f=harness();assert.throws(()=>f.api.runProductionArchiveProtocol(f.input,f.env,f.receipt),/ISOLATION_REQUIRED/u);
 assert.throws(()=>f.api.runProductionArchiveProtocol(f.input,f.env,undefined,f.isolation),/PRODUCTION_ARCHIVE_RECEIPT/u);
 assert.throws(()=>f.api.runProductionArchiveProtocol(f.input,f.env,{databaseIdentity:{database:'other'}},f.isolation),/PRODUCTION_ARCHIVE_RECEIPT/u);
 assert.equal(f.calls.length,0);
});
test('committed archive result is one-use and bound to the same isolated target',()=>{
 const f=harness(),result=f.api.runProductionArchiveProtocol(f.input,f.env,f.receipt,f.isolation);
 assert.throws(()=>f.api.claimProductionArchiveResult({...result},f.isolation),/PRODUCTION_ARCHIVE_RESULT/u);
 assert.throws(()=>f.api.claimProductionArchiveResult(result,{...f.isolation,identity:{}}),/PRODUCTION_ARCHIVE_RESULT/u);
 assert.equal(f.api.claimProductionArchiveResult(result,f.isolation),result);
 assert.throws(()=>f.api.claimProductionArchiveResult(result,f.isolation),/PRODUCTION_ARCHIVE_RESULT/u);
});

test('installation capability rejects unissued results and non-synthetic targets',()=>{
 const f=harness(),result=f.api.runProductionArchiveProtocol(f.input,f.env,f.receipt,f.isolation);
 assert.throws(()=>f.api.issueSyntheticInstallationCapability(result,f.isolation),/SYNTHETIC_INSTALLATION_PROOF/u);
 assert.throws(()=>f.api.issueSyntheticInstallationCapability({},f.isolation),/SYNTHETIC_INSTALLATION_PROOF/u);
});
test('installation capability binds the original target and unchanged role attributes once',()=>{
 const f=harness({synthetic:true}),result=f.api.runProductionArchiveProtocol(f.input,f.env,f.receipt,f.isolation);
 assert.throws(()=>f.api.issueSyntheticInstallationCapability({...result},f.isolation),/SYNTHETIC_INSTALLATION_PROOF/u);
 assert.throws(()=>f.api.issueSyntheticInstallationCapability(result,{...f.isolation,identity:{}}),/SYNTHETIC_INSTALLATION_PROOF/u);
 const capability=f.api.issueSyntheticInstallationCapability(result,f.isolation);assert.deepEqual(capability,{});
 assert.throws(()=>f.api.claimSyntheticInstallationCapability({},f.isolation.baseline,f.isolation.identity),/SYNTHETIC_INSTALLATION_PROOF/u);
 assert.throws(()=>f.api.claimSyntheticInstallationCapability(capability,f.isolation.baseline,{}),/SYNTHETIC_INSTALLATION_PROOF/u);
 assert.equal(f.api.claimSyntheticInstallationCapability(capability,f.isolation.baseline,f.isolation.identity),f.receipt.roles);
 assert.throws(()=>f.api.claimSyntheticInstallationCapability(capability,f.isolation.baseline,f.isolation.identity),/SYNTHETIC_INSTALLATION_PROOF/u);
 assert.throws(()=>f.api.issueSyntheticInstallationCapability(result,f.isolation),/SYNTHETIC_INSTALLATION_PROOF/u);
 const d=harness({synthetic:true,drift:true}),changed=d.api.runProductionArchiveProtocol(d.input,d.env,d.receipt,d.isolation);
 assert.throws(()=>d.api.issueSyntheticInstallationCapability(changed,d.isolation),/SYNTHETIC_INSTALLATION_PROOF/u);
});
