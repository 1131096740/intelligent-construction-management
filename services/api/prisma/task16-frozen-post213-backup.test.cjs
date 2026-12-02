'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path'),{createHash}=require('node:crypto'),{runInThisContext}=require('node:vm'),{spawnSync}=require('node:child_process');
const sha=bytes=>createHash('sha256').update(bytes).digest('hex');
test('synthetic backup capability rejects whole-reader substitution and a file caller',()=>{
 const docker=['/usr/local/bin/docker','/usr/bin/docker'].find(fs.existsSync);assert.ok(docker);let cid,baseline,resource,runtimeCredentials;
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'jg-synthetic-reader-test-'));fs.chmodSync(dir,0o700);
 function run(args,input,encoding='utf8'){const p=spawnSync(docker,args,{input,encoding,timeout:60000,maxBuffer:16*1024*1024});assert.equal(p.status,0,'synthetic container operation');return p.stdout;}
 try{
  cid=run(['run','-d','--rm','--network','none','-e','POSTGRES_HOST_AUTH_METHOD=trust','postgres:16']).trim();
  let ready=false;for(let i=0;i<30;i++){if(spawnSync(docker,['exec',cid,'pg_isready','-q']).status===0){ready=true;break;}spawnSync('sleep',['1']);}assert.ok(ready);
  const psql=['exec','-i',cid,'psql','-X','-qAt','-v','ON_ERROR_STOP=1','-U','postgres','-d','postgres'];
  run(psql,'CREATE ROLE fixture_owner LOGIN NOINHERIT; CREATE ROLE fixture_app LOGIN NOINHERIT;\nCREATE DATABASE fixture OWNER fixture_owner;');
  const owner=['exec','-i',cid,'psql','-X','-qAt','-v','ON_ERROR_STOP=1','-U','fixture_owner','-d','fixture'];
  const names=['jg_contract_direct_review_retention_binding_v1','jg_contract_direct_archive_binding_v1','jg_contract_direct_archive_retention_binding_v1'];
  run(owner,names.map(n=>`CREATE TABLE public.${n}(id integer);`).join('\n')+'\nCREATE TABLE public.jg_contract_direct_pending_binding_v1("protocolVersion" integer,"fileCallerOids" oid[]); INSERT INTO public.jg_contract_direct_pending_binding_v1 VALUES(1,ARRAY[]::oid[]);');
  const dump=run(['exec',cid,'pg_dump','-U','postgres','-d','fixture','-Fc'],undefined,null);
  const globals=Buffer.from('CREATE ROLE postgres;\nCREATE ROLE fixture_owner LOGIN NOINHERIT;\nCREATE ROLE fixture_app LOGIN NOINHERIT;\n');
  const catalog=Buffer.from(JSON.stringify({owner:'fixture_owner',runtime:'fixture_app',apiRole:'fixture_app',runtimeExists:true,apiExists:true}));
  const files=[dump,globals,catalog].map((data,i)=>{const f=path.join(dir,String(i));fs.writeFileSync(f,data,{mode:0o600});return f;});
  const sourceSha='b'.repeat(40),proof=Object.freeze({}),expected={dumpSha256:sha(dump),globalsSha256:sha(globals),catalogSha256:sha(catalog),sourceSha};
  // This fixture has a deliberately small schema. Its injected proof issuer
  // exists only inside this test VM; the exported production module has none.
  const load=(name,req)=>{const filename=path.join(__dirname,name),m={exports:{}};runInThisContext(`(function(require,module,__dirname){${fs.readFileSync(filename,'utf8').replace('const synthetic=scope===\'SYNTHETIC_TEST_ONLY\' ? syntheticFixture.inspectSynthetic197(syntheticProof,{dumpSha256,globalsSha256,catalogSha256,sourceSha}) : null;', 'const synthetic=scope===\'SYNTHETIC_TEST_ONLY\' ? require(\'./task16-synthetic197.cjs\').inspectSynthetic197(syntheticProof,{dumpSha256,globalsSha256,catalogSha256,sourceSha}) : null;')}\n})`,{filename})(req,m,__dirname);return m.exports;};
  resource=load('task16-backup-acl-baseline.cjs',name=>name==='./task16-synthetic197.cjs'?{inspectSynthetic197:(p,tuple)=>{assert.equal(p,proof);assert.deepEqual(tuple,expected);return {sourceSha};}}:name==='./task16-current259-role-provision.cjs'?{takeProductionRoleCredentials:()=>runtimeCredentials}:require(name));
  const early=load('task16-early-roles.cjs',name=>name==='./task16-backup-acl-baseline.cjs'?resource:require(name));
  baseline=resource.createBackupAclBaseline({dumpPath:files[0],globalsPath:files[1],catalogPath:files[2],...expected,scope:'SYNTHETIC_TEST_ONLY',syntheticProof:proof,retainTarget:true});
  const identity=resource.getBackupAclTargetIdentity(baseline);
  const earlyReceipt=early.createEarlyRoles({identity,sourceSha,isolation:{baseline,identity}}),readerProof=resource.createSyntheticBackupReader(baseline,identity);
  const ledger=Array.from({length:259},(_,i)=>({name:String(20260000000000+i)+'_fixture',sha256:'a'.repeat(64),finished:true,rolledBack:false}));
  const seal='c'.repeat(64),source={candidateSha:sourceSha,sourceSealSha256:seal,profile:{candidateSha:sourceSha,sealSha256:seal,ledger,ledgerSha256:sha(JSON.stringify(ledger))}};
  const fakeRequire=name=>name==='./task16-current259-profile.cjs'?{isExactCurrentArchiveProfile:()=>true}:name==='./task16-backup-acl-baseline.cjs'?resource:name==='./task16-early-roles.cjs'?early:require(name);
  const filename=path.join(__dirname,'task16-frozen-post213.cjs'),module={exports:{}};runInThisContext(`(function(require,module,__dirname){${fs.readFileSync(filename,'utf8').replace('const synthetic=scope===\'SYNTHETIC_TEST_ONLY\' ? syntheticFixture.inspectSynthetic197(syntheticProof,{dumpSha256,globalsSha256,catalogSha256,sourceSha}) : null;', 'const synthetic=scope===\'SYNTHETIC_TEST_ONLY\' ? require(\'./task16-synthetic197.cjs\').inspectSynthetic197(syntheticProof,{dumpSha256,globalsSha256,catalogSha256,sourceSha}) : null;')}\n})`,{filename})(fakeRequire,module,__dirname);
  const sql=module.exports.renderFrozenPost213({source,earlyReceipt,baseline,readerProof,appName:'fixture_app',pendingSha:'d'.repeat(64)});
  const match=sql.match(/LOCK TABLE public\.jg_contract_direct_review_retention_binding_v1[\s\S]*?END \$backup_reader\$;/u);assert.ok(match);
  const execute=text=>resource.runBackupAclTargetSql(baseline,identity,'owner',`BEGIN; ${text} ROLLBACK;`);
  execute(match[0]);
  assert.throws(()=>module.exports.renderFrozenPost213({source,earlyReceipt,baseline,readerProof:{},appName:'fixture_app',pendingSha:'d'.repeat(64)}),/PROOF/u);
  const admin=text=>resource.runBackupAclTargetSql(baseline,identity,'admin',text);
  const loop=(verb,role)=>`DO $x$ DECLARE r name; t text; BEGIN SELECT rolname INTO STRICT r FROM pg_roles WHERE rolname LIKE 'jg_synthetic_backup_%'; FOREACH t IN ARRAY ARRAY[${names.map(n=>`'public.${n}'`).join(',')}] LOOP EXECUTE format('${verb} SELECT ON TABLE %s ${verb==='GRANT'?'TO':'FROM'} %I',t,${role}); END LOOP; END $x$;`;
  admin(loop('REVOKE','r')+` CREATE ROLE fixture_impostor LOGIN NOINHERIT; GRANT SELECT ON ${names.map(n=>'public.'+n).join(',')} TO fixture_impostor;`);
  assert.throws(()=>execute(match[0]),/TARGET_SQL_UNKNOWN/u);
  resource.enableSyntheticOwnerScram(baseline,identity);
  assert.equal(resource.runBackupAclTargetSql(baseline,identity,'owner','SELECT 1;').trim(),'1');
  assert.throws(()=>resource.enableSyntheticOwnerScram(baseline,identity),/SYNTHETIC_TARGET/u);
  admin(`REVOKE SELECT ON ${names.map(n=>'public.'+n).join(',')} FROM fixture_impostor;`+loop('GRANT','r'));
  admin(`UPDATE public.jg_contract_direct_pending_binding_v1 SET "fileCallerOids"=ARRAY[(SELECT oid FROM pg_roles WHERE rolname LIKE 'jg_synthetic_backup_%')];`);
  assert.throws(()=>execute(match[0]),/TARGET_SQL_UNKNOWN/u);
  runtimeCredentials=early.claimEarlyRoles(earlyReceipt).secrets;
  resource.bindSyntheticRuntimeScram(baseline,identity,{sourceSha,databaseIdentity:{...identity},roles:earlyReceipt.roles});
  assert.throws(()=>resource.bindSyntheticRuntimeScram(baseline,identity,{sourceSha,databaseIdentity:{...identity},roles:earlyReceipt.roles}),/SYNTHETIC_TARGET/u);
 }finally{if(baseline)resource.closeBackupAclTarget(baseline);if(cid)spawnSync(docker,['stop',cid],{timeout:30000});fs.rmSync(dir,{recursive:true,force:true});}
});
