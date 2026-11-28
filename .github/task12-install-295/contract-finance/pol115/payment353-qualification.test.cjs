'use strict';
const {test}=require('node:test');const assert=require('node:assert/strict');const {createHash}=require('node:crypto');
const {qualify}=require('./payment353-qualification.cjs');
const bytes=Buffer.from('\\getenv runtime_role OPERATING_LEDGER_RUNTIME_ROLE\nSELECT 1;');
const digest=createHash('sha256').update(bytes).digest('hex');
function fixture({guardChanged=false,grantFails=false}={}){
 const commands=[],receipt={};let granted=false,guardReads=0;
 const guard={functions:[1,2,3],triggers:['jg_payment_execution_refund_guard','jg_payment_refund_effective_capacity_v1','jg_payment_correction_refund_capacity'].map(name=>({function:name,enabled:'O'}))};
 const context={database:'jg_task01_'+'a'.repeat(32),sql:async q=>{commands.push(q);if(q.startsWith('SELECT json_build_object')){guardReads++;return {stdout:JSON.stringify(guardChanged&&guardReads>1?{...guard,functions:[1]}:guard)}}if(q.startsWith('\\set')){if(grantFails)throw Error('grant');granted=true;}if(q.startsWith('REVOKE EXECUTE'))granted=false;if(q.startsWith('SELECT count(*) FROM pg_proc'))return {stdout:granted?'3':'0'};if(q.startsWith('SELECT count(*) FROM pg_roles'))return {stdout:'0'};return {stdout:''};}};
 return {context,receipt,commands,grantBytes:bytes,expectedHash:digest};
}
test('successful consumer validates guards and removes restricted role',async()=>{const f=fixture();assert.equal(await qualify({...f,consume:async()=>42}),42);assert.equal(f.receipt.refund353GrantsRestored,true);assert.equal(f.receipt.refund353GuardsPreserved,true);assert.equal(f.receipt.paymentRefundRoleRemoved,true);assert.equal(f.receipt.paymentRefundGuardsAfterBusiness,true);assert.ok(f.commands.some(q=>q.startsWith('DROP OWNED BY')))});
test('failed grant retains original error and attempts role cleanup',async()=>{const f=fixture({grantFails:true});await assert.rejects(qualify({...f,consume:async()=>{throw Error('unexpected')}}),/grant/);assert.ok(f.commands.some(q=>q.startsWith('DROP OWNED BY')))});
test('changed guard rejects result and still cleans role',async()=>{const f=fixture({guardChanged:true});await assert.rejects(qualify({...f,consume:async()=>42}));assert.equal(f.receipt.refund353GrantsRestored,true);assert.notEqual(f.receipt.refund353GuardsPreserved,true)});
test('foreign database and altered grants fail before SQL',async()=>{const f=fixture();await assert.rejects(qualify({...f,context:{...f.context,database:'production'},consume:async()=>42}));assert.equal(f.commands.length,0);await assert.rejects(qualify({...f,expectedHash:'0'.repeat(64),consume:async()=>42}));assert.equal(f.commands.length,0)});
