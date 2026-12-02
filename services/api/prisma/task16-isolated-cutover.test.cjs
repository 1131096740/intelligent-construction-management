'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),{runInThisContext}=require('node:vm');
test('recovered known references reject dangling IDs and missing generations or bytes',t=>{
 const os=require('node:os'),{createHash}=require('node:crypto'),hash=b=>createHash('sha256').update(b).digest('hex');
 const tmp=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'jg-reference-test-')));t.after(()=>fs.rmSync(tmp,{recursive:true,force:true}));
 const restore=path.join(tmp,'restore'),blobs=path.join(restore,'blobs');fs.mkdirSync(restore,{mode:0o700});fs.mkdirSync(blobs,{mode:0o700});
 const bytes=Buffer.from('fixture'),digest=hash(bytes),sha='a'.repeat(40),file=path.join(tmp,'manifest.json'),blob=path.join(blobs,digest+'.blob');
 const manifest={candidateSha:sha,captureScope:'complete-bucket',objects:[{bucket:'fixture',objectKey:'file',databaseFileIds:['id'],versions:[{versionId:'v1',isDeleteMarker:false,isLatest:true,sizeBytes:bytes.length,contentSha256:digest,blobName:digest+'.blob'},{versionId:'v0',isDeleteMarker:true,isLatest:false}]}]};
 let raw;const saveManifest=()=>{raw=Buffer.from(JSON.stringify(manifest)+'\n');fs.writeFileSync(file,raw,{mode:0o600});fs.writeFileSync(path.join(restore,'private-object-backup-manifest.json'),raw,{mode:0o600});};saveManifest();fs.writeFileSync(blob,bytes,{mode:0o600});
 const catalog=[{name:'FileObject',columns:['id','bucket','objectKey','sizeBytes','contentSha256','supersedesFileObjectId']},{name:'ContractDraftAttachment',columns:['fileId']},{name:'ContractGeneratedDocument',columns:['inputSnapshot']}];
 let actualCatalog=catalog,rows=[{source:'ContractDraftAttachment.fileId',id:'id',matched:'id',bucket:'fixture',objectKey:'file',sizeBytes:bytes.length,contentSha256:digest}],sql='';
 const resource={assertBackupAclTarget:()=>true,runBackupAclTargetSql(_b,_i,_a,q){sql=q;return JSON.stringify(q.includes('FROM pg_class c JOIN pg_namespace')?actualCatalog:rows);}};
 const filename=path.join(__dirname,'task16-readonly-cutover.cjs'),mod={exports:{}},fakeRequire=name=>name==='./task16-backup-acl-baseline.cjs'?resource:require(name);
 runInThisContext(`(function(require,module,__dirname){${fs.readFileSync(filename,'utf8')}\n})`,{filename})(fakeRequire,mod,__dirname);
 const execute=()=>mod.exports.verifyRecoveredReferences({baseline:{},identity:{}},{manifestPath:file,restoreRoot:restore,manifestSha256:hash(raw),candidateSha:sha,sourceCatalog:catalog});
 const result=execute();assert.equal(result.referenceCount,1);assert.equal(result.deleteMarkerCount,1);assert.equal(result.status,'RECOVERED_KNOWN_REFERENCES_CHECKED_NOT_ADMISSION');assert.equal(result.omittedSourceCount,0);assert.ok(result.historicallyAbsentSources.includes('PaymentExecution.voucherFileId'));assert.equal(result.executionAllowed,false);
 assert.match(sql,/LEFT JOIN public\."FileObject"/u);assert.match(sql,/inputSnapshot\.attachmentFiles/u);
 rows=[{...rows[0],matched:null}];assert.throws(execute,/TASK16_READONLY_CUTOVER/u);rows=[{...rows[0],matched:'id',contentSha256:'f'.repeat(64)}];assert.throws(execute,/TASK16_READONLY_CUTOVER/u);
 rows=[{...rows[0],contentSha256:digest}];fs.writeFileSync(blob,'changed',{mode:0o600});assert.throws(execute,/TASK16_READONLY_CUTOVER/u);fs.writeFileSync(blob,bytes,{mode:0o600});
 manifest.objects[0].versions[0].isLatest=false;manifest.objects[0].versions[1].isLatest=true;saveManifest();assert.throws(execute,/TASK16_READONLY_CUTOVER/u);
 manifest.objects[0].versions[0].isLatest=true;manifest.objects[0].versions[1].isLatest=false;
 manifest.objects[0].versions.push({versionId:'historic',isDeleteMarker:false,isLatest:false,sizeBytes:1,contentSha256:'e'.repeat(64),blobName:'e'.repeat(64)+'.blob'});saveManifest();assert.throws(execute,/TASK16_READONLY_CUTOVER/u);
 manifest.objects[0].versions.pop();saveManifest();actualCatalog=catalog.map(x=>x.name==='ContractDraftAttachment'?{...x,columns:[]}:x);assert.throws(execute,/TASK16_READONLY_CUTOVER/u);
});
// The existing frozen-migration-pg fixture supplies its own disposable, networkless PostgreSQL 16 container.
test('frozen reconciliation catches reassigned equal debts, old signatures, and unexpected refund facts',
 {skip:!process.env.TASK16_FROZEN_PG_FIXTURE},()=>{
 const container=process.env.TASK16_FROZEN_PG_FIXTURE;
 assert.match(container,/^frozen-migration-test-[a-f0-9]{12}$/u);
 const {execFileSync}=require('node:child_process');
 const sql=input=>execFileSync('docker',['exec','-i',container,'psql','-XqAt','-v','ON_ERROR_STOP=1','-U','postgres','-d','postgres'],
  {input,encoding:'utf8',stdio:['pipe','pipe','pipe']}).trim();
 const resource={assertBackupAclTarget:()=>true,runBackupAclTargetSql(_baseline,_identity,actor,request){
  assert.equal(actor,'admin');assert.match(request,/BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;/u);return sql(request);}};
 const filename=path.join(__dirname,'task16-readonly-cutover.cjs'),mod={exports:{}};
 const load=name=>name==='./task16-backup-acl-baseline.cjs'?resource:require(name);
 const code=fs.readFileSync(filename,'utf8');
 const catalogue=runInThisContext(`(function(require,module,__dirname){${code}\nreturn selectedBusiness;})`,{filename})(load,mod,__dirname);
 const names=['InterEntityRelationshipEntry','ApprovalActionLog','CompanyTransfer','PaymentExecutionRefund','SupplierBalanceAccount','ExpenseClaim','SignedContractSettlement'];
 for(const name of names)assert.ok(catalogue.has(name),'missing '+name);
 for(const name of catalogue.keys())if(!names.includes(name))catalogue.delete(name);
 sql(`CREATE TABLE "InterEntityRelationshipEntry"(id text PRIMARY KEY,"projectId" text,"creditorCompanyId" text,"amountCents" bigint);
   INSERT INTO "InterEntityRelationshipEntry" VALUES ('one','p','a',100),('two','p','b',100);
   CREATE TABLE "ApprovalActionLog"(id text PRIMARY KEY,"approvalInstanceId" text,"actorUserId" text,"signatureSha256Snapshot" text);
   INSERT INTO "ApprovalActionLog" VALUES ('act','round','actor','signed-digest');
   CREATE TABLE "CompanyTransfer"(id text PRIMARY KEY,kind text,"sourceCompanyId" text);
   INSERT INTO "CompanyTransfer" VALUES ('loan','repayment','a');
   CREATE TABLE "CompanyEntity"(id text PRIMARY KEY);
   INSERT INTO "CompanyEntity" VALUES ('other');
   CREATE TABLE "ExpenseClaim"(id text PRIMARY KEY,status text,"projectId" text,"generalProcurementId" text,"claimType" text);
   INSERT INTO "ExpenseClaim" VALUES ('claim','draft','project',NULL,'reimbursement');
   CREATE TABLE "SupplierBalanceAccount"(id text PRIMARY KEY);`);
 const isolation={baseline:{},identity:{}},api=mod.exports;
 const proofs=Array.from({length:8},()=>api.captureReadonlyCutover(isolation,{business:true}));
 sql(`CREATE TABLE "PaymentExecutionRefund"(id text PRIMARY KEY);
   CREATE TABLE "SignedContractSettlement"(id text PRIMARY KEY,state text,"amountYuan" numeric(24,4));
   ALTER TABLE "ExpenseClaim" ADD COLUMN "actualPurchaseBatchId" text, ADD COLUMN "requestedAmountYuan" numeric(24,4);
   ALTER TABLE "CompanyTransfer" ADD COLUMN "repaymentDebtorCompanyId" text;
   UPDATE "CompanyTransfer" SET "repaymentDebtorCompanyId"="sourceCompanyId";`);
 sql(fs.readFileSync(path.join(__dirname,'migrations/20261129007000_expense_cost_bearing_company/migration.sql'),'utf8'));
 const checked=api.verifyReadonlyCutover(proofs[0],isolation);
 assert.equal(checked.tables,7);assert.equal(checked.baselineTables,5);assert.equal(checked.newEmptyTables,2);
 sql(`UPDATE "InterEntityRelationshipEntry" SET "creditorCompanyId"=CASE id WHEN 'one' THEN 'b' ELSE 'a' END;`);
 assert.throws(()=>api.verifyReadonlyCutover(proofs[1],isolation),{message:'TASK16_READONLY_DEBT'});
 sql(`UPDATE "InterEntityRelationshipEntry" SET "creditorCompanyId"=CASE id WHEN 'one' THEN 'a' ELSE 'b' END;
   UPDATE "ApprovalActionLog" SET "signatureSha256Snapshot"='replaced';`);
 assert.throws(()=>api.verifyReadonlyCutover(proofs[2],isolation),{message:'TASK16_READONLY_APPROVAL'});
 sql(`UPDATE "ApprovalActionLog" SET "signatureSha256Snapshot"='signed-digest'; INSERT INTO "PaymentExecutionRefund" VALUES ('unexplained');`);
 assert.throws(()=>api.verifyReadonlyCutover(proofs[3],isolation),{message:'TASK16_READONLY_PAYMENT'});
 sql(`DELETE FROM "PaymentExecutionRefund"; UPDATE "CompanyTransfer" SET "repaymentDebtorCompanyId"='other';`);
 assert.throws(()=>api.verifyReadonlyCutover(proofs[4],isolation),{message:'TASK16_READONLY_DEBT'});
 sql(`UPDATE "CompanyTransfer" SET "repaymentDebtorCompanyId"="sourceCompanyId";
   UPDATE "ExpenseClaim" SET "costBearingCompanySpecified"=true;`);
 assert.throws(()=>api.verifyReadonlyCutover(proofs[5],isolation),{message:'TASK16_READONLY_SOURCE'});
 sql(`UPDATE "ExpenseClaim" SET "costBearingCompanyEntityId"='other';`);
 assert.throws(()=>api.verifyReadonlyCutover(proofs[6],isolation),{message:'TASK16_READONLY_SOURCE'});
 sql(`UPDATE "ExpenseClaim" SET "costBearingCompanySpecified"=false,"costBearingCompanyEntityId"=NULL;
   INSERT INTO "SignedContractSettlement" VALUES ('unexplained','confirmed',100.0000);`);
 assert.throws(()=>api.verifyReadonlyCutover(proofs[7],isolation),{message:'TASK16_READONLY_SOURCE'});
});
function harness(failure){
 let expenseLane,expenseMode,passedProof,suppliedSecrets;const proof={},calls=[],baseline={scope:'ONLINE_REHEARSAL_ONLY',runtimeName:'app',dumpSha256:'a'.repeat(64)},identity={ownerName:'owner',database:'rehearsal',serverPort:5432,adminName:'postgres'};
 const mark=name=>{calls.push(name);if(name===failure||Array.isArray(failure)&&failure.includes(name))throw Error('fixed failure');};
 const resource={createBackupAclBaseline:()=>{mark('restore');if(expenseMode==='recovery'){baseline.scope='SYNTHETIC_TEST_ONLY';baseline.syntheticExpenseMode='recovery';}return baseline;},getBackupAclTargetIdentity:()=>identity,
  createSyntheticBackupReader:()=>{mark('reader-proof');return {};},
  createOnlineBackupReader:()=>{mark('online-proof');return {};},
  runSyntheticFunded354:()=>{mark('funded');return {business:'FUNDED_354_PASSED',ledgerCount:354};},
  runSyntheticRemainingSchemas354:()=>{mark('remaining-schema');return {scope:'remaining_schema_354',tests:34,status:'PASSED_SYNTHETIC_354_ONLY'};},
  runSyntheticRemainingFunds354:(_b,_i,options)=>{const account=options?.accountBatch===true,affiliate=options?.affiliateBatch===true,takeover=options?.takeoverBatch===true,definition=options?.definitionBatch===true,profile=options?.profileBatch===true,draft=options?.draftBatch===true,financial=options?.financialBatch===true;mark(financial?'remaining-financial4':draft?'remaining-draft8':profile?'remaining-profile19':definition?'remaining-definition':takeover?'remaining-takeover':affiliate?'remaining-affiliate':account?'remaining-accounts':'remaining-funds');return {scope:financial?'remaining_financial4_354':draft?'remaining_draft8_354':profile?'remaining_profile19_354':definition?'remaining_definition_354':takeover?'remaining_takeover_354':affiliate?'remaining_affiliate_354':account?'remaining_accounts_354':'remaining_funds_354',tests:financial?4:draft?8:profile?19:definition?8:takeover?12:affiliate?7:account?14:21,status:profile?'PASSED_SYNTHETIC_354_PARTIAL':'PASSED_SYNTHETIC_354_ONLY'};},
  runSyntheticIssue413:async(_b,_i,scope)=>{mark(scope);return {scope,tests:{issue403_353:3,issue413_353:2,issue414_353:1,issue417_353:1,historical_takeover_a28_354:3}[scope],status:'PASSED_SYNTHETIC_354_ONLY'};},
  runBackupAclTargetSql(_b,_i,actor,sql){if(sql.includes('FROM pg_authid r WHERE')){mark('app');return '{}';}mark(actor==='owner'?'grant':'admin');return '';},closeBackupAclTarget:()=>mark('cleanup')};
 resource.createSynthetic197=args=>{expenseLane=args.expenseLane;expenseMode=args.expenseMode;mark('synthetic197');return {scope:'SYNTHETIC_TEST_ONLY',syntheticProof:{},dumpSha256:'a'.repeat(64)};};
 resource.closeSynthetic197=()=>{if(Array.isArray(failure)&&failure.includes('synthetic-cleanup'))throw Error('synthetic cleanup failure');};resource.verifySyntheticExpenseRetained=(_b,_i,lane)=>mark('retained-'+lane);
 resource.enableSyntheticAdminPeer=()=>mark('enable-peer');
 resource.bindSyntheticArchiveScram=(_b,_i,capability,secrets)=>{assert.equal(capability,proof);suppliedSecrets=secrets;mark('archive-secrets');};
 resource.issueSyntheticExpenseRecoveryProof=async()=>{mark('recovery-issue');return proof;};
 resource.consumeSyntheticExpenseRecoveryProof=async token=>{assert.equal(token,proof);mark('recovery-consume');};
 resource.verifySyntheticRecoveryOutside354=async()=>mark('recovery-verify-354');
 const prefix={assertReleaseSource:()=>mark('source'),run197To203:()=>mark('197-203'),run203To213:()=>{mark('203-213');return failure==='missing-proof'?{}:{syntheticAclProof:proof};},
  run213To262:async args=>{passedProof=args.syntheticAclProof;mark('213-262');return failure==='missing-window'?{}:{syntheticWindow:proof};},run262ToTarget:()=>mark('262-target')};
 const modules={'./task16-synthetic197.cjs':{createSynthetic197:()=>{mark('synthetic197');return {scope:'SYNTHETIC_TEST_ONLY',syntheticProof:{},dumpSha256:'a'.repeat(64)};},inspectSynthetic197:()=>({sourceSha:'b'.repeat(40),expenseLane,expenseMode})},'./task16-backup-acl-baseline.cjs':resource,'./task16-early-roles.cjs':{createEarlyRoles:({syntheticAdminPeer})=>{mark(syntheticAdminPeer?'roles-peer':'roles');return {};}},
  './task16-frozen-prefix203.cjs':prefix,'./task16-current259-role-provision.cjs':{provisionProductionArchiveRoles:()=>{mark('role-proof');return {};}},
  './task16-production-archive-supervisor.cjs':{runProductionArchiveProtocol:()=>{mark('archive');return {};},issueSyntheticInstallationCapability:()=>proof},
  './task16-readonly-cutover.cjs':{captureReadonlyCutover:()=>{mark('before');return {};},verifyReadonlyCutover:()=>{mark('after');return {tables:12};}}};
 const fakeRequire=name=>name==='node:child_process'?{spawnSync(_cmd,args){const file=args.at(-1);return {status:0,stdout:file.includes('scripts/ops/')?"X <<'SQL'\nSELECT 1;\nSQL\n":'SELECT 1;\n'};}}:modules[name]??require(name);
 const filename=path.join(__dirname,'task16-isolated-cutover.cjs'),module={exports:{}};
 runInThisContext(`(function(require,module,__dirname){${fs.readFileSync(filename,'utf8')}\n})`,{filename})(fakeRequire,module,__dirname);
 return {api:module.exports,calls,proof,get passedProof(){return passedProof;},get suppliedSecrets(){return suppliedSecrets;},args:{source:{candidateSha:'b'.repeat(40)},backup:{scope:'ONLINE_REHEARSAL_ONLY'},allowedBefore:[[],[],[]]}};
}
test('online coordinator rejects mismatched source before restore or writes',async()=>{
 const f=harness();await assert.rejects(f.api.runIsolatedCutover(f.args),/INPUT/u);
 assert.deepEqual(f.calls,['source']);
});
test('online coordinator binds reader only after 213 and before later migrations',async()=>{
 const f=harness();f.args.backup={scope:'ONLINE_REHEARSAL_ONLY',dumpSha256:'83c2b8e05ef700f1868c92fcf9e701b8c6b89410fbb92c14c6bcbdf1a21ae098',globalsSha256:'ea63c7fe115b477be2dbb6dc3d55ae1dd6ff8a776e2e60186201779e11508813',catalogSha256:'a58255d4af69a705ea278c8ee9efaa1c2e63476fb7871175e63f11eb1e82e2b6'};
 await f.api.runIsolatedCutover(f.args);assert.ok(f.calls.indexOf('203-213')<f.calls.indexOf('online-proof'));assert.ok(f.calls.indexOf('online-proof')<f.calls.indexOf('213-262'));
});
test('source rejection occurs before restore and any write',async()=>{
 const f=harness('source');await assert.rejects(f.api.runIsolatedCutover(f.args),/fixed failure/u);
 assert.deepEqual(f.calls,['source']);
});

