'use strict';
const {test}=require('node:test');const assert=require('node:assert/strict');
const {withProjectionAcl}=require('./task426-projection-acl.cjs');
const entries=[{table:'Alpha',column:'id'},{table:'Beta',column:'name'}];
function fixture({grantFails=false,revokeFails=false}={}){
 const changes=[];let restored=false;const before=entries.map(e=>({table_name:e.table,column_name:e.column,allowed:false}));
 const owner={$queryRawUnsafe:async()=>before,$executeRawUnsafe:async sql=>{changes.push(sql);if(grantFails&&sql.startsWith('GRANT')&&sql.includes('"Beta"'))throw Error('grant');if(revokeFails&&sql.startsWith('REVOKE'))throw Error('revoke');}};
 return {owner,entries,changes,restored:()=>{restored=true},isRestored:()=>restored};
}
test('business failure restores installed ACL before preserving first error',async()=>{const f=fixture();await assert.rejects(withProjectionAcl({...f,run:async()=>{throw Error('business')}}),/business/);assert.equal(f.changes.filter(s=>s.startsWith('REVOKE')).length,2);assert.equal(f.isRestored(),true)});
test('partial grant failure revokes only previously granted groups',async()=>{const f=fixture({grantFails:true});await assert.rejects(withProjectionAcl({...f,run:async()=>{throw Error('unexpected')}}),/grant/);assert.equal(f.changes.filter(s=>s.startsWith('REVOKE')).length,1);assert.equal(f.isRestored(),true)});
test('cleanup error leaves recovery unproven and preserves business failure',async()=>{const f=fixture({revokeFails:true});await assert.rejects(withProjectionAcl({...f,run:async()=>{throw Error('business')}}),/business/);assert.equal(f.isRestored(),false)});
test('hidden correction table is rejected',async()=>{const f=fixture();await assert.rejects(withProjectionAcl({...f,entries:[{table:'PaymentExecutionCorrection',column:'id'}],run:async()=>{}}));});
