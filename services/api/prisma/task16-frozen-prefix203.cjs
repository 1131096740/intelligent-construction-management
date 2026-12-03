'use strict';
// Called only between the stopped-service and backup-identity checks in the
// owner of the cutover. This module does not establish a write fence.
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {createHash,randomBytes}=require('node:crypto'),{spawnSync}=require('node:child_process');
const {isDeepStrictEqual}=require('node:util');
const {isExactCurrentArchiveProfile}=require('./task16-current259-profile.cjs');
const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
const need=(ok,code)=>{if(!ok)throw Error('FROZEN_PREFIX203_'+code);};
const syntheticStartDefaults=new WeakMap(),syntheticAclProofs=new WeakMap(),syntheticWindowProofs=new WeakMap();
function syntheticDefaultAcl(resource,baseline,identity){
 const app=baseline.runtimeName;need(typeof app==='string'&&/^[a-z_][a-z0-9_]{0,62}$/u.test(app)&&/^[1-9][0-9]*$/u.test(identity.ownerOid),'QUALIFICATION');
 const sql=`BEGIN READ ONLY; SELECT json_build_object('defaults',(SELECT coalesce(jsonb_agg(jsonb_build_array(d.oid::text,d.defaclrole::text,d.defaclnamespace::text,d.defaclobjtype,d.defaclacl) ORDER BY d.oid),'[]'::jsonb) FROM pg_default_acl d WHERE d.defaclrole=${identity.ownerOid}::oid),'appSelect',EXISTS(SELECT FROM pg_default_acl d CROSS JOIN LATERAL aclexplode(d.defaclacl) a WHERE d.defaclrole=${identity.ownerOid}::oid AND d.defaclobjtype='r' AND d.defaclnamespace IN (0,to_regnamespace('public')) AND a.grantor=d.defaclrole AND a.grantee=to_regrole('${app}')::oid AND a.privilege_type='SELECT' AND NOT a.is_grantable)); ROLLBACK;`;
 let out;try{out=JSON.parse(resource.runBackupAclTargetSql(baseline,identity,'owner',sql));}catch{throw Error('FROZEN_PREFIX203_QUALIFICATION_UNCONFIRMED');}
 need(out&&Array.isArray(out.defaults)&&typeof out.appSelect==='boolean','QUALIFICATION');return out;
}
function assertSyntheticWindowProof(proof,{source,baseline,identity,earlyReceipt}){
 const record=syntheticWindowProofs.get(proof),resource=require('./task16-backup-acl-baseline.cjs');
 need(record&&record.source===source&&record.baseline===baseline&&record.earlyReceipt===earlyReceipt&&isDeepStrictEqual(record.identity,identity),'QUALIFICATION');
 resource.assertBackupAclTarget(baseline,identity);
 need(isDeepStrictEqual(syntheticDefaultAcl(resource,baseline,identity),record.defaultAcl),'QUALIFICATION');
 return Object.freeze({defaultSelect:record.defaultAcl.appSelect});
}
function normalizeCallerOids(value){
 need(Array.isArray(value)&&value.length>0&&value.length<=256,'QUALIFICATION');
 const out=value.map(v=>{if(typeof v==='string'){need(/^[1-9][0-9]{0,9}$/u.test(v),'QUALIFICATION');v=Number(v);}need(Number.isInteger(v)&&v>0&&v<=0xffffffff,'QUALIFICATION');return v;});
 need(out.every((v,i)=>!i||out[i-1]<v),'QUALIFICATION');return out;
}
const sql=`BEGIN READ ONLY;
SELECT json_build_object('database',current_database(),'databaseOid',d.oid::text,'ownerOid',d.datdba::text,
 'actorOid',current_user::regrole::oid::text,'actor',current_user,'sessionActor',session_user,
 'systemIdentifier',(SELECT system_identifier::text FROM pg_control_system()),
 'started',extract(epoch from pg_postmaster_start_time())::numeric::text,'port',inet_server_port(),
 'tls',(SELECT ssl FROM pg_stat_ssl WHERE pid=pg_backend_pid()),
 'actorSafe',(SELECT rolcanlogin AND NOT (rolsuper OR rolcreatedb OR rolcreaterole OR rolreplication OR rolbypassrls)
 FROM pg_roles WHERE oid=current_user::regrole::oid),
 'ledger',(SELECT coalesce(json_agg(json_build_object('name',migration_name,'sha256',checksum,
 'finished',finished_at IS NOT NULL,'rolledBack',rolled_back_at IS NOT NULL) ORDER BY migration_name COLLATE "C",started_at,id),'[]'::json)
 FROM public._prisma_migrations)) FROM pg_database d WHERE datname=current_database();
ROLLBACK;`;