test('synthetic baseline uses existing isolated coordinator and labels result',async()=>{
 const f=harness();const result=await f.api.runSynthetic197Cutover({...f.args,outputDir:'/synthetic'});
 assert.equal(result.baseline,'SYNTHETIC_197_NOT_PRODUCTION_COPY');
 assert.equal(f.calls[0],'synthetic197');assert.equal(f.calls[1],'source');assert.ok(f.calls.includes('issue413_353'));assert.equal(f.calls.at(-1),'cleanup');assert.equal(result.issue413.status,'PASSED_SYNTHETIC_354_ONLY');
});
test('peer archive scope enables the same target before early role provisioning',async()=>{
 const f=harness();const result=await f.api.runSynthetic197Cutover({...f.args,outputDir:'/synthetic',syntheticScope:'archive_peer_262'});
 assert.equal(result.status,'SYNTHETIC_PEER_ARCHIVE_CHECKED_NOT_ADMISSION');
 assert.ok(f.calls.indexOf('enable-peer')<f.calls.indexOf('roles-peer'));
 assert.equal(f.calls.filter(x=>x==='enable-peer').length,1);
 assert.equal(f.calls.at(-1),'cleanup');
});
test('archive secrets are passed only after the installed synthetic capability',async()=>{
 const f=harness(),secrets=Array.from({length:4},(_,i)=>String(i).repeat(96)),phases=[];
 const result=await f.api.runSynthetic197Cutover({...f.args,outputDir:'/synthetic',syntheticScope:'archive_secret_354',phaseGate:async phase=>{phases.push(phase);if(phase==='archive-secrets')return secrets;}});
 assert.equal(result.status,'SYNTHETIC_ARCHIVE_SECRETS_CHECKED_NOT_ADMISSION');
 assert.equal(f.suppliedSecrets,secrets);assert.ok(f.calls.indexOf('archive')<f.calls.indexOf('archive-secrets'));
 assert.equal(phases.at(-1),'archive-secrets');assert.ok(!JSON.stringify(result).includes(secrets[0]));assert.equal(f.calls.at(-1),'cleanup');
});
test('synthetic coordinator accepts only fixed issue403, issue413 and issue414 scopes',async()=>{
 const f=harness();const result=await f.api.runSynthetic197Cutover({...f.args,outputDir:'/synthetic',syntheticScope:'issue414_353'});assert.equal(result.issue413.scope,'issue414_353');assert.equal(result.issue413.tests,1);
 const purchase=harness();const purchaseResult=await purchase.api.runSynthetic197Cutover({...purchase.args,outputDir:'/synthetic',syntheticScope:'issue403_353'});assert.equal(purchaseResult.issue413.tests,3);
 const history=harness();const historyResult=await history.api.runSynthetic197Cutover({...history.args,outputDir:'/synthetic',syntheticScope:'issue417_353'});assert.equal(historyResult.issue413.tests,1);assert.equal(history.calls.at(-1),'cleanup');
 const a28=harness();const a28Result=await a28.api.runSynthetic197Cutover({...a28.args,outputDir:'/synthetic',syntheticScope:'historical_takeover_a28_354'});assert.equal(a28Result.issue413.tests,3);assert.equal(a28.calls.at(-1),'cleanup');
 const bad=harness();await assert.rejects(bad.api.runSynthetic197Cutover({...bad.args,outputDir:'/synthetic',syntheticScope:'other'}),/INPUT/u);assert.ok(!bad.calls.includes('restore'));
});

