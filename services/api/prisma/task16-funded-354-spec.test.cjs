'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const {adaptFunded354,originalFunded330Grants,funded330Acl,fundedProtectionFixture,classifyFundedSyntheticLog}=require('./task16-funded-354-spec.cjs');
const source=fs.readFileSync(path.join(__dirname,'../src/database/issue400-funded-correction.http.pg.spec.ts'),'utf8');
const identity={database:'rehearsal',ownerName:'jg_fixture_owner',runtimeName:'jg_fixture_runtime'};
test('354 adaptation binds isolated identity and keeps the existing business assertions',()=>{
 const adapted=adaptFunded354(source,identity);
 assert.match(adapted,/const expectedCount = 354;/);
 assert.match(adapted,/url.pathname !== "\/rehearsal"/);
 for(const line of source.split('\n').filter(x=>x.includes('expect(')&&!x.includes('role: "jg_task01_runtime"'))) assert.ok(adapted.includes(line));
 assert.match(adapted,/role: "jg_fixture_runtime", append: true/);
});
test('unknown identity or changed test preimage refuses adaptation',()=>{
 assert.throws(()=>adaptFunded354(source,{...identity,database:'unsafe/name'}),/FUNDED_354_IDENTITY/);
 assert.throws(()=>adaptFunded354(source.replace('const expectedCount = 352;','const expectedCount = 353;'),identity),/FUNDED_354_SPEC_SOURCE/);
 assert.throws(()=>adaptFunded354(source+'\n// drift',identity),/FUNDED_354_SPEC_SOURCE/);
});

test('funded logs classify only the exact post-business delta',()=>{
 const before='NATIVE_TASK16 [1] 22000 ERROR: registered payment exceeds its unambiguous source capacity\n';
 const delta='NATIVE_TASK16 [2] 22000 ERROR: registered payment exceeds its unambiguous source capacity\nNATIVE_TASK16 [3] 22000 ERROR: registered payment exceeds the confirmed account capacity\nNATIVE_TASK16 [4] 42501 ERROR:  permission denied for table Contract\n';
 assert.deepEqual(classifyFundedSyntheticLog(before,before+delta),{denied:['Contract'],fundedCapacity:{sourceCapacity:1,accountCapacity:1}});
 assert.throws(()=>classifyFundedSyntheticLog(before,delta),/FUNDED_354_LOG/);
 assert.throws(()=>classifyFundedSyntheticLog('', 'incorrect ERROR: unknown\n'),/FUNDED_354_LOG/);
});

