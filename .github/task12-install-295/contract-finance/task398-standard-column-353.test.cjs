'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const AsyncFunction=Object.getPrototypeOf(async function(){}).constructor;
const source=fs.readFileSync(process.env.TASK398_STAGED_RUNNER,'utf8');
const begin=source.indexOf(' let catalog;\n let refundAmountGranted=false;');
const end=source.indexOf('\n return catalog;',begin);
assert.ok(begin>=0&&end>begin);
const body=source.slice(begin,end)+'\n return catalog;';
const execute=new AsyncFunction('sql','runBusiness','closeOwned280CashProfile','receipt','guard353Before',`
 const mode='standard-353',standard=true,standard320=false,standard295=false,textDirect=false,options={},candidate='',short='',storage='',url='',env={},readPostgresLog=()=>{},context={},protectedExec={},fences={},guard353Sql='guard',guards353Before=guard353Before;
 ${body}`);
async function run(initial,failBusiness=false,failGuard=false){
 let granted=initial;let closed=false;const actions=[];const receipt={};
 const sql=async(_role,query)=>{
  if(query.startsWith('GRANT SELECT')){actions.push('grant');granted=true;return '';}
  if(query.startsWith('REVOKE SELECT')){actions.push('revoke');granted=false;return '';}
  if(query.includes('has_column_privilege'))return String(granted);
  if(query.startsWith('REVOKE EXECUTE')){actions.push('function-revoke');return '';}
  if(query.includes('has_function_privilege'))return 'true';
  if(query==='guard'){if(failGuard)throw Error('GUARD_FIRST');return '{}';}
  throw Error('unexpected SQL');
 };
 const promise=execute(sql,async()=>{if(failBusiness)throw Error('BUSINESS_FIRST');return 'ok';},async()=>{closed=true;},receipt,{});
 return {promise,actions,receipt,isGranted:()=>granted,isClosed:()=>closed};
}
test('new column is revoked; preexisting column is preserved',async()=>{
 for(const initial of [false,true]){const x=await run(initial);assert.equal(await x.promise,'ok');assert.equal(x.isGranted(),initial);assert.equal(x.isClosed(),true);assert.equal(x.receipt.refund353AmountColumnRestored,true);assert.equal(x.actions.includes('grant'),!initial);assert.equal(x.actions.includes('revoke'),!initial);}
});
test('business and guard errors preserve their first failure and still restore column and cash witnesses',async()=>{
 for(const [business,guard,expected] of [[true,false,/BUSINESS_FIRST/],[false,true,/GUARD_FIRST/]]){const x=await run(false,business,guard);await assert.rejects(x.promise,expected);assert.equal(x.isGranted(),false);assert.equal(x.isClosed(),true);}
});