test('expense scope performs retained readback after migration and rejects unknown scope',async()=>{
 const f=harness();await f.api.runSynthetic197Cutover({...f.args,outputDir:'/synthetic',syntheticScope:'expense_execution'});assert.ok(f.calls.indexOf('retained-execution')>f.calls.indexOf('262-target'));assert.ok(!f.calls.includes('issue413_353'));assert.equal(f.calls.at(-1),'cleanup');
 const bad=harness();await assert.rejects(bad.api.runSynthetic197Cutover({...bad.args,outputDir:'/synthetic',syntheticScope:'expense_other'}),/INPUT/u);
});

test('expense app uses separate unseeded mode and executes fixed scope',async()=>{const f=harness();await f.api.runSynthetic197Cutover({...f.args,outputDir:'/synthetic',syntheticScope:'expense_receipt_app'});assert.ok(f.calls.includes('expense_receipt_app'));assert.ok(!f.calls.includes('retained-receipt'));assert.equal(f.calls.at(-1),'cleanup');});

test('synthetic phase gate preserves stage order and cleans up when interrupted',async()=>{
 const f=harness(),phases=[];
 const result=await f.api.runSynthetic197Cutover({...f.args,outputDir:'/synthetic',phaseGate:async phase=>phases.push(phase)});
 assert.deepEqual(phases,['prefix203','prefix213','prefix262','archive','target','grants','verify']);
 assert.equal(result.productionReady,false);assert.equal(f.calls.at(-1),'cleanup');
 const stopped=harness();await assert.rejects(stopped.api.runSynthetic197Cutover({...stopped.args,outputDir:'/synthetic',phaseGate:async phase=>{if(phase==='prefix213')throw Error('session closed');}}),/session closed/u);
 assert.ok(!stopped.calls.includes('203-213'));assert.equal(stopped.calls.at(-1),'cleanup');
 const online=harness();await assert.rejects(online.api.runIsolatedCutover({...online.args,phaseGate:async()=>{}}),/INPUT/u);
 assert.deepEqual(online.calls,[]);
});