function target(raw,isolated=false){
 need(typeof raw==='string'&&!/\s/u.test(raw),'INPUT');let u;
 try{u=new URL(raw);}catch{throw Error('FROZEN_PREFIX203_INPUT');}
 const p=[...u.searchParams.entries()],keys=p.map(([k])=>k);
 need(u.protocol==='postgresql:'&&u.hostname==='127.0.0.1'&&u.username&&(isolated?!u.password:!!u.password)&&u.pathname.length>1&&!u.hash&&
  new Set(keys).size===keys.length&&keys.every(k=>['schema','sslmode','connection_limit','pool_timeout','connect_timeout'].includes(k))&&
  u.searchParams.get('sslmode')==='require'&&(u.searchParams.get('schema')??'public')==='public','INPUT');
 const database=decodeURIComponent(u.pathname.slice(1)),user=decodeURIComponent(u.username);
 need(/^[a-z_][a-z0-9_]{0,62}$/u.test(database)&&/^[a-z_][a-z0-9_]{0,62}$/u.test(user),'INPUT');
 return {database,user,port:Number(u.port||5432),env:{PATH:'/usr/bin:/bin',LANG:'C',LC_ALL:'C',PGHOST:'127.0.0.1',PGPORT:u.port||'5432',
  PGDATABASE:database,PGUSER:user,PGPASSWORD:decodeURIComponent(u.password),PGSSLMODE:'require',PGCONNECT_TIMEOUT:'5'}};
}
function sourceRows(source){
 need(source&&isExactCurrentArchiveProfile(source.profile)&&source.profile.candidateSha===source.candidateSha&&
  source.profile.sealSha256===source.sourceSealSha256&&/^[a-f0-9]{40}$/u.test(source.candidateSha)&&
  hash(Buffer.from(JSON.stringify(source.profile.ledger)))===source.profile.ledgerSha256,'SOURCE');
 return source.profile.ledger;
}
function check(row,t,expected,count,isolation,source){
 const expectedLedger=isolation?.baseline?.syntheticExpenseMode==='recovery'
  ?require('./task16-backup-acl-baseline.cjs').syntheticRecoveryExpectedLedger(isolation.baseline,isolation.identity,source,count)
  :expected.slice(0,count);
 need(row&&row.database===t.database&&row.actor===t.user&&row.sessionActor===t.user&&row.actorOid===row.ownerOid&&
  typeof row.databaseOid==='string'&&typeof row.ownerOid==='string'&&typeof row.systemIdentifier==='string'&&
  typeof row.started==='string'&&row.port===t.port&&row.tls===true&&row.actorSafe===true&&Array.isArray(row.ledger)&&
  isDeepStrictEqual(row.ledger,expectedLedger),'LEDGER_OR_IDENTITY');
 const {ledger,...identity}=row;return identity;
}
function inspectTarget(t,isolation,resource){
 if(isolation){const out=(resource||require('./task16-backup-acl-baseline.cjs')).runBackupAclTargetSql(isolation.baseline,isolation.identity,'owner',sql);try{return JSON.parse(out);}catch{throw Error('FROZEN_PREFIX203_READ');}}
 const p=spawnSync('/usr/bin/psql',['-X','-qAt','-v','ON_ERROR_STOP=1'],{input:sql,encoding:'utf8',env:t.env,timeout:30000,maxBuffer:1024*1024});
 need(!p.error&&p.status===0&&typeof p.stdout==='string','READ');try{return JSON.parse(p.stdout);}catch{throw Error('FROZEN_PREFIX203_READ');}
}
function runPrefix({source,databaseUrl,beforeCount,targetCount,prismaUrl,isolation,fullRows}){
 need(isolation&&isolation.baseline&&isolation.identity,'ISOLATED_TARGET_PROOF_REQUIRED');
 const directFrozen=isolation.baseline.scope==='FROZEN_PEER_PREFIX_NOT_ADMISSION',frozen=directFrozen||isolation.baseline.scope==='FROZEN_BACKUP';
 const resource=directFrozen?require('./task16-production-archive-supervisor.cjs').frozenPeerPrefixResource(isolation.baseline,isolation.identity,source):require('./task16-backup-acl-baseline.cjs');
 resource.assertBackupAclTarget(isolation.baseline,isolation.identity);
 const fixed=sourceRows(source),rows=fullRows||fixed,t=target(databaseUrl,!frozen),root=__dirname;
 if(fullRows)need(isDeepStrictEqual(fullRows.slice(0,fixed.length),fixed),'SOURCE');
 need(Number.isInteger(beforeCount)&&Number.isInteger(targetCount)&&beforeCount<targetCount&&targetCount<=rows.length,'SOURCE');
 if(frozen)(directFrozen?resource.bindPrefixLedger:resource.bindFrozenAclPrefixLedger)(isolation.baseline,isolation.identity,rows.slice(0,beforeCount));
 const before=check(inspectTarget(t,isolation,resource),t,rows,beforeCount,isolation,source);
 const temp=fs.mkdtempSync(path.join(os.tmpdir(),'jg-frozen-prefix203-'));
 try{
  fs.chmodSync(temp,0o755);fs.mkdirSync(path.join(temp,'migrations'),{mode:0o755});fs.chmodSync(path.join(temp,'migrations'),0o755);
  const schema=fs.readFileSync(path.join(root,'schema.prisma'));need(hash(schema)==='d9edfcc928f927554673b9203d5bc6803464d15d05b498a28ccdd4e91b6a4210','SOURCE');
  fs.writeFileSync(path.join(temp,'schema.prisma'),schema,{mode:0o644});fs.chmodSync(path.join(temp,'schema.prisma'),0o644);
  const lock=fs.readFileSync(path.join(root,'migrations','migration_lock.toml'));
  need(hash(lock)==='693566b52c49db47a2b0901d12400aa3d710d13a49f4a2a154b80c0505ed737c','SOURCE');
  fs.writeFileSync(path.join(temp,'migrations','migration_lock.toml'),lock,{mode:0o644});fs.chmodSync(path.join(temp,'migrations','migration_lock.toml'),0o644);
  for(const item of rows.slice(0,targetCount)){
   need(/^\d{14}_[a-z0-9_]+$/u.test(item.name),'SOURCE');
   const src=path.join(root,'migrations',item.name,'migration.sql'),bytes=fs.readFileSync(src);
   need(hash(bytes)===item.sha256,'SOURCE');const dir=path.join(temp,'migrations',item.name);fs.mkdirSync(dir,{mode:0o755});fs.chmodSync(dir,0o755);
   fs.writeFileSync(path.join(dir,'migration.sql'),bytes,{mode:0o644});fs.chmodSync(path.join(dir,'migration.sql'),0o644);
  }
  if(frozen){
   const actual=directFrozen?isolation:resource.frozenArchiveIsolation(isolation.baseline,isolation.identity);
   require('./task16-production-archive-supervisor.cjs').frozenPeerPrefixResource(actual.baseline,actual.identity,source).bindPrefixStage(actual.baseline,actual.identity,temp);
  }
  try{resource.runBackupAclTargetPrisma(isolation.baseline,isolation.identity,temp,prismaUrl||databaseUrl);}
  catch{throw Error('FROZEN_PREFIX203_WRITE_UNKNOWN');}
  if(frozen)(directFrozen?resource.bindPrefixLedger:resource.bindFrozenAclPrefixLedger)(isolation.baseline,isolation.identity,rows.slice(0,targetCount));
  try{need(isDeepStrictEqual(check(inspectTarget(t,isolation,resource),t,rows,targetCount,isolation,source),before),'INSTANCE_CHANGED');}
  catch{throw Error('FROZEN_PREFIX203_WRITE_COMMITTED_READBACK_UNCONFIRMED');}
  return Object.freeze({status:`PREFIX${targetCount}_VERIFIED_NOT_ADMISSION`,sourceSha:source.candidateSha,executionAllowed:false});
 }finally{fs.rmSync(temp,{recursive:true,force:true});}
}
function releaseRows(source){
 const prefix=sourceRows(source),root=path.resolve(__dirname,'../../..');
 need(prefix.length===262&&typeof source.tree==='string'&&/^[a-f0-9]{40}$/u.test(source.tree),'SOURCE');
 const shardRows=require('./task16-backup-acl-baseline.cjs').voucherShardReleaseRows(source);
 if(shardRows){need(isDeepStrictEqual(shardRows.slice(0,262),prefix),'SOURCE');return shardRows;}
 function git(args){const p=spawnSync('/usr/bin/git',['-C',root,...args],{encoding:'utf8',timeout:30000,maxBuffer:4*1024*1024,env:{PATH:'/usr/bin:/bin',LANG:'C',LC_ALL:'C'}});
  need(!p.error&&p.status===0&&typeof p.stdout==='string','SOURCE');return p.stdout.trim();}
 need(git(['rev-parse','HEAD'])===source.candidateSha&&git(['rev-parse','HEAD^{tree}'])===source.tree&&
  git(['status','--porcelain=v1','--untracked-files=all'])==='','SOURCE');
 const dirs=fs.readdirSync(path.join(__dirname,'migrations'),{withFileTypes:true}),names=dirs.filter(d=>d.isDirectory()).map(d=>d.name).sort();
 need(names.length===354&&dirs.every(d=>d.isDirectory()&&/^\d{14}_[a-z0-9_]+$/u.test(d.name)||d.isFile()&&d.name==='migration_lock.toml'),'SOURCE');
 const paths=git(['ls-tree','-r','--name-only',source.candidateSha,'--','services/api/prisma/migrations']).split('\n').sort();
 const wanted=[...names.map(name=>`services/api/prisma/migrations/${name}/migration.sql`),'services/api/prisma/migrations/migration_lock.toml'].sort();
 need(isDeepStrictEqual(paths,wanted),'SOURCE');
 const rows=names.map(name=>{const dir=path.join(__dirname,'migrations',name),entries=fs.readdirSync(dir,{withFileTypes:true});
  need(entries.length===1&&entries[0].name==='migration.sql'&&entries[0].isFile(),'SOURCE');
  return {name,sha256:hash(fs.readFileSync(path.join(dir,'migration.sql'))),finished:true,rolledBack:false};});
 need(isDeepStrictEqual(rows.slice(0,262),prefix),'SOURCE');return rows;
}
function run197To203({source,databaseUrl,isolation}){
 const synthetic=isolation?.baseline?.scope==='SYNTHETIC_TEST_ONLY',frozen=isolation?.baseline?.scope==='FROZEN_PEER_PREFIX_NOT_ADMISSION';
 const resource=frozen?require('./task16-production-archive-supervisor.cjs').frozenPeerPrefixResource(isolation.baseline,isolation.identity,source):synthetic?require('./task16-backup-acl-baseline.cjs'):null;
 if(synthetic||frozen)resource.assertBackupAclTarget(isolation.baseline,isolation.identity);
 if(frozen)resource.bindPrefixLedger(isolation.baseline,isolation.identity,sourceRows(source).slice(0,197));
 const defaultAcl=synthetic||frozen?syntheticDefaultAcl(resource,isolation.baseline,isolation.identity):null;
 const result=runPrefix({source,databaseUrl,beforeCount:197,targetCount:203,isolation});
 if(synthetic||frozen){need(isDeepStrictEqual(syntheticDefaultAcl(resource,isolation.baseline,isolation.identity),defaultAcl),'QUALIFICATION');
  syntheticStartDefaults.set(isolation.baseline,Object.freeze({source,identity:isolation.identity,defaultAcl}));}
 return result;
}
function runAcl203Stage(resource,isolation,owner,admin,runMigration,stage){
 let attempted=false;
 try{
  resource.runBackupAclTargetSql(isolation.baseline,isolation.identity,'owner',owner.setup);
  attempted=true;resource.runBackupAclTargetSql(isolation.baseline,isolation.identity,'admin',admin.create);
  runMigration();
 }finally{if(attempted){
  if(isolation.baseline.scope==='FROZEN_PEER_PREFIX_NOT_ADMISSION')resource.reconcilePrefixLedger(isolation.baseline,isolation.identity,stage-1,stage);
  resource.runBackupAclTargetSql(isolation.baseline,isolation.identity,'admin',admin.drop);
 }}
 resource.runBackupAclTargetSql(isolation.baseline,isolation.identity,'owner',owner.cleanup);
}
function run203To213({source,databaseUrl,appName,earlyReceipt,isolation}){
 need(isolation&&isolation.baseline&&isolation.identity,'ISOLATED_TARGET_PROOF_REQUIRED');
 const frozen=isolation.baseline.scope==='FROZEN_PEER_PREFIX_NOT_ADMISSION';
 const resource=frozen?require('./task16-production-archive-supervisor.cjs').frozenPeerPrefixResource(isolation.baseline,isolation.identity,source):require('./task16-backup-acl-baseline.cjs');
 resource.assertBackupAclTarget(isolation.baseline,isolation.identity);
 const rows=sourceRows(source),t=target(databaseUrl,!frozen),q=require('./task16-frozen-qualification203.cjs');
 require('./task16-early-roles.cjs').assertEarlyRoles(earlyReceipt);
 need(earlyReceipt.sourceSha===source.candidateSha&&earlyReceipt.identity.database===t.database&&earlyReceipt.identity.ownerName===t.user&&
  earlyReceipt.identity.serverPort===t.port&&typeof appName==='string'&&/^[a-z_][a-z0-9_]{0,62}$/u.test(appName),'INPUT');
 const registry=rows.find(row=>row.name==='20261109100000_contract_direct_pending_input_v1');need(registry,'SOURCE');
 if(frozen)resource.bindPrefixLedger(isolation.baseline,isolation.identity,rows.slice(0,203));
 const before=check(inspectTarget(t,isolation,resource),t,rows,203,isolation,source),id=earlyReceipt.identity;
 need(before.databaseOid===id.databaseOid&&before.ownerOid===id.ownerOid&&before.systemIdentifier===id.systemIdentifier,'INSTANCE_CHANGED');
 const grants=fs.readFileSync(path.join(__dirname,'operating-ledger-v2-runtime-grants.sql'));
 need(hash(grants)==='5a764b177f8771f565bf2fb3e0d2f056998a6ebd5371b368e1981064afff5233','SOURCE');
 function psql(input,runtimeRole=false){try{return resource.runBackupAclTargetSql(isolation.baseline,isolation.identity,'owner',input,{runtimeRole});}
  catch{throw Error('FROZEN_PREFIX203_WRITE_UNKNOWN');}}
 // Parent must have run its stopped-service/backup guard. Every write below is
 // irreversible from this function's perspective and errors stop the sequence.
 // The synthetic 205 binding must capture the original routine ACL. The
 // archive protocol grants its executor later, after checking that preimage.
 if(!['SYNTHETIC_TEST_ONLY','FROZEN_PEER_PREFIX_NOT_ADMISSION'].includes(isolation.baseline.scope))psql(q.registryGrant203Sql(registry.sha256,earlyReceipt));
 need(isDeepStrictEqual(check(inspectTarget(t,isolation,resource),t,rows,203,isolation,source),before),'INSTANCE_CHANGED');
 need(appName===isolation.baseline.runtimeName,'INPUT');psql(grants.toString('utf8'),true);
 need(isDeepStrictEqual(check(inspectTarget(t,isolation,resource),t,rows,203,isolation,source),before),'INSTANCE_CHANGED');
 let closure;try{closure=q.validateQualification203(JSON.parse(psql(q.qualification203Sql(appName,earlyReceipt.identity.adminName))));}
 catch{throw Error('FROZEN_PREFIX203_QUALIFICATION_UNCONFIRMED');}
 const qualified=new URL(databaseUrl);
 qualified.searchParams.set('options',`-c app.contract_archive_v2_application_role_oid=${closure.appOid} -c app.contract_archive_v2_file_caller_oids=${JSON.stringify(closure.fileCallerOids)}`);
 if(isolation.baseline.scope==='SYNTHETIC_TEST_ONLY'||frozen){
  const input={source,baseline:isolation.baseline,identity:isolation.identity,earlyReceipt};
  const start=syntheticStartDefaults.get(isolation.baseline);need(start&&start.source===source&&isDeepStrictEqual(start.identity,isolation.identity),'QUALIFICATION');
  const defaultAcl=syntheticDefaultAcl(resource,isolation.baseline,isolation.identity);need(isDeepStrictEqual(defaultAcl,start.defaultAcl),'QUALIFICATION');
  let proof=q.issueSyntheticCaller203Proof(input);
  for(const stage of [204,205]){
   const schema='jg_acl203_'+randomBytes(12).toString('hex');
   const owner=(stage===204?q.renderSyntheticOwner204:q.renderSyntheticOwner205)(proof,{...input,schema});
   const admin=q.renderSyntheticEventAdmin203(proof,{...input,schema,functionHashes:owner.functionHashes});
   runAcl203Stage(resource,isolation,owner,admin,()=>runPrefix({source,databaseUrl,beforeCount:stage-1,targetCount:stage,prismaUrl:qualified.toString(),isolation}),stage);
   if(stage===204)proof=q.issueSyntheticCaller204Proof(proof,input);
  }
  const completed=runPrefix({source,databaseUrl,beforeCount:205,targetCount:213,prismaUrl:qualified.toString(),isolation});
  need(isDeepStrictEqual(syntheticDefaultAcl(resource,isolation.baseline,isolation.identity),defaultAcl),'QUALIFICATION');
  if(frozen)return completed;
  const syntheticAclProof=Object.freeze({});syntheticAclProofs.set(syntheticAclProof,Object.freeze({...input,defaultAcl}));
  return Object.freeze({...completed,syntheticAclProof});
 }
 return runPrefix({source,databaseUrl,beforeCount:203,targetCount:213,prismaUrl:qualified.toString(),isolation});
}
async function run213To262({source,databaseUrl,earlyReceipt,baseline,readerProof,dumpSha256,adminEnv,allowedBefore,syntheticAclProof,phaseGate}){
 const frozen=baseline?.scope==='FROZEN_BACKUP';
 if(frozen)need(typeof phaseGate==='function','INPUT');
 const rows=sourceRows(source),t=target(databaseUrl,!frozen),id=earlyReceipt?.identity;
 require('./task16-early-roles.cjs').assertEarlyRoles(earlyReceipt);
 const resource=require('./task16-backup-acl-baseline.cjs');resource.assertBackupAclBaseline(baseline,dumpSha256);resource.assertBackupAclTarget(baseline,id);
 resource.requireBackupReaderOid(readerProof,baseline,id);
 need(rows.length>=262&&['SYNTHETIC_TEST_ONLY','ONLINE_REHEARSAL_ONLY','FROZEN_BACKUP'].includes(baseline.scope)&&(frozen||/^(?:rehearsal|jg_task01_[a-f0-9]{32})$/u.test(t.database))&&
  id&&earlyReceipt.sourceSha===source.candidateSha&&id.database===t.database&&id.ownerName===t.user&&id.serverPort===t.port&&
  baseline.databaseOwnerName===id.ownerName&&(frozen||(adminEnv&&adminEnv.PGHOST==='127.0.0.1'&&adminEnv.PGPORT===String(t.port)&&
  adminEnv.PGDATABASE===t.database&&adminEnv.PGUSER===id.adminName&&['require','verify-ca','verify-full'].includes(adminEnv.PGSSLMODE))),'INPUT');
 const admin=frozen?{}:{PATH:'/usr/bin:/bin',LANG:'C',LC_ALL:'C',PGHOST:adminEnv.PGHOST,PGPORT:adminEnv.PGPORT,PGDATABASE:adminEnv.PGDATABASE,
  PGUSER:adminEnv.PGUSER,PGSSLMODE:adminEnv.PGSSLMODE,PGCONNECT_TIMEOUT:'5'};
 if(!frozen)for(const key of ['PGPASSWORD','PGSSLROOTCERT','PGSSLCERT','PGSSLKEY'])if(typeof adminEnv[key]==='string'&&adminEnv[key])admin[key]=adminEnv[key];
 const isolation={baseline,identity:id},before=check(inspectTarget(t,isolation),t,rows,213,isolation,source);
 const prior=baseline.scope==='SYNTHETIC_TEST_ONLY'?syntheticAclProofs.get(syntheticAclProof):null;
 if(baseline.scope==='SYNTHETIC_TEST_ONLY')need(prior&&prior.source===source&&prior.baseline===baseline&&prior.earlyReceipt===earlyReceipt&&isDeepStrictEqual(prior.identity,id)&&isDeepStrictEqual(syntheticDefaultAcl(resource,baseline,id),prior.defaultAcl),'QUALIFICATION');
 need(before.databaseOid===id.databaseOid&&before.ownerOid===id.ownerOid&&before.systemIdentifier===id.systemIdentifier,'INSTANCE_CHANGED');
 function psql(input,env,code){try{return resource.runBackupAclTargetSql(baseline,id,env===admin?'admin':'owner',input);}
  catch{throw Error('FROZEN_PREFIX203_'+code);}}
 const pending=`BEGIN READ ONLY; SELECT json_build_object('sha',encode(public.digest(convert_to(to_jsonb(p)::text,'UTF8'),'sha256'),'hex'),
 'appOid',p."applicationRoleOid"::text,'callers',p."fileCallerOids",'name',(SELECT rolname FROM pg_roles WHERE oid=p."applicationRoleOid"))
 FROM public.jg_contract_direct_pending_binding_v1 p WHERE p."protocolVersion"=1; ROLLBACK;`;
 let bound;try{bound=JSON.parse(psql(pending,t.env,'READ'));}catch{throw Error('FROZEN_PREFIX203_QUALIFICATION_UNCONFIRMED');}
 need(bound&&bound.name===baseline.runtimeName&&typeof bound.sha==='string'&&/^[a-f0-9]{64}$/u.test(bound.sha)&&
  typeof bound.appOid==='string'&&/^[1-9][0-9]*$/u.test(bound.appOid),'QUALIFICATION');
 bound.callers=normalizeCallerOids(bound.callers);
 const adminGuard=require('./task16-production-role-identity.cjs').renderProductionRoleIdentityGuard(id);
 const query=`BEGIN ISOLATION LEVEL SERIALIZABLE READ WRITE; ${adminGuard}
 SELECT json_build_object('namespaceOid',to_regnamespace('public')::oid::text,'app',(SELECT jsonb_build_object('oid',r.oid::text,'name',r.rolname,'login',r.rolcanlogin,'limit',r.rolconnlimit,'passwordAbsent',r.rolpassword IS NULL,'superuser',r.rolsuper,'inherit',r.rolinherit,'createRole',r.rolcreaterole,'createDb',r.rolcreatedb,'replication',r.rolreplication,'bypassRls',r.rolbypassrls,'memberships',(SELECT count(*) FROM pg_auth_members m WHERE m.member=r.oid OR m.roleid=r.oid),'createSchema',has_schema_privilege(r.oid,'public','CREATE')) FROM pg_authid r WHERE r.oid=${bound.appOid}::oid)); ROLLBACK;`;
 let observed;try{observed=JSON.parse(psql(query,admin,'READ'));}catch{throw Error('FROZEN_PREFIX203_QUALIFICATION_UNCONFIRMED');}
 const ports={read:async(_phase,sql)=>JSON.parse(psql(sql,admin,'READ')),write:async(_phase,sql)=>JSON.parse(psql(sql,admin,'WRITE_UNKNOWN'))};
 assertReleaseSource(source);
 const post=require('./task16-frozen-post213.cjs').renderFrozenPost213({source,earlyReceipt,baseline,readerProof,appName:baseline.runtimeName,appOid:bound.appOid,pendingSha:bound.sha});
 if(frozen)await phaseGate('post213');
 psql(post,t.env,'WRITE_UNKNOWN');need(isDeepStrictEqual(check(inspectTarget(t,isolation),t,rows,213,isolation,source),before),'INSTANCE_CHANGED');
 let syntheticWindow;
 if(prior){need(isDeepStrictEqual(syntheticDefaultAcl(resource,baseline,id),prior.defaultAcl),'QUALIFICATION');const proof=Object.freeze({});syntheticWindowProofs.set(proof,Object.freeze({source,baseline,identity:id,earlyReceipt,defaultAcl:prior.defaultAcl}));syntheticWindow=Object.freeze({proof,source,identity:id,earlyReceipt});}
 let priorWindows=allowedBefore;
 if(syntheticWindow||frozen){
  const bytes=fs.readFileSync(path.join(__dirname,'local-staged-tail-qualification.json'));
  need(hash(bytes)==='6d0a300adf93f237fbe87454b74aaca5d701494d7bf978d9c7102ef0684bb3fd','SOURCE');
  const matrix=JSON.parse(bytes.toString('utf8'));
  priorWindows=[215,218,221].map((stage,i)=>{
   const fixed=[215,218,221].filter(n=>n<stage).flatMap(n=>matrix.windows[n].eligible).map(key=>{
    const parts=key.split('/');need(parts.length===3,'SOURCE');return {name:parts[0],kind:'r',column:parts[1],privilege:parts[2]};});
   const all=[...allowedBefore[i],...fixed];return [...new Map(all.map(row=>[JSON.stringify([row.name,row.kind,row.column,row.privilege]),row])).values()];
  });
 }
 const tail=require('./local-staged-tail-qualification.cjs').createProductionTailQualification({source,earlyReceipt,baseline,dumpSha256,
  app:observed.app,appOid:bound.appOid,namespaceOid:observed.namespaceOid,fileCallerOids:bound.callers,allowedBefore:priorWindows,...(syntheticWindow?{syntheticWindow}: {})},ports);
 const qualified=new URL(databaseUrl);
 qualified.searchParams.set('options',`-c app.contract_archive_v2_application_role_oid=${bound.appOid} -c app.contract_archive_v2_file_caller_oids=${JSON.stringify(bound.callers)}`);
 for(const [from,to] of [[213,215],[215,218],[218,221]]){
  if(frozen)await phaseGate('window'+to);
  runPrefix({source,databaseUrl,beforeCount:from,targetCount:to,prismaUrl:qualified.toString(),isolation});
  await tail.qualify(to);
 }
 if(frozen)await phaseGate('prefix262-final');
 const result=runPrefix({source,databaseUrl,beforeCount:221,targetCount:262,prismaUrl:qualified.toString(),isolation});
 return syntheticWindow?Object.freeze({...result,syntheticWindow}):result;
}
async function run262ToTarget({source,databaseUrl,isolation,archiveResult,phaseGate}){
 need(isolation&&isolation.baseline&&isolation.identity,'ISOLATED_TARGET_PROOF_REQUIRED');
 const resource=require('./task16-backup-acl-baseline.cjs');resource.assertBackupAclTarget(isolation.baseline,isolation.identity);
 const frozen=isolation.baseline.scope==='FROZEN_BACKUP';
 if(frozen)need(typeof phaseGate==='function','INPUT');
 need(['ONLINE_REHEARSAL_ONLY','SYNTHETIC_TEST_ONLY','FROZEN_BACKUP'].includes(isolation.baseline.scope)&&archiveResult&&archiveResult.sourceSha===source.candidateSha,'INPUT');
 const rows=releaseRows(source),t=target(databaseUrl,!frozen),before=check(inspectTarget(t,isolation),t,rows,262,isolation,source);
 need(before.databaseOid===isolation.identity.databaseOid&&before.ownerOid===isolation.identity.ownerOid&&before.systemIdentifier===isolation.identity.systemIdentifier,'INSTANCE_CHANGED');
 const sql=`BEGIN READ ONLY; SELECT json_build_object('appOid',p."applicationRoleOid"::text,'callers',p."fileCallerOids",'name',(SELECT rolname FROM pg_roles WHERE oid=p."applicationRoleOid")) FROM public.jg_contract_direct_pending_binding_v1 p WHERE p."protocolVersion"=1; ROLLBACK;`;
 let bound;try{bound=JSON.parse(resource.runBackupAclTargetSql(isolation.baseline,isolation.identity,'owner',sql));}catch{throw Error('FROZEN_PREFIX203_QUALIFICATION_UNCONFIRMED');}
 need(bound&&bound.name===isolation.baseline.runtimeName&&typeof bound.appOid==='string'&&/^[1-9][0-9]*$/u.test(bound.appOid),'QUALIFICATION');
 bound.callers=normalizeCallerOids(bound.callers);
 const url=new URL(databaseUrl);url.searchParams.set('options',`-c app.contract_archive_v2_application_role_oid=${bound.appOid} -c app.contract_archive_v2_file_caller_oids=${JSON.stringify(bound.callers)}`);
 const tlsFile='services/api/prisma/registered-voucher-tls-admin.sql',repo=path.resolve(__dirname,'../../..');
 const tlsSource=spawnSync('/usr/bin/git',['-C',repo,'show',`${source.candidateSha}:${tlsFile}`],{encoding:'utf8',timeout:30000,maxBuffer:1024*1024,env:{PATH:'/usr/bin:/bin',LANG:'C',LC_ALL:'C'}});
 need(!tlsSource.error&&tlsSource.status===0&&typeof tlsSource.stdout==='string'&&tlsSource.stdout.length>0,'SOURCE');
 const tls=tlsSource.stdout;
 require('./task16-production-archive-supervisor.cjs').claimProductionArchiveResult(archiveResult,frozen?resource.frozenArchiveIsolation(isolation.baseline,isolation.identity):isolation);
 if(isolation.baseline.scope==='SYNTHETIC_TEST_ONLY'){
  if(isolation.baseline.syntheticExpenseMode==='recovery'){
   runPrefix({source,databaseUrl,beforeCount:262,targetCount:289,prismaUrl:url.toString(),isolation,fullRows:rows});
   await resource.verifySyntheticRecoveryOutside289(isolation.baseline,isolation.identity,source);
   runPrefix({source,databaseUrl,beforeCount:289,targetCount:332,prismaUrl:url.toString(),isolation,fullRows:rows});
  }else runPrefix({source,databaseUrl,beforeCount:262,targetCount:332,prismaUrl:url.toString(),isolation,fullRows:rows});
  resource.captureIssue413HistoricalCheckpoint(isolation.baseline,isolation.identity,332);
  runPrefix({source,databaseUrl,beforeCount:332,targetCount:333,prismaUrl:url.toString(),isolation,fullRows:rows});
  resource.captureIssue413HistoricalCheckpoint(isolation.baseline,isolation.identity,333);
  runPrefix({source,databaseUrl,beforeCount:333,targetCount:334,prismaUrl:url.toString(),isolation,fullRows:rows});
  resource.captureIssue413HistoricalCheckpoint(isolation.baseline,isolation.identity,334);
  resource.captureIssue413ExpenseCheckpoint(isolation.baseline,isolation.identity,334);
  runPrefix({source,databaseUrl,beforeCount:334,targetCount:341,prismaUrl:url.toString(),isolation,fullRows:rows});
  resource.captureIssue413ExpenseCheckpoint(isolation.baseline,isolation.identity,341);
  for(let count=342;count<=349;count++){
   runPrefix({source,databaseUrl,beforeCount:count-1,targetCount:count,prismaUrl:url.toString(),isolation,fullRows:rows});
   resource.captureIssue413ExpenseCheckpoint(isolation.baseline,isolation.identity,count);
  }
  runPrefix({source,databaseUrl,beforeCount:349,targetCount:350,prismaUrl:url.toString(),isolation,fullRows:rows});
  resource.captureIssue413SignedCheckpoint(isolation.baseline,isolation.identity);
  runPrefix({source,databaseUrl,beforeCount:350,targetCount:353,prismaUrl:url.toString(),isolation,fullRows:rows});
 }else runPrefix({source,databaseUrl,beforeCount:262,targetCount:353,prismaUrl:url.toString(),isolation,fullRows:rows});
 if(frozen)await phaseGate('voucher-tls');
 try{resource.runBackupAclTargetSql(isolation.baseline,isolation.identity,'admin',tls);}
 catch{throw Error('FROZEN_PREFIX203_WRITE_UNKNOWN');}
 if(frozen)await phaseGate('prefix354');
 return runPrefix({source,databaseUrl,beforeCount:353,targetCount:354,prismaUrl:url.toString(),isolation,fullRows:rows});
}
function assertReleaseSource(source){releaseRows(source);return true;}
function verifiedReleaseRows(source){return Object.freeze(releaseRows(source).map(row=>Object.freeze({...row})));}
module.exports=Object.freeze({assertReleaseSource,verifiedReleaseRows,run197To203,run203To213,run213To262,run262ToTarget,assertSyntheticWindowProof});
