'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {join}=require('node:path');
const {renderProductionUpwardTransfer,renderProductionUpwardTransferCleanup,BODY_SHA256}=require('./task16-production-upward-transfer.cjs');

const input=()=>({adminOid:'10',ownerOid:'16384',ownerName:'app_owner',databaseOid:'16385',databaseName:'app_db',systemIdentifier:'1234567890',issuerOwnerOid:'16386',issuerLoginOid:'16387',channelNonce:'11111111-1111-4111-8111-111111111111'});

test('upward owner transfer is transaction bound, one-use and pinned to the migration guard',()=>{
 const sql=renderProductionUpwardTransfer(input());
 assert.match(sql,/ON COMMIT DROP/u);
 assert.match(sql,/session_user::regrole::oid<>e\.owner_oid/u);
 assert.match(sql,/row_xmin::numeric<>mod\(pg_current_xact_id/u);
 assert.match(sql,/b\."channelNonce"<>e\.channel_nonce/u);
 assert.match(sql,/b\."outsideBindingSha256" IS DISTINCT FROM/u);
 assert.match(sql,/e\.used/u);
 assert.match(sql,/pg_stat_ssl WHERE pid=pg_backend_pid\(\) AND ssl/u);
 assert.match(sql,/REVOKE ALL ON FUNCTION pg_temp\.jg_transfer_upward_issuer_owner\(\) FROM PUBLIC/u);
 const migration=readFileSync(join(__dirname,'migrations/20261111120000_contract_direct_upward_closure_source_v2/migration.sql'),'utf8');
 assert.ok(migration.includes(BODY_SHA256));
 assert.match(migration,/PERFORM pg_temp\.jg_transfer_upward_issuer_owner\(\)/u);
 assert.match(renderProductionUpwardTransferCleanup('10'),/DROP FUNCTION pg_temp\.jg_transfer_upward_issuer_owner\(\)/u);
});

test('upward owner transfer refuses unbound or malformed identities',()=>{
 for(const change of [x=>x.adminOid=x.ownerOid,x=>x.issuerOwnerOid=x.issuerLoginOid,x=>x.ownerName='x"; SELECT 1',x=>x.systemIdentifier='0',x=>x.channelNonce='bad']) {
  const value=input();change(value);assert.throws(()=>renderProductionUpwardTransfer(value),/TASK16_UPWARD_TRANSFER_INPUT/u);
 }
});

test('administrator setup retains TLS and accepts only the fixed local peer identity',()=>{
 const admin=renderProductionUpwardTransfer(input()).split("THEN RAISE EXCEPTION 'TASK16_UPWARD_TRANSFER_ADMIN'")[0];
 assert.match(admin,/current_user IS DISTINCT FROM session_user/u);
 assert.match(admin,/current_user::regrole::oid<>10::oid/u);
 assert.match(admin,/pg_control_system\(\)/u);
 assert.match(admin,/EXISTS\(SELECT 1 FROM pg_stat_ssl WHERE pid=pg_backend_pid\(\) AND ssl\)/u);
 assert.match(admin,/current_user::regrole::oid=10 AND inet_client_addr\(\) IS NULL AND inet_server_addr\(\) IS NULL\s+AND system_user='peer:'\|\|current_user/u);
 assert.match(admin,/NOT COALESCE\(/u);
});