test('synthetic prefix passes its opaque ACL proof and fails closed when absent',async()=>{
 const f=harness();await f.api.runSynthetic197Cutover({...f.args,outputDir:'/synthetic'});assert.equal(f.passedProof,f.proof);
 const missing=harness('missing-proof');await assert.rejects(missing.api.runSynthetic197Cutover({...missing.args,outputDir:'/synthetic'}),/ISOLATED_CUTOVER_QUALIFICATION/u);
 assert.ok(!missing.calls.includes('reader-proof'));assert.ok(!missing.calls.includes('213-262'));assert.equal(missing.calls.at(-1),'cleanup');
 const missingWindow=harness('missing-window');await assert.rejects(missingWindow.api.runSynthetic197Cutover({...missingWindow.args,outputDir:'/synthetic'}),/ISOLATED_CUTOVER_QUALIFICATION/u);
 assert.ok(!missingWindow.calls.includes('archive'));assert.equal(missingWindow.calls.at(-1),'cleanup');
});
test('recovery scopes bind the private proof before migration and verify retained evidence after 354',async()=>{
 for(const lane of ['execution','finance']){
  const f=harness();await f.api.runSynthetic197Cutover({...f.args,outputDir:'/synthetic',syntheticScope:`expense_${lane}_recovery`});
  assert.ok(f.calls.indexOf('recovery-issue')<f.calls.indexOf('recovery-consume'));
  assert.ok(f.calls.indexOf('recovery-consume')<f.calls.indexOf('197-203'));
  assert.ok(f.calls.indexOf('262-target')<f.calls.indexOf('recovery-verify-354'));
  assert.equal(f.calls.filter(x=>x==='recovery-verify-354').length,2);
  assert.equal(f.calls.at(-1),'cleanup');
 }
 const rejected=harness('recovery-consume');await assert.rejects(rejected.api.runSynthetic197Cutover({...rejected.args,outputDir:'/synthetic',syntheticScope:'expense_execution_recovery'}),/fixed failure/u);
 assert.ok(!rejected.calls.includes('197-203'));assert.equal(rejected.calls.at(-1),'cleanup');
});

