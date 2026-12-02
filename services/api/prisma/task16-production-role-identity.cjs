'use strict';

// The provisioner must run as the observed administrator, not the database
// owner. This guard is only one part of provisioning and is not a receipt.
const oid=value=>typeof value==='string'&&/^[1-9][0-9]{0,9}$/u.test(value)&&BigInt(value)<=0xffffffffn;
const ident=value=>typeof value==='string'&&/^[a-z_][a-z0-9_]{0,62}$/u.test(value);
const quote=value=>"'"+value.replaceAll("'","''")+"'";

function renderProductionRoleIdentityGuard(id) {
 if(!id||Object.getPrototypeOf(id)!==Object.prototype||!oid(id.adminOid)||!oid(id.ownerOid)||
  !oid(id.databaseOid)||id.adminOid===id.ownerOid||!ident(id.adminName)||!ident(id.ownerName)||
  !ident(id.database)||typeof id.systemIdentifier!=='string'||!/^[1-9][0-9]{0,19}$/u.test(id.systemIdentifier)||
  !Number.isInteger(id.serverPort)||id.serverPort<=1024||id.serverPort>65535) throw Error('PRODUCTION_ROLE_IDENTITY_INPUT');
 return `DO $identity$ BEGIN
 IF current_user IS DISTINCT FROM session_user OR current_user::regrole::oid<>${id.adminOid}::oid
  OR NOT EXISTS (SELECT 1 FROM pg_roles WHERE oid=${id.adminOid}::oid AND rolname=${quote(id.adminName)} AND rolsuper AND rolcanlogin)
  OR NOT EXISTS (SELECT 1 FROM pg_roles WHERE oid=${id.ownerOid}::oid AND rolname=${quote(id.ownerName)})
  OR NOT EXISTS (SELECT 1 FROM pg_database WHERE oid=${id.databaseOid}::oid AND datname=current_database() AND datname=${quote(id.database)} AND datdba=${id.ownerOid}::oid)
  OR (SELECT system_identifier::text FROM pg_control_system()) IS DISTINCT FROM ${quote(id.systemIdentifier)}
  OR NOT COALESCE(((EXISTS (SELECT 1 FROM pg_stat_ssl WHERE pid=pg_backend_pid() AND ssl)
   AND host(inet_client_addr())='127.0.0.1' AND host(inet_server_addr())='127.0.0.1' AND inet_server_port()=${id.serverPort})
   OR (${id.adminOid}::oid=10::oid AND inet_client_addr() IS NULL AND inet_server_addr() IS NULL
    AND current_setting('port')::int=${id.serverPort} AND system_user='peer:'||current_user)),false)
  OR current_setting('transaction_isolation') IS DISTINCT FROM 'serializable'
  OR current_setting('transaction_read_only') IS DISTINCT FROM 'off' THEN
  RAISE EXCEPTION 'PRODUCTION_ROLE_IDENTITY'; END IF;
 END $identity$;`;
}
module.exports=Object.freeze({renderProductionRoleIdentityGuard});
