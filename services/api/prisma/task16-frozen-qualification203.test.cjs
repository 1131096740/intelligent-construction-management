'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const {qualification203Sql,validateQualification203,registryGrant203Sql}=require('./task16-frozen-qualification203.cjs');
test('closure excludes only the confirmed administrator and preserves sorted business callers',()=>{
 const row={appOid:200,adminOid:10,adminOwnsPublicDefiner:false,allCallers:[10,200,300],businessCallers:[200,300]};
 assert.deepEqual(validateQualification203(row),{appOid:200,fileCallerOids:[200,300]});
 for(const change of [{allCallers:[10,11,200,300]},{adminOwnsPublicDefiner:true},{businessCallers:[300,200]},{adminOid:11}])
  assert.throws(()=>validateQualification203({...row,...change}),/CLOSURE/u);
 assert.match(qualification203Sql('app_role','postgres'),/^BEGIN READ ONLY;/u);
 assert.throws(()=>qualification203Sql("x';select 1",'postgres'),/INPUT/u);
});
test('registry grant uses the fixed migration recipe and owner guard',()=>{
 const fs=require('node:fs'),path=require('node:path'),{createHash}=require('node:crypto');
 const bytes=fs.readFileSync(path.join(__dirname,'migrations/20261109100000_contract_direct_pending_input_v1/migration.sql'));
 const earlyPath=require.resolve('./task16-early-roles.cjs');require(earlyPath);const original=require.cache[earlyPath].exports;
 const receipt={identity:{ownerOid:'200',databaseOid:'90',systemIdentifier:'123456',serverPort:5432},roles:[{name:'jg_c259_outside_executor_owner',oid:'201',xmin:'123'}]};
 try{require.cache[earlyPath].exports={assertEarlyRoles:value=>assert.equal(value,receipt)};
  const sql=registryGrant203Sql(createHash('sha256').update(bytes).digest('hex'),receipt);
  assert.match(sql,/FROZEN_REGISTRY203_OWNER/u);assert.match(sql,/jg_c259_outside_executor_owner/u);assert.match(sql,/r.oid=201::oid/u);
  assert.throws(()=>registryGrant203Sql('0'.repeat(64),receipt),/SOURCE/u);
 }finally{require.cache[earlyPath].exports=original;}
});
test('203 ACL preimage query rejects untrusted role identifiers',()=>{
 const {relativeAclPreimage203Sql}=require('./task16-frozen-qualification203.cjs');
 for(const [app,owner] of [['10','10'],['0','20'],['1;SELECT 1','20'],['4294967296','20'],[12,'20']])
  assert.throws(()=>relativeAclPreimage203Sql(app,owner),/FROZEN_ACL203_INPUT/u);
 assert.doesNotThrow(()=>relativeAclPreimage203Sql('123','456'));
});
test('203 transactional preimage guard rejects incomplete or forged identifiers',()=>{
 const {relativeAclPreimage203Sql,relativeAclPreimageGuard203Sql}=require('./task16-frozen-qualification203.cjs');
 const baseline={appOid:'123',ownerOid:'456',relations:[],columns:[],effectiveTables:[],effectiveColumns:[],effectiveSequences:[],roles:[],routines:[],routineAcl:[],directAcl:[],memberships:[],defaults:[]};
 assert.match(relativeAclPreimageGuard203Sql(baseline),/FROZEN_ACL203_PREIMAGE_CHANGED/u);
 assert.throws(()=>relativeAclPreimageGuard203Sql({...baseline,defaults:null}),/FROZEN_ACL203_INPUT/u);
 assert.throws(()=>relativeAclPreimageGuard203Sql({...baseline,appOid:"1'; SELECT 1"}),/FROZEN_ACL203_INPUT/u);
 assert.doesNotThrow(()=>relativeAclPreimage203Sql('123','456'));
});
test('direct ACL window accepts only the fixed 204/205 stages',()=>{
 const {relativeAclDirectGuardSql}=require('./task16-frozen-qualification203.cjs');
 const preimage={appOid:'123',ownerOid:'456',relations:[],columns:[],effectiveTables:[],effectiveColumns:[],effectiveSequences:[],roles:[],routines:[],routineAcl:[],directAcl:[],memberships:[],defaults:[]};
 assert.throws(()=>relativeAclDirectGuardSql(preimage,206),/FROZEN_ACL203_INPUT/u);
 assert.match(relativeAclDirectGuardSql(preimage,204),/FROZEN_ACL204_GRANT/u);
 assert.match(relativeAclDirectGuardSql(preimage,205),/FROZEN_ACL204_GRANT/u);
});
test('synthetic caller proof binds target, ledger and live caller closure',()=>{
 const q=require('./task16-frozen-qualification203.cjs'),mods=['./task16-frozen-prefix203.cjs','./task16-backup-acl-baseline.cjs','./task16-early-roles.cjs'].map(require.resolve);
 const originals=mods.map(p=>{require(p);return require.cache[p].exports;});
 const source={candidateSha:'a'.repeat(40),profile:{ledger:[...Array.from({length:203},(_,i)=>({name:String(i)})),{sha256:'6fe40b6d7777ad362c94e24f1681371e7581ec23106cb63058c800191c03baf7'}]}};
 const identity={database:'rehearsal',databaseOid:'20',ownerOid:'21',systemIdentifier:'22',adminName:'postgres',ownerName:'fixture_owner',started:'1.0'};
 const baseline={scope:'SYNTHETIC_TEST_ONLY',runtimeName:'fixture_app'},earlyReceipt={sourceSha:source.candidateSha,identity};
 const row={appOid:200,adminOid:10,adminOwnsPublicDefiner:false,allCallers:[10,200],businessCallers:[200]};let drift=false;
 const preimage={appOid:'200',ownerOid:'21',relations:[['30','ContractArchiveFile','r','21',null],['31','ContractVersion','r','21',null]],columns:[],effectiveTables:[],effectiveColumns:[],effectiveSequences:[],roles:[],routines:[],routineAcl:[],directAcl:[],memberships:[],defaults:[]};
 try{
  require.cache[mods[0]].exports={assertReleaseSource:x=>assert.equal(x,source)};
  require.cache[mods[1]].exports={assertBackupAclTarget:(b,i)=>{assert.equal(b,baseline);assert.equal(i,identity);},runBackupAclTargetSql:(_b,_i,_actor,sql)=>JSON.stringify(sql.includes('FROM public._prisma_migrations')?source.profile.ledger.slice(0,203):sql.includes('FROM pg_trigger t WHERE NOT')?[{oid:100}]:sql.includes('WITH RECURSIVE routines')?(drift?{...row,businessCallers:[]}:row):preimage)};
  require.cache[mods[2]].exports={assertEarlyRoles:x=>assert.equal(x,earlyReceipt)};
  const input={source,baseline,identity,earlyReceipt},proof=q.issueSyntheticCaller203Proof(input);
  assert.match(q.renderSyntheticAcl203Guards(proof,{...input,stage:204}).after,/FROZEN_ACL204_GRANT/u);
  const schema='jg_acl203_'+'a'.repeat(24),body=q.renderSyntheticCallerAclFunction(proof,{...input,schema});
  assert.match(body,/pg_catalog\.pg_default_acl/u);assert.match(body,/caller_acl_commands/u);assert.doesNotMatch(body,/__SCHEMA__/u);
  assert.throws(()=>q.renderSyntheticCallerAclFunction(proof,{...input,schema:'public'}),/PROOF/u);
  const owner=q.renderSyntheticOwner204(proof,{...input,schema});assert.match(owner.setup,/FROZEN_EVENT204_TRANSACTION/u);assert.match(owner.setup,/bf63fd6b2e56aa7d6562f0ab2793ee9f87fd3ffaacb03aee7f3f7162e34c5faa/u);
  const events=q.renderSyntheticEventAdmin203(proof,{...input,schema,functionHashes:owner.functionHashes});assert.match(events.create,/ddl_command_start/u);assert.match(events.create,/ddl_command_end/u);assert.match(events.drop,/FROZEN_EVENT203_BINDING/u);assert.throws(()=>q.renderSyntheticEventAdmin203(proof,{...input,schema:'public'}),/PROOF/u);
  assert.throws(()=>q.renderSyntheticAcl203Guards(proof,{...input,baseline:{...baseline},stage:204}),/PROOF/u);
  assert.throws(()=>q.renderSyntheticAcl203Guards(proof,{...input,stage:205}),/STAGE_NOT_READY/u);
  const supervisor=require.resolve('./task16-production-archive-supervisor.cjs');require(supervisor);const oldSupervisor=require.cache[supervisor].exports;
  const frozenBaseline={...baseline,scope:'FROZEN_PEER_PREFIX_NOT_ADMISSION'},frozenIdentity={...identity,database:'fixture'},frozenReceipt={...earlyReceipt,identity:frozenIdentity};
  const syntheticResource=require.cache[mods[1]].exports;
  try{
   require.cache[supervisor].exports={frozenPeerPrefixResource:(b,i,s)=>{assert.equal(b,frozenBaseline);assert.equal(i,frozenIdentity);assert.equal(s,source);return {...syntheticResource,assertBackupAclTarget:(b2,i2)=>{assert.equal(b2,b);assert.equal(i2,i);}};}};
   const frozenInput={source,baseline:frozenBaseline,identity:frozenIdentity,earlyReceipt:frozenReceipt};
   require.cache[mods[2]].exports={assertEarlyRoles:x=>assert.equal(x,frozenReceipt)};
   const frozenProof=q.issueSyntheticCaller203Proof(frozenInput),frozenOwner=q.renderSyntheticOwner204(frozenProof,{...frozenInput,schema});
   const frozenEvents=q.renderSyntheticEventAdmin203(frozenProof,{...frozenInput,schema,functionHashes:frozenOwner.functionHashes});
   assert.match(frozenOwner.setup,/FROZEN_EVENT204_TRANSACTION/u);assert.match(frozenEvents.create,/system_user IS DISTINCT FROM 'peer:'/u);
   assert.doesNotMatch(frozenEvents.create,/pg_stat_ssl/u);
  }finally{require.cache[supervisor].exports=oldSupervisor;require.cache[mods[2]].exports={assertEarlyRoles:x=>assert.equal(x,earlyReceipt)};}
  drift=true;assert.throws(()=>q.renderSyntheticAcl203Guards(proof,{...input,stage:204}),/CLOSURE/u);
 }finally{mods.forEach((p,i)=>{require.cache[p].exports=originals[i];});}
});
