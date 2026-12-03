'use strict';
// Offline rehearsal only. It does not deploy, establish a freeze, verify COS
// bytes, or authorize production writes.
const path=require('node:path'),{spawnSync}=require('node:child_process');
const resource=require('./task16-backup-acl-baseline.cjs'),early=require('./task16-early-roles.cjs');
const prefix=require('./task16-frozen-prefix203.cjs'),roles=require('./task16-current259-role-provision.cjs');
const archive=require('./task16-production-archive-supervisor.cjs'),readonly=require('./task16-readonly-cutover.cjs');
const need=(v,code)=>{if(!v)throw Error('ISOLATED_CUTOVER_'+code);};
const root=path.resolve(__dirname,'../../..');
const onlineBackupDigests=Object.freeze({
 dumpSha256:'83c2b8e05ef700f1868c92fcf9e701b8c6b89410fbb92c14c6bcbdf1a21ae098',
 globalsSha256:'ea63c7fe115b477be2dbb6dc3d55ae1dd6ff8a776e2e60186201779e11508813',
 catalogSha256:'a58255d4af69a705ea278c8ee9efaa1c2e63476fb7871175e63f11eb1e82e2b6'
});
function committed(source,file){
 const p=spawnSync('/usr/bin/git',['-C',root,'show',`${source.candidateSha}:${file}`],{encoding:'utf8',timeout:30000,maxBuffer:2*1024*1024,env:{PATH:'/usr/bin:/bin',LANG:'C',LC_ALL:'C'}});
 need(!p.error&&p.status===0&&typeof p.stdout==='string'&&p.stdout.length>0,'SOURCE');return p.stdout;
}
function embeddedSql(source,file){
 const text=committed(source,file),matches=[...text.matchAll(/<<'SQL'\s*\n([\s\S]*?)\nSQL(?:\n|$)/gu)];
 need(matches.length===1,'SOURCE');return matches[0][1]+'\n';
}
function releaseRuntimeGrantSql(source){
 const business=['employee-onboarding-runtime-grants.sql','general-procurement-runtime-grants.sql','contract-bank-verification-runtime-grants.sql']
  .map(name=>committed(source,`services/api/prisma/${name}`));
 return {business,fence:embeddedSql(source,'scripts/ops/grant-project-participating-company-fence-runtime-role.sh'),
  ledger:committed(source,'services/api/prisma/operating-ledger-v2-runtime-grants.sql'),
  verify:embeddedSql(source,'scripts/ops/verify-operating-ledger-runtime-role.sh')};
}
async function installIsolatedArchivePrefix({source,isolation,databaseUrl,allowedBefore,phase,syntheticAdminPeer,checkPeerRollback=false,scope}){
  const {baseline,identity}=isolation;
  need(['SYNTHETIC_TEST_ONLY','ONLINE_REHEARSAL_ONLY'].includes(scope)&&Array.isArray(allowedBefore)&&allowedBefore.length===3,'INPUT');
  const initial=early.createEarlyRoles({identity,sourceSha:source.candidateSha,source,isolation,syntheticAdminPeer});
  await phase('prefix203');
  prefix.run197To203({source,databaseUrl,isolation});
  await phase('prefix213');
  const prefix213=prefix.run203To213({source,databaseUrl,appName:baseline.runtimeName,earlyReceipt:initial,isolation});
  if(scope==='SYNTHETIC_TEST_ONLY')need(prefix213?.syntheticAclProof,'QUALIFICATION');
  const readerProof=scope==='SYNTHETIC_TEST_ONLY'?resource.createSyntheticBackupReader(baseline,identity):resource.createOnlineBackupReader(baseline,identity);
  const adminEnv={PGHOST:'127.0.0.1',PGPORT:String(identity.serverPort),PGDATABASE:identity.database,PGUSER:identity.adminName,PGSSLMODE:'require'};
  await phase('prefix262');
  const prefix262=await prefix.run213To262({source,databaseUrl,earlyReceipt:initial,baseline,readerProof,dumpSha256:baseline.dumpSha256,adminEnv,allowedBefore,...(scope==='SYNTHETIC_TEST_ONLY'?{syntheticAclProof:prefix213.syntheticAclProof}:{})});
  if(scope==='SYNTHETIC_TEST_ONLY'){need(prefix262?.syntheticWindow,'QUALIFICATION');isolation.syntheticWindow=prefix262.syntheticWindow;}
  const appSql=`SELECT json_build_object('name',r.rolname,'oid',r.oid::text,'login',r.rolcanlogin,'limit',r.rolconnlimit,
   'password',CASE WHEN r.rolpassword IS NULL THEN 'absent' WHEN r.rolpassword LIKE 'SCRAM-SHA-256$%' THEN 'scram' ELSE 'other' END,
   'superuser',r.rolsuper,'createRole',r.rolcreaterole,'createDb',r.rolcreatedb,'inherit',r.rolinherit,'replication',r.rolreplication,
   'bypassRls',r.rolbypassrls,'unlimitedValidity',r.rolvaliduntil IS NULL) FROM pg_authid r WHERE r.rolname=${"'"+baseline.runtimeName.replaceAll("'","''")+"'"};`;
  const app=JSON.parse(resource.runBackupAclTargetSql(baseline,identity,'admin',`BEGIN READ ONLY; ${appSql} ROLLBACK;`));
  await phase('archive');
  const receipt=roles.provisionProductionArchiveRoles({source,identity,app,earlyReceipt:initial,isolation});
  if(syntheticAdminPeer)isolation.syntheticAdminPeer=true;
  if(checkPeerRollback)isolation.syntheticPeerRollback=true;
  const installed=archive.runProductionArchiveProtocol(JSON.stringify({source,completion:receipt,serverPort:identity.serverPort}),adminEnv,receipt,isolation);
  return {receipt,installed};
}
function installVoucherShardArchivePrefix(args){
 const {baseline,identity}=args.isolation;
 need(resource.voucherShardHistoricalRoot(baseline,identity)&&resource.voucherShardReleaseRows(args.source),'INPUT');
 return installIsolatedArchivePrefix({...args,scope:baseline.scope});
}
async function runIsolatedCutover({source,backup,allowedBefore,syntheticFunded=false,syntheticScope='issue413_353',phaseGate}){
 need(phaseGate===undefined||(backup?.scope==='SYNTHETIC_TEST_ONLY'&&typeof phaseGate==='function'),'INPUT');
 const phase=async name=>phaseGate?await phaseGate(name):undefined;
 need(source&&backup&&['ONLINE_REHEARSAL_ONLY','SYNTHETIC_TEST_ONLY'].includes(backup.scope)&&Array.isArray(allowedBefore)&&allowedBefore.length===3,'INPUT');
 // This check precedes restoration and all writes; a dirty or non-final source
 // never begins a partial rehearsal.
 prefix.assertReleaseSource(source);
 if(backup.scope==='ONLINE_REHEARSAL_ONLY'){
  need(!syntheticFunded&&Object.entries(onlineBackupDigests).every(([key,digest])=>backup[key]===digest),'INPUT');
 }else{
  need(syntheticFunded===true&&backup.syntheticProof&&['archive_peer_262','archive_secret_354','expense_execution','expense_finance','expense_receipt','expense_execution_app','expense_finance_app','expense_receipt_app','expense_execution_recovery','expense_finance_recovery','issue426_company_refund_353','issue426_legacy_projection_353','issue434_353','issue435_353','issue400_353','issue400_funded_354','remaining_schema_354','remaining_funds_354','remaining_accounts_354','remaining_affiliate_354','remaining_takeover_354','remaining_definition_354','remaining_profile19_354','remaining_draft8_354','remaining_financial4_354','fund_execution_v7_354','payment_valid_354','payment_fresh_354','issue403_353','issue404_353','issue426_a01_353','issue405_353','issue411_353','issue413_353','issue414_353','issue417_353','historical_takeover_a28_354','issue416_his_353','issue416_handover_353','issue420_353','issue421_353','issue421b_353','issue422_353','issue418_recognized_dedup_353','issue418_signed_operating_353','issue418_paired_funds_353','issue418_cash_attribution_353','issue418_source_unique_353','issue418_guard_353','issue418_contract_drilldown_353'].includes(syntheticScope),'INPUT');
  const synthetic=require('./task16-synthetic197.cjs').inspectSynthetic197(backup.syntheticProof,{dumpSha256:backup.dumpSha256,globalsSha256:backup.globalsSha256,catalogSha256:backup.catalogSha256,sourceSha:source.candidateSha});
  need(synthetic.sourceSha===source.candidateSha,'INPUT');
  const match=/^expense_(execution|finance|receipt)(_app|_recovery)?$/u.exec(syntheticScope);const expense=match?.[1];
  need(synthetic.expenseLane===expense&&(!expense||synthetic.expenseMode===(match[2]==='_app'?'app':match[2]==='_recovery'?'recovery':'valid')),'INPUT');
 }
 const grants=releaseRuntimeGrantSql(source);
 let baseline,firstFailure;
 try{
  baseline=resource.createBackupAclBaseline({...backup,sourceSha:source.candidateSha,retainTarget:true});
  const identity=resource.getBackupAclTargetIdentity(baseline),isolation={baseline,identity};
  if(baseline.syntheticExpenseMode==='recovery'){
   const token=await resource.issueSyntheticExpenseRecoveryProof(baseline,identity,source);
   await resource.consumeSyntheticExpenseRecoveryProof(token,baseline,identity,source);
   isolation.syntheticRecoverySource=source;
  }
  const captured=readonly.captureReadonlyCutover(isolation);
  const syntheticAdminPeer=syntheticScope==='archive_peer_262';
  if(syntheticAdminPeer)resource.enableSyntheticAdminPeer(baseline,identity);
  const databaseUrl=`postgresql://${encodeURIComponent(identity.ownerName)}@127.0.0.1/rehearsal?sslmode=require`;
  const {receipt,installed}=await installIsolatedArchivePrefix({source,isolation,databaseUrl,allowedBefore,phase,syntheticAdminPeer,checkPeerRollback:syntheticAdminPeer,scope:backup.scope});
  if(syntheticScope==='archive_peer_262')return Object.freeze({status:'SYNTHETIC_PEER_ARCHIVE_CHECKED_NOT_ADMISSION',sourceSha:source.candidateSha,productionReady:false,executionAllowed:false});
  await phase('target');
  await prefix.run262ToTarget({source,databaseUrl,isolation,archiveResult:installed});
  if(syntheticScope==='archive_secret_354'){
   const capability=archive.issueSyntheticInstallationCapability(installed,isolation);
   const suppliedSecrets=phaseGate?await phase('archive-secrets'):undefined;
   resource.bindSyntheticArchiveScram(baseline,identity,capability,suppliedSecrets);
   return Object.freeze({status:'SYNTHETIC_ARCHIVE_SECRETS_CHECKED_NOT_ADMISSION',sourceSha:source.candidateSha,productionReady:false,executionAllowed:false});
  }
  if(syntheticFunded&&['issue426_company_refund_353','issue426_legacy_projection_353'].includes(syntheticScope))resource.bindSyntheticRuntimeScram(baseline,identity,receipt);
  await phase('grants');
  for(const sql of [...grants.business,grants.fence,grants.ledger])resource.runBackupAclTargetSql(baseline,identity,'owner',sql,{runtimeRole:true});
  resource.runBackupAclTargetSql(baseline,identity,'owner',`BEGIN READ ONLY;\n${grants.verify}\nROLLBACK;`,{runtimeRole:true});
  await phase('verify');
  const checked=readonly.verifyReadonlyCutover(captured,isolation);
  const match=/^expense_(execution|finance|receipt)(_app|_recovery)?$/u.exec(syntheticScope);const expense=match?.[1];
  if(expense&&!match[2])resource.verifySyntheticExpenseRetained(baseline,identity,expense);
  if(expense&&match[2]==='_recovery')await resource.verifySyntheticRecoveryOutside354(baseline,identity,source);
  const issueScope=expense&&match[2]==='_recovery'?`expense_${expense}_app`:syntheticScope;
  const funded=syntheticFunded&&syntheticScope==='issue400_funded_354'?resource.runSyntheticFunded354(baseline,identity):null;
 const issue=syntheticFunded&&syntheticScope==='payment_fresh_354'?resource.runSyntheticPaymentFresh(baseline,identity):syntheticFunded&&syntheticScope==='payment_valid_354'?await resource.verifySyntheticPaymentRetained(baseline,identity):syntheticFunded&&syntheticScope==='fund_execution_v7_354'?resource.runSyntheticFundV7(baseline,identity):syntheticFunded&&syntheticScope==='remaining_financial4_354'?resource.runSyntheticRemainingFunds354(baseline,identity,{financialBatch:true}):syntheticFunded&&syntheticScope==='remaining_draft8_354'?resource.runSyntheticRemainingFunds354(baseline,identity,{draftBatch:true}):syntheticFunded&&syntheticScope==='remaining_profile19_354'?resource.runSyntheticRemainingFunds354(baseline,identity,{profileBatch:true}):syntheticFunded&&syntheticScope==='remaining_definition_354'?resource.runSyntheticRemainingFunds354(baseline,identity,{definitionBatch:true}):syntheticFunded&&syntheticScope==='remaining_takeover_354'?resource.runSyntheticRemainingFunds354(baseline,identity,{takeoverBatch:true}):syntheticFunded&&syntheticScope==='remaining_affiliate_354'?resource.runSyntheticRemainingFunds354(baseline,identity,{affiliateBatch:true}):syntheticFunded&&syntheticScope==='remaining_accounts_354'?resource.runSyntheticRemainingFunds354(baseline,identity,{accountBatch:true}):syntheticFunded&&syntheticScope==='remaining_funds_354'?resource.runSyntheticRemainingFunds354(baseline,identity):syntheticFunded&&syntheticScope==='remaining_schema_354'?resource.runSyntheticRemainingSchemas354(baseline,identity):syntheticFunded&&syntheticScope!=='issue400_funded_354'&&(!expense||match[2])?await resource.runSyntheticIssue413(baseline,identity,issueScope):null;
  if(expense&&match[2]==='_recovery')await resource.verifySyntheticRecoveryOutside354(baseline,identity,source);
  return Object.freeze({...(issue?{issue413:issue}:{}),...(funded?{funded}:{}),status:'ISOLATED_CANDIDATE_CHECKED_NOT_ADMISSION',sourceSha:source.candidateSha,
   readonlyTables:checked.tables,attachmentBytesChecked:false,productionReady:false,executionAllowed:false});
 }catch(error){firstFailure=error;throw error;}finally{if(baseline)try{resource.closeBackupAclTarget(baseline);}catch(error){if(firstFailure){const code=/^TASK16_[A-Z0-9_]+$/u.test(firstFailure.message)?firstFailure.message:'ISOLATED_BUSINESS_FAILED';process.stderr.write(`ISOLATED_BEFORE_CLEANUP ${code}\n`);}throw error;}}
}
async function runSynthetic197Cutover({source,outputDir,allowedBefore,image,syntheticScope='issue413_353',phaseGate}){
 const match=/^expense_(execution|finance|receipt)(_app|_recovery)?$/u.exec(syntheticScope);const expenseLane=match?.[1],expenseMode=expenseLane?(match[2]==='_app'?'app':match[2]==='_recovery'?'recovery':'valid'):undefined;
 const backup=await resource.createSynthetic197({source,outputDir,image,expenseLane,expenseMode,paymentValid:syntheticScope==='payment_valid_354'});
 let firstFailure;
 try{const result=await runIsolatedCutover({source,backup,allowedBefore,syntheticFunded:true,syntheticScope,phaseGate});
  return Object.freeze({...result,baseline:'SYNTHETIC_197_NOT_PRODUCTION_COPY'});
 }catch(error){firstFailure=error;throw error;}finally{try{resource.closeSynthetic197(backup.syntheticProof);}catch(error){if(firstFailure){const code=/^TASK16_[A-Z0-9_]+$/u.test(firstFailure.message)?firstFailure.message:'ISOLATED_BUSINESS_FAILED';process.stderr.write(`ISOLATED_BEFORE_SYNTHETIC_CLEANUP ${code}\n`);}throw error;}}
}
module.exports=Object.freeze({installIsolatedArchivePrefix:installVoucherShardArchivePrefix,runIsolatedCutover,runSynthetic197Cutover,releaseRuntimeGrantSql,onlineBackupDigests});