test('funded scope runs fixed funded checks after the target and fails closed with cleanup',async()=>{
 const f=harness();const result=await f.api.runSynthetic197Cutover({...f.args,outputDir:'/synthetic',syntheticScope:'issue400_funded_354'});
 assert.ok(f.calls.indexOf('funded')>f.calls.indexOf('262-target'));assert.equal(result.funded.business,'FUNDED_354_PASSED');assert.equal(result.issue413,undefined);assert.equal(f.calls.at(-1),'cleanup');
 const failed=harness('funded');await assert.rejects(failed.api.runSynthetic197Cutover({...failed.args,outputDir:'/synthetic',syntheticScope:'issue400_funded_354'}),/fixed failure/u);assert.equal(failed.calls.at(-1),'cleanup');
});

test('remaining fixed schema subset runs after migration and fails closed with cleanup',async()=>{
 const f=harness();const result=await f.api.runSynthetic197Cutover({...f.args,outputDir:'/synthetic',syntheticScope:'remaining_schema_354'});
 assert.ok(f.calls.indexOf('remaining-schema')>f.calls.indexOf('262-target'));assert.equal(result.issue413.tests,34);assert.equal(f.calls.at(-1),'cleanup');
 const failed=harness('remaining-schema');await assert.rejects(failed.api.runSynthetic197Cutover({...failed.args,outputDir:'/synthetic',syntheticScope:'remaining_schema_354'}),/fixed failure/u);assert.equal(failed.calls.at(-1),'cleanup');
});

