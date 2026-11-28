'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),crypto=require('node:crypto');
const {loadLineASharedContext}=require('./task426-line-a-shared-context.cjs');
const realRoot=path.resolve(__dirname,'../../..');
function fixture(){
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'jg-linea-context-'));
 const put=(name,bytes)=>{const file=path.join(root,name);fs.mkdirSync(path.dirname(file),{recursive:true});fs.writeFileSync(file,bytes);return file;};
 const line='.github/task12-install-295/contract-finance/line-a-entry.cjs';put(line,fs.readFileSync(path.join(realRoot,line)));
 const grant=fs.readFileSync(path.join(realRoot,'services/api/prisma/payment-financial-runtime-grants.sql'));
 put('services/api/prisma/payment-financial-runtime-grants.sql',grant);
 put('.github/task12-install-295/contract-finance/payment-refund-353-profile.cjs',`module.exports={grantsSha256:'${crypto.createHash('sha256').update(grant).digest('hex')}'};`);
 put('services/api/dist/file/file-business-binding.js','exports.NON_RECEIPT_FILE_BINDINGS=[];');
 const psql=put('fake-psql','#!/bin/sh\nprintf true');fs.chmodSync(psql,0o700);
 const run='a'.repeat(32),database='jg_task01_'+run,workDir=path.join(root,'work');fs.mkdirSync(workDir);
 const url=role=>`postgresql://${role}:p@127.0.0.1:15432/${database}?sslmode=require&sslaccept=strict&sslcert=${encodeURIComponent(path.join(workDir,'ca.crt'))}`;
 const statements=[];const context={ownerUrl:url('jg_task01_owner'),runtimeUrl:url('jg_task01_runtime'),database,runId:run,workDir,psql,sql:async statement=>{statements.push(statement);return {stdout:statement.includes('SELECT count(*) FROM pg_proc')?'3':'true'};}};
 return {root,line,context,statements};
}
test('353 line A grants the three readers, checks ACL and cleans role after callback',async()=>{
 const f=fixture(),call=loadLineASharedContext(f.root);let called=false;
 const receipt=await call(f.context,async data=>{called=true;assert.match(data.runtimeUrl,/finance_runtime_/);});
 assert.equal(called,true);assert.equal(receipt.lineAclAfterBusiness,true);assert.equal(receipt.fixtureRoleCleared,true);
 assert.ok(f.statements.some(s=>s.includes('jg_read_payment_projection_corrections_v1')&&s.includes('has_function_privilege')));
 assert.ok(f.statements.some(s=>s.includes('DROP OWNED BY finance_runtime_')));
});
test('wrong line A input is rejected and callback failure still cleans role',async()=>{
 const f=fixture();const call=loadLineASharedContext(f.root);
 await assert.rejects(()=>call(f.context,async()=>{throw Error('BUSINESS_FIRST');}),/BUSINESS_FIRST/);
 assert.ok(f.statements.some(s=>s.includes('DROP OWNED BY finance_runtime_')));
 fs.appendFileSync(path.join(f.root,f.line),'\n// changed\n');
 assert.throws(()=>loadLineASharedContext(f.root));
});
