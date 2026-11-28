'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {finishSync,finishAsync}=require('./cleanup-failures.cjs');
test('first restore error survives failed target and revoke cleanup while later cleanup runs',()=>{
 const primary=new Error('ORIGINAL_RESTORE_FAILURE'), seen=[];
 assert.throws(()=>finishSync(primary,[['target_database',()=>{seen.push('drop');throw Error('private drop');}],['source_revoke',()=>{seen.push('revoke');throw Error('private SQL');}],['artifact_0',()=>seen.push('artifact')]]),error=>error===primary);
 assert.deepEqual(seen,['drop','revoke','artifact']);
 assert.deepEqual(primary.cleanupFailures,['target_database','source_revoke']);
 assert.doesNotMatch(JSON.stringify(primary.cleanupFailures),/private/);
});
test('cleanup failure without a business error fails with fixed labels',async()=>{
 const seen=[];
 await assert.rejects(finishAsync(undefined,[['named_roles',async()=>{throw Error('secret');}],['artifact_0',async()=>seen.push('done')]]),error=>{
  assert.equal(error.message,'BACKUP_CLEANUP_FAILED'); assert.deepEqual(error.cleanupFailures,['named_roles']); return true;
 });
 assert.deepEqual(seen,['done']);
});
test('nested cleanup records all labels while preserving the first failure',async()=>{
 const primary=Object.assign(new Error('ORIGINAL'),{cleanupFailures:['target_database']});
 await assert.rejects(finishAsync(primary,[['named_roles',async()=>{throw Error('private');}]]),error=>error===primary);
 assert.deepEqual(primary.cleanupFailures,['target_database','named_roles']);
});