test('remaining fixed funds subset runs after migration and fails closed with cleanup',async()=>{
 const f=harness();const result=await f.api.runSynthetic197Cutover({...f.args,outputDir:'/synthetic',syntheticScope:'remaining_funds_354'});
 assert.ok(f.calls.indexOf('remaining-funds')>f.calls.indexOf('262-target'));assert.equal(result.issue413.tests,21);assert.equal(f.calls.at(-1),'cleanup');
 const failed=harness('remaining-funds');await assert.rejects(failed.api.runSynthetic197Cutover({...failed.args,outputDir:'/synthetic',syntheticScope:'remaining_funds_354'}),/fixed failure/u);assert.equal(failed.calls.at(-1),'cleanup');
});

test('remaining account subset runs on a disposable target and cleans up on failure',async()=>{
 const f=harness();const result=await f.api.runSynthetic197Cutover({...f.args,outputDir:'/synthetic',syntheticScope:'remaining_accounts_354'});
 assert.ok(f.calls.indexOf('remaining-accounts')>f.calls.indexOf('262-target'));assert.equal(result.issue413.tests,14);assert.equal(f.calls.at(-1),'cleanup');
 const failed=harness('remaining-accounts');await assert.rejects(failed.api.runSynthetic197Cutover({...failed.args,outputDir:'/synthetic',syntheticScope:'remaining_accounts_354'}),/fixed failure/u);assert.equal(failed.calls.at(-1),'cleanup');
});

