'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {renderProductionIdentityWitness,productionWitnessMismatchSql,productionWitnessCleanupSql}=require('./task16-production-identity-witness.cjs');

test('peer installation witnesses cover the two address guards without changing runtime TLS',()=>{
 const fs=require('node:fs'),path=require('node:path');
 const files=['20261111096000_contract_direct_outside_operating_basis_bridge_v2','20261111120000_contract_direct_upward_closure_source_v2'];
 for(const name of files){const sql=fs.readFileSync(path.join(__dirname,'migrations',name,'migration.sql'),'utf8');
  assert.match(sql,/(?:pg_catalog\.)?inet_client_addr\(\) IS NULL AND jg_verified_install_tls IS DISTINCT FROM TRUE/u);
  assert.match(sql,/inet_client_addr\(\) IS NULL\s+OR (?:pg_catalog\.)?current_setting\('session_replication_role'\)/u);
 }
});

const spec=()=>({ownerName:'production_owner',ownerOid:'16384',databaseOid:'16385',systemIdentifier:'1234567890123',adminOid:'10',roles:[
 {name:'application',oid:'16386',login:true,limit:-1,password:'absent',xmin:null}
]});

test('production witness binds database, owner, cluster and private helper identities',()=>{
 const sql=renderProductionIdentityWitness(spec());
 assert.match(sql,/datdba=16384::oid/u);
 assert.match(sql,/oid=16385::oid AND datname=current_database/u);
 assert.match(sql,/current_user::regrole::oid<>10::oid/u);
 assert.match(sql,/COALESCE\(\(EXISTS\(SELECT 1 FROM pg_stat_ssl[\s\S]*admin_oid FROM pg_temp\.jg_expected_identity\)=10::oid[\s\S]*inet_client_addr\(\) IS NULL[\s\S]*system_user='peer:'/u);
 assert.match(sql,/REVOKE ALL ON pg_temp\.jg_expected_identity FROM PUBLIC/u);
 assert.match(sql,/CREATE OR REPLACE FUNCTION pg_temp\.jg_session_backend_start\(\) RETURNS text LANGUAGE sql STABLE SECURITY DEFINER/u);
 assert.match(sql,/WHERE a\.pid=pg_backend_pid\(\) AND session_user::regrole::oid=\(SELECT datdba/u);
 assert.match(productionWitnessMismatchSql('10','16384'),/jg_session_backend_start\(\).*p\.prorettype='text'::regtype.*encode\(sha256/u);
 assert.match(productionWitnessCleanupSql('10','16384'),/DROP FUNCTION[^;]*jg_session_backend_start\(\)/u);
 assert.doesNotMatch(sql,/GRANT .*jg_expected_identity/u);
 assert.match(productionWitnessMismatchSql('10','16384'),/p\.pronamespace=pg_my_temp_schema\(\).*p\.proowner=10::oid AND r\.rolsuper.*p\.prosecdef/u);
 assert.match(renderProductionIdentityWitness({...spec(),readback:true}),/ON COMMIT PRESERVE ROWS/u);
 assert.match(productionWitnessCleanupSql('10','16384'),/current_user::regrole::oid<>10::oid/u);
});

test('production witness rejects unsafe role descriptors and identity values',()=>{
 for(const change of [
  x=>{x.ownerOid='10; SELECT 1';},x=>{x.adminOid=x.ownerOid;},x=>{x.roles[0].name='bad name';},
  x=>{x.roles[0].password='secret';},x=>{x.roles.push({...x.roles[0]});},x=>{x.roles[0].extra=true;}
 ]) { const value=spec();change(value);assert.throws(()=>renderProductionIdentityWitness(value),/TASK16_PRODUCTION_IDENTITY_WITNESS/u); }
});

test('registered voucher installer limits peer to the administrator guard and keeps runtime TLS',()=>{
 const fs=require('node:fs'),path=require('node:path');
 const sql=fs.readFileSync(path.join(__dirname,'registered-voucher-tls-admin.sql'),'utf8');
 const preimage=sql.split('DO $install_tls$')[0];
 assert.match(preimage,/current_user::regrole::oid<>10[\s\S]*NOT COALESCE[\s\S]*inet_client_addr\(\) IS NULL[\s\S]*system_user='peer:'\|\|current_user/u);
 const body=sql.split('$tls$')[1];assert.ok(body);assert.match(body,/pg_stat_ssl[\s\S]*ssl/u);assert.doesNotMatch(body,/system_user|peer:/u);
});

test('253 pins the actual 246 installer before and after its two exact rewrites',()=>{
 const fs=require('node:fs'),path=require('node:path'),{createHash}=require('node:crypto');
 const root=path.join(__dirname,'migrations'),names=fs.readdirSync(root).filter(n=>/^\d{14}_/u.test(n)).sort();
 const source=fs.readFileSync(path.join(root,names[245],'migration.sql'),'utf8'),migration=fs.readFileSync(path.join(root,names[252],'migration.sql'),'utf8');
 const match=source.match(/CREATE\s+(?:OR\s+REPLACE\s+)?FUNCTION\s+[^\s(]*jg_install_direct_outside_runtime_tls_v2[^$]*\$([A-Za-z_][A-Za-z_0-9]*)\$([\s\S]*?)\$\1\$/iu);
 assert.ok(match);let body=match[2];const digest=value=>createHash('sha256').update(value).digest('hex');
 assert.ok(migration.includes(digest(body)));
 for(const [before,after] of [['469a0638a339626b8d2ca710c7b541e984063d1915c1267c4b0fba4826b6f555','3e0ef5c3c539a573c86cbf0a50d20cc2a88f8641b7825ca2ff91ee7b21a0bc36'],['143a343765785198800cf359321d8a9689fdd18e22194cbe8f94fbfa56205fd4','7196f97ce11149792f50642a0800045f9d123229ca82ec05298ace226ba28400']]){
  assert.equal(body.split(before).length,2);body=body.replace(before,after);
 }
 assert.ok(migration.includes(digest(body)));
 const archive=fs.readFileSync(path.join(__dirname,'task16-current259-archive-install.cjs'),'utf8');
 const candidate=archive.split('const CANDIDATE_INSTALLER_BODIES=Object.freeze({')[1].split('});')[0];
 assert.ok(candidate.includes(`'jg_install_direct_outside_runtime_tls_v2':'${digest(body)}'`));
 assert.ok(archive.includes('a6d9ae6409482eb52cf6d611558436b8bdeeb580a06f56fd6b6f0e03afa8a54f'));
});

test('production seven-delta proof binds the observed owner OID',()=>{
 const {schema205SevenDeltaSql}=require('./task16-schema205-scope.cjs');
 assert.match(schema205SevenDeltaSql('16384'),/p\.proowner=16384::oid/u);
 assert.match(schema205SevenDeltaSql(),/rolname='jg_task01_owner'/u);
 assert.throws(()=>schema205SevenDeltaSql('10; SELECT 1'),/TASK16_SCHEMA205_OWNER/u);
});
test('tail witness exposes only the pinned app attributes and role digest to the owner',()=>{
 const witness=require('./task16-production-identity-witness.cjs');
 const sql=witness.renderProductionTailWitness(spec(),'16386');
 assert.match(sql,/r\.oid=16386::oid AND session_user::regrole::oid=16384::oid/u);
 assert.match(sql,/REVOKE ALL ON FUNCTION pg_temp\.jg_tail_app\(\),pg_temp\.jg_tail_role_digest\(\),pg_temp\.jg_tail_backend_start\(\) FROM PUBLIC/u);
 assert.match(sql,/WHERE a\.pid=pg_backend_pid\(\) AND session_user::regrole::oid=16384::oid/u);
 assert.match(witness.productionTailWitnessMismatchSql('10','16384','16386'),/jg_tail_backend_start\(\).*encode\(sha256/u);
 assert.match(witness.productionTailWitnessMismatchSql('10','16384','16386'),/jg_tail_app\(\).*p\.proowner=10::oid/u);
 assert.match(witness.productionTailWitnessCleanupSql('10','16384','16386'),/DROP FUNCTION pg_temp\.jg_tail_app\(\),pg_temp\.jg_tail_role_digest\(\),pg_temp\.jg_tail_backend_start\(\)/u);
 assert.throws(()=>witness.renderProductionTailWitness(spec(),'16384'),/TASK16_PRODUCTION_IDENTITY_WITNESS/u);
});
test('candidate owner installers embed the restricted witness and admin change is limited to transport',()=>{
 const fs=require('node:fs'),path=require('node:path'),{createHash}=require('node:crypto');
 const root=path.join(__dirname,'migrations'),names=fs.readdirSync(root).filter(name=>/^\d{14}_/u.test(name)).sort();
 const fallback=require('./task16-production-identity-witness.cjs').installTlsWitnessFallbackSql();
 for(const index of [241,243,244,245,247,249,250,251,252,255,256,259]){
  const sql=fs.readFileSync(path.join(root,names[index-1],'migration.sql'),'utf8');
  assert.equal(sql.split(fallback).length,2,`candidate installer ${index}`);
  assert.match(sql,/jg_verified_install_tls BOOLEAN := FALSE/u);
  assert.match(sql,/jg_verified_install_tls IS DISTINCT FROM TRUE/u);
 }
 const admin=fs.readFileSync(path.join(root,names[245],'migration.sql'),'utf8');
 const replacement="NOT COALESCE((EXISTS(SELECT 1 FROM pg_catalog.pg_stat_ssl s WHERE s.pid=pg_catalog.pg_backend_pid() AND s.ssl IS TRUE)\n      OR (current_user::regrole::oid=10 AND pg_catalog.inet_client_addr() IS NULL\n        AND pg_catalog.inet_server_addr() IS NULL AND system_user='peer:'||current_user)),false)";
 const original='NOT EXISTS(SELECT 1 FROM pg_catalog.pg_stat_ssl s WHERE s.pid=pg_catalog.pg_backend_pid() AND s.ssl IS TRUE)';
 assert.equal(admin.split(replacement).length,2);
 assert.equal(createHash('sha256').update(admin.replace(replacement,original)).digest('hex'),'0d078f8acd48ebf4058dc637ed5e093c247a3df4e3bab655d39d7fc867b3b47b');
});
test('candidate profile and installer digests bind the corrected migrations without changing historical profiles',()=>{
 const fs=require('node:fs'),path=require('node:path'),{createHash}=require('node:crypto');
 const p=require('./task16-current259-profile.cjs'),root=path.join(__dirname,'migrations'),names=fs.readdirSync(root).filter(name=>/^\d{14}_/u.test(name)).sort();
 const sha=bytes=>createHash('sha256').update(bytes).digest('hex');
 const migrations=names.slice(0,262).map(name=>({path:`services/api/prisma/migrations/${name}/migration.sql`,sha256:sha(fs.readFileSync(path.join(root,name,'migration.sql')))}));
 const input={candidateSha:'a'.repeat(40),sealSha256:'b'.repeat(64),schemaSha256:'60386e4f3c54ee25461e8a3814e7254f8d4f5695eb58a805486485cb1cc788e4',migrations};
 const result=p.qualifyCurrent259Source(input);assert.equal(result.profile,p.CANDIDATE_PROFILE);assert.equal(p.isExactCurrentArchiveProfile(result),true);
 const changed=migrations.map(item=>({...item}));changed[240].sha256='0'.repeat(64);assert.throws(()=>p.qualifyCurrent259Source({...input,migrations:changed}),/TASK16_CURRENT259_SOURCE/u);
 const archive=fs.readFileSync(path.join(__dirname,'task16-current259-archive-install.cjs'),'utf8');
 const block=archive.split('const CANDIDATE_INSTALLER_BODIES=Object.freeze({')[1].split('});')[0];
 for(const index of [241,243,244,245,247,249,250,251,252,255,256,259]){
  const sql=fs.readFileSync(path.join(root,names[index-1],'migration.sql'),'utf8');
  const found=[...sql.matchAll(/CREATE\s+(?:OR\s+REPLACE\s+)?FUNCTION\s+([^\s(]*jg_install[^\s(]*)[\s\S]*?\$([A-Za-z_][A-Za-z_0-9]*)\$([\s\S]*?)\$\2\$/giu)].filter(item=>item[3].includes('jg_verified_install_tls'));
  assert.equal(found.length,1);const name=found[0][1].replace('public.','');assert.ok(block.includes(`'${name}':'${sha(found[0][3])}'`));
 }
});
test('candidate catalog verifies both schema identities and grants no execution authority',()=>{
 const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),vm=require('node:vm'),cp=require('node:child_process');
 const dir=__dirname,filename=path.join(dir,'task16-current259-catalog.cjs'),module={exports:{}},sha=x=>crypto.createHash('sha256').update(x).digest('hex');
 const names=fs.readdirSync(path.join(dir,'migrations')).filter(x=>/^\d{14}_/u.test(x)).sort().slice(0,262);
 const migrations=names.map(name=>({path:`services/api/prisma/migrations/${name}/migration.sql`,sha256:sha(fs.readFileSync(path.join(dir,'migrations',name,'migration.sql')))}));
 const source={candidateSha:'a'.repeat(40),sealSha256:'b'.repeat(64),schemaSha256:'60386e4f3c54ee25461e8a3814e7254f8d4f5695eb58a805486485cb1cc788e4',migrations};
 const baseline={scope:'SYNTHETIC_TEST_ONLY',syntheticSourceSha:source.candidateSha},identity={},isolation={baseline,identity};
 const historical=cp.execFileSync('git',['cat-file','blob','f19b0fa4cf99e0871b642f845c267c7850958041']),current=fs.readFileSync(path.join(dir,'schema.prisma'));
 let mode='valid';
 const fake=name=>name==='./task16-backup-acl-baseline.cjs'?{
  assertBackupAclTarget:(b,i)=>{assert.equal(b,baseline);assert.equal(i,identity);},
  voucherShardHistoricalRoot:()=>undefined,
 }:
  name==='node:child_process'?{spawnSync:(_bin,args)=>({status:0,stdout:args.includes('cat-file')?(mode==='historical_drift'?Buffer.from('changed'):historical):(mode==='candidate_drift'?Buffer.from('changed'):current)})}:require(name);
 vm.runInThisContext(`(function(require,module,__dirname){${fs.readFileSync(filename,'utf8')}\n})`,{filename})(fake,module,dir);
 assert.equal(module.exports.loadCurrent259CatalogMaterial(source,undefined,isolation).executionAllowed,false);
 mode='candidate_drift';assert.throws(()=>module.exports.loadCurrent259CatalogMaterial(source,undefined,isolation),/TASK16_CURRENT259_CATALOG/u);
 mode='historical_drift';assert.throws(()=>module.exports.loadCurrent259CatalogMaterial(source,undefined,isolation),/TASK16_CURRENT259_CATALOG/u);
 mode='valid';assert.throws(()=>module.exports.loadCurrent259CatalogMaterial(source,undefined,{baseline:{...baseline},identity}));
 assert.throws(()=>module.exports.loadCurrent259CatalogMaterial(source,undefined,{baseline:{...baseline,scope:'ONLINE_REHEARSAL_ONLY'},identity}));
 const catalog=module.exports.loadCurrent259CatalogMaterial(source);
 assert.equal(catalog.executionAllowed,false);
 assert.equal(catalog.nativeAdmission,false);
 mode='candidate_drift';assert.throws(()=>module.exports.loadCurrent259CatalogMaterial(source),/TASK16_CURRENT259_CATALOG/u);
});
test('candidate rewrite binds the live migration and the fixed historical splice independently',()=>{
 const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),vm=require('node:vm'),cp=require('node:child_process');
 const dir=__dirname,filename=path.join(dir,'task16-current259-seven-install.cjs'),source=fs.readFileSync(filename,'utf8');
 const root=path.join(dir,'migrations'),names=fs.readdirSync(root).filter(x=>/^\d{14}_/u.test(x)).sort().slice(0,262);
 const hash=x=>crypto.createHash('sha256').update(x).digest('hex'),ledger=names.map(name=>({name,sha256:hash(fs.readFileSync(path.join(root,name,'migration.sql'))),finished:true,rolledBack:false}));
 const {functionProofs}=JSON.parse(fs.readFileSync(path.join(dir,'task16-registered-access.json'),'utf8'));
 const changed=functionProofs.filter(row=>/^public\.(guard_inter_entity_relationship_|"(?:validateOperating(?:Fact|ImpactEntry)References|jg_registered_fund_immutable))/u.test(row.signature));
 const file='20261111082000_contract_direct_outside_operating_reference_clock_v2';let mode='valid';
 const fake=name=>name==='node:child_process'?{...cp,spawnSync:(...args)=>{const p=cp.spawnSync(...args);return mode==='historical_drift'&&p.status===0?{...p,stdout:Buffer.from('changed')}:p;}}:
  name==='node:fs'?{...fs,readFileSync:(filePath,...args)=>mode==='candidate_drift'&&String(filePath).includes(file)?Buffer.from('changed'):fs.readFileSync(filePath,...args)}:require(name);
 const module={exports:{}};vm.runInThisContext(`(function(require,module,__dirname){${source}\nmodule.exports={...module.exports,currentRewriteBodies};})`,{filename})(fake,module,dir);
 assert.doesNotThrow(()=>module.exports.currentRewriteBodies(ledger,changed,true));
 mode='candidate_drift';assert.throws(()=>module.exports.currentRewriteBodies(ledger,changed,true),/ROUTINE_SOURCE/u);
 mode='historical_drift';assert.throws(()=>module.exports.currentRewriteBodies(ledger,changed,true),/ROUTINE_SOURCE/u);
 mode='valid';const bad=ledger.map(row=>({...row}));bad.find(row=>row.name===file).sha256='0'.repeat(64);
 assert.throws(()=>module.exports.currentRewriteBodies(bad,changed,true),/ROUTINE_SOURCE/u);
});
test('candidate upward recipe pins the actual installer and its 261 successors',()=>{
 const fs=require('node:fs'),path=require('node:path'),{createHash}=require('node:crypto');
 const read=name=>fs.readFileSync(path.join(__dirname,'migrations',name,'migration.sql'),'utf8');
 const sql=read('20261111120000_contract_direct_upward_closure_source_v2');
 const forward=read('20261111140000_contract_direct_upward_retention_acl_source_v3');
 const hash=text=>createHash('sha256').update(text).digest('hex');
 const body=name=>{const match=sql.match(new RegExp(`CREATE FUNCTION public\\.${name}\\s*\\([\\s\\S]*?\\bAS\\s+(\\$\\w+\\$)([\\s\\S]*?)\\1\\s*;`,'i'));assert.ok(match);return match[2];};
 const installer=body('jg_install_contract_direct_upward_v2'),recipe=body('jg_upward_archive_recipe_v2');
 const entries=JSON.parse(recipe.match(/\$recipe_json\$([\s\S]*?)\$recipe_json\$/u)[1]);
 assert.equal(entries.find(row=>row.signature==='public.jg_install_contract_direct_upward_v2(TEXT,TEXT,TEXT,UUID)').sha256,hash(installer));
 const before='cbabcde24a8a4b272cf41ddc82705803776bc94d47c560e4dc731ef91cb19fb6',after='ffe41b8fd0fabf65e106eff42c983fa15e6d2f11e123b48503f774805fa4ba88';
 assert.equal(recipe.split(before).length,2);const nextRecipe=recipe.replace(before,after);
 const checker=body('jg_require_contract_direct_upward_source_v2');assert.equal(checker.split(hash(recipe)).length,2);
 const nextChecker=checker.replace(hash(recipe),hash(nextRecipe));
 for(const digest of [hash(recipe),hash(nextRecipe),hash(checker),hash(nextChecker)])assert.ok(forward.includes(digest));
 assert.notEqual(hash(installer+' '),entries.find(row=>row.signature==='public.jg_install_contract_direct_upward_v2(TEXT,TEXT,TEXT,UUID)').sha256);
});
test('payment candidate pins both predecessor and replacement reader bodies',()=>{
 const fs=require('node:fs'),path=require('node:path'),{createHash}=require('node:crypto');
 const read=name=>fs.readFileSync(path.join(__dirname,'migrations',name,'migration.sql'),'utf8');
 const sql=read('20261130010000_registered_payment_voucher_runtime_v2'),forward=read('20261129001000_contract_upward_archive_verifier_pin_forward');
 const hash=text=>createHash('sha256').update(text).digest('hex');
 const body=name=>{const match=sql.match(new RegExp(`CREATE OR REPLACE FUNCTION public\\.${name}\\s*\\([\\s\\S]*?\\bAS\\s+(\\$\\w+\\$)([\\s\\S]*?)\\1\\s*;`,'i'));assert.ok(match);return match[2];};
 const checker=body('jg_require_contract_direct_upward_source_v2'),projection=body('jg_upward_archive_catalog_projection_v2'),admission=body('jg_upward_direct_archive_admission_v1');
 assert.ok(projection.includes(hash(checker)));assert.ok(admission.includes(hash(projection)));
 const pinsSource=fs.readFileSync(path.join(__dirname,'../src/contract/contract-upward-direct-source-pins.ts'),'utf8');
 assert.ok(pinsSource.includes(`UPWARD_PAYMENT_VOUCHER_PROJECTION_SHA256 = "${hash(projection)}"`));
 assert.ok(pinsSource.includes(`UPWARD_PAYMENT_VOUCHER_ADMISSION_SHA256 = "${hash(admission)}"`));
 const pins=[...forward.matchAll(/\('public\.jg_upward_(?:archive_catalog_projection_v2|direct_archive_admission_v1)\(\)',(?:true|false),\s*'[a-f0-9]{64}',\s*'([a-f0-9]{64})'/gu)].map(match=>match[1]);
 assert.equal(pins.length,2);for(const pin of pins)assert.ok(sql.includes(pin));
 const original=read('20261111120000_contract_direct_upward_closure_source_v2');
 const sourceBody=name=>{const match=original.match(new RegExp(`CREATE FUNCTION public\\.${name}\\s*\\([\\s\\S]*?\\bAS\\s+(\\$\\w+\\$)([\\s\\S]*?)\\1\\s*;`,'i'));assert.ok(match);return match[2];};
 const sourceChecker=sourceBody('jg_require_contract_direct_upward_source_v2'),sourceProjection=sourceBody('jg_upward_archive_catalog_projection_v2'),sourceAdmission=sourceBody('jg_upward_direct_archive_admission_v1');
 const finalCore='cba2d8861a71bc7052083220abf2b99324873b76c4dccd6f0e5e06fccd66bdd4';
 assert.equal(sourceProjection.split(hash(sourceChecker)).length,2);
 const finalProjection=sourceProjection.replace(hash(sourceChecker),finalCore);
 assert.equal(sourceAdmission.split(hash(sourceProjection)).length,2);
 const finalAdmission=sourceAdmission.replace(hash(sourceProjection),hash(finalProjection));
 assert.deepEqual(pins,[hash(finalProjection),hash(finalAdmission)]);
 assert.ok(!projection.includes(hash(checker+' ')));
});
test('outside archive temporary verifier binds the exact historical and candidate transforms',()=>{
 const fs=require('node:fs'),path=require('node:path'),{createHash}=require('node:crypto');
 const read=name=>fs.readFileSync(path.join(__dirname,name),'utf8'),hash=s=>createHash('sha256').update(s).digest('hex');
 const migration=read('migrations/20261118220000_contract_outside_archive_check_execute/migration.sql');
 const extract=(s,name)=>{const m=s.match(new RegExp(`CREATE FUNCTION public\\.${name}\\s*\\([\\s\\S]*?\\bAS\\s+(\\$\\w+\\$)([\\s\\S]*?)\\1\\s*;`,'i'));assert.ok(m);return m[2];};
 const tag=name=>{const m=migration.match(new RegExp(`\\$${name}\\$([\\s\\S]*?)\\$${name}\\$`));assert.ok(m);return m[1];};
 const replace=(text,before,after)=>{assert.equal(text.split(before).length,2);return text.replace(before,after);};
 const qualified=sql=>replace(sql,tag('guard_before'),tag('guard_after')+tag('voucher')+')'+tag('coherence'));
 const historical=extract(read('testdata/historical-upward-closure-259.sql.txt'),'jg_require_contract_direct_upward_source_v2');
 const candidate=extract(read('migrations/20261111120000_contract_direct_upward_closure_source_v2/migration.sql'),'jg_require_contract_direct_upward_source_v2');
 const old=replace(historical,'70cfbea26f01c95b0e4a7b5674829aae767718bad7513ba69a496b55fb4eb9c2','142d3ae6b930e932042990a9b31f5ab841beff1f2d84f1517e3c05a0ed28a17f');
 const current=replace(candidate,'c93a8b4f187321350a33db13cf0fa2a04e2d3fe02c0600d5d64820f370f18bd2','d14997577ec68a22102580e5b6a7e442946189184f822105068d252893ab0500');
 assert.equal(hash(qualified(old)),'da949989b3b4d7b0740841f406747758a20a6e3a21fc3b21511f059d31163584');
 assert.ok(migration.includes(`'${hash(qualified(current))}'`));assert.notEqual(hash(qualified(current)+' '),hash(qualified(current)));
});

test('historical profile pins exact HEAD ledgers separately from candidate',()=>{
 const fs=require('node:fs'),path=require('node:path'),cp=require('node:child_process'),{createHash}=require('node:crypto');
 const root=path.resolve(__dirname,'../../..'),migrationRoot=path.join(__dirname,'migrations'),revision='37da07d23d38f55ab7395d0ca7667cba4fa7524d';
 const names=fs.readdirSync(migrationRoot).filter(n=>/^\d{14}_[a-z0-9_]+$/u.test(n)).sort().slice(0,262);
 const migrations=names.map(name=>{const file=`services/api/prisma/migrations/${name}/migration.sql`,bytes=cp.execFileSync('git',['--no-replace-objects','-C',root,'show',`${revision}:${file}`]);return {path:file,sha256:createHash('sha256').update(bytes).digest('hex')};});
 const profile=require('./task16-current259-profile.cjs'),base={candidateSha:'a'.repeat(40),sealSha256:'b'.repeat(64),schemaSha256:'60386e4f3c54ee25461e8a3814e7254f8d4f5695eb58a805486485cb1cc788e4'};
 for(const [count,expected] of [[259,'TASK16_CURRENT259_SOURCE_V1'],[261,'TASK12_ARCHIVE261_SOURCE_V1'],[262,'TASK12_ARCHIVE262_SOURCE_V1']]){
  const source=profile.qualifyCurrent259Source({...base,migrations:migrations.slice(0,count)});assert.equal(source.profile,expected);assert.equal(source.prefix256Sha256,'85d1a225757b69aa81531560c7d989441ae6de6400c3a77737a86fc5e4a54a24');
  const bad=migrations.slice(0,count).map(row=>({...row}));bad[203].sha256='0'.repeat(64);assert.throws(()=>profile.qualifyCurrent259Source({...base,migrations:bad}),/TASK16_CURRENT259_SOURCE/u);
 }
});
