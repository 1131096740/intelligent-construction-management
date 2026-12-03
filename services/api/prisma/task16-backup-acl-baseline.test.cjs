'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const {createBackupAclBaseline,assertBackupAclBaseline}=require('./task16-backup-acl-baseline.cjs');
test('voucher fixtures require a registered private database and never accept a copied baseline',()=>{
 const resource=require('./task16-backup-acl-baseline.cjs'),cutover=require('./task16-isolated-cutover.cjs');
 const baseline={scope:'SYNTHETIC_TEST_ONLY',oidScope:'original isolated voucher shard only'},identity={database:'production'},source={};
 assert.equal(resource.voucherShardHistoricalRoot(baseline,identity),undefined);
 assert.equal(resource.voucherShardReleaseRows(source),undefined);
 assert.throws(()=>resource.voucherShardFixtureRoles(baseline,identity),/TASK16_BACKUP_ACL_TARGET/u);
 assert.throws(()=>cutover.installIsolatedArchivePrefix({source,isolation:{baseline,identity}}),/ISOLATED_CUTOVER_INPUT/u);
 assert.throws(()=>resource.createVoucherShard197({source,root:'/var/lib/postgresql',database:'production'}),/TASK16_VOUCHER_SHARD_TARGET/u);
});
test('frozen ACL reader binds the captured backup principal and the original target',()=>{
 const fs=require('node:fs'),path=require('node:path'),{runInThisContext}=require('node:vm');
 const file=path.join(__dirname,'task16-backup-acl-baseline.cjs'),mod={exports:{}},identity={databaseOid:'100',ownerOid:'101',adminOid:'10',systemIdentifier:'123',started:'1',ownerName:'owner'},
  target={scope:'FROZEN_PEER_PREFIX_NOT_ADMISSION',runtimeName:'runtime'},source={profile:{ledger:Array.from({length:213},()=>({}))}},aclSource={runtimeOid:'102',entries:[],effectiveTablePrivileges:[],effectiveColumnPrivileges:[]};
 const names=['jg_contract_direct_review_retention_binding_v1','jg_contract_direct_archive_binding_v1','jg_contract_direct_archive_retention_binding_v1'];
 let rows=names.map(object=>({object,name:'fixture_backup',oid:'103',valid:true,caller:false}));
 const resource={assertBackupAclTarget:(t,id)=>{assert.equal(t,target);assert.deepEqual(id,identity);},bindPrefixLedger:(_t,_i,ledger)=>assert.equal(ledger.length,213),runBackupAclTargetSql:()=>JSON.stringify(rows)};
 const fake=name=>name==='./task16-production-archive-supervisor.cjs'?{frozenPeerPrefixResource:(t,id,s)=>{assert.equal(t,target);assert.equal(id,identity);assert.equal(s,source);return resource;}}:require(name);
 runInThisContext(`(function(require,module,__dirname){${fs.readFileSync(file,'utf8')}\n})`,{filename:file})(fake,mod,__dirname);
 const baseline=mod.exports.createFrozenAclBaseline({target,identity,source,dumpSha256:'a'.repeat(64),aclSource,backupRole:'fixture_backup'});
 assert.equal(baseline.scope,'FROZEN_BACKUP');assert.equal(baseline.sameSnapshot,true);
 const proof=mod.exports.createFrozenBackupReader(baseline,identity);
 assert.equal(mod.exports.requireBackupReaderOid(proof,baseline,{...identity}),'103');
 assert.throws(()=>mod.exports.requireBackupReaderOid(proof,baseline,{...identity,databaseOid:'999'}),/PROOF/u);
 rows=rows.map((row,i)=>i?row:{...row,name:'other'});assert.throws(()=>mod.exports.createFrozenBackupReader(baseline,identity),/PROOF/u);
 rows=names.map(object=>({object,name:'fixture_backup',oid:'103',valid:true,caller:true}));assert.throws(()=>mod.exports.createFrozenBackupReader(baseline,identity),/PROOF/u);
});
test('peer SQL is limited to an already enabled synthetic administrator target',()=>{
 const fs=require('node:fs'),path=require('node:path'),{runInThisContext}=require('node:vm');
 const file=path.join(__dirname,'task16-backup-acl-baseline.cjs'),m={exports:{}},calls=[],baseline={scope:'SYNTHETIC_TEST_ONLY'},identity={},target={synthetic:true,adminPeerEnabled:true,docker:'fixture',cid:'fixture',env:{}};
 let processResult={status:0,stdout:'ok'};
 const fake=name=>name==='node:child_process'?{spawnSync:(_cmd,args,opts)=>{calls.push({args,opts});return processResult;}}:require(name);
 runInThisContext(`(function(require,module,__dirname,baseline,target){${fs.readFileSync(file,'utf8')}\nassertBackupAclTarget=()=>true;targets.set(baseline,target);})`,{filename:file})(fake,m,__dirname,baseline,target);
 assert.equal(m.exports.runBackupAclTargetSql(baseline,identity,'admin','SELECT 1',{adminPeer:true}),'ok');
 assert.ok(calls[0].args.includes('/tmp'));assert.equal(calls[0].opts.input,'SELECT 1');
 processResult={status:1,stderr:'ERROR:  SYNTHETIC_PEER_FORCED_ROLLBACK\n'};
 assert.equal(m.exports.runBackupAclTargetSql(baseline,identity,'admin','SYNTHETIC_PEER_FORCED_ROLLBACK',{adminPeer:true,expectedPeerRollback:true}),'');
 processResult={status:1,stderr:'ERROR:  P0001: SYNTHETIC_PEER_FORCED_ROLLBACK\n'};
 assert.equal(m.exports.runBackupAclTargetSql(baseline,identity,'admin','SYNTHETIC_PEER_FORCED_ROLLBACK',{adminPeer:true,expectedPeerRollback:true}),'');
 processResult={status:1,stderr:'ERROR:  P0001: OTHER_FIXED_FAILURE\n'};
 assert.throws(()=>m.exports.runBackupAclTargetSql(baseline,identity,'admin','SYNTHETIC_PEER_FORCED_ROLLBACK',{adminPeer:true,expectedPeerRollback:true}),/TARGET_SQL_UNKNOWN/u);
 processResult={status:1,stderr:'different failure'};
 assert.throws(()=>m.exports.runBackupAclTargetSql(baseline,identity,'admin','SYNTHETIC_PEER_FORCED_ROLLBACK',{adminPeer:true,expectedPeerRollback:true}),/TARGET_SQL_UNKNOWN/u);
 processResult={status:1,stderr:'ERROR:  syntax error\nLINE 1: SYNTHETIC_PEER_FORCED_ROLLBACK\n'};
 assert.throws(()=>m.exports.runBackupAclTargetSql(baseline,identity,'admin','SYNTHETIC_PEER_FORCED_ROLLBACK',{adminPeer:true,expectedPeerRollback:true}),/TARGET_SQL_UNKNOWN/u);
 assert.throws(()=>m.exports.runBackupAclTargetSql(baseline,identity,'owner','SELECT 1',{adminPeer:true}),/SYNTHETIC_TARGET/u);
 target.adminPeerEnabled=false;assert.throws(()=>m.exports.runBackupAclTargetSql(baseline,identity,'admin','SELECT 1',{adminPeer:true}),/SYNTHETIC_TARGET/u);
 target.adminPeerEnabled=true;baseline.scope='ONLINE_REHEARSAL_ONLY';assert.throws(()=>m.exports.runBackupAclTargetSql(baseline,identity,'admin','SELECT 1',{adminPeer:true}),/SYNTHETIC_TARGET/u);
});
test('remaining funds failure classification emits only fixed categories',()=>{
 const fs=require('node:fs'),path=require('node:path'),{runInThisContext}=require('node:vm');
 const file=path.join(__dirname,'task16-backup-acl-baseline.cjs'),m={exports:{}};
 runInThisContext(`(function(require,module,__dirname){${fs.readFileSync(file,'utf8')}\nmodule.exports={remainingFundsFailureClass,remainingFundsFailedOrdinals};})`,{filename:file})(require,m,__dirname);
 const classify=m.exports.remainingFundsFailureClass,report=text=>({success:false,testResults:[{assertionResults:[{failureMessages:[text]}]}]});
 assert.equal(classify({error:{code:'ETIMEDOUT'}},null),'TIMEOUT');
 assert.equal(classify({signal:'SIGTERM'},null),'SIGNAL');
 assert.equal(classify({},null),'REPORT_UNAVAILABLE');
 assert.equal(classify({},report('private sample 42501 private sample')),'DATABASE_42501');
 assert.equal(classify({},report('private sample')),'ASSERTION_OR_BUSINESS');
 assert.equal(classify({status:0},{success:true,testResults:[]}),'SCOPE_OR_EXIT');
 assert.deepEqual(m.exports.remainingFundsFailedOrdinals([{title:'private unrelated',status:'failed'},{title:'second',status:'failed'}],['first','second']),[2]);
 assert.deepEqual(m.exports.remainingFundsFailedOrdinals([{status:'passed'},{status:'failed'}]),[2]);
});

test('POL05 diagnostic returns only fixed object categories and bounded line numbers',()=>{
 const fs=require('node:fs'),path=require('node:path'),{runInThisContext}=require('node:vm');const file=path.join(__dirname,'task16-backup-acl-baseline.cjs'),m={exports:{}};
 runInThisContext(`(function(require,module,__dirname){${fs.readFileSync(file,'utf8')}\nmodule.exports={remainingPol05Diagnostic};})`,{filename:file})(require,m,__dirname);
 const report={testResults:[{assertionResults:[{status:'failed',failureMessages:['private text permission denied for table "OperatingFact" at pol05-operating-source-facts.spec.ts:1074:15 secret-value']},{status:'passed',failureMessages:['permission denied for function private'] }]}]};
 assert.deepEqual(m.exports.remainingPol05Diagnostic(report),{lines:[1074],objects:['OPERATING_FACT']});
 assert.deepEqual(m.exports.remainingPol05Diagnostic({testResults:[{assertionResults:[{status:'failed',failureMessages:['private text at pol05-operating-source-facts.spec.ts:9000:1']}]}]}),{lines:[],objects:[]});
});

test('draft diagnostic emits only bounded fixture lines and fixed error categories',()=>{
 const fs=require('node:fs'),path=require('node:path'),{runInThisContext}=require('node:vm');const file=path.join(__dirname,'task16-backup-acl-baseline.cjs'),m={exports:{}};
 runInThisContext(`(function(require,module,__dirname){${fs.readFileSync(file,'utf8')}\nmodule.exports={remainingDraftDiagnostic};})`,{filename:file})(require,m,__dirname);
 const report={testResults:[{assertionResults:[{status:'failed',failureMessages:['private expect(value) Expected: secret Received: secret at contract-draft-aggregate-concurrency.spec.ts:125:14']},{status:'passed',failureMessages:['P2010'] }]}]};
 assert.deepEqual(m.exports.remainingDraftDiagnostic(report),{lines:[125],categories:['EXPECT','EXPECTED_RECEIVED']});
 assert.deepEqual(m.exports.remainingDraftDiagnostic({testResults:[{assertionResults:[{status:'failed',failureMessages:['private contract-draft-aggregate-concurrency.spec.ts:9000:1']}]}]}),{lines:[],categories:[]});
});

test('remaining funds current payable source preserves the first sixteen original cases',()=>{
 const fs=require('node:fs'),path=require('node:path');
 const root=path.resolve(__dirname,'../../..');
 const old=fs.readFileSync(path.join(root,'.github/task12-install-289/remaining-fixtures/src/database/payable-settlement-concurrency.spec.ts'),'utf8');
 const current=fs.readFileSync(path.join(root,'services/api/src/database/payable-settlement-concurrency.spec.ts'),'utf8');
 const marker='  it("replays one historical allocation and immutable receipt under an idempotent race"';
 const oldMarker='  it("runs the real service with one durable allocation and receipt under an idempotent race"';
 assert.equal(old.split(oldMarker).length,2);assert.equal(current.split(marker).length,2);
 assert.equal(current.split(marker)[0].replace('import { createHash, randomUUID } from "node:crypto";','import { randomUUID } from "node:crypto";'),old.split(oldMarker)[0]);
});