test('funded uses the pinned original 330 column grants and guard',()=>{
 const patch=fs.readFileSync(path.resolve(__dirname,'../../../.github/task12-install-295/contract-finance/task398-text-direct-330.patch'),'utf8');
 const sql=originalFunded330Grants(patch,identity.runtimeName);
 assert.match(sql,/TASK425_TEXT_FINANCE_ACL_SCOPE/);assert.match(sql,/PaymentExecutionRefund/);assert.doesNotMatch(sql,/\$\{refund/);
 assert.throws(()=>originalFunded330Grants(patch+'\n',identity.runtimeName),/FUNDED_354_GRANT_SOURCE/);
});

test('funded restores only directly added grants and rejects invalid ACL evidence',()=>{
 const patch=fs.readFileSync(path.resolve(__dirname,'../../../.github/task12-install-295/contract-finance/task398-text-direct-330.patch'),'utf8');
 const acl=funded330Acl(patch,identity.runtimeName);
 const tableBefore=[{name:'PaymentExecutionCorrection',valid:true,defaultSource:true},{name:'PaymentExecutionRefund',valid:true,defaultSource:true}];
 acl.validateTables(tableBefore);assert.throws(()=>acl.validateTables([{...tableBefore[0],defaultSource:false},tableBefore[1]]),/FUNDED_354_ACL/);assert.throws(()=>acl.validateTables([{...tableBefore[0],valid:false},tableBefore[1]]),/FUNDED_354_ACL/);
 assert.match(acl.correctionSelectSql,/"correctionSnapshot"/);assert.match(acl.correctionSelectSql,/"updatedAt"/);
 assert.match(acl.snapshotSql,/aclexplode/);assert.match(acl.functionSql,/proacl/);
 assert.ok(acl.lockSql.includes('UPDATE ("id") ON public."PaymentExecution"'));assert.match(acl.lockGuardSql,/attname<>'id'/);
 assert.ok(acl.lockSql.includes('UPDATE ("updatedAt") ON public."Settlement"'));assert.match(acl.lockGuardSql,/attname<>'updatedAt'/);
 assert.ok(acl.lockSql.includes('UPDATE ("updatedAt") ON public."ProjectCloseAggregate"'));
 for(const table of ['ContractVersion','UserPosition','CompanyEntity'])assert.ok(acl.lockSql.includes(`ON public."${table}"`));
 const versionBefore=[{column:'updatedAt',effective:false,direct:false,valid:true},{column:'status',effective:true,direct:true,valid:true}];
 const versionAfter=[{...versionBefore[0],effective:true,direct:true},versionBefore[1]];
 acl.checkVersionUpdate(versionBefore,versionAfter);
 assert.throws(()=>acl.checkVersionUpdate(versionBefore,[versionAfter[0],{...versionAfter[1],effective:false}]),/FUNDED_354_ACL/);
 assert.throws(()=>acl.checkVersionUpdate(versionBefore,[{...versionAfter[0],valid:false},versionAfter[1]]),/FUNDED_354_ACL/);
 assert.ok(acl.userSql.includes('UPDATE ("lastLoginAt","updatedAt","signatureFileId")'));assert.match(acl.userGuardSql,/NOT IN \('lastLoginAt','updatedAt','signatureFileId'\)/);
 assert.match(acl.auditSql,/createdAt/);assert.match(acl.auditGuardSql,/has_table_privilege/);
 assert.match(acl.tokenSql,/createdAt/);assert.match(acl.tokenGuardSql,/has_table_privilege/);
 assert.match(acl.fileSql,/supersedesFileObjectId/);assert.match(acl.fileGuardSql,/has_table_privilege/);
 assert.match(acl.signatureSql,/contentSha256/);assert.match(acl.signatureGuardSql,/has_table_privilege/);
 assert.equal((acl.approvalSql.match(/GRANT /g)||[]).length,3);assert.match(acl.approvalGuardSql,/ApprovalActionLog/);
 assert.equal((acl.signatureLockSql.match(/GRANT /g)||[]).length,2);assert.match(acl.signatureLockGuardSql,/createdAt/);
 assert.match(acl.submissionSql,/definitionSnapshot/);assert.match(acl.submissionGuardSql,/has_any_column_privilege/);
 assert.equal((acl.fundOpeningSql.match(/GRANT INSERT/g)||[]).length,8);assert.match(acl.fundOpeningSql,/GRANT UPDATE \("writeRevision"\) ON public\."RegisteredFundAccount"/);assert.match(acl.fundOpeningGuardSql,/FundAccountSourceBatch/);assert.match(acl.fundOpeningGuardSql,/RegisteredPaymentEvent/);assert.match(acl.fundOpeningGuardSql,/attname<>'writeRevision'/);
 assert.equal(acl.revokeFunction({direct:true,valid:true}),'');assert.match(acl.revokeFunction({direct:false,valid:true}),/^REVOKE EXECUTE/);
 assert.throws(()=>acl.revokeFunction({direct:false,valid:false}),/FUNDED_354_ACL/);
 assert.throws(()=>acl.revoke([]),/FUNDED_354_ACL/);
 const rows=[...acl.snapshotSql.matchAll(/\('([A-Za-z0-9]+)','([A-Za-z0-9]+)','(SELECT|INSERT|UPDATE)',\d+\)/gu)].map(([,table,column,privilege])=>({table,column,privilege,direct:false,valid:true}));
 assert.ok(rows.length>20);rows[0].direct=true;const sql=acl.revoke(rows);
 assert.ok(!sql.includes(`REVOKE ${rows[0].privilege} ("${rows[0].column}") ON public."${rows[0].table}"`));
 assert.ok(sql.includes(`REVOKE ${rows[1].privilege} ("${rows[1].column}") ON public."${rows[1].table}"`));
 rows[1].valid=false;assert.throws(()=>acl.revoke(rows),/FUNDED_354_ACL/);
});

test('funded protection uses fixed complete original fixture and isolated identity',()=>{
 const f=fundedProtectionFixture(identity.runtimeName);
 assert.equal((f.installSql.match(/CREATE TRIGGER /g)||[]).length,7);
 assert.equal((f.installSql.match(/CREATE FUNCTION /g)||[]).length,3);
 assert.equal((f.removeSql.match(/DROP TRIGGER /g)||[]).length,7);
 assert.equal((f.removeSql.match(/DROP FUNCTION /g)||[]).length,3);
 assert.ok(!f.installSql.includes('jg_task01_runtime'));assert.match(f.installSql,/jg_fixture_runtime/);
 assert.throws(()=>fundedProtectionFixture('invalid/name'),/FUNDED_354_IDENTITY/);
});