test('remaining affiliate subset runs on a disposable target and cleans up on failure',async()=>{
 const f=harness();const result=await f.api.runSynthetic197Cutover({...f.args,outputDir:'/synthetic',syntheticScope:'remaining_affiliate_354'});
 assert.ok(f.calls.indexOf('remaining-affiliate')>f.calls.indexOf('262-target'));assert.equal(result.issue413.tests,7);assert.equal(f.calls.at(-1),'cleanup');
 const failed=harness('remaining-affiliate');await assert.rejects(failed.api.runSynthetic197Cutover({...failed.args,outputDir:'/synthetic',syntheticScope:'remaining_affiliate_354'}),/fixed failure/u);assert.equal(failed.calls.at(-1),'cleanup');
});

test('remaining takeover subset runs on a disposable target and cleans up on failure',async()=>{
 const f=harness();const result=await f.api.runSynthetic197Cutover({...f.args,outputDir:'/synthetic',syntheticScope:'remaining_takeover_354'});
 assert.ok(f.calls.indexOf('remaining-takeover')>f.calls.indexOf('262-target'));assert.equal(result.issue413.tests,12);assert.equal(f.calls.at(-1),'cleanup');
 const failed=harness('remaining-takeover');await assert.rejects(failed.api.runSynthetic197Cutover({...failed.args,outputDir:'/synthetic',syntheticScope:'remaining_takeover_354'}),/fixed failure/u);assert.equal(failed.calls.at(-1),'cleanup');
});