test('current takeover fixture preserves the first two historical cases',()=>{
 const fs=require('node:fs'),path=require('node:path'),root=path.resolve(__dirname,'../../..');
 const file='src/database/contract-takeover-confirmation-concurrency.spec.ts';
 const old=fs.readFileSync(path.join(root,'.github/task12-install-289/remaining-fixtures',file),'utf8'),current=fs.readFileSync(path.join(root,'services/api',file),'utf8');
 const marker='    "activates once through the two public side-confirmation routes and replays from a fresh request"';
 assert.equal(old.split(marker).length,2);assert.equal(current.split(marker).length,2);assert.equal(current.split(marker)[0],old.split(marker)[0]);
 assert.equal(require('node:crypto').createHash('sha256').update(current).digest('hex'),'457588e2260de310af13f40120757ca0715ca72e018397fcc67558616a46dff4');
});

test('remaining funds membership restores after committed grant with lost response',()=>{
 const fs=require('node:fs'),path=require('node:path'),{runInThisContext}=require('node:vm');
 const file=path.join(__dirname,'task16-backup-acl-baseline.cjs'),m={exports:{}};
 runInThisContext(`(function(require,module,__dirname){${fs.readFileSync(file,'utf8')}\nmodule.exports={withRemainingFundsIssuerMembership};})`,{filename:file})(require,m,__dirname);
 let member=false,bodyRan=false;
 const run=q=>{if(q.startsWith('GRANT ')){member=true;throw Error('lost response');}if(q.startsWith('REVOKE ')){member=false;return '';}if(q.includes('EXISTS(SELECT FROM pg_roles'))return String(!member);if(q.startsWith('SELECT pg_has_role'))return String(member);throw Error('unexpected query');};
 assert.throws(()=>m.exports.withRemainingFundsIssuerMembership(run,'isolated_owner',()=>{bodyRan=true;}),/lost response/);
 assert.equal(member,false);assert.equal(bodyRan,false);
});

test('account target cleanup waits for confirmed removal and rejects unknown status',()=>{
 const fs=require('node:fs'),path=require('node:path'),{runInThisContext}=require('node:vm');const file=path.join(__dirname,'task16-backup-acl-baseline.cjs'),m={exports:{}};
 runInThisContext(`(function(require,module,__dirname){${fs.readFileSync(file,'utf8')}\nmodule.exports={waitAccountTargetRemoved};})`,{filename:file})(require,m,__dirname);
 const target={docker:'docker',cid:'isolated',env:{}};let calls=0,pauses=0;
 m.exports.waitAccountTargetRemoved(target,(_cmd,args)=>{assert.equal(args.at(-1),'id=isolated');return {status:0,stdout:++calls<3?'isolated\n':''};},()=>{pauses++;});
 assert.equal(calls,3);assert.equal(pauses,2);
 assert.throws(()=>m.exports.waitAccountTargetRemoved(target,()=>({status:1,stdout:''}),()=>{}),/CLEANUP_UNKNOWN/);
 assert.throws(()=>m.exports.waitAccountTargetRemoved(target,()=>({status:0,stdout:'isolated'}),()=>{}),/CLEANUP_UNKNOWN/);
});

test('draft helper source permits only exact identity adaptation',()=>{
 const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),root=path.resolve(__dirname,'../../..');
 const manifest=JSON.parse(fs.readFileSync(path.join(root,'.github/task12-install-289/remaining-special.json'),'utf8')).cleanup.mounts;
 const base=path.join(root,'.github/task12-install-289/remaining-special/cleanup');
 for(const file of ['fixtures/contract-draft-aggregate-concurrency.spec.ts','fixtures/remaining-289-cleanup-fixture.ts','original-jest-inventory.json']){
  const bytes=fs.readFileSync(path.join(base,file));assert.equal(crypto.createHash('sha256').update(bytes).digest('hex'),manifest[file].sha256);
 }
 const helper=fs.readFileSync(path.join(base,'fixtures/remaining-289-cleanup-fixture.ts'),'utf8');
 for(const anchor of ['port !== "5432"','url.username === "jg_task01_owner"','url.pathname === "/jg_task01_" + runId','Boolean(url.password)','url.searchParams.get("sslmode") === "require"','url.searchParams.get("sslaccept") === "strict"','url.searchParams.get("sslcert") === cert'])assert.equal(helper.split(anchor).length,2);
 const spec=fs.readFileSync(path.join(base,'fixtures/contract-draft-aggregate-concurrency.spec.ts'),'utf8');
 assert.equal(spec.split('expect(saved.draftOperationAvailableActions).not.toContain("submit_contract_draft");').length,2);
 assert.match(spec,/await expect\(client\.contractVersion\.update\(\{ where: \{ id: ids\.version \}, data: \{ status: "effective" \} \}\)\)\.rejects\.toThrow\(\)/u);
 assert.match(spec,/expect\(\(await aggregate\.getWorkbench\(ids\.version, ids\.owner, "2"\)\)\.version\.status\)\.toBe\("draft"\)/u);
});

test('historical financial preimage checks original fixed identifiers and source',()=>{
 const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),{runInThisContext}=require('node:vm'),root=path.resolve(__dirname,'../../..');
 const profilePath=path.join(root,'.github/task12-install-295/contract-finance/historical-financial-profile.json'),bytes=fs.readFileSync(profilePath),profile=JSON.parse(bytes).financial;
 assert.equal(crypto.createHash('sha256').update(bytes).digest('hex'),'bd6a758fd4af6d6b8f5d36d9dfd57b4c1db75471810439ca5c87424ac6b8ba89');
 assert.equal(profile.titles.length,4);assert.equal(crypto.createHash('sha256').update(fs.readFileSync(path.join(root,'services/api',profile.spec))).digest('hex'),profile.sha);
 const file=path.join(__dirname,'task16-backup-acl-baseline.cjs'),m={exports:{}};runInThisContext(`(function(require,module,__dirname){${fs.readFileSync(file,'utf8')}\nmodule.exports={historicalFinancialPreimageSql};})`,{filename:file})(require,m,__dirname);
 const sql=m.exports.historicalFinancialPreimageSql();assert.match(sql,/22400000-0000-4000-8000-/u);for(const key of ['POL224-PG','POL224-CONTRACT','POL224-PAYMENT-REQUEST','91310000POL224TEST','POL224-WAGE-SOURCE','pol224/payment-voucher.pdf','pol224/wage-source.json'])assert.ok(sql.includes(key));
});

