'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const {createHash}=require('node:crypto'),{runInThisContext}=require('node:vm');
test('post213 preserves the frozen source and binds the actual owner and file caller rule',()=>{
 const ledger=Array.from({length:259},(_,i)=>({name:String(20260000000000+i)+'_fixture',sha256:'a'.repeat(64),finished:true,rolledBack:false}));
 const candidateSha='b'.repeat(40),seal='c'.repeat(64),source={candidateSha,sourceSealSha256:seal,profile:{candidateSha,sealSha256:seal,ledger,ledgerSha256:createHash('sha256').update(JSON.stringify(ledger)).digest('hex')}};
 const earlyReceipt={sourceSha:candidateSha,identity:{ownerOid:'200',databaseOid:'90',systemIdentifier:'12345',ownerName:'owner',database:'fixture',serverPort:5432}};
 const baseline={scope:'SYNTHETIC_TEST_ONLY',runtimeName:'app',dumpSha256:'1'.repeat(64),catalogSha256:'2'.repeat(64),globalsSha256:'3'.repeat(64)},readerProof={};
 const filename=path.join(__dirname,'task16-frozen-post213.cjs'),module={exports:{}};
 const fakeRequire=name=>name==='./task16-current259-profile.cjs'?{isExactCurrentArchiveProfile:()=>true}:name==='./task16-early-roles.cjs'?{assertEarlyRoles:r=>assert.equal(r,earlyReceipt)}:name==='./task16-backup-acl-baseline.cjs'?{assertBackupAclBaseline:()=>true,assertBackupAclTarget:()=>true,requireBackupReaderOid:p=>{assert.equal(p,readerProof);return '201';}}:require(name);
 runInThisContext(`(function(require,module,__dirname){${fs.readFileSync(filename,'utf8')}\n})`,{filename})(fakeRequire,module,__dirname);
 const sql=module.exports.renderFrozenPost213({source,earlyReceipt,baseline,readerProof,appName:'app',pendingSha:'d'.repeat(64)});
 assert.match(sql,/FROZEN_POST213_IDENTITY/u);assert.match(sql,/OR NOT app_file_lock_only THEN/u);
 assert.doesNotMatch(sql,/app_file_lock_only\s+OR\s+snapshot\.application_oid=ANY/u);
 assert.match(sql,/NOT pg_catalog.has_any_column_privilege\(app.oid,c.oid,'UPDATE WITH GRANT OPTION'\)/u);
 assert.match(sql,/a.attnum<>lock_column.attnum\s+AND pg_catalog.has_column_privilege\(app.oid,c.oid,a.attnum,'UPDATE'\)/u);
 assert.doesNotMatch(sql,/__PREFIX213__|__APP_LITERAL__/u);
 assert.match(sql,/FROZEN_POST213_BACKUP_READER/u);
 assert.match(sql,/a\.grantor<>snapshot\.owner_oid OR \(a\.grantee<>snapshot\.owner_oid AND \(a\.grantee<>snapshot\.application_oid OR a\.privilege_type<>'SELECT' OR a\.is_grantable\)\)/u);
 const online=module.exports.renderFrozenPost213({source,earlyReceipt,baseline:{...baseline,scope:'ONLINE_REHEARSAL_ONLY'},readerProof,appName:'app',pendingSha:'d'.repeat(64)});
 assert.match(online,/a\.grantee<>snapshot\.owner_oid OR a\.grantor<>snapshot\.owner_oid/u);
 assert.match(sql,/a\.grantee NOT IN \(snapshot\.application_oid,current_setting\('jg\.post213_backup_reader_oid'\)::oid\) OR a\.privilege_type<>'SELECT' OR a\.is_grantable/u);
 assert.throws(()=>module.exports.renderFrozenPost213({source,earlyReceipt,baseline,readerProof,appName:"x';SELECT 1",pendingSha:'d'.repeat(64)}),/INPUT/u);
 const privileges=['DELETE','INSERT','SELECT','UPDATE'];
 const captured={...baseline,scope:'FROZEN_BACKUP',
  entries:privileges.map(privilege=>({name:'FileObject',kind:'r',column:null,ownerName:'owner',grantorName:'owner',privilege,grantable:false})),
  effectiveTablePrivileges:privileges.map(privilege=>({object:'FileObject',kind:'table',privilege,grantable:false}))};
 const render=baseline=>module.exports.renderFrozenPost213({source,earlyReceipt,baseline,readerProof,appName:'app',appOid:'202',pendingSha:'d'.repeat(64)});
 const frozen=render(captured);
 assert.match(frozen,/LOCK TABLE public\."FileObject",public\."ContractEconomicReviewFileReference" IN ACCESS EXCLUSIVE MODE NOWAIT/u);
 assert.match(frozen,/a\.grantee<>current_setting\('jg\.post213_backup_reader_oid'\)::oid OR a\.privilege_type<>'SELECT' OR a\.is_grantable/u);
 assert.match(frozen,/app\.oid=ANY\(snapshot\.file_caller_oids\)/u);
 assert.match(frozen,/'DELETE,INSERT,SELECT,UPDATE'/u);
 assert.match(render({...captured,entries:captured.entries.map(r=>({...r,grantable:true}))}),/app\.rolconnlimit=0/u);
});
