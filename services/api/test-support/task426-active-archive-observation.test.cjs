'use strict';
const assert = require('node:assert/strict');
const {test}=require('node:test');
const {projectActiveArchiveObservation:p}=require('./task426-active-archive-observation.cjs');
const {observeActiveArchiveCommand:observe}=require('./task426-active-archive-observation.cjs');
test('extracts restoration independently from failing child and never serializes output',()=>{
 const result=p({status:1,stdout:'private token\nTASK426_ACTIVE_ARCHIVE_ACL_RESTORED\nprivate SQL'});
 assert.deepEqual(result,{outcome:'EXIT_NONZERO',acl:'RESTORED',projectionAcl:'UNPROVEN'});
 assert.doesNotMatch(JSON.stringify(result),/private|token|SQL/u);
});
test('later cleanup commands cannot overwrite the failed Jest result',()=>{
 const failed=observe(undefined,'PUBLIC_LIFECYCLE',['src/database/seal-retirement-329.native.test-support.ts'],{status:1,stdout:'TASK426_ACTIVE_ARCHIVE_ACL_RESTORED\n'});
 assert.deepEqual(observe(failed,'PUBLIC_LIFECYCLE',['-c','cleanup'],{status:0,stdout:''}),{outcome:'EXIT_NONZERO',acl:'RESTORED',projectionAcl:'UNPROVEN'});
 const missing=observe(undefined,'PUBLIC_LIFECYCLE',['src/database/seal-retirement-329.native.test-support.ts'],{status:1,stdout:''});
 assert.deepEqual(observe(missing,'PUBLIC_LIFECYCLE',['-c','cleanup'],{status:0,stdout:'TASK426_ACTIVE_ARCHIVE_ACL_RESTORED\n'}),{outcome:'EXIT_NONZERO',acl:'UNPROVEN',projectionAcl:'UNPROVEN'});
});
test('missing or partial marker after timeout is unproven',()=>{
 assert.deepEqual(p({status:null,error:{code:'ETIMEDOUT'},stdout:'TASK426_ACTIVE_ARCHIVE_ACL_RESTORED_PARTIAL'}),{outcome:'TIMEOUT',acl:'UNPROVEN',projectionAcl:'UNPROVEN'});
 assert.deepEqual(p({status:0,stdout:''}),{outcome:'EXIT_ZERO',acl:'UNPROVEN',projectionAcl:'UNPROVEN'});
 assert.deepEqual(p({status:null,signal:'SIGKILL',stdout:''}),{outcome:'SIGNALED',acl:'UNPROVEN',projectionAcl:'UNPROVEN'});
});
