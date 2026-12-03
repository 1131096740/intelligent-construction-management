'use strict';
// A synthetic migration gate only; it does not replace any business shard.
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {execFileSync}=require('node:child_process'),{createHash}=require('node:crypto');
const {qualifyCurrent259Source}=require('./task16-current259-profile.cjs');
const {runSynthetic197Cutover}=require('./task16-isolated-cutover.cjs');
const root=path.resolve(__dirname,'../../..');
const hash=b=>createHash('sha256').update(b).digest('hex');
const need=(v,c)=>{if(!v)throw Error('SYNTHETIC_CI_'+c);};
const git=(...args)=>execFileSync('/usr/bin/git',['--no-replace-objects','-C',root,...args],{encoding:'utf8',maxBuffer:64*1024*1024});
function loadFixedReleaseSource(sha){
 need(typeof sha==='string'&&/^[a-f0-9]{40}$/u.test(sha),'INPUT');
 need(git('rev-parse','HEAD').trim()===sha&&git('status','--porcelain')==='','SOURCE');
 const tree=git('rev-parse','HEAD^{tree}').trim(),format=git('rev-parse','--show-object-format').trim();
 const records=git('ls-tree','-r','-z','HEAD').split('\0').filter(Boolean).map(line=>{
  const [meta,name]=line.split('\t'),[mode,type,oid]=meta.split(' ');need(type==='blob'&&['100644','100755'].includes(mode)&&name&&!name.split('/').some(x=>!x||x==='.'||x==='..'),'SOURCE');
  const bytes=fs.readFileSync(path.join(root,name));need(createHash(format).update(`blob ${bytes.length}\0`).update(bytes).digest('hex')===oid,'SOURCE');
  return {path:name,mode,oid,sha256:hash(bytes)};
 }).sort((a,b)=>a.path<b.path?-1:a.path>b.path?1:0);
 const sourceSealSha256=hash(JSON.stringify(records));
 const historicalSchema=execFileSync('/usr/bin/git',['--no-replace-objects','-C',root,'cat-file','blob','f19b0fa4cf99e0871b642f845c267c7850958041']);
 need(hash(historicalSchema)==='60386e4f3c54ee25461e8a3814e7254f8d4f5695eb58a805486485cb1cc788e4','HISTORICAL_SCHEMA');
 const migrations=records.filter(r=>r.path.startsWith('services/api/prisma/migrations/')&&r.path.endsWith('/migration.sql')).slice(0,262);
 const profile=qualifyCurrent259Source({candidateSha:sha,sealSha256:sourceSealSha256,schemaSha256:hash(historicalSchema),migrations});
 return {candidateSha:sha,tree,sourceSealSha256,profile};
}
async function main(){
 const [sha,image,group]=process.argv.slice(2),scopes={fund_execution_v7:[['fund_execution_v7_354',26]],archive_peer_isolated:[['archive_peer_262',0]],archive_secrets_isolated:[['archive_secret_354',0]],project_expense_execution:[['expense_execution_app',1],['expense_execution',0],['expense_execution_recovery',1]],project_expense_finance:[['expense_finance_app',1],['expense_finance',0],['expense_finance_recovery',1]],project_expense_receipt:[['expense_receipt_app',1],['expense_receipt',0]],issue400_financial_correction_refund:[['issue400_353',1]],issue400_funded_correction:[['issue400_funded_354',1]],issue403_actual_purchase_batch:[['issue403_353',3]],issue404_reimbursement:[['issue404_353',3],['issue426_a01_353',2]],issue405_other_project_payment:[['issue405_353',1]],issue411_third_company_repayment:[['issue411_353',2]],issue413_construction_paid:[['issue413_353',2]],issue414_construction_deduction:[['issue414_353',1]],issue417_history_expense:[['issue417_353',1]],historical_takeover_a28:[['historical_takeover_a28_354',3]],issue416_his_gap:[['issue416_his_353',3]],issue416_takeover_handover:[['issue416_handover_353',1]],issue418_operating_dedup:[['issue418_recognized_dedup_353',1],['issue418_signed_operating_353',1],['issue418_paired_funds_353',2],['issue418_cash_attribution_353',3],['issue418_source_unique_353',1],['issue418_guard_353',1],['issue418_contract_drilldown_353',1]],issue420_approval_center:[['issue420_353',3]],issue421_signed_settlement_ledger:[['issue421_353',6]],issue421b_four_ledger:[['issue421b_353',5]],issue422_archives:[['issue422_353',4]]};
 need(process.argv.length===5&&/^[a-f0-9]{40}$/u.test(sha)&&/^sha256:[a-f0-9]{64}$/u.test(image)&&Object.hasOwn(scopes,group),'INPUT');
 const session=process.env.JG_FROZEN_SYNTHETIC_SESSION==='1';
 need(!session||['issue413_construction_paid','archive_secrets_isolated'].includes(group),'INPUT');
 if(session)process.stdout.on('error',()=>{}); // Closed parent pipe must not bypass coordinator cleanup.
 let interrupted=false;
 const input=session?require('node:readline').createInterface({input:process.stdin,crlfDelay:Infinity})[Symbol.asyncIterator]():null;
 if(session)for(const signal of ['SIGINT','SIGTERM'])process.on(signal,()=>{interrupted=true;process.stdin.destroy();});
 const phaseGate=session?async phase=>{need(!interrupted,'SESSION');process.stdout.write(JSON.stringify({phase})+'\n');const answer=await input.next();need(!interrupted&&!answer.done,'SESSION');
  if(phase==='archive-secrets'&&group==='archive_secrets_isolated'){let values;try{values=JSON.parse(answer.value);}catch{throw Error('SYNTHETIC_CI_SESSION');}
   need(Array.isArray(values)&&values.length===4&&values.every(x=>typeof x==='string'&&/^[a-f0-9]{96}$/u.test(x))&&new Set(values).size===4,'SESSION');return values;}
  need(answer.value==='continue','SESSION');}:undefined;
 const source=loadFixedReleaseSource(sha);
 const outputDir=fs.mkdtempSync(path.join(os.tmpdir(),'jg-synthetic197-output-'));fs.chmodSync(outputDir,0o700);
 try{
  const results=[];
  for(const [index,[scope,count]] of scopes[group].entries()){
   const caseDir=path.join(outputDir,String(index));fs.mkdirSync(caseDir,{mode:0o700});
   const result=await runSynthetic197Cutover({source,outputDir:caseDir,image,allowedBefore:[[],[],[]],syntheticScope:scope,phaseGate});
   need(result.sourceSha===sha&&result.baseline==='SYNTHETIC_197_NOT_PRODUCTION_COPY'&&result.status===(scope==='archive_peer_262'?'SYNTHETIC_PEER_ARCHIVE_CHECKED_NOT_ADMISSION':scope==='archive_secret_354'?'SYNTHETIC_ARCHIVE_SECRETS_CHECKED_NOT_ADMISSION':'ISOLATED_CANDIDATE_CHECKED_NOT_ADMISSION')&&!result.productionReady&&
    (scope==='issue400_funded_354'?result.funded?.business==='FUNDED_354_PASSED'&&result.funded.ledgerCount===354&&!result.issue413:(count===0?!result.issue413:result.issue413?.scope===scope.replace(/_recovery$/u,'_app')&&result.issue413.tests===count&&result.issue413.status==='PASSED_SYNTHETIC_354_ONLY')),'RESULT');
   results.push(result);
  }
  need(!interrupted,'SESSION');
  process.stdout.write(JSON.stringify({group,results})+'\n');
 }finally{fs.rmSync(outputDir,{recursive:true,force:true});}
}
if(require.main===module)main().catch(error=>{process.stderr.write(`${error.message}\n`);process.exitCode=1;});
module.exports=Object.freeze({loadFixedReleaseSource});
