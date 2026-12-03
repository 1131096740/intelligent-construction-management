'use strict';
// Data comparison only. The caller must establish the dump/role provenance and
// take live observations on the same guarded database; this grants nothing.
const {isDeepStrictEqual}=require('node:util');
const fs=require('node:fs'),path=require('node:path'),{createHash}=require('node:crypto');
const need=value=>{if(!value)throw Error('TASK16_WINDOW_ACL_BASELINE');};
const keys=['name','kind','column','ownerName','grantorName','privilege','grantable'];
function normalized(snapshot,expected){
 need(snapshot&&snapshot.runtimeName===expected.runtimeName&&snapshot.databaseOwnerName===expected.databaseOwnerName&&Array.isArray(snapshot.entries));
 const records=new Map(),oids=new Map();
 for(const row of snapshot.entries){
  need(row&&typeof row.name==='string'&&typeof row.kind==='string'&&(row.column===null||typeof row.column==='string')&&
   typeof row.ownerName==='string'&&typeof row.grantorName==='string'&&typeof row.privilege==='string'&&typeof row.grantable==='boolean'&&
   typeof row.objectOid==='string'&&/^[1-9][0-9]*$/u.test(row.objectOid)&&typeof row.ownerOid==='string'&&/^[1-9][0-9]*$/u.test(row.ownerOid)&&
   typeof row.grantorOid==='string'&&/^[1-9][0-9]*$/u.test(row.grantorOid));
  const value=Object.fromEntries(keys.map(k=>[k,row[k]])),key=JSON.stringify(value),objectKey=JSON.stringify([row.name,row.kind]);
  need(!records.has(key));records.set(key,value);
  const identity={objectOid:row.objectOid,ownerOid:row.ownerOid,ownerName:row.ownerName};
  need(!oids.has(objectKey)||isDeepStrictEqual(oids.get(objectKey),identity));oids.set(objectKey,identity);
 }
 return {records,oids};
}
function allowedKey(row){return JSON.stringify([row.name,row.kind,row.column,row.privilege]);}
// Finite rights admitted by the original 204/205 guards and post213 recipe.
// This list alone is not a receipt and must not authorize a live transition.
function fixedSyntheticPriorAcl(){
 const bytes=fs.readFileSync(path.join(__dirname,'local-staged-tail-qualification.json'));
 need(createHash('sha256').update(bytes).digest('hex')==='6d0a300adf93f237fbe87454b74aaca5d701494d7bf978d9c7102ef0684bb3fd');
 const matrix=JSON.parse(bytes.toString('utf8')),rows=[];
 const add=(name,column,privilege)=>rows.push({name,kind:'r',column,privilege});
 for(const name of ['RegisteredFundAccount','FundAccountBalanceRegistration','FundAccountSourceBatch','ContractArchiveEvidenceFile','jg_contract_direct_pending_binding_v1','ContractEconomicReviewFileReference'])add(name,null,'SELECT');
 for(const col of ['id','archiveFileId','contractVersionId','fileId','displayOrder','mimeType','sizeBytes','contentSha256'])for(const privilege of ['SELECT','INSERT'])add('ContractArchiveEvidenceFile',col,privilege);
 for(const col of ['archiveProtocolVersion','archiveSource','approvalInstanceId','sealTaskId','idempotencyKey','requestSha256','sourceRevision','documentContentRevision','documentContentFingerprint','authoritySnapshot','authoritySha256','fileManifestSha256','responseSnapshot'])add('ContractArchiveFile',col,'SELECT');
 for(const col of ['protocolVersion','recipeVersion','applicationRoleOid','fileCallerOids','databaseOid','anchorNamespaceOid','anchorOwnerOid','bindings'])add('jg_contract_direct_pending_binding_v1',col,'SELECT');
 for(const privilege of ['SELECT','INSERT','UPDATE'])add('ContractVersion','originalSignedNumber',privilege);
 for(const target of matrix.post213Targets)if(target.kind==='column'&&['app','file'].includes(target.recipients))add(target.table,target.member,target.privilege);
 return Object.freeze([...new Map(rows.map(row=>[allowedKey(row),Object.freeze(row)])).values()]);
}
const SYNTHETIC_ADDED_SELECT_COLUMNS=Object.freeze([
 [198,'ContractVersion',['numericProtocolVersion','amountYuan']],
 [198,'ContractBill',['numericProtocolVersion','taxInclusiveAmountYuan','taxExclusiveAmountYuan','taxAmountYuan']],
 [198,'ContractBillRow',['numericProtocolVersion','numericSource','numericReviewStatus','taxInclusiveAmountYuan','taxExclusiveAmountYuan','taxAmountYuan']],
 [199,'SpotProcurementVersion',['requestProtocolVersion','draftRevision','estimatedTotalAmount']],
 [199,'SpotProcurementLine',['estimatedUnitPrice','estimatedAmount']],
 [202,'GeneralProcurement',['requestProtocolVersion','scope','lines','estimatedAmount']],
 [203,'OperatingFact',['numericProtocolVersion','amountYuan']],
 [203,'OperatingImpactEntry',['numericProtocolVersion','amountYuan']],
 [206,'ContractEconomicReview',['directSourcePins']],
]);
function compareWindowAcl({baseline,before,after,stage,allowedBefore=[],allowedWindow=[],syntheticWindow,phase='before'}){
 need(baseline&&((baseline.sameSnapshot===false&&['ONLINE_REHEARSAL_ONLY','SYNTHETIC_TEST_ONLY'].includes(baseline.scope))||(baseline.sameSnapshot===true&&baseline.scope==='FROZEN_BACKUP'))&&
  typeof baseline.dumpSha256==='string'&&/^[a-f0-9]{64}$/u.test(baseline.dumpSha256)&&
  typeof baseline.runtimeName==='string'&&typeof baseline.databaseOwnerName==='string');
 const origin=normalized(baseline,baseline),prior=normalized(before,baseline),next=normalized(after,baseline);
 need(typeof before.runtimeOid==='string'&&/^[1-9][0-9]*$/u.test(before.runtimeOid)&&before.runtimeOid===after.runtimeOid&&
  typeof before.databaseOwnerOid==='string'&&/^[1-9][0-9]*$/u.test(before.databaseOwnerOid)&&before.databaseOwnerOid===after.databaseOwnerOid);
 need([215,218,221].includes(stage)&&Array.isArray(allowedBefore)&&Array.isArray(allowedWindow)&&['before','staged','committed'].includes(phase));
 const bytes=fs.readFileSync(path.join(__dirname,'local-staged-tail-qualification.json'));
 need(createHash('sha256').update(bytes).digest('hex')==='6d0a300adf93f237fbe87454b74aaca5d701494d7bf978d9c7102ef0684bb3fd');
 const matrix=JSON.parse(bytes.toString('utf8'));
 const permitted=(window)=>matrix.windows[window].eligible.map(item=>{const [name,column,privilege]=item.split('/');return allowedKey({name,kind:'r',column,privilege});});
 const earlier=new Set([215,218,221].filter(n=>n<stage).flatMap(permitted)),existingBindings=new Set();
 for(const [created,name] of [[206,'jg_contract_direct_review_retention_binding_v1'],[207,'jg_contract_direct_archive_binding_v1'],[209,'jg_contract_direct_archive_retention_binding_v1'],
  [214,'jg_contract_direct_archive_dispatch_binding_v1'],[215,'jg_contract_upward_pending_create_binding_v1'],[217,'jg_contract_direct_archive_completion_binding_v1'],
  [218,'jg_contract_upward_pending_save_binding_v1'],[220,'jg_contract_direct_archive_intent_binding_v1'],[221,'jg_contract_direct_archive_generation_v1']])
  if(created<=stage){const key=allowedKey({name,kind:'r',column:null,privilege:'SELECT'});earlier.add(key);existingBindings.add(key);}
 if(syntheticWindow!==undefined){
  need(baseline.scope==='SYNTHETIC_TEST_ONLY'&&syntheticWindow&&syntheticWindow.proof&&syntheticWindow.source&&syntheticWindow.identity&&syntheticWindow.earlyReceipt);
  const verified=require('./task16-frozen-prefix203.cjs').assertSyntheticWindowProof(syntheticWindow.proof,{source:syntheticWindow.source,baseline,identity:syntheticWindow.identity,earlyReceipt:syntheticWindow.earlyReceipt});
  need(verified&&verified.defaultSelect===true);
  for(const row of fixedSyntheticPriorAcl())earlier.add(allowedKey(row));
 }
 if(baseline.scope==='FROZEN_BACKUP')for(const row of fixedSyntheticPriorAcl())earlier.add(allowedKey(row));
 const permittedNow=new Set(permitted(stage));
 need(allowedBefore.every(row=>earlier.has(allowedKey(row)))&&allowedWindow.every(row=>permittedNow.has(allowedKey(row))));
 const beforeAllowed=new Set(allowedBefore.map(allowedKey)),windowAllowed=new Set(allowedWindow.map(allowedKey));
 if(baseline.scope==='FROZEN_BACKUP'&&Array.isArray(baseline.ownerTableDefaults)){
  // Migration 200 creates these ordinary account tables under the same
  // owner defaults. The migration's immutable-history triggers stay active.
  for(const name of ['RegisteredFundAccount','FundAccountBalanceRegistration','FundAccountSourceBatch']){
   for(const privilege of ['SELECT','INSERT','UPDATE','DELETE'])if(baseline.ownerTableDefaults.includes(privilege))
    beforeAllowed.add(allowedKey({name,kind:'r',column:null,privilege}));
  }
 }
 if(baseline.scope==='FROZEN_BACKUP'){for(const row of fixedSyntheticPriorAcl())beforeAllowed.add(allowedKey(row));for(const key of existingBindings)beforeAllowed.add(key);}
 if(baseline.scope==='FROZEN_BACKUP'&&phase==='committed')for(const key of windowAllowed)beforeAllowed.add(key);
 if(syntheticWindow!==undefined){for(const row of fixedSyntheticPriorAcl())beforeAllowed.add(allowedKey(row));for(const key of existingBindings)beforeAllowed.add(key);if(phase==='committed')for(const key of windowAllowed)beforeAllowed.add(key);}
 function checkDelta(oldState,newState,allow){
  for(const key of oldState.records.keys())need(newState.records.has(key));
  for(const [key,row] of newState.records)if(!oldState.records.has(key))need(allow.has(allowedKey(row))&&!row.grantable&&row.ownerName===row.grantorName);
 }
 checkDelta(origin,prior,beforeAllowed);checkDelta(prior,next,windowAllowed);
 if(syntheticWindow!==undefined||baseline.scope==='FROZEN_BACKUP'){
  for(const [snapshot,old] of [[before,origin],[after,prior]])for(const row of snapshot.entries){
   const key=JSON.stringify(Object.fromEntries(keys.map(k=>[k,row[k]])));
   if(!old.records.has(key))need(row.ownerOid===before.databaseOwnerOid&&row.grantorOid===before.databaseOwnerOid&&row.ownerName===baseline.databaseOwnerName&&row.grantorName===baseline.databaseOwnerName&&!row.grantable);
  }
 }
 function effective(snapshot){
  need(Array.isArray(snapshot.effectiveTablePrivileges));const out=new Map();
  for(const row of snapshot.effectiveTablePrivileges){
   need(row&&['table','sequence'].includes(row.kind)&&typeof row.object==='string'&&typeof row.privilege==='string'&&
    typeof row.grantable==='boolean'&&typeof row.oid==='string'&&/^[1-9][0-9]*$/u.test(row.oid));
   const key=JSON.stringify([row.kind,row.object,row.privilege,row.grantable]);need(!out.has(key));out.set(key,row.oid);
  }return out;
 }
 const baseEffective=effective(baseline),beforeEffective=effective(before),afterEffective=effective(after);
 function checkEffective(oldState,newState,allowed){
  for(const key of oldState.keys())need(newState.has(key));
  for(const [key] of newState)if(!oldState.has(key)){
   const [kind,name,privilege,grantable]=JSON.parse(key);
   need(kind==='table'&&!grantable&&allowed.has(allowedKey({name,kind:'r',column:null,privilege})));
  }
 }
 checkEffective(baseEffective,beforeEffective,beforeAllowed);checkEffective(beforeEffective,afterEffective,windowAllowed);
 for(const [key,oid] of beforeEffective)need(afterEffective.get(key)===oid);
 function columns(snapshot){
  need(Array.isArray(snapshot.effectiveColumnPrivileges));const out=new Map();
  for(const row of snapshot.effectiveColumnPrivileges){
   need(row&&typeof row.object==='string'&&typeof row.column==='string'&&typeof row.privilege==='string'&&typeof row.grantable==='boolean'&&
    typeof row.oid==='string'&&/^[1-9][0-9]*$/u.test(row.oid));
   const key=JSON.stringify([row.object,row.column,row.privilege,row.grantable]);need(!out.has(key));out.set(key,row.oid);
  }return out;
 }
 const baseColumns=columns(baseline),beforeColumns=columns(before),afterColumns=columns(after);
 function checkColumns(oldState,newState,allow,allowInherited=false){
  for(const key of oldState.keys())need(newState.has(key));
  for(const [key,objectOid] of newState)if(!oldState.has(key)){
   const [name,column,privilege,grantable]=JSON.parse(key),tableKey=JSON.stringify(['table',name,privilege,false]);
   const realTableRight=baseline.scope==='FROZEN_BACKUP'&&['SELECT','INSERT','UPDATE'].includes(privilege);
   const added=SYNTHETIC_ADDED_SELECT_COLUMNS.some(([created,table,cols])=>created<=stage&&table===name&&cols.includes(column))||
    (realTableRight&&((name==='ContractVersion'&&column==='originalSignedNumber')||(name==='ContractArchiveFile'&&
     ['archiveProtocolVersion','archiveSource','approvalInstanceId','sealTaskId','idempotencyKey','requestSha256','sourceRevision','documentContentRevision','documentContentFingerprint','authoritySnapshot','authoritySha256','fileManifestSha256','responseSnapshot'].includes(column))));
   const inherited=allowInherited&&((syntheticWindow!==undefined&&privilege==='SELECT')||realTableRight)&&!grantable&&added&&
    baseEffective.has(tableKey)&&beforeEffective.get(tableKey)===objectOid&&afterEffective.get(tableKey)===objectOid;
   need(!grantable&&(inherited||allow.has(allowedKey({name,kind:'r',column,privilege}))||allow.has(allowedKey({name,kind:'r',column:null,privilege}))));
  }
 }
 checkColumns(baseColumns,beforeColumns,beforeAllowed,true);checkColumns(beforeColumns,afterColumns,windowAllowed);
 for(const [key,oid] of beforeColumns)need(afterColumns.get(key)===oid);
 // Restored OIDs are intentionally ignored; OIDs inside a live transition must
 // remain identical, including their owner OIDs.
 for(const [key,identity] of prior.oids)need(next.oids.has(key)&&isDeepStrictEqual(next.oids.get(key),identity));
 return Object.freeze({status:'WINDOW_ACL_MATCHED_NOT_ADMISSION',executionAllowed:false});
}
module.exports=Object.freeze({compareWindowAcl,fixedSyntheticPriorAcl});
