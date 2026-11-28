'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
test('353 adds only the four required refund read columns',()=>{
 const patch=fs.readFileSync(path.join(__dirname,'partial353.patch'),'utf8');
 const line=patch.split('\n').find(value=>value.startsWith('+') && value.includes('browserReads.PaymentExecutionRefund.push("executionType"'));
 assert.ok(line);
 const apply=new Function('ownedMigrationBaseline','browserReads',line.slice(1));
 const older={PaymentExecutionRefund:[]}, current={PaymentExecutionRefund:[]};
 apply({expectedDirectoryCount:352},older);apply({expectedDirectoryCount:353},current);
 assert.deepEqual(older.PaymentExecutionRefund,[]);
 assert.deepEqual(current.PaymentExecutionRefund,['executionType','projectId','accountId','createdAt']);
});
