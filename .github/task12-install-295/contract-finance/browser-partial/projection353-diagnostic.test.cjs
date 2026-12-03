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
test('354 keeps the original refund read columns in both browser lanes',()=>{
 for(const [lane,file] of [['partial','partial354.patch'],['completion','../browser-completion/completion354.patch']]) {
  const patch=fs.readFileSync(path.join(__dirname,file),'utf8');
  const line=patch.split('\n').find(value=>value.startsWith('+')&&value.includes('browserReads.PaymentExecutionRefund.push("executionType"'));
  assert.ok(line,lane);
  const apply=new Function('ownedMigrationBaseline','browserReads',line.slice(1));
  for(const [count,expected] of [[352,[]],[353,['executionType','projectId','accountId','createdAt']],[354,['executionType','projectId','accountId','createdAt']]]){
   const reads={PaymentExecutionRefund:[]};apply({expectedDirectoryCount:count},reads);assert.deepEqual(reads.PaymentExecutionRefund,expected,lane);
  }
 }
});