test('remaining definition subset runs on a disposable target and cleans up on failure',async()=>{
 const f=harness();const result=await f.api.runSynthetic197Cutover({...f.args,outputDir:'/synthetic',syntheticScope:'remaining_definition_354'});
 assert.ok(f.calls.indexOf('remaining-definition')>f.calls.indexOf('262-target'));assert.equal(result.issue413.tests,8);assert.equal(f.calls.at(-1),'cleanup');
 const failed=harness('remaining-definition');await assert.rejects(failed.api.runSynthetic197Cutover({...failed.args,outputDir:'/synthetic',syntheticScope:'remaining_definition_354'}),/fixed failure/u);assert.equal(failed.calls.at(-1),'cleanup');
});

test('cleanup failure retains a safe classification of the preceding failure',async()=>{
 const f=harness(['remaining-accounts','cleanup']),write=process.stderr.write;let output='';
 process.stderr.write=function(text){output+=text;return true;};
 try{await assert.rejects(f.api.runSynthetic197Cutover({...f.args,outputDir:'/synthetic',syntheticScope:'remaining_accounts_354'}),/fixed failure/u);}
 finally{process.stderr.write=write;}
 assert.match(output,/ISOLATED_BEFORE_CLEANUP ISOLATED_BUSINESS_FAILED/u);
});

test('outer cleanup failure preserves earlier target cleanup classification',async()=>{
 const f=harness(['remaining-accounts','cleanup','synthetic-cleanup']),write=process.stderr.write;let output='';
 process.stderr.write=function(text){output+=text;return true;};
 try{await assert.rejects(f.api.runSynthetic197Cutover({...f.args,outputDir:'/synthetic',syntheticScope:'remaining_accounts_354'}),/synthetic cleanup failure/u);}
 finally{process.stderr.write=write;}
 assert.match(output,/ISOLATED_BEFORE_CLEANUP ISOLATED_BUSINESS_FAILED/u);assert.match(output,/ISOLATED_BEFORE_SYNTHETIC_CLEANUP ISOLATED_BUSINESS_FAILED/u);
});

test('remaining profile subset reports nineteen passed and excludes participant-history role cases',async()=>{
 const f=harness();const result=await f.api.runSynthetic197Cutover({...f.args,outputDir:'/synthetic',syntheticScope:'remaining_profile19_354'});
 assert.ok(f.calls.indexOf('remaining-profile19')>f.calls.indexOf('262-target'));assert.equal(result.issue413.tests,19);assert.equal(result.issue413.status,'PASSED_SYNTHETIC_354_PARTIAL');assert.equal(f.calls.at(-1),'cleanup');
 const failed=harness('remaining-profile19');await assert.rejects(failed.api.runSynthetic197Cutover({...failed.args,outputDir:'/synthetic',syntheticScope:'remaining_profile19_354'}),/fixed failure/u);assert.equal(failed.calls.at(-1),'cleanup');
});

test('remaining draft subset uses a disposable target and cleans up on failure',async()=>{
 const f=harness();const result=await f.api.runSynthetic197Cutover({...f.args,outputDir:'/synthetic',syntheticScope:'remaining_draft8_354'});
 assert.ok(f.calls.indexOf('remaining-draft8')>f.calls.indexOf('262-target'));assert.equal(result.issue413.tests,8);assert.equal(f.calls.at(-1),'cleanup');
 const failed=harness('remaining-draft8');await assert.rejects(failed.api.runSynthetic197Cutover({...failed.args,outputDir:'/synthetic',syntheticScope:'remaining_draft8_354'}),/fixed failure/u);assert.equal(failed.calls.at(-1),'cleanup');
});

test('remaining historical financial subset uses a disposable target and cleans up on failure',async()=>{
 const f=harness();const result=await f.api.runSynthetic197Cutover({...f.args,outputDir:'/synthetic',syntheticScope:'remaining_financial4_354'});
 assert.ok(f.calls.indexOf('remaining-financial4')>f.calls.indexOf('262-target'));assert.equal(result.issue413.tests,4);assert.equal(f.calls.at(-1),'cleanup');
 const failed=harness('remaining-financial4');await assert.rejects(failed.api.runSynthetic197Cutover({...failed.args,outputDir:'/synthetic',syntheticScope:'remaining_financial4_354'}),/fixed failure/u);assert.equal(failed.calls.at(-1),'cleanup');
});