test('takeover secret cleanup still restores role settings when secret cleanup fails',()=>{
 const fs=require('node:fs'),path=require('node:path'),{runInThisContext}=require('node:vm');const file=path.join(__dirname,'task16-backup-acl-baseline.cjs'),m={exports:{}};
 runInThisContext(`(function(require,module,__dirname){${fs.readFileSync(file,'utf8')}\nmodule.exports={cleanupRemainingTakeover};})`,{filename:file})(require,m,__dirname);
 let restored=false;const args={secretAttempted:true,configAttempted:true,privateSecretSql:()=>{throw Error('unknown');},truth:()=>true,secret:'test',secretEmpty:'empty',configEmpty:'config',owner:'fixture',adminSql:()=>{restored=true;}};
 assert.equal(m.exports.cleanupRemainingTakeover(args),false);assert.equal(restored,true);
 args.privateSecretSql=()=>{};args.adminSql=()=>{throw Error('unknown');};assert.equal(m.exports.cleanupRemainingTakeover(args),false);
 args.adminSql=()=>{};assert.equal(m.exports.cleanupRemainingTakeover(args),true);
});
test('backup ACL producer rejects fabricated proofs and unverified frozen claims',()=>{
 assert.throws(()=>assertBackupAclBaseline({dumpSha256:'a'.repeat(64)},'a'.repeat(64)),/PROOF/u);
 assert.throws(()=>createBackupAclBaseline({scope:'FROZEN_BACKUP'}),/INPUT/u);
 assert.throws(()=>createBackupAclBaseline({scope:'FROZEN_RESTORE_OBSERVATION_ONLY',retainTarget:true,frozenProof:{}}),/INPUT/u);
 assert.throws(()=>createBackupAclBaseline({scope:'SYNTHETIC_TEST_ONLY',syntheticProof:{}}),/PROOF/u);
 assert.throws(()=>createBackupAclBaseline({scope:'SYNTHETIC_TEST_ONLY'}),/PROOF/u);
 assert.throws(()=>createBackupAclBaseline({scope:'ONLINE_REHEARSAL_ONLY',dumpPath:'relative',dumpSha256:'a'.repeat(64)}),/INPUT/u);
});
test('frozen ACL comparison follows names and grantor, not restored OIDs',()=>{
 const fs=require('node:fs'),path=require('node:path'),{runInThisContext}=require('node:vm');
 const file=path.join(__dirname,'task16-backup-acl-baseline.cjs'),m={exports:{}};
 runInThisContext(`(function(require,module,__dirname){${fs.readFileSync(file,'utf8')}\nmodule.exports={normalizedRuntimeAcl};})`,{filename:file})(require,m,__dirname);
 const row={name:'fixture',kind:'r',column:null,ownerName:'owner',grantorName:'owner',privilege:'SELECT',grantable:false,objectOid:'1'};
 const make=entry=>({entries:[entry],effectiveTablePrivileges:[],effectiveColumnPrivileges:[]});
 assert.deepEqual(m.exports.normalizedRuntimeAcl(make(row)),m.exports.normalizedRuntimeAcl(make({...row,objectOid:'2'})));
 assert.notDeepEqual(m.exports.normalizedRuntimeAcl(make(row)),m.exports.normalizedRuntimeAcl(make({...row,grantorName:'other'})));
 assert.notDeepEqual(m.exports.normalizedRuntimeAcl(make(row)),m.exports.normalizedRuntimeAcl(make({...row,grantable:true})));
});
test('frozen database ACL restore is limited to captured privileges and owner',()=>{
 const fs=require('node:fs'),path=require('node:path'),{runInThisContext}=require('node:vm');
 const file=path.join(__dirname,'task16-backup-acl-baseline.cjs'),m={exports:{}};
 runInThisContext(`(function(require,module,__dirname){${fs.readFileSync(file,'utf8')}\nrunBackupAclTargetSql=(_b,_i,_a,sql)=>{globalThis.__frozenSql.push(sql);return JSON.stringify({nullAcl:true,ownerOid:'2'});};module.exports={restoreFrozenDatabaseAcl};})`,{filename:file})(require,m,__dirname);
 const baseline={scope:'FROZEN_RESTORE_OBSERVATION_ONLY'},identity={ownerName:'owner',ownerOid:'2'};
 const marker=['database','DATABASE',null,'owner','explicit'],row=['database','DATABASE',null,'owner','owner','reader','CONNECT',false];
 globalThis.__frozenSql=[];
 try{
  m.exports.restoreFrozenDatabaseAcl(baseline,identity,{aclObjectsSource:[marker],otherAclSource:[row]});
  assert.equal(globalThis.__frozenSql.length,2);assert.match(globalThis.__frozenSql[1],/GRANTED BY/u);
  assert.throws(()=>m.exports.restoreFrozenDatabaseAcl(baseline,identity,{aclObjectsSource:[marker],otherAclSource:[[...row.slice(0,6),'UPDATE',false]]}),/ACL_MISMATCH/u);
  assert.throws(()=>m.exports.restoreFrozenDatabaseAcl(baseline,identity,{aclObjectsSource:[marker],otherAclSource:[row,row]}),/ACL_MISMATCH/u);
  assert.throws(()=>m.exports.restoreFrozenDatabaseAcl(baseline,identity,{aclObjectsSource:[[...marker.slice(0,3),'other','explicit']],otherAclSource:[row]}),/ACL_MISMATCH/u);
 }finally{delete globalThis.__frozenSql;}
});
test('frozen restore checks references on its own target and rejects partial coverage',()=>{
 const fs=require('node:fs'),path=require('node:path'),{runInThisContext}=require('node:vm');
 const file=path.join(__dirname,'task16-backup-acl-baseline.cjs'),m={exports:{}},baseline={},identity={};let closed=0,status='RECOVERED_KNOWN_REFERENCES_CHECKED_NOT_ADMISSION',seen;
 const references={verifyRecoveredReferences:(isolation,options)=>{seen={isolation,options};return {status,omittedSourceCount:status.startsWith('RECOVERED_PARTIAL')?1:0,executionAllowed:false,referenceCount:1,verifiedBlobCount:1,deleteMarkerCount:0,historicallyAbsentSources:['fixture.field'],historicallyAbsentSourceCount:1};}};
 const fakeRequire=n=>n==='./task16-readonly-cutover.cjs'?references:require(n);
 const suffix=`\ncreateBackupAclBaseline=()=>globalThis.__freezeBaseline;getBackupAclTargetIdentity=()=>globalThis.__freezeIdentity;readPrivate=()=>Buffer.from(JSON.stringify({aclSource:{},roleSource:{},otherAclSource:[],aclObjectsSource:[],referenceCatalog:[]}));normalizedRuntimeAcl=()=>[];restoreFrozenDatabaseAcl=()=>{};assertBackupAclTarget=()=>true;closeBackupAclTarget=()=>{globalThis.__freezeClosed()};runBackupAclTargetSql=(_b,_i,_a,sql)=>JSON.stringify(sql.includes('_prisma_migrations')?{completed:1,unfinished:0,rolledBack:0,ledger:[]}:sql.includes("'roles'")?{}:[]);module.exports={observeFrozenRestore};`;
 globalThis.__freezeBaseline=baseline;globalThis.__freezeIdentity=identity;globalThis.__freezeClosed=()=>closed++;
 try{
  runInThisContext(`(function(require,module,__dirname){${fs.readFileSync(file,'utf8')}\n${suffix}})`,{filename:file})(fakeRequire,m,__dirname);
  const request={catalogPath:'/catalog',catalogSha256:'b'.repeat(64),dumpPath:'/dump',dumpSha256:'c'.repeat(64),globalsPath:'/globals',globalsSha256:'d'.repeat(64),runToken:'e'.repeat(64),sourceSha:'a'.repeat(40),tempPath:'/tmp/jg-frozen-restore-fixture',manifestPath:'/manifest',manifestSha256:'f'.repeat(64),restoreRoot:'/restore'};
  assert.equal(m.exports.observeFrozenRestore(request).referencesStatus,status);assert.equal(seen.isolation.baseline,baseline);assert.equal(seen.isolation.identity,identity);assert.deepEqual(seen.options.sourceCatalog,[]);assert.equal(seen.options.manifestSha256,request.manifestSha256);assert.equal(closed,1);
  status='RECOVERED_PARTIAL_REFERENCES_NOT_ADMISSION';assert.throws(()=>m.exports.observeFrozenRestore(request),/REFERENCES_INCOMPLETE/u);assert.equal(closed,2);
 }finally{delete globalThis.__freezeBaseline;delete globalThis.__freezeIdentity;delete globalThis.__freezeClosed;}
});
test('frozen crypto restore binds routine ownership to extension membership',()=>{
 const fs=require('node:fs'),path=require('node:path'),{runInThisContext}=require('node:vm');
 const file=path.join(__dirname,'task16-backup-acl-baseline.cjs'),m={exports:{}};
 runInThisContext(`(function(require,module,__dirname){${fs.readFileSync(file,'utf8')}\nmodule.exports={installFrozenCrypto};})`,{filename:file})(require,m,__dirname);
 const extension={name:'pgcrypto',schema:'public',version:'1.3',owner:'fixture_owner',
  routines:[['public','crypt','text, text','fixture_owner']]};
 const statements=[];
 let installed={...extension,routines:[['public','crypt','text, text','postgres']]};
 const sql=query=>{statements.push(query);return JSON.stringify([installed]);};
 m.exports.installFrozenCrypto({extensionSource:[extension]},sql);
 assert.match(statements[0],/SET LOCAL ROLE "fixture_owner";\s+CREATE EXTENSION pgcrypto/u);
 assert.match(statements[2],/ALTER ROUTINE "public"\."crypt"\(text, text\) OWNER TO "fixture_owner"/u);
 installed={...installed,routines:[['public','unrelated','text, text','postgres']]};
 statements.length=0;
 assert.throws(()=>m.exports.installFrozenCrypto({extensionSource:[extension]},sql),/ACL_MISMATCH/u);
 assert.equal(statements.length,2);
});
test('source reference catalog query is available when baseline is the real main module',()=>{
 const child=require('node:child_process').spawnSync(process.execPath,[require('node:path').join(__dirname,'task16-backup-acl-baseline.cjs'),'--source-acl-sql'],{input:JSON.stringify({runtime:'fixture_runtime'}),encoding:'utf8'});
 assert.equal(child.status,0);const queries=JSON.parse(child.stdout);assert.deepEqual(Object.keys(queries).sort(),['aclObjectsSql','aclSql','extensionSql','otherAclSql','referenceCatalogSql','roleSql']);
});
test('354 historical negative preflight binds the full candidate and rejects changed historical inputs',()=>{
 const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm'),{createHash}=require('node:crypto');
 const file=path.resolve(__dirname,'../../../.github/task12-install-295/contract-finance/check-ledger.cjs'),code=fs.readFileSync(file,'utf8');
 const base='37da07d23d38f55ab7395d0ca7667cba4fa7524d',sha='a'.repeat(40),tree='b'.repeat(40),hash=x=>createHash('sha256').update(x).digest('hex');
 const files=Array.from({length:354},(_,i)=>`services/api/prisma/migrations/${String(20260000000000+i)}_fixture/migration.sql`),baseBytes=files.slice(0,353).map((_,i)=>Buffer.from('base'+i));
 const baseRows=baseBytes.map((v,i)=>({name:files[i].split('/').at(-2),sha256:hash(v),finished:true,rolledBack:false}));
 function run(changeEarly=false,badRecord=false){
  const candidate=files.map((_,i)=>Buffer.from(i===203||i===204||i===353||changeEarly&&i===109?'new'+i:'base'+i));
  const candidateRows=candidate.map((v,i)=>({name:files[i].split('/').at(-2),sha256:hash(v),finished:true,rolledBack:false}));
  const changes={baseCommit:base,migrations:[203,204].map(i=>({migration:baseRows[i].name,baseSha256:baseRows[i].sha256,candidateSha256:badRecord?'0'.repeat(64):candidateRows[i].sha256}))};
  const manifest={migrationBaseline:{expectedDirectoryCount:354,terminalMigration:candidateRows[353].name,terminalMigrationChecksum:candidateRows[353].sha256}};let output;
  const git=(_cmd,args)=>{const a=args.slice(2);if(a[0]==='rev-parse')return Buffer.from(a[1]==='HEAD'?sha:tree);if(a[0]==='merge-base')return Buffer.alloc(0);
   if(a[0]==='ls-tree')return Buffer.from((a[4]===base?files.slice(0,353):files).join('\0')+'\0');
   if(a[0]==='show'){const i=a[1].indexOf(':'),rev=a[1].slice(0,i),name=a[1].slice(i+1);if(name.endsWith('database-dynamic-gate-manifest.json'))return Buffer.from(JSON.stringify(manifest));if(name.endsWith('production-install-changes.json'))return Buffer.from(JSON.stringify(changes));const n=files.indexOf(name);assert.ok(n>=0);return rev===base?baseBytes[n]:candidate[n];}throw Error('unexpected git');};
  const fakeRequire=name=>name==='node:child_process'?{execFileSync:git}:name==='node:fs'?{writeFileSync:(fd,bytes)=>{assert.equal(fd,1);output=JSON.parse(bytes);}}:name==='./payment-refund-353-profile.cjs'?{ledgerSha256:hash(JSON.stringify(baseRows))}:name==='./voucher-354-profile.cjs'?{assertPrefix:(n,rows)=>{assert.equal(n,354);assert.deepEqual(JSON.parse(JSON.stringify(rows)),candidateRows);}}:name.startsWith('./')?{}:require(name);
  const done=Symbol('exit');const context={require:fakeRequire,process:{argv:['node',file,'/repo',sha,'--historical-negative-prefix-354'],exit:n=>{assert.equal(n,0);throw done;}},console:{log:x=>{output=JSON.parse(x);}},Buffer};
  try{vm.runInNewContext(code,context,{filename:file});}catch(e){if(e!==done)throw e;}
  return output;
 }
 const out=run();assert.equal(out.scope,'HISTORICAL_NEGATIVE_PRE_203_ONLY');assert.equal(out.sourceSha,sha);assert.equal(out.sourceTree,tree);assert.equal(out.migrationCount,354);assert.equal(out.verifiedUnchangedPrefixCount,203);
 assert.throws(()=>run(true,false),/HISTORICAL_PREFIX_CHANGES/u);assert.throws(()=>run(false,true),/HISTORICAL_PREFIX_CHANGES/u);
});
test('historical expense receipt is printed only after exit and cleanup validation',()=>{
 const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),cp=require('node:child_process');
 const shell=fs.readFileSync(path.resolve(__dirname,'../../../.github/task12-install-295/contract-finance/run-expense.sh'),'utf8');
 const match=shell.match(/  node -e '\n([\s\S]*?)\n  ' "\$work\/\$mode\.json"/u);assert.ok(match);
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'jg-negative-receipt-'));const receipt=path.join(dir,'receipt.json'),source=path.join(dir,'source.json'),sha='a'.repeat(40);
 try{fs.writeFileSync(source,JSON.stringify({scope:'HISTORICAL_NEGATIVE_PRE_203_ONLY',sourceTree:'b'.repeat(40)}));
  const row={status:'ORIGINAL_EXPENSE_HISTORICAL_NEGATIVES_PASSED',lane:'execution',sourceSha:sha,cleanup:'POSTMASTER_STOPPED_TMPFS_REMOVED_BY_CONTAINER_EXIT',business:'NOT_ENTERED'};
  const execute=(r,exit)=>{fs.writeFileSync(receipt,JSON.stringify(r));return cp.spawnSync(process.execPath,['-e',match[1],receipt,'negative','execution',sha,exit,'353',source],{encoding:'utf8'});};
  const ok=execute(row,'0');assert.equal(ok.status,0);assert.equal(JSON.parse(ok.stdout).evidenceScope,'HISTORICAL_NEGATIVE_PRE_203_ONLY');
  for(const [value,exit] of [[row,'1'],[{...row,cleanup:'UNKNOWN'},'0']]){const failed=execute(value,exit);assert.notEqual(failed.status,0);assert.equal(failed.stdout,'');}
 }finally{fs.rmSync(dir,{recursive:true,force:true});}
});
test('historical expense mode identifies only validated 354 source metadata',()=>{
 const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),cp=require('node:child_process');
 const shell=fs.readFileSync(path.resolve(__dirname,'../../../.github/task12-install-295/contract-finance/run-expense.sh'),'utf8'),match=shell.match(/count=\$\(node -e '\n([\s\S]*?)\n'  "\$prepared\/source\.json"/u);assert.ok(match);assert.ok(!match[1].includes("'"));
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'jg-negative-mode-')),source=path.join(dir,'source.json'),terminal=path.join(dir,'terminal.cjs'),sha='a'.repeat(40);
 try{fs.writeFileSync(terminal,'module.exports={final:{}};');const metadata={mode:'historical-negative-prefix-354',sourceSha:sha,sourceTree:'b'.repeat(40),migrationCount:354,verifiedUnchangedPrefixCount:203,scope:'HISTORICAL_NEGATIVE_PRE_203_ONLY'};
  const execute=value=>{fs.writeFileSync(source,JSON.stringify(value));return cp.spawnSync(process.execPath,['-e',match[1],source,sha,'unused',terminal,'unused','unused','--historical-negative-prefix-354'],{encoding:'utf8'});};
  const ok=execute(metadata);assert.equal(ok.status,0);assert.equal(ok.stdout.trim(),'353');assert.equal(execute({...metadata,verifiedUnchangedPrefixCount:197}).status,65);
 }finally{fs.rmSync(dir,{recursive:true,force:true});}
});
test('cleanup retains its handle until stop and directory removal are confirmed',()=>{
 const fs=require('node:fs'),path=require('node:path'),{runInThisContext}=require('node:vm');
 const file=path.join(__dirname,'task16-backup-acl-baseline.cjs'),module={exports:{}};let stops=0,removes=0;
 const fakeRequire=name=>name==='node:child_process'?{spawnSync:()=>({status:++stops===1?1:0})}:
  name==='node:fs'?{...fs,rmSync:()=>{removes++;}}:require(name);
 runInThisContext(`(function(require,module,__dirname){${fs.readFileSync(file,'utf8')}\nmodule.exports={...module.exports,seed:(key,value)=>targets.set(key,value)};})`,{filename:file})(fakeRequire,module,__dirname);
 const key={};module.exports.seed(key,{docker:'/docker',cid:'fixture',temp:'/fixture',env:{}});
 assert.throws(()=>module.exports.closeBackupAclTarget(key),/CLEANUP_UNKNOWN/u);assert.equal(removes,0);
 module.exports.closeBackupAclTarget(key);assert.equal(stops,2);assert.equal(removes,1);
 assert.throws(()=>module.exports.closeBackupAclTarget(key),/TARGET/u);
});
test('online reader proof requires fixed sources, isolated identity, valid ACL and private successful comparison',()=>{
 const fs=require('node:fs'),path=require('node:path'),{runInThisContext}=require('node:vm');
 const file=path.join(__dirname,'task16-backup-acl-baseline.cjs'),m={exports:{}};let calls=0,answer='SAME\n',rows,remote;
 const fakeRequire=name=>name==='node:child_process'?{spawnSync:(cmd,args,options)=>{calls++;assert.equal(cmd,'/usr/bin/ssh');assert.ok(args.includes('StrictHostKeyChecking=yes'));assert.match(options.input,/^[a-f0-9]{64}\n$/u);const match=args.at(-1).match(/b64decode\("([A-Za-z0-9+/=]+)"\)/u);assert.ok(match);remote=Buffer.from(match[1],'base64');return {status:0,stdout:answer};}}:require(name);
 runInThisContext(`(function(require,module,__dirname){${fs.readFileSync(file,'utf8')}\nassertBackupAclTarget=()=>true; runBackupAclTargetSql=()=>JSON.stringify(globalThis.__readerRows);})`,{filename:file})(fakeRequire,m,__dirname);
 const baseline={scope:'ONLINE_REHEARSAL_ONLY',dumpSha256:'83c2b8e05ef700f1868c92fcf9e701b8c6b89410fbb92c14c6bcbdf1a21ae098',globalsSha256:'ea63c7fe115b477be2dbb6dc3d55ae1dd6ff8a776e2e60186201779e11508813',catalogSha256:'a58255d4af69a705ea278c8ee9efaa1c2e63476fb7871175e63f11eb1e82e2b6',runtimeName:'fixture_app'};
 const identity={databaseOid:'1',systemIdentifier:'2',ownerOid:'3',adminOid:'4',started:'5'};
 rows=['jg_contract_direct_review_retention_binding_v1','jg_contract_direct_archive_binding_v1','jg_contract_direct_archive_retention_binding_v1'].map(object=>({object,name:'fixture_backup',oid:'88',valid:true,caller:false}));
 try{
  globalThis.__readerRows=rows;const proof=m.exports.createOnlineBackupReader(baseline,identity);assert.equal(m.exports.requireBackupReaderOid(proof,baseline,identity),'88');
  const compiled=require('node:child_process').spawnSync('/usr/bin/python3',['-c','import sys; compile(sys.stdin.read(), "<remote>", "exec")'],{input:remote});assert.equal(compiled.status,0);
  const parserTest='import ast,sys,urllib.parse\nt=ast.parse(sys.stdin.read())\nn=next(n.test for n in ast.walk(t) if isinstance(n,ast.If) and "u.scheme" in ast.unparse(n.test))\nc=compile(ast.Expression(n),"<guard>","eval")\nfor url,expected in [("postgresql://fixture@localhost:0/fixture",True),("postgresql://fixture@localhost/fixture",False)]:\n u=urllib.parse.urlsplit(url); assert eval(c,{"u":u}) is expected\n';
  assert.equal(require('node:child_process').spawnSync('/usr/bin/python3',['-c',parserTest],{input:remote}).status,0);
  assert.throws(()=>m.exports.requireBackupReaderOid(proof,baseline,{...identity,started:'6'}),/PROOF/u);
  assert.throws(()=>m.exports.createOnlineBackupReader({...baseline,dumpSha256:'0'.repeat(64)},identity),/PROOF/u);
  for(const key of ['globalsSha256','catalogSha256'])assert.throws(()=>m.exports.createOnlineBackupReader({...baseline,[key]:'0'.repeat(64)},identity),/PROOF/u);
  rows[0].caller=true;assert.throws(()=>m.exports.createOnlineBackupReader(baseline,identity),/PROOF/u);rows[0].caller=false;
  rows[0].oid='89';assert.throws(()=>m.exports.createOnlineBackupReader(baseline,identity),/PROOF/u);rows[0].oid='88';
  answer='DIFFERENT\n';assert.throws(()=>m.exports.createOnlineBackupReader(baseline,identity),/PROOF/u);
  answer='UNKNOWN\n';assert.throws(()=>m.exports.createOnlineBackupReader(baseline,identity),/PROOF/u);assert.equal(calls,3);
 }finally{delete globalThis.__readerRows;}
});
test('online backup role matching accepts only an index into the supplied digests',()=>{
 const fs=require('node:fs'),path=require('node:path'),{runInThisContext}=require('node:vm');
 const file=path.join(__dirname,'task16-backup-acl-baseline.cjs'),m={exports:{}};
 const digests=['a'.repeat(64),'b'.repeat(64)];
 let reply='MATCH 1\n';
 const fake=name=>name==='node:child_process'?{spawnSync(_cmd,_args,options){
  assert.equal(options.input,digests.join('\n')+'\n');return {status:0,stdout:reply};
 }}:require(name);
 runInThisContext(`(function(require,module,__dirname){${fs.readFileSync(file,'utf8')}\nmodule.exports=matchedOnlineBackupRole;})`,{filename:file})(fake,m,__dirname);
 assert.equal(m.exports(digests),digests[1]);
 reply='MATCH 2\n';assert.throws(()=>m.exports(digests),/PROOF/u);
});
test('issue413 multi-witness comparison binds a synthetic target and rejects catalog drift',()=>{
 const fs=require('node:fs'),path=require('node:path'),{runInThisContext}=require('node:vm');
 const file=path.join(__dirname,'task16-backup-acl-baseline.cjs'),m={exports:{}};let value={valid:true,marker:1};
 const fakeRequire=name=>name.includes('post-business-checks.cjs')?{multiWitnessCatalogForOwner:oid=>{assert.equal(oid,'3');return 'SELECT 1;';}}:
  name.includes('common/multi-witness.cjs')?{valid:(v,multi)=>multi&&v.valid===true}:require(name);
 runInThisContext(`(function(require,module,__dirname){${fs.readFileSync(file,'utf8')}\nassertBackupAclTarget=()=>true;runBackupAclTargetSql=()=>JSON.stringify(globalThis.__multiValue);module.exports={...module.exports,seed:(key,v)=>targets.set(key,v)};})`,{filename:file})(fakeRequire,m,__dirname);
 const baseline={scope:'SYNTHETIC_TEST_ONLY',syntheticSourceSha:'a'.repeat(40)},id={databaseOid:'1',systemIdentifier:'2',ownerOid:'3',adminOid:'4',started:'5'};m.exports.seed(baseline,{synthetic:true});
 try{globalThis.__multiValue=value;let proof=m.exports.captureIssue413MultiWitness(baseline,id);
  assert.throws(()=>m.exports.verifyIssue413MultiWitness(proof,baseline,{...id,started:'6'}),/SYNTHETIC_CATALOG/u);
  assert.equal(m.exports.verifyIssue413MultiWitness(proof,baseline,id),true);assert.throws(()=>m.exports.verifyIssue413MultiWitness(proof,baseline,id),/SYNTHETIC_CATALOG/u);
  proof=m.exports.captureIssue413MultiWitness(baseline,id);globalThis.__multiValue={...value,marker:2};assert.throws(()=>m.exports.verifyIssue413MultiWitness(proof,baseline,id),/SYNTHETIC_CATALOG/u);
  globalThis.__multiValue={valid:false};assert.throws(()=>m.exports.captureIssue413MultiWitness(baseline,id),/SYNTHETIC_CATALOG/u);
  const online={...baseline,scope:'ONLINE_REHEARSAL_ONLY'};m.exports.seed(online,{synthetic:true});assert.throws(()=>m.exports.captureIssue413MultiWitness(online,id),/SYNTHETIC_TARGET/u);
 }finally{delete globalThis.__multiValue;}
});
test('retained expense verification binds the lane and 354 ledger',()=>{
 const fs=require('node:fs'),path=require('node:path'),{runInThisContext}=require('node:vm');const file=path.join(__dirname,'task16-backup-acl-baseline.cjs'),m={exports:{}};
 const fakeRequire=name=>name.includes('voucher-354-profile.cjs')?{assertPrefix:(n,rows)=>{assert.equal(n,354);assert.deepEqual(rows,[354]);}}:require(name);
 runInThisContext(`(function(require,module,__dirname){${fs.readFileSync(file,'utf8')}\nassertBackupAclTarget=()=>true;runBackupAclTargetSql=(_b,_i,_a,sql)=>sql.includes('_prisma_migrations')?'[354]':sql.includes('status::text')?'payment_blocked':globalThis.__retainedResult;module.exports={...module.exports,seed:(key,v)=>targets.set(key,v)};})`,{filename:file})(fakeRequire,m,__dirname);
 try{for(const [lane,fileName] of [['execution','task12-expense-execution-retained-valid.json'],['finance','task12-expense-finance-retained-valid.json'],['receipt','task12-expense-receipt-retained-seed.json']]){
  const baseline={scope:'SYNTHETIC_TEST_ONLY',syntheticExpenseLane:lane,syntheticExpenseMode:'valid'};m.exports.seed(baseline,{synthetic:true});const material=JSON.parse(fs.readFileSync(path.resolve(__dirname,'../../../.github/task12-install-290/expense/valid',fileName),'utf8'));
  globalThis.__retainedResult=lane==='receipt'?'<NULL>':material.expected;assert.equal(m.exports.verifySyntheticExpenseRetained(baseline,{},lane),true);
  assert.throws(()=>m.exports.verifySyntheticExpenseRetained(baseline,{},'other'),/SYNTHETIC_TARGET/u);globalThis.__retainedResult='changed';assert.throws(()=>m.exports.verifySyntheticExpenseRetained(baseline,{},lane),/SYNTHETIC_RETAINED/u);
 }}finally{delete globalThis.__retainedResult;}
});
test('issue413 expense snapshots require the original ordered checkpoints on the same synthetic target',()=>{
 const fs=require('node:fs'),path=require('node:path'),{runInThisContext}=require('node:vm');const file=path.join(__dirname,'task16-backup-acl-baseline.cjs'),m={exports:{}};
 let stage=334,steps=[];const syntheticSha='a'.repeat(40);
 const modules={'post-business-checks.cjs':{orderedHistoryCatalogSql:()=>({expense:'EXPENSE',signed:'SIGNED'})},
  'expense-witness-346-profile.cjs':{assertCatalog:(n,_v,prior)=>{steps.push(n);if(n!==334)assert.ok(prior);},cashSql:'CASH',assertCash:v=>assert.equal(v.cash,true)},
  'expense-witness-349-profile.cjs':{catalogSql:'PRECISION',assertCheckpoint:n=>steps.push(n+1000),assertExpenseCatalog:()=>{}},
  'voucher-354-profile.cjs':{assertPrefix:(n,ledger)=>assert.deepEqual(ledger,[n])},'signed-settlement-350-profile.cjs':{assertCatalog:()=>steps.push(1350)}};
 const fakeRequire=name=>modules[path.basename(name)]??require(name);
 runInThisContext(`(function(require,module,__dirname){${fs.readFileSync(file,'utf8')}\nassertBackupAclTarget=()=>true;runBackupAclTargetSql=(_b,_i,_a,sql)=>JSON.stringify(sql.includes('_prisma_migrations')?[globalThis.__expenseStage]:sql.includes('PRECISION')?{expectedCostValidatorAfter348:'f'.repeat(64)}:sql.includes('CASH')?{cash:true}:sql.includes('SIGNED')?{expense:{expectedCostValidatorAfter348:'f'.repeat(64)},historical:{ok:true}}:{costValidator:{body:'e'.repeat(64)}});module.exports={...module.exports,seed:(key,v,id)=>{targets.set(key,v);issue413HistoryStages.set(key,{count:334,identity:id,settlement:{ok:true}});}};})`,{filename:file})(fakeRequire,m,__dirname);
 const baseline={scope:'SYNTHETIC_TEST_ONLY',syntheticSourceSha:syntheticSha},id={databaseOid:'1',systemIdentifier:'2',ownerOid:'3',adminOid:'4',started:'5'};m.exports.seed(baseline,{synthetic:true},id);
 try{globalThis.__expenseStage=stage;assert.throws(()=>m.exports.captureIssue413ExpenseCheckpoint(baseline,id,341),/SYNTHETIC_CATALOG/u);
  m.exports.captureIssue413ExpenseCheckpoint(baseline,id,334);assert.throws(()=>m.exports.captureIssue413ExpenseCheckpoint(baseline,{...id,started:'6'},341),/SYNTHETIC_CATALOG/u);
  for(stage=341;stage<=349;stage++){globalThis.__expenseStage=stage;m.exports.captureIssue413ExpenseCheckpoint(baseline,id,stage);}
  globalThis.__expenseStage=350;m.exports.captureIssue413SignedCheckpoint(baseline,id);assert.throws(()=>m.exports.captureIssue413SignedCheckpoint(baseline,id),/SYNTHETIC_CATALOG/u);
  assert.deepEqual(steps,[334,341,342,343,344,345,346,1346,1347,1348,1349,1350]);
 }finally{delete globalThis.__expenseStage;}
});
test('issue413 B7 and history snapshots reject changed target or catalog',()=>{
 const fs=require('node:fs'),path=require('node:path'),{runInThisContext}=require('node:vm');const file=path.join(__dirname,'task16-backup-acl-baseline.cjs'),m={exports:{}};
 const keys=['upward','tls','a08VoucherOwnerOnly','registeredVoucherScopeClosed','registeredVoucherReadScopeClosed','procurementArchiveScopeClosed','procurementDedicatedGuard','legacyExpenseScopeClosed','legacyExpenseDedicatedGuard','projectArchiveExactSuccessor','projectDraftScopeClosed','projectDraftDeferredCompletion','projectDraftFootprint','projectLegacyReviewClosed'];
 const b7=Object.fromEntries(keys.map(k=>[k,true])),id={databaseOid:'1',systemIdentifier:'2',ownerOid:'3',adminOid:'4',started:'5'},baseline={scope:'SYNTHETIC_TEST_ONLY'};
 const checks={orderedB7Sql354:()=> 'B7',orderedHistoryCatalogSql:()=>({takeover:'TAKEOVER',settlement:'SETTLEMENT',expense:'EXPENSE',signed:'SIGNED'}),assertOrderedHistoryPostchecks:({before,after})=>assert.deepEqual(after,before)};
 const fakeRequire=name=>name.includes('post-business-checks.cjs')?checks:name.includes('voucher-354-profile.cjs')?{assertPrefix:(n,rows)=>{assert.equal(n,354);assert.deepEqual(rows,[354]);}}:name.includes('expense-witness-346-profile.cjs')?{cashSql:'CASH',assertCash:()=>{}}:require(name);
 runInThisContext(`(function(require,module,__dirname){${fs.readFileSync(file,'utf8')}\nassertBackupAclTarget=()=>true;cash354GrantProof=()=>({valid:true,priorAcl:[]});cash354Matches=(a,b)=>require('node:util').isDeepStrictEqual(a,b);runBackupAclTargetSql=(_b,_i,_a,sql)=>JSON.stringify(sql.includes('_prisma_migrations')?[354]:sql.includes('B7')?globalThis.__b7:sql.includes('SIGNED')?{signed:true}:{ok:true});module.exports={...module.exports,seed:(key,v,stages)=>{targets.set(key,v);issue413Expense.set(key,stages);issue413HistoryStages.set(key,{count:334,identity:stages.identity,takeover:{ok:true}});}};})`,{filename:file})(fakeRequire,m,__dirname);
 m.exports.seed(baseline,{synthetic:true},{count:350,identity:id,signedAfter:{signed:true},expense346:{},cash344:{ok:true},checkpoints:{346:{expectedCostValidatorAfter348:'a'.repeat(64)}}});
 try{globalThis.__b7=b7;let proof=m.exports.captureIssue413B7(baseline,id);assert.throws(()=>m.exports.verifyIssue413B7(proof,baseline,{...id,started:'6'}),/SYNTHETIC_CATALOG/u);assert.equal(m.exports.verifyIssue413B7(proof,baseline,id),true);
  proof=m.exports.captureIssue413B7(baseline,id);globalThis.__b7={...b7,tls:false};assert.throws(()=>m.exports.verifyIssue413B7(proof,baseline,id),/SYNTHETIC_CATALOG/u);
  const history=m.exports.captureIssue413History(baseline,id);assert.equal(m.exports.verifyIssue413History(history,baseline,id),true);assert.throws(()=>m.exports.verifyIssue413History(history,baseline,id),/SYNTHETIC_CATALOG/u);
 }finally{delete globalThis.__b7;}
});
test('354 cash comparison permits only the proven ACL delta',()=>{
 const fs=require('node:fs'),path=require('node:path'),{runInThisContext}=require('node:vm');
 const file=path.join(__dirname,'task16-backup-acl-baseline.cjs'),m={exports:{}};
 runInThisContext(`(function(require,module,__dirname){${fs.readFileSync(file,'utf8')}\nmodule.exports={cash354Matches};})`,{filename:file})(require,m,__dirname);
 const old={writer:{body:'fixed',acl:['owner']},finish:{body:'fixed'},witnessRows:0},now={...old,writer:{...old.writer,acl:['owner','application']}};
 assert.equal(m.exports.cash354Matches(now,old,{valid:true,priorAcl:['owner'],currentAcl:['owner','application']}),true);
 for(const proof of [{valid:false,priorAcl:['owner']},{valid:true,priorAcl:['other']},{valid:true,priorAcl:null},null])assert.equal(m.exports.cash354Matches(now,old,proof),false);
 assert.equal(m.exports.cash354Matches(now,old,{valid:true,priorAcl:['owner'],currentAcl:['other']}),false);
 assert.equal(m.exports.cash354Matches({...now,finish:{body:'changed'}},old,{valid:true,priorAcl:['owner'],currentAcl:['owner','application']}),false);
 assert.equal(m.exports.cash354Matches({...now,writer:{...now.writer,body:'changed'}},old,{valid:true,priorAcl:['owner'],currentAcl:['owner','application']}),false);
});
test('recovery prefix ledger requires the same private target and source capability',()=>{
 const fs=require('node:fs'),path=require('node:path'),{runInThisContext}=require('node:vm');
 const file=path.join(__dirname,'task16-backup-acl-baseline.cjs'),m={exports:{}};
 const identity={ownerOid:'1'},baseline={scope:'SYNTHETIC_TEST_ONLY'},rows=Array.from({length:354},(_,i)=>({name:`row${i}`,sha256:'a'.repeat(64),finished:true,rolledBack:false}));
 const source={candidateSha:'a'.repeat(40),profile:{ledger:rows}},rollback={name:'row110',sha256:'a'.repeat(64),finished:false,rolledBack:true};
 const fake=name=>name.endsWith('task16-frozen-prefix203.cjs')?{verifiedReleaseRows:s=>{assert.equal(s,source);return rows;}}:
  name.endsWith('task12-expense-execution-recovery.cjs')?{expectedLedger:(ledger,count)=>[...ledger.slice(0,110),rollback,...ledger.slice(110,count)]}:require(name);
 runInThisContext(`(function(require,module,__dirname){${fs.readFileSync(file,'utf8')}\nassertBackupAclTarget=()=>true;module.exports={syntheticRecoveryExpectedLedger,assertSyntheticStageLedger,seed:(b,i,s,r)=>recoverySessions.set(b,{identity:i,source:s,record:r})};})`,{filename:file})(fake,m,__dirname);
 const call=(b=baseline,i=identity,s=source,n=203)=>m.exports.syntheticRecoveryExpectedLedger(b,i,s,n);
 assert.throws(()=>call(),/RECOVERY_PROOF/u);m.exports.seed(baseline,identity,source,{lane:'execution',sourceSha:source.candidateSha,rows:rows.slice(0,197)});
 const result=call();assert.equal(result.length,204);assert.deepEqual(result[110],rollback);assert.ok(Object.isFrozen(result));
 const final=call(baseline,identity,source,354);assert.equal(final.length,355);
 const recoveryBaseline={...baseline,syntheticExpenseMode:'recovery'};m.exports.seed(recoveryBaseline,identity,source,{lane:'execution',sourceSha:source.candidateSha,rows:rows.slice(0,197)});
 assert.doesNotThrow(()=>m.exports.assertSyntheticStageLedger(recoveryBaseline,identity,354,final));
 for(const bad of [final.filter((_,i)=>i!==110),[...final,rollback],final.map((row,i)=>i===110?{...row,sha256:'b'.repeat(64)}:row)])
  assert.throws(()=>m.exports.assertSyntheticStageLedger(recoveryBaseline,identity,354,bad),/RECOVERY_LEDGER/u);
 for(const args of [[{},identity,source,203],[baseline,{ownerOid:'2'},source,203],[baseline,identity,{...source},203],[baseline,identity,source,355]])assert.throws(()=>call(...args),/RECOVERY_PROOF/u);
});
test('recovery 289 invokes the original witness between exact ledger checks',async()=>{
 const fs=require('node:fs'),path=require('node:path'),{runInThisContext}=require('node:vm');
 const file=path.join(__dirname,'task16-backup-acl-baseline.cjs'),m={exports:{}},calls=[];
 const baseline={syntheticExpenseMode:'recovery'},identity={},source={candidateSha:'a'.repeat(40)};
 const witness=()=>({sql:'SELECT FIXED_WITNESS;',assert:value=>{calls.push('witness');assert.deepEqual(value,{ok:true});}});
 const fake=name=>name.includes('post-business-checks.cjs')?{orderedOutsideWitness289:mode=>{assert.ok(mode===undefined||mode==='final354');return witness();}}:require(name);
 runInThisContext(`(function(require,module,__dirname){${fs.readFileSync(file,'utf8')}\nassertBackupAclTarget=()=>true;assertSyntheticStageLedger=(_b,_i,n)=>{if(![289,354].includes(n))throw Error('ledger');globalThis.__recovery289.push('ledger:'+n);};verifySyntheticExpenseRecovery=async()=>globalThis.__recovery289.push('recovery');runBackupAclTargetSql=(_b,_i,_a,sql)=>JSON.stringify(sql.includes('_prisma_migrations')?[]:{ok:true});module.exports={verifySyntheticRecoveryOutside289,verifySyntheticRecoveryOutside354,seed:(b,s)=>recoverySessions.set(b,{source:s,record:{lane:'execution'}})};})`,{filename:file})(fake,m,__dirname);
 globalThis.__recovery289=calls;
 try{
  await assert.rejects(m.exports.verifySyntheticRecoveryOutside289(baseline,identity,source),/RECOVERY_PROOF/u);
  m.exports.seed(baseline,source);await m.exports.verifySyntheticRecoveryOutside289(baseline,identity,source);
  assert.deepEqual(calls,['ledger:289','recovery','witness','ledger:289']);
  calls.length=0;await m.exports.verifySyntheticRecoveryOutside354(baseline,identity,source);
  assert.deepEqual(calls,['ledger:354','recovery','witness','ledger:354']);
  await assert.rejects(m.exports.verifySyntheticRecoveryOutside289(baseline,identity,{...source}),/RECOVERY_PROOF/u);
 }finally{delete globalThis.__recovery289;}
});
test('recovery proof is one-use and bound to its original target and source',async()=>{
 const fs=require('node:fs'),path=require('node:path'),{runInThisContext}=require('node:vm');
 const file=path.join(__dirname,'task16-backup-acl-baseline.cjs'),m={exports:{}};
 const baseline={},identity={},source={candidateSha:'a'.repeat(40)};
 runInThisContext(`(function(require,module,__dirname){${fs.readFileSync(file,'utf8')}\ncheckSyntheticRecoveryLedger=async()=>true;module.exports={issueSyntheticExpenseRecoveryProof,consumeSyntheticExpenseRecoveryProof,seed:(b,r)=>syntheticRecovery.set(b,r)};})`,{filename:file})(require,m,__dirname);
 m.exports.seed(baseline,{lane:'finance',sourceSha:source.candidateSha});
 const token=await m.exports.issueSyntheticExpenseRecoveryProof(baseline,identity,source);
 assert.equal(await m.exports.consumeSyntheticExpenseRecoveryProof(token,baseline,identity,source),'finance');
 await assert.rejects(m.exports.consumeSyntheticExpenseRecoveryProof(token,baseline,identity,source),/RECOVERY_PROOF/u);
 const other={},otherIdentity={},otherSource={...source};m.exports.seed(other,{lane:'execution',sourceSha:source.candidateSha});
 const bad=await m.exports.issueSyntheticExpenseRecoveryProof(other,otherIdentity,otherSource);
 await assert.rejects(m.exports.consumeSyntheticExpenseRecoveryProof(bad,other,{},otherSource),/RECOVERY_PROOF/u);
 await assert.rejects(m.exports.consumeSyntheticExpenseRecoveryProof(bad,other,otherIdentity,otherSource),/RECOVERY_PROOF/u);
});
test('issue413 historical checks require 332 preimage then 333 and 334 on one target',()=>{
 const fs=require('node:fs'),path=require('node:path'),{runInThisContext}=require('node:vm');const file=path.join(__dirname,'task16-backup-acl-baseline.cjs'),m={exports:{}};let calls=[];
 const modules={'post-business-checks.cjs':{orderedHistoryCatalogSql:()=>({takeover:'TAKEOVER',settlement:'SETTLEMENT'})},
  'historical-takeover-333-profile.cjs':{assertCatalog:(_v,after)=>calls.push('takeover:'+after)},
  'historical-settlement-334-profile.cjs':{assertCatalog:(_v,before)=>calls.push('settlement:'+Boolean(before))},
  'voucher-354-profile.cjs':{assertPrefix:(n,ledger)=>assert.deepEqual(ledger,[n])}};
 const fakeRequire=name=>modules[path.basename(name)]??require(name);
 runInThisContext(`(function(require,module,__dirname){${fs.readFileSync(file,'utf8')}\nassertBackupAclTarget=()=>true;runBackupAclTargetSql=(_b,_i,_a,sql)=>JSON.stringify(sql.includes('_prisma_migrations')?[globalThis.__historyStage]:{ok:true});module.exports={...module.exports,seed:(key,v)=>targets.set(key,v)};})`,{filename:file})(fakeRequire,m,__dirname);
 const baseline={scope:'SYNTHETIC_TEST_ONLY',syntheticSourceSha:'a'.repeat(40)},id={databaseOid:'1',systemIdentifier:'2',ownerOid:'3',adminOid:'4',started:'5'};m.exports.seed(baseline,{synthetic:true});
 try{globalThis.__historyStage=332;assert.throws(()=>m.exports.captureIssue413HistoricalCheckpoint(baseline,id,333),/SYNTHETIC_CATALOG/u);m.exports.captureIssue413HistoricalCheckpoint(baseline,id,332);
  assert.throws(()=>m.exports.captureIssue413HistoricalCheckpoint(baseline,{...id,started:'6'},333),/SYNTHETIC_CATALOG/u);
  for(const n of [333,334]){globalThis.__historyStage=n;m.exports.captureIssue413HistoricalCheckpoint(baseline,id,n);}
  assert.deepEqual(calls,['takeover:false','takeover:true','settlement:false','takeover:true','settlement:true']);
 }finally{delete globalThis.__historyStage;}
});
test('issue413 adapter accepts only the fixed original and changes only isolated target guard',()=>{
 const fs=require('node:fs'),path=require('node:path'),api=require('./task16-backup-acl-baseline.cjs');
 const original=fs.readFileSync(path.join(__dirname,'../src/database/issue413-construction-enterprise-paid.pg.spec.ts'),'utf8');
 const result=api.adaptIssue413Spec(original,{database:'rehearsal',ownerName:'fixture_owner'});
 assert.equal(result,original.replace('!/^jg_task01_[a-f0-9]{32}$/u.test(orderedDatabase)','orderedDatabase !== "rehearsal"').replace('parsed.username !== "jg_task01_owner"','parsed.username !== "fixture_owner"'));
 assert.throws(()=>api.adaptIssue413Spec(original+' ',{database:'rehearsal',ownerName:'fixture_owner'}),/SOURCE/u);
 assert.throws(()=>api.adaptIssue413Spec(original,{database:'production',ownerName:'fixture_owner'}),/SOURCE/u);
});
test('issue414 adapter verifies original and exact fixed fixture before binding isolated TLS target',()=>{
 const fs=require('node:fs'),path=require('node:path'),{runInThisContext}=require('node:vm');const file=path.join(__dirname,'task16-backup-acl-baseline.cjs'),m={exports:{}};
 runInThisContext(`(function(require,module,__dirname){${fs.readFileSync(file,'utf8')}\nmodule.exports={adaptIssueFixture,adaptIssue403Guard,adaptIssue426A01Spec};})`,{filename:file})(require,m,__dirname);
 const profile=require('../../../.github/task12-install-295/contract-finance/issue-ordered/profiles.cjs').profileFor('issue414_353'),source=fs.readFileSync(path.join(__dirname,'..',profile.file),'utf8');
 const adapted=m.exports.adaptIssueFixture(source,{database:'rehearsal',ownerName:'fixture_owner'},profile,'issue414_353');
 assert.match(adapted,/orderedDatabase !== "rehearsal"/u);assert.match(adapted,/parsed\.username !== "fixture_owner"/u);assert.match(adapted,/parsed\.searchParams\.get\("sslcert"\) !== "\/tmp\/pgdata\/server\.crt"/u);
 assert.throws(()=>m.exports.adaptIssueFixture(source+' ',{database:'rehearsal',ownerName:'fixture_owner'},profile,'issue414_353'),/SOURCE/u);
 assert.throws(()=>m.exports.adaptIssueFixture(source,{database:'rehearsal',ownerName:'fixture_owner'},{...profile,fixtureDigest:'0'.repeat(64)},'issue414_353'),/SOURCE/u);
 const p403=require('../../../.github/task12-install-295/contract-finance/issue-ordered/profiles.cjs').profileFor('issue403_353'),s403=fs.readFileSync(path.join(__dirname,'..',p403.file),'utf8');
 assert.match(m.exports.adaptIssueFixture(s403,{database:'rehearsal',ownerName:'fixture_owner'},p403,'issue403_353'),/assertOrderedIssue333Database/u);
 const helper=fs.readFileSync(path.join(__dirname,'../test-support/ordered-issue333-fixture.ts'),'utf8'),adaptedHelper=m.exports.adaptIssue403Guard(helper,{database:'rehearsal',ownerName:'fixture_owner'});
 assert.match(adaptedHelper,/database !== "rehearsal"/u);assert.match(adaptedHelper,/target\.username !== "fixture_owner"/u);assert.throws(()=>m.exports.adaptIssue403Guard(helper+' ',{database:'rehearsal',ownerName:'fixture_owner'}),/SOURCE/u);
 for(const scope of ['issue405_353']){const p=require('../../../.github/task12-install-295/contract-finance/issue-ordered/profiles.cjs').profileFor(scope),s=fs.readFileSync(path.join(__dirname,'..',p.file),'utf8');
  const adapted=m.exports.adaptIssueFixture(s,{database:'rehearsal',ownerName:'fixture_owner'},p,scope);assert.match(adapted,/database !== "rehearsal"/u);assert.match(adapted,/target\.username !== "fixture_owner"/u);assert.match(adapted,/!target\.password/u);}
 const p411=require('../../../.github/task12-install-295/contract-finance/issue-ordered/profiles.cjs').profileFor('issue411_353'),s411=fs.readFileSync(path.join(__dirname,'..',p411.file),'utf8');
 const head=require('node:child_process').execFileSync('/usr/bin/git',['rev-parse','HEAD'],{cwd:path.join(__dirname,'../../..'),encoding:'utf8'}).trim();
 const a411=m.exports.adaptIssueFixture(s411,{database:'rehearsal',ownerName:'fixture_owner'},p411,'issue411_353',head);assert.match(a411,/!target\.password/u);assert.match(a411,/connection_limit/u);
 for(const scope of ['issue426_company_refund_353','issue426_legacy_projection_353']){const p=require('../../../.github/task12-install-295/contract-finance/issue-ordered/profiles.cjs').profileFor(scope),s=fs.readFileSync(path.join(__dirname,'..',p.file),'utf8');
  const a=m.exports.adaptIssueFixture(s,{database:'rehearsal',ownerName:'fixture_owner'},p,scope,head);assert.match(a,/ISSUE426_COMPANY_REFUND_APP_DATABASE_URL/u);assert.match(a,/fixture_owner/u);}
 const p416=require('../../../.github/task12-install-295/contract-finance/issue-ordered/profiles.cjs').profileFor('issue416_his_353'),s416=fs.readFileSync(path.join(__dirname,'..',p416.file),'utf8');
 const a416=m.exports.adaptIssueFixture(s416,{database:'rehearsal',ownerName:'fixture_owner',ownerOid:'123'},p416,'issue416_his_353');
 assert.match(a416,/current_user::regrole::oid = 123/u);assert.match(a416,/SELECT count\(\*\) = 354/u);assert.match(a416,/Boolean\(target\.port && target\.password\)/u);assert.match(a416,/server_version_num'\) = '160015'/u);
 const p404=require('../../../.github/task12-install-295/contract-finance/issue-ordered/profiles.cjs').profileFor('issue404_353'),s404=fs.readFileSync(path.join(__dirname,'..',p404.file),'utf8');
 const a404=m.exports.adaptIssueFixture(s404,{database:'rehearsal',ownerName:'fixture_owner'},p404,'issue404_353');assert.match(a404,/url\.username !== "fixture_owner"/u);
 const pa01=require('../../../.github/task12-install-295/contract-finance/issue-ordered/profiles.cjs').profileFor('issue426_a01_353'),sa01=fs.readFileSync(path.join(__dirname,'..',pa01.file),'utf8');
 const aa01=m.exports.adaptIssue426A01Spec(sa01,{database:'rehearsal',ownerName:'fixture_owner'});assert.match(aa01,/url\.username !== "fixture_owner"/u);assert.match(aa01,/database !== "rehearsal"/u);
 for(const scope of ['issue434_353','issue400_353','issue416_handover_353','issue420_353','issue421_353','issue421b_353','issue422_353']){const p=require('../../../.github/task12-install-295/contract-finance/issue-ordered/profiles.cjs').profileFor(scope),s=fs.readFileSync(path.join(__dirname,'..',p.file),'utf8');
  const a=m.exports.adaptIssueFixture(s,{database:'rehearsal',ownerName:'fixture_owner'},p,scope);assert.match(a,/fixture_owner/u);assert.match(a,/rehearsal/u);assert.match(a,scope==='issue434_353'?/sslmode/u:/sslcert/u);}
});
test('fixed issue413 consumer runs fixed suite and removes its temporary role',async()=>{
 const fs=require('node:fs'),path=require('node:path'),{runInThisContext}=require('node:vm');const file=path.join(__dirname,'task16-backup-acl-baseline.cjs'),m={exports:{}};
 const sourceSha=require('node:child_process').execFileSync('/usr/bin/git',['rev-parse','HEAD'],{cwd:path.join(__dirname,'../../..'),encoding:'utf8'}).trim(),id={database:'rehearsal',ownerName:'fixture_owner',ownerOid:'3'},baseline={scope:'SYNTHETIC_TEST_ONLY',syntheticSourceSha:sourceSha};let created=false,granted=false,removed=false,verified=[],jestFail=false;
 const guards={functions:[{},{},{}],triggers:['jg_payment_execution_refund_guard','jg_payment_refund_effective_capacity_v1','jg_payment_correction_refund_capacity'].map(x=>({function:x,enabled:'O'}))};
 const checks={orderedFundCatalogs:()=>({balance:'FUND'}),assertOrderedFundCatalogs:(a,b)=>assert.deepEqual(a,b),paymentRoleCreateSql:'CREATE FIXTURE;G1;G2;G3;',paymentRoleRevokeSql:'REVOKE FIXTURE',paymentRoleDropSql:'DROP FIXTURE',paymentGrantsSql:'ACL',paymentGuardsSql:'GUARDS',orderedSuiteComplete:()=>true};
 const fakeRequire=name=>name.includes('post-business-checks.cjs')?checks:name.includes('issue-ordered/profiles.cjs')?{profileFor:scope=>scope!=='issue413_353'?require('../../../.github/task12-install-295/contract-finance/issue-ordered/profiles.cjs').profileFor(scope):({file:'src/database/issue413-construction-enterprise-paid.pg.spec.ts',sourceDigest:'6210834ce2bc42f60ff8521588c0e8d6b3c07f4a4231fcffea000c33a582c1aa',titles:['one','two']})}:
  name.includes('payment-refund-353-profile.cjs')?{grantsSha256:'76755070eb7cfdcca7eccb8f4595a3185bb703eb8d0cdea2dce79a9261b83a6f'}:name==='node:child_process'?{spawnSync:(cmd,args,options)=>['/usr/bin/git','/usr/bin/python3'].includes(cmd)?require('node:child_process').spawnSync(cmd,args,options):args[0]==='image'?{status:0,stdout:sourceSha}:args.includes('cat')?{status:0,stdout:'{}'}:args.includes('-s')&&jestFail?{status:1,stdout:'',stderr:''}:{status:0,stdout:'',stderr:''}}:require(name);
 globalThis.__issue413Sql=(_b,_i,actor,sql)=>{if(sql.includes('\\set runtime_role')){granted=true;return '';}if(sql.includes('NOT EXISTS'))return created&&!removed?'f':'t';if(sql==='CREATE FIXTURE;'){created=true;return '';}if(sql==='REVOKE FIXTURE'){granted=false;return '';}if(sql==='DROP FIXTURE'){removed=true;return '';}if(sql.includes('ACL'))return JSON.stringify({restricted:true,functionCount:granted?3:0});if(sql.includes('GUARDS'))return JSON.stringify(guards);return JSON.stringify({ok:true});};
 globalThis.__issue413Verified=verified;
 runInThisContext(`(function(require,module,__dirname){${fs.readFileSync(file,'utf8')}\nassertBackupAclTarget=()=>true;runBackupAclTargetSql=globalThis.__issue413Sql;enableSyntheticOwnerScram=b=>{targets.get(b).ownerSecret='a'.repeat(64);};captureIssue413B7=captureIssue413MultiWitness=captureIssue413History=()=>({});verifyIssue413B7=verifyIssue413MultiWitness=verifyIssue413History=()=>globalThis.__issue413Verified.push(true);module.exports={...module.exports,seed:(key,v)=>targets.set(key,v)};})`,{filename:file})(fakeRequire,m,__dirname);
 m.exports.seed(baseline,{synthetic:true,docker:'/fixture',cid:'fixture',env:{},image:'fixture'});
 try{const result=await m.exports.runSyntheticIssue413(baseline,id);assert.equal(result.status,'PASSED_SYNTHETIC_354_ONLY');assert.equal(result.tests,2);assert.equal(removed,true);assert.equal(verified.length,3);
  created=false;granted=false;removed=false;jestFail=true;await assert.rejects(m.exports.runSyntheticIssue413(baseline,id),/SYNTHETIC_BUSINESS_FAILED/u);assert.equal(removed,true);assert.equal(granted,false);
  created=false;granted=false;removed=false;jestFail=false;const issue414=await m.exports.runSyntheticIssue413(baseline,id,'issue414_353');assert.equal(issue414.tests,1);assert.equal(issue414.scope,'issue414_353');assert.equal(removed,true);
  created=false;granted=false;removed=false;const issue403=await m.exports.runSyntheticIssue413(baseline,id,'issue403_353');assert.equal(issue403.tests,3);assert.equal(issue403.scope,'issue403_353');assert.equal(removed,true);
  created=false;granted=false;removed=false;const issue405=await m.exports.runSyntheticIssue413(baseline,id,'issue405_353');assert.equal(issue405.tests,1);assert.equal(issue405.scope,'issue405_353');assert.equal(removed,true);
  created=false;granted=false;removed=false;const issue411=await m.exports.runSyntheticIssue413(baseline,id,'issue411_353');assert.equal(issue411.tests,2);assert.equal(issue411.scope,'issue411_353');assert.equal(removed,true);
  created=false;granted=false;removed=false;const issue416=await m.exports.runSyntheticIssue413(baseline,id,'issue416_his_353');assert.equal(issue416.tests,3);assert.equal(issue416.scope,'issue416_his_353');assert.equal(removed,true);
  created=false;granted=false;removed=false;const issue404=await m.exports.runSyntheticIssue413(baseline,id,'issue404_353');assert.equal(issue404.tests,3);assert.equal(issue404.scope,'issue404_353');assert.equal(removed,true);
  created=false;granted=false;removed=false;const a01=await m.exports.runSyntheticIssue413(baseline,id,'issue426_a01_353');assert.equal(a01.tests,2);assert.equal(a01.scope,'issue426_a01_353');assert.equal(removed,true);
  for(const [scope,count] of [['issue400_353',1],['issue416_handover_353',1],['issue420_353',3],['issue421_353',6],['issue421b_353',5],['issue422_353',4]]){created=false;granted=false;removed=false;const result=await m.exports.runSyntheticIssue413(baseline,id,scope);assert.equal(result.scope,scope);assert.equal(result.tests,count);assert.equal(removed,true);}
  for(const [scope,count] of [['issue418_recognized_dedup_353',1],['issue418_signed_operating_353',1],['issue418_paired_funds_353',2],['issue418_cash_attribution_353',3],['issue418_source_unique_353',1],['issue418_guard_353',1],['issue418_contract_drilldown_353',1]]){created=false;granted=false;removed=false;const result=await m.exports.runSyntheticIssue413(baseline,id,scope);assert.equal(result.scope,scope);assert.equal(result.tests,count);assert.equal(removed,true);}
  for(const [scope,count] of [['issue434_353',1],['issue435_353',2]]){created=false;granted=false;removed=false;const result=await m.exports.runSyntheticIssue413(baseline,id,scope);assert.equal(result.scope,scope);assert.equal(result.tests,count);assert.equal(removed,true);}
 }
 finally{delete globalThis.__issue413Sql;delete globalThis.__issue413Verified;}
});
test('426 restricted projection restores runtime grants and columns even when the suite fails',async()=>{
 const fs=require('node:fs'),path=require('node:path'),{runInThisContext}=require('node:vm'),cp=require('node:child_process');const file=path.join(__dirname,'task16-backup-acl-baseline.cjs'),m={exports:{}};
 const sha=cp.execFileSync('/usr/bin/git',['rev-parse','HEAD'],{cwd:path.join(__dirname,'../../..'),encoding:'utf8'}).trim(),id={database:'rehearsal',ownerName:'fixture_owner',ownerOid:'3'},baseline={scope:'SYNTHETIC_TEST_ONLY',syntheticSourceSha:sha};
 let temp=false,restricted=false,runtime=false,columns=false,transfer=false,fail=false;
 const guards={functions:[{},{},{}],triggers:['jg_payment_execution_refund_guard','jg_payment_refund_effective_capacity_v1','jg_payment_correction_refund_capacity'].map(x=>({function:x,enabled:'O'}))};
 const checks={orderedFundCatalogs:()=>({balance:'FUND'}),assertOrderedFundCatalogs:(a,b)=>assert.deepEqual(a,b),paymentRoleCreateSql:'CREATE FIXTURE;G1;G2;G3;',paymentRoleRevokeSql:'REVOKE ROLE',paymentRuntimeRevokeSql:'REVOKE RUNTIME',paymentRoleDropSql:'DROP ROLE',paymentGrantsSql:'ACL jg_payment_refund_353_runtime',paymentGuardsSql:'GUARDS',orderedSuiteComplete:()=>true};
 const acl={snapshotSql:'COLUMNS',validateSnapshot:rows=>assert.equal(rows.length,1),commands:(_rows,action)=>action+' COLUMNS'};
 const fakeRequire=name=>name.includes('post-business-checks.cjs')?checks:name.includes('issue426-company-read-acl.cjs')?acl:name.includes('payment-refund-353-profile.cjs')?{grantsSha256:'76755070eb7cfdcca7eccb8f4595a3185bb703eb8d0cdea2dce79a9261b83a6f'}:name==='node:child_process'?{spawnSync:(cmd,args,options)=>['/usr/bin/git','/usr/bin/python3'].includes(cmd)?cp.spawnSync(cmd,args,options):args[0]==='image'?{status:0,stdout:sha}:args.includes('cat')?{status:0,stdout:'{}'}:args.includes('-s')&&fail?{status:1}:{status:0,stdout:'',stderr:''}}:require(name);
 globalThis.__projectionSql=(_b,_i,_actor,sql)=>{
  if(sql.includes('\\set runtime_role jg_payment_refund_353_runtime')){restricted=true;return '';}
  if(sql.includes('\\set runtime_role jg_task01_runtime')){runtime=true;return '';}
  if(sql.includes('SELECT NOT EXISTS'))return temp?'f':'t';if(sql==='CREATE FIXTURE;'){temp=true;return '';}
  if(sql==='REVOKE ROLE'){restricted=false;return '';}if(sql==='REVOKE RUNTIME'){runtime=false;return '';}if(sql==='DROP ROLE'){temp=false;return '';}
  if(sql==='GRANT COLUMNS'){columns=true;return '';}if(sql==='REVOKE COLUMNS'){columns=false;return '';}
  if(sql.startsWith('GRANT EXECUTE ON FUNCTION public.jg_company')){transfer=true;return '';}if(sql.startsWith('REVOKE EXECUTE ON FUNCTION public.jg_company')){transfer=false;return '';}
  if(sql.includes('NOT has_any_column_privilege'))return 't';if(sql.includes('COLUMNS'))return JSON.stringify([{allowed:columns}]);
  if(sql.includes('ACL jg_task01_runtime'))return JSON.stringify({restricted:true,functionCount:runtime?3:0});
  if(sql.includes('ACL jg_payment_refund_353_runtime'))return JSON.stringify({restricted:true,functionCount:restricted?3:0});
  if(sql.includes("'requestId'"))return JSON.stringify({requestId:true,requestProject:true,executionId:true,executionRequest:true,refundAmount:true});
  if(sql.includes('jg_company_transfer_correction_delta'))return JSON.stringify({allowed:transfer,grantable:false,publicAllowed:false});
  if(sql.includes('GUARDS'))return JSON.stringify(guards);return JSON.stringify({ok:true});
 };
 runInThisContext(`(function(require,module,__dirname){${fs.readFileSync(file,'utf8')}\nassertBackupAclTarget=()=>true;runBackupAclTargetSql=globalThis.__projectionSql;enableSyntheticOwnerScram=b=>{targets.get(b).ownerSecret='a'.repeat(64);};captureIssue413B7=captureIssue413MultiWitness=captureIssue413History=()=>({});verifyIssue413B7=verifyIssue413MultiWitness=verifyIssue413History=()=>true;module.exports={...module.exports,seed:(key,v)=>targets.set(key,v)};})`,{filename:file})(fakeRequire,m,__dirname);
 m.exports.seed(baseline,{synthetic:true,docker:'/fixture',cid:'fixture',env:{},image:'fixture',runtimeSecret:'b'.repeat(96)});
 try{for(const scope of ['issue426_company_refund_353','issue426_legacy_projection_353']){const result=await m.exports.runSyntheticIssue413(baseline,id,scope);assert.equal(result.scope,scope);assert.equal(temp||restricted||runtime||columns||transfer,false);}
  fail=true;await assert.rejects(m.exports.runSyntheticIssue413(baseline,id,'issue426_company_refund_353'),/SYNTHETIC_BUSINESS_FAILED/u);assert.equal(temp||restricted||runtime||columns||transfer,false);
 }finally{delete globalThis.__projectionSql;}
});
test('expense staged guards bind the isolated owner and preserve original checks',()=>{
 const fs=require('node:fs'),path=require('node:path'),{createRequire}=require('node:module'),{runInThisContext}=require('node:vm');
 const filename=path.join(__dirname,'task16-backup-acl-baseline.cjs'),m={exports:{}},real=createRequire(filename);
 let code=fs.readFileSync(filename,'utf8').replace('function assertBackupAclTarget(baseline,identity){','function originalAssertBackupAclTarget(baseline,identity){').replace('function getBackupAclTargetIdentity(baseline){','function assertBackupAclTarget(){return true;}\nfunction getBackupAclTargetIdentity(baseline){');
 code=code.replace('function runBackupAclTargetSql(baseline,identity,actor,sql,{runtimeRole=false}={}){','function originalRunBackupAclTargetSql(baseline,identity,actor,sql,{runtimeRole=false}={}){');
 code=code.replace('function enableSyntheticOwnerScram(baseline,identity){',`function runBackupAclTargetSql(){return JSON.stringify({role:'fixture_owner',sameSession:true,ownerOid:'123',tls:true,ledger:[]});}\nfunction enableSyntheticOwnerScram(baseline,identity){`);
 code+='\nmodule.exports={...module.exports,seed:b=>targets.set(b,{synthetic:true})};';
 const fake=name=>name.endsWith('/voucher-354-profile.cjs')?{assertPrefix:(n,ledger)=>{assert.equal(n,354);assert.ok(Array.isArray(ledger));}}:real(name);
 runInThisContext(`(function(require,module,__dirname){${code}\n})`,{filename})(fake,m,__dirname);
 const b={scope:'SYNTHETIC_TEST_ONLY'},identity={database:'rehearsal',ownerName:'fixture_owner',ownerOid:'123'};m.exports.seed(b);
 for(const lane of ['execution','finance','receipt']){b.syntheticExpenseLane=lane;const out=m.exports.stageSyntheticExpenseApp(b,identity,lane);assert.match(out.source,/fixture_owner/);assert.match(out.source,/rehearsal/);assert.match(out.source,/sslmode/);assert.match(out.source,/sslaccept/);if(lane==='receipt'){assert.match(out.source,/d.datdba = 123 AND current_user::regrole::oid = 123/);assert.match(out.source,/session_user = current_user/);assert.match(out.source,/353, 354/);}}
 assert.throws(()=>m.exports.stageSyntheticExpenseApp(b,identity,'execution'),/SYNTHETIC_TARGET/);
 assert.throws(()=>m.exports.stageSyntheticExpenseApp(b,identity,'unknown'),/SYNTHETIC_TARGET/);
});

test('A28 restores temporary owner role capability after success and business failure',async()=>{
 const fs=require('node:fs'),path=require('node:path'),{runInThisContext}=require('node:vm');
 const file=path.join(__dirname,'task16-backup-acl-baseline.cjs'),m={exports:{}},sha='a'.repeat(40);
 const baseline={scope:'SYNTHETIC_TEST_ONLY',syntheticSourceSha:sha},id={database:'rehearsal',ownerName:'fixture_owner',ownerOid:'3',adminOid:'4',databaseOid:'5',systemIdentifier:'6'};
 let elevated=false,created=false,granted=false,helper=false,fail=false;
 const checks={orderedA28Sources:()=>({spec:'fixed spec',qualification:'fixed qualification'}),orderedFundCatalogs:()=>({}),assertOrderedFundCatalogs:()=>{},orderedSuiteComplete:()=>true,paymentRoleCreateSql:'CREATE FIXTURE; GRANT ONE; GRANT TWO; GRANT THREE;',paymentRoleRevokeSql:'REVOKE FIXTURE',paymentRoleDropSql:'DROP FIXTURE',paymentGrantsSql:'ACL',paymentGuardsSql:'GUARDS'};
 const guards={functions:[1,2,3],triggers:['jg_payment_execution_refund_guard','jg_payment_refund_effective_capacity_v1','jg_payment_correction_refund_capacity'].map(name=>({function:name,enabled:'O'}))};
 const fakeRequire=name=>name.includes('post-business-checks.cjs')?checks:name==='node:child_process'?{spawnSync:(_cmd,args,options)=>args[0]==='image'?{status:0,stdout:sha}:args.includes('cat')?{status:0,stdout:'{}'}:args.includes('-s')&&String(options?.input).includes('NODE_ENV=test')&&fail?{status:1,stdout:'',stderr:''}:{status:0,stdout:'',stderr:''}}:require(name);
 globalThis.__a28Sql=(_b,_i,_actor,sql)=>{
  if(sql.includes('json_build_object')&&sql.includes('createRole'))return JSON.stringify({oid:'3',createRole:elevated,super:false});
  if(sql.includes(' CREATEROLE;')){elevated=true;return '';}
  if(sql.includes(' NOCREATEROLE;')){elevated=false;return '';}
  if(sql.includes('rolcreaterole AND NOT rolsuper'))return elevated?'t':'f';
  if(sql.includes('pg_hba_file_rules'))return 't';
  if(sql.startsWith('CREATE FUNCTION public.jg_a28_synthetic_cleanup_v1()')){helper=true;return '';}
  if(sql.startsWith('DROP FUNCTION IF EXISTS public.jg_a28_synthetic_cleanup_v1()')){helper=false;return '';}
  if(sql.includes("to_regprocedure('public.jg_a28_synthetic_cleanup_v1()') IS NULL"))return helper?'f':'t';
  if(sql.includes("to_regprocedure('public.jg_a28_synthetic_cleanup_v1()')"))return helper?'t':'f';
  if(sql.includes('\\set runtime_role')){granted=true;return '';}
  if(sql.includes('rolname='))return 't';
  if(sql.includes('NOT EXISTS'))return created?'f':'t';
  if(sql==='CREATE FIXTURE;'){created=true;return '';}
  if(sql==='DROP FIXTURE'){created=false;return '';}
  if(sql==='REVOKE FIXTURE'){granted=false;return '';}
  if(sql.includes('ACL'))return JSON.stringify({restricted:true,functionCount:granted?3:0});
  if(sql.includes('GUARDS'))return JSON.stringify(guards);
  return '{}';
 };
 runInThisContext(`(function(require,module,__dirname){${fs.readFileSync(file,'utf8')}\nassertBackupAclTarget=()=>true;runBackupAclTargetSql=globalThis.__a28Sql;enableSyntheticOwnerScram=b=>{targets.get(b).ownerSecret='a'.repeat(64);};captureIssue413B7=captureIssue413MultiWitness=captureIssue413History=()=>({});verifyIssue413B7=verifyIssue413MultiWitness=verifyIssue413History=()=>true;module.exports={...module.exports,seed:(key,v)=>targets.set(key,v)};})`,{filename:file})(fakeRequire,m,__dirname);
 m.exports.seed(baseline,{synthetic:true,docker:'/fixture',cid:'fixture',env:{},image:'fixture'});
 try{
  const ok=await m.exports.runSyntheticIssue413(baseline,id,'historical_takeover_a28_354');assert.equal(ok.tests,3);assert.equal(elevated,false);assert.equal(created,false);assert.equal(helper,false);
  fail=true;await assert.rejects(m.exports.runSyntheticIssue413(baseline,id,'historical_takeover_a28_354'),/SYNTHETIC_BUSINESS_FAILED/u);assert.equal(elevated,false);assert.equal(created,false);assert.equal(helper,false);
 }finally{delete globalThis.__a28Sql;}
});

test('one-use business target waits for the fixed container to disappear',()=>{
 const fs=require('node:fs'),path=require('node:path'),{runInThisContext}=require('node:vm');
 const file=path.join(__dirname,'task16-backup-acl-baseline.cjs'),module={exports:{}};let probes=0,removed=0;
 const fakeRequire=name=>name==='node:child_process'?{spawnSync:(_cmd,args)=>args[0]==='stop'?{status:0}:{status:0,stdout:++probes===1?'fixture\n':''}}:
  name==='node:fs'?{...fs,rmSync:()=>{removed++;}}:require(name);
 runInThisContext(`(function(require,module,__dirname){${fs.readFileSync(file,'utf8')}\nmodule.exports={...module.exports,seed:(key,value)=>targets.set(key,value)};})`,{filename:file})(fakeRequire,module,__dirname);
 const key={};module.exports.seed(key,{docker:'/docker',cid:'fixture',temp:'/fixture',env:{},accountBatch:true});
 module.exports.closeBackupAclTarget(key);assert.equal(probes,2);assert.equal(removed,1);
});

test('retained payment final check requires its synthetic target, ledger, and both original readbacks',async()=>{
 const fs=require('node:fs'),path=require('node:path'),{runInThisContext}=require('node:vm');
 const file=path.join(__dirname,'task16-backup-acl-baseline.cjs'),m={exports:{}};
 const suffix=`\nassertBackupAclTarget=()=>true;assertSyntheticStageLedger=(_b,_i,n,r)=>{if(n!==354||r[0]!==354)throw Error('BAD_LEDGER');};runBackupAclTargetSql=(_b,_i,_a,sql)=>sql.includes('_prisma_migrations')?JSON.stringify(globalThis.__paymentLedger):sql.includes('idempotencyKey')?globalThis.__paymentFirst:globalThis.__paymentSecond;module.exports={...module.exports,seed:(b,t)=>targets.set(b,t)};`;
 runInThisContext(`(function(require,module,__dirname){${fs.readFileSync(file,'utf8')}${suffix}})`,{filename:file})(require,m,__dirname);
 const baseline={scope:'SYNTHETIC_TEST_ONLY',syntheticPaymentValid:true};m.exports.seed(baseline,{synthetic:true});
 try{
  globalThis.__paymentLedger=[354];globalThis.__paymentFirst='legacy:payment_execution:retained_valid_execution|retained_valid_company|存量迁移验收建设有限公司|91310000RETAINED01|retained_valid_executor|retained_valid_executor';globalThis.__paymentSecond='effective|400';
  assert.equal((await m.exports.verifySyntheticPaymentRetained(baseline,{})).scope,'payment_valid_354');
  globalThis.__paymentSecond='changed';await assert.rejects(m.exports.verifySyntheticPaymentRetained(baseline,{}),/PAYMENT_RETAINED_VALID_FACTS/u);
  globalThis.__paymentSecond='effective|400';globalThis.__paymentLedger=[353];await assert.rejects(m.exports.verifySyntheticPaymentRetained(baseline,{}),/BAD_LEDGER/u);
  const other={scope:'ONLINE_REHEARSAL_ONLY',syntheticPaymentValid:true};m.exports.seed(other,{synthetic:true});await assert.rejects(m.exports.verifySyntheticPaymentRetained(other,{}),/SYNTHETIC_TARGET/u);
 }finally{delete globalThis.__paymentLedger;delete globalThis.__paymentFirst;delete globalThis.__paymentSecond;}
});

test('v7 synthetic parameter ACL allows only the exact temporary owner SET and exact restoration',()=>{
 const fs=require('node:fs'),path=require('node:path'),{runInThisContext}=require('node:vm');
 const file=path.join(__dirname,'task16-backup-acl-baseline.cjs'),m={exports:{}};
 runInThisContext(`(function(require,module,__dirname){${fs.readFileSync(file,'utf8')}\nmodule.exports={plan:fundV7ReplicaParameterPlan};})`,{filename:file})(require,m,__dirname);
 const plan=m.exports.plan('fixture_owner','11','fixture_runtime','10');
 const before={raw:null,entries:[],ownerValid:true,ownerCanSet:false,runtimeCanSet:false};
 const admin=(privilege)=>({grantor:'10',grantee:'10',privilege,grantable:false});
 const grant={grantor:'10',grantee:'11',privilege:'SET',grantable:false};
 const after={...before,raw:['materialized'],ownerCanSet:true,entries:[admin('ALTER SYSTEM'),admin('SET'),grant]};
 assert.doesNotThrow(()=>plan.before(before));assert.doesNotThrow(()=>plan.granted(after,before));assert.doesNotThrow(()=>plan.restored(before,before));
 assert.match(plan.grantSql,/^GRANT SET ON PARAMETER session_replication_role TO /u);
 assert.match(plan.revokeSql,/^REVOKE SET ON PARAMETER session_replication_role FROM /u);
 assert.throws(()=>m.exports.plan('fixture_runtime','11','fixture_runtime','10'),/SYNTHETIC_BUSINESS_ACL/u);
 assert.throws(()=>plan.before({...before,ownerCanSet:true}),/SYNTHETIC_BUSINESS_ACL/u);
 assert.throws(()=>plan.before({...before,runtimeCanSet:true}),/SYNTHETIC_BUSINESS_ACL/u);
 assert.throws(()=>plan.granted({...after,entries:[...after.entries,{...grant,grantee:'12'}]},before),/SYNTHETIC_BUSINESS_ACL/u);
 assert.throws(()=>plan.granted({...after,entries:[...after.entries.slice(0,2),{...grant,grantable:true}]},before),/SYNTHETIC_BUSINESS_ACL/u);
 assert.throws(()=>plan.restored(after,before),/SYNTHETIC_BUSINESS_CLEANUP_UNKNOWN/u);
});
