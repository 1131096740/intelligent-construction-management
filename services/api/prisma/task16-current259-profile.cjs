"use strict";
const {createHash}=require('node:crypto'),{types}=require('node:util');
const FULL='d3538d5a3cc3a74627d70cf0e445915ef8a84c07ae06851f9aa50292d90d2952';
const ARCHIVE_FULL='ebd6ee528e5eabd4b53abbd992c58637af70fee61f015a17f70b04cd55761598';
const ARCHIVE262_FULL='b57d5da27a4eb4d2c98309ffca35af50938745ab476d3f3e1b626ca45e18f4f3';
const CANDIDATE262_FULL='deb0e2d8005baf35fbac8109f252c412a9594e3ab7764e67900cef83d6eac947';
const CANDIDATE259_FULL='8a3de82b700e039c38accb9e56d015dde8f285fc63476f22ccf2a955b6faa8b1';
const CANDIDATE_PREFIX='ba2c281c2b9542b09f7a3b2824a71bd92881b1b3511625b5fd7aad57c5a73ce9';
const CANDIDATE_PROFILE='TASK12_ARCHIVE262_TLS354_SOURCE_V1';
const PAYMENT261_RUNTIME_PROFILE='TASK16_PAYMENT261_RUNTIME_V1';
const PREFIX='85d1a225757b69aa81531560c7d989441ae6de6400c3a77737a86fc5e4a54a24';
const SCHEMA='60386e4f3c54ee25461e8a3814e7254f8d4f5695eb58a805486485cb1cc788e4';
const EXACT_PROFILES=Object.freeze([
 Object.freeze({profile:'TASK16_CURRENT259_SOURCE_V1',size:259,ledgerSha256:FULL}),
 Object.freeze({profile:'TASK12_ARCHIVE261_SOURCE_V1',size:261,ledgerSha256:ARCHIVE_FULL}),
 Object.freeze({profile:'TASK12_ARCHIVE262_SOURCE_V1',size:262,ledgerSha256:ARCHIVE262_FULL}),
 Object.freeze({profile:CANDIDATE_PROFILE,size:262,ledgerSha256:CANDIDATE262_FULL,first259Sha256:CANDIDATE259_FULL,prefix256Sha256:CANDIDATE_PREFIX}),
]);
const hash=rows=>createHash('sha256').update(JSON.stringify(rows)).digest('hex');
const fail=()=>{throw Object.assign(new Error('TASK16_CURRENT259_SOURCE'),{code:'TASK16_CURRENT259_SOURCE'});};
function own(value,key){if(!value||types.isProxy(value))fail();const d=Object.getOwnPropertyDescriptor(value,key);if(!d||!Object.hasOwn(d,'value'))fail();return d.value;}
/** Source material only. This does not issue a client/session or execution authority. */
function qualifyCurrent259Source(source){
 const candidateSha=own(source,'candidateSha'),sealSha256=own(source,'sealSha256'),schemaSha256=own(source,'schemaSha256'),migrations=own(source,'migrations');
 if(typeof candidateSha!=='string'||typeof sealSha256!=='string'||!/^[a-f0-9]{40}$/u.test(candidateSha)||!/^[a-f0-9]{64}$/u.test(sealSha256)||schemaSha256!==SCHEMA||!Array.isArray(migrations)||types.isProxy(migrations))fail();
 if(!EXACT_PROFILES.some(row=>row.size===migrations.length))fail();
 const ledger=[];
 for(let i=0;i<migrations.length;i++){
  const item=own(migrations,String(i)),itemPath=own(item,'path');
  if(typeof itemPath!=='string')fail();
  const name=/^services\/api\/prisma\/migrations\/([0-9]{14}_[a-z0-9_]+)\/migration\.sql$/u.exec(itemPath)?.[1],sha256=own(item,'sha256');
  if(!name||typeof sha256!=='string'||!/^[a-f0-9]{64}$/u.test(sha256)||i&&ledger[i-1].name>=name)fail();
  ledger.push(Object.freeze({name,sha256,finished:true,rolledBack:false}));
 }
 const exact=EXACT_PROFILES.find(row=>row.size===ledger.length&&row.ledgerSha256===hash(ledger));
 if(!exact||hash(ledger.slice(0,259))!==(exact.first259Sha256??FULL)||hash(ledger.slice(0,256))!==(exact.prefix256Sha256??PREFIX))fail();
 return Object.freeze({profile:exact.profile,candidateSha,sealSha256,schemaSha256,ledgerSha256:exact.ledgerSha256,prefix256Sha256:exact.prefix256Sha256??PREFIX,ledger:Object.freeze(ledger),executionAllowed:false});
}

function currentArchiveLedgerSize(ledgerSha256){
 const exact=EXACT_PROFILES.find(row=>row.ledgerSha256===ledgerSha256);
 if(!exact)fail();
 return exact.size;
}

function isExactCurrentArchiveProfile(source){
 return Boolean(source&&Array.isArray(source.ledger)&&
  EXACT_PROFILES.some(row=>row.profile===source.profile&&row.ledgerSha256===source.ledgerSha256&&row.size===source.ledger.length&&source.prefix256Sha256===(row.prefix256Sha256??PREFIX)));
}
function isExactCurrentPaymentProfile(source,paymentProfile){
 if(paymentProfile!==undefined&&paymentProfile!==PAYMENT261_RUNTIME_PROFILE)return false;
 return isExactCurrentArchiveProfile(source)&&
  source.profile===(paymentProfile===undefined?'TASK16_CURRENT259_SOURCE_V1':'TASK12_ARCHIVE261_SOURCE_V1')&&
  hash(source.ledger)===source.ledgerSha256;
}
module.exports={qualifyCurrent259Source,currentArchiveLedgerSize,isExactCurrentArchiveProfile,isExactCurrentPaymentProfile,
 CANDIDATE262_LEDGER_SHA256:CANDIDATE262_FULL,CANDIDATE_PROFILE,ARCHIVE262_LEDGER_SHA256:ARCHIVE262_FULL,PAYMENT261_RUNTIME_PROFILE,PAYMENT259_LEDGER_SHA256:FULL,PAYMENT261_LEDGER_SHA256:ARCHIVE_FULL};
