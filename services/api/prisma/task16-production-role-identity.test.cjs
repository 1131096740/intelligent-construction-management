'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {renderProductionRoleIdentityGuard}=require('./task16-production-role-identity.cjs');
const valid={adminOid:'10',adminName:'admin',ownerOid:'200',ownerName:'owner',databaseOid:'123',database:'fixture',systemIdentifier:'12345',serverPort:5432};

test('role provision identity binds administrator, database owner, TLS and transaction',()=>{
 const sql=renderProductionRoleIdentityGuard(valid);
 for(const item of ['current_user IS DISTINCT FROM session_user','rolsuper AND rolcanlogin','datdba=200::oid',"system_identifier::text",'pg_stat_ssl',"'serializable'", "'off'"]) assert.ok(sql.includes(item));
 for(const item of ['10::oid=10::oid','inet_client_addr() IS NULL','inet_server_addr() IS NULL',"system_user='peer:'||current_user",'),false)']) assert.ok(sql.includes(item));
});
test('role provision identity rejects invalid identifiers, OIDs and target ports',()=>{
 for(const change of [{ownerOid:'10'},{database:"x'; SELECT 1"},{adminOid:'0'},{serverPort:0},{systemIdentifier:'0'}])
  assert.throws(()=>renderProductionRoleIdentityGuard({...valid,...change}),/PRODUCTION_ROLE_IDENTITY_INPUT/u);
});
