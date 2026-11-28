'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {observeGeneration}=require('./task426-generated-document-observer.cjs');
test('classifies matching document without returning identifiers or error text',()=>{
 const expected={sourceRevision:1,documentContentRevision:2,documentContentFingerprint:'secret'};
 const result=observeGeneration({version:{latestDraftPreviewDocumentId:'private-id'},documents:[{id:'private-id',status:'failed',purpose:'draft',...expected,errorMessage:'private-secret'}]},'private-id',expected);
 assert.equal(result.status,'failed'); assert.equal(result.matchCount,'ONE'); assert.equal(result.fingerprintMatches,true);
 assert.doesNotMatch(JSON.stringify(result),/private|secret/u);
 assert.equal(observeGeneration({documents:[]},'private-id',expected).matchCount,'ZERO');
});
