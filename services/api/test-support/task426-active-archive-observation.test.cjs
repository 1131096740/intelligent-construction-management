'use strict';
const assert = require('node:assert/strict');
const {test}=require('node:test');
const {projectActiveArchiveObservation:p}=require('./task426-active-archive-observation.cjs');
test('extracts restoration independently from failing child and never serializes output',()=>{
 const result=p({status:1,stdout:'private token\nTASK426_ACTIVE_ARCHIVE_ACL_RESTORED\nprivate SQL'});
 assert.deepEqual(result,{outcome:'EXIT_NONZERO',acl:'RESTORED'});
 assert.doesNotMatch(JSON.stringify(result),/private|token|SQL/u);
});
test('missing or partial marker after timeout is unproven',()=>{
 assert.deepEqual(p({status:null,error:{code:'ETIMEDOUT'},stdout:'TASK426_ACTIVE_ARCHIVE_ACL_RESTORED_PARTIAL'}),{outcome:'TIMEOUT',acl:'UNPROVEN'});
 assert.deepEqual(p({status:0,stdout:''}),{outcome:'EXIT_ZERO',acl:'UNPROVEN'});
 assert.deepEqual(p({status:null,signal:'SIGKILL',stdout:''}),{outcome:'SIGNALED',acl:'UNPROVEN'});
});
