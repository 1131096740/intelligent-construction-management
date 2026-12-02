'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),{createHash}=require('node:crypto'),{runInThisContext}=require('node:vm');
const sha=value=>createHash('sha256').update(value).digest('hex');
test('lost event-trigger creation response invokes bound cleanup and stops',()=>{
 const filename=path.join(__dirname,'task16-frozen-prefix203.cjs'),module={exports:{}};
 runInThisContext(`(function(require,module,__dirname){${fs.readFileSync(filename,'utf8')}\nmodule.exports={runAcl203Stage};\n})`,{filename})(require,module,__dirname);
 const calls=[],resource={runBackupAclTargetSql(_b,_i,_actor,sql){calls.push(sql);if(sql==='create')throw Error('lost response');}};
 assert.throws(()=>module.exports.runAcl203Stage(resource,{baseline:{},identity:{}},{setup:'setup',cleanup:'owner-cleanup'},{create:'create',drop:'drop'},()=>calls.push('migrate')),/lost response/u);
 assert.deepEqual(calls,['setup','create','drop']);
 calls.length=0;const committed={runBackupAclTargetSql(_b,_i,_actor,sql){calls.push(sql);},reconcilePrefixLedger(_b,_i,before,after){calls.push(`ledger:${before}/${after}`);}};
 const frozen={baseline:{scope:'FROZEN_PEER_PREFIX_NOT_ADMISSION'},identity:{}};
 assert.throws(()=>module.exports.runAcl203Stage(committed,frozen,{setup:'setup',cleanup:'owner-cleanup'},{create:'create',drop:'drop'},()=>{throw Error('lost migration response');},204),/lost migration response/u);
 assert.deepEqual(calls,['setup','create','ledger:203/204','drop']);
 calls.length=0;committed.reconcilePrefixLedger=()=>{calls.push('ledger:unknown');throw Error('cleanup unconfirmed');};
 assert.throws(()=>module.exports.runAcl203Stage(committed,frozen,{setup:'setup',cleanup:'owner-cleanup'},{create:'create',drop:'drop'},()=>{throw Error('lost migration response');},204),/cleanup unconfirmed/u);
 assert.deepEqual(calls,['setup','create','ledger:unknown']);
 calls.length=0;const unknown={runBackupAclTargetSql(_b,_i,_actor,sql){calls.push(sql);if(sql==='create'||sql==='drop')throw Error(sql==='drop'?'cleanup unknown':'lost response');}};
 assert.throws(()=>module.exports.runAcl203Stage(unknown,{baseline:{},identity:{}},{setup:'setup',cleanup:'owner-cleanup'},{create:'create',drop:'drop'},()=>calls.push('migrate')),/cleanup unknown/u);
 assert.deepEqual(calls,['setup','create','drop']);
});
function harness(fail,change,frozen=false){
 const migration=Buffer.from('SELECT 1;\n'),ledger=Array.from({length:262},(_,i)=>({name:String(20260000000000+i)+'_fixture',sha256:sha(migration),finished:true,rolledBack:false}));
 const source={candidateSha:'a'.repeat(40),sourceSealSha256:'b'.repeat(64),profile:{candidateSha:'a'.repeat(40),sealSha256:'b'.repeat(64),ledger,ledgerSha256:sha(JSON.stringify(ledger))}};
 const identity={database:'fixture',databaseOid:'123',ownerOid:'200',actorOid:'200',actor:'owner',sessionActor:'owner',systemIdentifier:'123456',started:'123.000',port:5432,tls:true,actorSafe:true};
 const calls=[],fakeFs={...fs,readFileSync(file,...args){return String(file).endsWith('/migration.sql')?migration:fs.readFileSync(file,...args);}};
 const resource={assertBackupAclTarget:()=>true,runBackupAclTargetSql(_b,_i,_actor,sql){calls.push({kind:'sql'});if(sql.includes("'defaults'"))return JSON.stringify({defaults:[],appSelect:false});const after=calls.some(c=>c.kind==='prisma');const result={...identity,ledger:ledger.slice(0,after?203:197)};change?.(result,after);return JSON.stringify(result);},
  bindPrefixLedger(_baseline,_identity,rows){calls.push({kind:'ledger',count:rows.length});},bindPrefixStage(){calls.push({kind:'stage'});},runBackupAclTargetPrisma(_baseline,_identity,_stage,url){calls.push({kind:'prisma',url});if(fail)throw Error('failed');}};
 const fakeRequire=name=>name==='node:fs'?fakeFs:name==='./task16-backup-acl-baseline.cjs'?resource:name==='./task16-production-archive-supervisor.cjs'?{frozenPeerPrefixResource:()=>resource}:name==='./task16-current259-profile.cjs'?{isExactCurrentArchiveProfile:()=>true}:require(name);
 fakeRequire.resolve=(name,options)=>require.resolve(name,options);
 const filename=path.join(__dirname,'task16-frozen-prefix203.cjs'),module={exports:{}};
 runInThisContext(`(function(require,module,__dirname){${fs.readFileSync(filename,'utf8')}\n})`,{filename})(fakeRequire,module,__dirname);
 return {api:module.exports,source,calls,isolation:{baseline:{runtimeName:'app',...(frozen?{scope:'FROZEN_PEER_PREFIX_NOT_ADMISSION'}:{})},identity:frozen?identity:{}}};
}
test('frozen prefix uses its bound resource and switches the expected ledger after Prisma',()=>{
 const f=harness(false,undefined,true);
 const result=f.api.run197To203({source:f.source,isolation:f.isolation,databaseUrl:'postgresql://owner:fixture@127.0.0.1/fixture?sslmode=require'});
 assert.equal(result.executionAllowed,false);assert.deepEqual(f.calls.map(call=>call.kind),['ledger','sql','ledger','sql','stage','prisma','ledger','sql','sql']);
 assert.deepEqual(f.calls.filter(call=>call.kind==='ledger').map(call=>call.count),[197,197,203]);
});
test('executes the fixed prefix once and independently reads the 203 ledger',()=>{
 const f=harness(),result=f.api.run197To203({source:f.source,isolation:f.isolation,databaseUrl:'postgresql://owner@127.0.0.1/fixture?sslmode=require'});
 assert.equal(result.status,'PREFIX203_VERIFIED_NOT_ADMISSION');assert.equal(f.calls.length,3);
 assert.equal(f.calls[1].kind,'prisma');
});
test('a failed Prisma process stops with unknown write outcome',()=>{
 const f=harness(true);assert.throws(()=>f.api.run197To203({source:f.source,isolation:f.isolation,databaseUrl:'postgresql://owner@127.0.0.1/fixture?sslmode=require'}),/WRITE_UNKNOWN/u);
 assert.equal(f.calls.length,2);
});
test('rejects a changed baseline before any migration and an instance change after it',()=>{
 const baseline=harness(false,(row,after)=>{if(!after)row.ledger[0]={...row.ledger[0],sha256:'0'.repeat(64)};});
 assert.throws(()=>baseline.api.run197To203({source:baseline.source,isolation:baseline.isolation,databaseUrl:'postgresql://owner@127.0.0.1/fixture?sslmode=require'}),/LEDGER_OR_IDENTITY/u);
 assert.equal(baseline.calls.length,1);
 const changed=harness(false,(row,after)=>{if(after)row.started='456.000';});
 assert.throws(()=>changed.api.run197To203({source:changed.source,isolation:changed.isolation,databaseUrl:'postgresql://owner@127.0.0.1/fixture?sslmode=require'}),/READBACK_UNCONFIRMED/u);
 assert.equal(changed.calls.length,3);
});
test('203 to 213 uses the real qualification output and stops when a grant fails',()=>{
 const migration=Buffer.from('SELECT 1;\n'),ledger=Array.from({length:262},(_,i)=>({name:String(20260000000000+i)+'_fixture',sha256:sha(migration),finished:true,rolledBack:false}));
 ledger[204].name='20261109100000_contract_direct_pending_input_v1';
 const source={candidateSha:'a'.repeat(40),sourceSealSha256:'b'.repeat(64),profile:{candidateSha:'a'.repeat(40),sealSha256:'b'.repeat(64),ledger,ledgerSha256:sha(JSON.stringify(ledger))}};
 const identity={database:'fixture',databaseOid:'123',ownerOid:'200',actorOid:'200',actor:'owner',sessionActor:'owner',systemIdentifier:'123456',started:'123.000',port:5432,tls:true,actorSafe:true};
 const early={sourceSha:source.candidateSha,identity:{database:'fixture',databaseOid:'123',ownerName:'owner',ownerOid:'200',adminName:'postgres',systemIdentifier:'123456',serverPort:5432}};
 let deployed=false,failGrant=false;const calls=[];
 const fakeFs={...fs,readFileSync(file,...args){return String(file).endsWith('/migration.sql')?migration:fs.readFileSync(file,...args);}};
 const resource={assertBackupAclTarget:()=>true,runBackupAclTargetSql(_b,_i,_actor,input){calls.push({kind:'sql',input});
  if(input==='registry'){if(failGrant)throw Error('grant');return '';}
  if(input==='qualification')return '{}';if(String(input).startsWith('-- Migration-owner'))return '';
  return JSON.stringify({...identity,ledger:ledger.slice(0,deployed?213:203)});},
  runBackupAclTargetPrisma(_b,_i,_stage,url){calls.push({kind:'prisma',url});deployed=true;}};
 const fakeRequire=name=>name==='node:fs'?fakeFs:name==='./task16-backup-acl-baseline.cjs'?resource:name==='./task16-current259-profile.cjs'?{isExactCurrentArchiveProfile:()=>true}:
 name==='./task16-early-roles.cjs'?{assertEarlyRoles:value=>assert.equal(value,early)}:
 name==='./task16-frozen-qualification203.cjs'?{registryGrant203Sql:()=> 'registry',qualification203Sql:()=> 'qualification',validateQualification203:()=>({appOid:200,fileCallerOids:[200,300]})}:require(name);
 fakeRequire.resolve=(name,options)=>require.resolve(name,options);
 const filename=path.join(__dirname,'task16-frozen-prefix203.cjs'),module={exports:{}};
 runInThisContext(`(function(require,module,__dirname){${fs.readFileSync(filename,'utf8')}\n})`,{filename})(fakeRequire,module,__dirname);
 const args={source,earlyReceipt:early,appName:'app',isolation:{baseline:{runtimeName:'app'},identity:early.identity},databaseUrl:'postgresql://owner@127.0.0.1/fixture?sslmode=require'};
 assert.equal(module.exports.run203To213(args).status,'PREFIX213_VERIFIED_NOT_ADMISSION');
 const prisma=calls.find(call=>call.kind==='prisma');assert.match(new URL(prisma.url).searchParams.get('options'),/file_caller_oids=\[200,300\]/u);
 calls.length=0;deployed=false;failGrant=true;
 assert.throws(()=>module.exports.run203To213(args),/WRITE_UNKNOWN/u);assert.equal(calls.some(call=>call.kind==='prisma'),false);
});
test('213 to 262 refuses execution without a proven online backup baseline',async()=>{
 const migration=Buffer.from('SELECT 1;\n'),ledger=Array.from({length:262},(_,i)=>({name:String(20260000000000+i)+'_fixture',sha256:sha(migration),finished:true,rolledBack:false}));
 const source={candidateSha:'a'.repeat(40),sourceSealSha256:'b'.repeat(64),profile:{candidateSha:'a'.repeat(40),sealSha256:'b'.repeat(64),ledger,ledgerSha256:sha(JSON.stringify(ledger))}};
 const identity={database:'fixture',databaseOid:'123',ownerOid:'200',actorOid:'200',actor:'owner',sessionActor:'owner',systemIdentifier:'123456',started:'123.000',port:5432,tls:true,actorSafe:true};
 const early={sourceSha:source.candidateSha,identity:{database:'fixture',databaseOid:'123',ownerName:'owner',ownerOid:'200',adminName:'postgres',systemIdentifier:'123456',serverPort:5432}};
 let deployed=false,failPost=false;const calls=[];
 const fakeFs={...fs,readFileSync(file,...args){return String(file).endsWith('/migration.sql')?migration:fs.readFileSync(file,...args);}};
 const fakeRequire=name=>name==='node:fs'?fakeFs:name==='node:child_process'?{spawnSync(cmd,args,opts){
  calls.push({cmd,args,opts});if(cmd!=='/usr/bin/psql'){deployed=true;return {status:0};}
  if(opts.input==='post213')return {status:failPost?1:0,stdout:''};
  if(String(opts.input).includes('jg_contract_direct_pending_binding_v1 p WHERE'))return {status:0,stdout:JSON.stringify({sha:'d'.repeat(64),appOid:200,callers:[200,300],name:'app'})};
  return {status:0,stdout:JSON.stringify({...identity,ledger:ledger.slice(0,deployed?262:213)})};
 }}:name==='./task16-current259-profile.cjs'?{isExactCurrentArchiveProfile:()=>true}:
 name==='./task16-early-roles.cjs'?{assertEarlyRoles:value=>assert.equal(value,early)}:
 name==='./task16-backup-acl-baseline.cjs'?{assertBackupAclBaseline:()=>{throw Error('NO_BACKUP_PROOF');}}:
 name==='./task16-frozen-post213.cjs'?{renderFrozenPost213:value=>{assert.equal(value.pendingSha,'d'.repeat(64));return 'post213';}}:require(name);
 fakeRequire.resolve=(name,options)=>require.resolve(name,options);
 const filename=path.join(__dirname,'task16-frozen-prefix203.cjs'),module={exports:{}};
 runInThisContext(`(function(require,module,__dirname){${fs.readFileSync(filename,'utf8')}\n})`,{filename})(fakeRequire,module,__dirname);
 const args={source,earlyReceipt:early,appName:'app',databaseUrl:'postgresql://owner@127.0.0.1/fixture?sslmode=require'};
 await assert.rejects(module.exports.run213To262(args),/NO_BACKUP_PROOF/u);
 assert.equal(calls.length,0);
});
test('final candidate cannot proceed while repository files are uncommitted',()=>{
 const ledger=Array.from({length:262},(_,i)=>({name:String(20260000000000+i)+'_fixture',sha256:'a'.repeat(64),finished:true,rolledBack:false}));
 const source={candidateSha:'b'.repeat(40),tree:'c'.repeat(40),sourceSealSha256:'d'.repeat(64),profile:{candidateSha:'b'.repeat(40),sealSha256:'d'.repeat(64),ledger,ledgerSha256:sha(JSON.stringify(ledger))}};
 const fakeRequire=name=>name==='node:child_process'?{spawnSync(_cmd,args){const op=args[2];return {status:0,stdout:op==='status'?' M changed-file\n':args.at(-1)==='HEAD^{tree}'?source.tree+'\n':source.candidateSha+'\n'};}}:
  name==='./task16-current259-profile.cjs'?{isExactCurrentArchiveProfile:()=>true}:require(name);
 const filename=path.join(__dirname,'task16-frozen-prefix203.cjs'),module={exports:{}};
 runInThisContext(`(function(require,module,__dirname){${fs.readFileSync(filename,'utf8')}\n})`,{filename})(fakeRequire,module,__dirname);
 assert.throws(()=>module.exports.assertReleaseSource(source),/FROZEN_PREFIX203_SOURCE/u);
});
test('PostgreSQL OID arrays normalize only canonical sorted values',()=>{
 const filename=path.join(__dirname,'task16-frozen-prefix203.cjs'),m={exports:{}};
 runInThisContext(`(function(require,module,__dirname){${fs.readFileSync(filename,'utf8')}\nmodule.exports={...module.exports,normalizeCallerOids};})`,{filename})(require,m,__dirname);
 assert.deepEqual(m.exports.normalizeCallerOids(['10','200']),[10,200]);assert.deepEqual(m.exports.normalizeCallerOids([10,200]),[10,200]);
 for(const value of [[],['01'],['0'],['4294967296'],['10','10'],['200','10'],['1e2'],[1.1]])assert.throws(()=>m.exports.normalizeCallerOids(value),/QUALIFICATION/u);
});
test('synthetic window proof stays bound to source, target and default ACL',()=>{
 const filename=path.join(__dirname,'task16-frozen-prefix203.cjs'),m={exports:{}};
 const source={},baseline={runtimeName:'fixture_app'},identity={ownerOid:'200'},earlyReceipt={},proof={},defaultAcl={defaults:[],appSelect:true};let observed=defaultAcl;
 const resource={assertBackupAclTarget:(b,i)=>{assert.equal(b,baseline);assert.deepEqual(i,identity);},runBackupAclTargetSql:()=>JSON.stringify(observed)};
 const fake=name=>name==='./task16-backup-acl-baseline.cjs'?resource:require(name);
 const code=fs.readFileSync(filename,'utf8')+'\nmodule.exports={...module.exports,seed:(p,r)=>syntheticWindowProofs.set(p,r)};';
 runInThisContext(`(function(require,module,__dirname){${code}\n})`,{filename})(fake,m,__dirname);
 m.exports.seed(proof,{source,baseline,identity,earlyReceipt,defaultAcl});
 assert.deepEqual(m.exports.assertSyntheticWindowProof(proof,{source,baseline,identity,earlyReceipt}),{defaultSelect:true});
 assert.throws(()=>m.exports.assertSyntheticWindowProof({}, {source,baseline,identity,earlyReceipt}),/QUALIFICATION/u);
 assert.throws(()=>m.exports.assertSyntheticWindowProof(proof,{source:{},baseline,identity,earlyReceipt}),/QUALIFICATION/u);
 observed={defaults:[],appSelect:false};assert.throws(()=>m.exports.assertSyntheticWindowProof(proof,{source,baseline,identity,earlyReceipt}),/QUALIFICATION/u);
});
