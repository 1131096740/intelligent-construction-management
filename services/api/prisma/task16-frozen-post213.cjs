'use strict';
const fs=require('node:fs'),path=require('node:path'),{createHash}=require('node:crypto');
const {isExactCurrentArchiveProfile}=require('./task16-current259-profile.cjs');
const hash=x=>createHash('sha256').update(x).digest('hex');
const lit=x=>"'"+x.replaceAll("'","''")+"'";
function renderFrozenPost213({source,earlyReceipt,baseline,readerProof,appName,appOid,pendingSha}){
 require('./task16-early-roles.cjs').assertEarlyRoles(earlyReceipt);
 require('./task16-backup-acl-baseline.cjs').assertBackupAclBaseline(baseline,baseline?.dumpSha256);
 require('./task16-backup-acl-baseline.cjs').assertBackupAclTarget(baseline,earlyReceipt.identity);
 const readerOid=require('./task16-backup-acl-baseline.cjs').requireBackupReaderOid(readerProof,baseline,earlyReceipt.identity);
 if(!source||!isExactCurrentArchiveProfile(source.profile)||source.candidateSha!==source.profile.candidateSha||
  source.sourceSealSha256!==source.profile.sealSha256||hash(JSON.stringify(source.profile.ledger))!==source.profile.ledgerSha256||
  earlyReceipt.sourceSha!==source.candidateSha||typeof appName!=='string'||!/^[a-z_][a-z0-9_]{0,62}$/u.test(appName)||
  !['SYNTHETIC_TEST_ONLY','ONLINE_REHEARSAL_ONLY','FROZEN_BACKUP'].includes(baseline.scope)||baseline.runtimeName!==appName||
  typeof pendingSha!=='string'||!/^[a-f0-9]{64}$/u.test(pendingSha))throw Error('FROZEN_POST213_INPUT');
 const id=earlyReceipt.identity;
 if(!id||!/^\d+$/u.test(id.ownerOid)||!/^\d+$/u.test(id.databaseOid)||!/^\d+$/u.test(id.systemIdentifier)||
  !/^[a-z_][a-z0-9_]{0,62}$/u.test(id.ownerName)||!/^[a-z_][a-z0-9_]{0,62}$/u.test(id.database)||
  !Number.isInteger(id.serverPort)||id.serverPort<1||id.serverPort>65535)throw Error('FROZEN_POST213_INPUT');
 const bytes=fs.readFileSync(path.join(__dirname,'local-staged-tail-post213.sql'));
 if(hash(bytes)!=='0080a3d2f5321b9a89772bad7ecff244b6653c612a406ab4538f27372725937c')throw Error('FROZEN_POST213_SOURCE');
 let body=bytes.toString('utf8');
 function replaceExact(old,value,count){if(body.split(old).length!==count+1)throw Error('FROZEN_POST213_SOURCE');body=body.replaceAll(old,()=>value);}
 const prefix=source.profile.ledger.slice(0,213).map(r=>`(${lit(r.name)},${lit(r.sha256)})`).join(',');
 replaceExact("'^jiangkong_project_financing_quota_[a-z0-9_]+$'",lit('^'+id.database+'$'),2);
 replaceExact("current_user <> 'jiangkong'","current_user <> current_setting('jg.post213_owner_role')",1);
 replaceExact('__PREFIX213__',prefix,2);replaceExact('__APP_LITERAL__',lit(appName),2);
 replaceExact("AND (a.grantee<>snapshot.application_oid OR a.privilege_type<>'SELECT' OR a.is_grantable)",
  "AND (a.grantee NOT IN (snapshot.application_oid,current_setting('jg.post213_backup_reader_oid')::oid) OR a.privilege_type<>'SELECT' OR a.is_grantable)",1);
 // A stopped synthetic fixture inherits this table's historical read grant.
 // Preserve only the owner-issued, non-delegable application SELECT seen in
 // this transaction; online rehearsals retain the original source guard.
 if(baseline.scope==='SYNTHETIC_TEST_ONLY')replaceExact(
  'WHERE c.oid=reference_table AND (a.grantee<>snapshot.owner_oid OR a.grantor<>snapshot.owner_oid))',
  "WHERE c.oid=reference_table AND (a.grantor<>snapshot.owner_oid OR (a.grantee<>snapshot.owner_oid AND (a.grantee<>snapshot.application_oid OR a.privilege_type<>'SELECT' OR a.is_grantable))))",1);
 let frozenTables='';
 if(baseline.scope==='FROZEN_BACKUP'){
  const tableDefaults=require('./task16-frozen-qualification203.cjs').restrictNewArchiveTableDefaults(213,appOid,id.ownerOid);
  frozenTables=`LOCK TABLE public."FileObject",public."ContractEconomicReviewFileReference" IN ACCESS EXCLUSIVE MODE NOWAIT;
DO $new_archive_tables$ ${tableDefaults} $new_archive_tables$;`;
  replaceExact('WHERE c.oid=reference_table AND (a.grantee<>snapshot.owner_oid OR a.grantor<>snapshot.owner_oid))',
   "WHERE c.oid=reference_table AND (a.grantor<>snapshot.owner_oid OR (a.grantee<>snapshot.owner_oid AND (a.grantee<>current_setting('jg.post213_backup_reader_oid')::oid OR a.privilege_type<>'SELECT' OR a.is_grantable))))",1);
  const direct=baseline.entries.filter(row=>row.name==='FileObject');
  const effective=baseline.effectiveTablePrivileges.filter(row=>row.object==='FileObject'&&row.kind==='table');
  const crud='DELETE,INSERT,SELECT,UPDATE';
  if(direct.every(row=>row.kind==='r'&&row.column===null&&row.ownerName===id.ownerName&&row.grantorName===id.ownerName&&row.grantable===false)&&
   effective.every(row=>row.grantable===false)&&[direct,effective].every(rows=>rows.map(row=>row.privilege).sort().join(',')===crud)){
   // On the live system uploads and replacements use this same API account.
   // Require the four captured grants, the original trigger caller and no
   // extra column or grant option. The table is locked for this transaction.
   replaceExact('AND app.rolcanlogin AND app.rolconnlimit=0','AND app.rolcanlogin AND app.oid=ANY(snapshot.file_caller_oids)',1);
   const first="AND NOT pg_catalog.has_table_privilege(app.oid,c.oid,'INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')";
   const last="AND grant_row.privilege_type='UPDATE' AND NOT grant_row.is_grantable)";
   const start=body.indexOf(first),end=body.indexOf(last,start);
   if(start<0||end<0)throw Error('FROZEN_POST213_SOURCE');
   replaceExact(body.slice(start,end+last.length),`AND (SELECT string_agg(a.privilege_type,',' ORDER BY a.privilege_type COLLATE "C")
        FROM aclexplode(c.relacl) a WHERE a.grantee=app.oid)='${crud}'
      AND NOT EXISTS(SELECT FROM aclexplode(c.relacl) a WHERE a.grantee=app.oid AND (a.is_grantable OR a.grantor<>c.relowner))
      AND NOT EXISTS(SELECT FROM pg_attribute col CROSS JOIN LATERAL aclexplode(col.attacl) a WHERE col.attrelid=c.oid AND a.grantee=app.oid)
      AND NOT has_table_privilege(app.oid,c.oid,'TRUNCATE,REFERENCES,TRIGGER,SELECT WITH GRANT OPTION,INSERT WITH GRANT OPTION,UPDATE WITH GRANT OPTION,DELETE WITH GRANT OPTION')
      AND NOT has_any_column_privilege(app.oid,c.oid,'REFERENCES,SELECT WITH GRANT OPTION,INSERT WITH GRANT OPTION,UPDATE WITH GRANT OPTION')`,1);
  }
 }
 const configs={'jg.post213_application_role':appName,'jg.post213_database_name':id.database,'jg.post213_database_oid':id.databaseOid,
  'jg.post213_owner_role':id.ownerName,'jg.post213_pending_sha256':pendingSha};
 const setup=Object.entries(configs).map(([key,value])=>`SELECT set_config(${lit(key)},${lit(value)},true);`).join('\n');
 return `BEGIN ISOLATION LEVEL SERIALIZABLE;\nDO $identity$ BEGIN
 IF current_user IS DISTINCT FROM session_user OR current_user::regrole::oid<>${id.ownerOid}::oid
 OR NOT EXISTS(SELECT 1 FROM pg_database WHERE oid=${id.databaseOid}::oid AND datname=current_database() AND datdba=${id.ownerOid}::oid)
 OR (SELECT system_identifier::text FROM pg_control_system()) IS DISTINCT FROM ${lit(id.systemIdentifier)}
 OR inet_server_port() IS DISTINCT FROM ${id.serverPort} OR NOT EXISTS(SELECT 1 FROM pg_stat_ssl WHERE pid=pg_backend_pid() AND ssl)
 THEN RAISE EXCEPTION 'FROZEN_POST213_IDENTITY'; END IF; END $identity$;
 LOCK TABLE public.jg_contract_direct_review_retention_binding_v1,public.jg_contract_direct_archive_binding_v1,public.jg_contract_direct_archive_retention_binding_v1 IN ACCESS EXCLUSIVE MODE NOWAIT;
 DO $backup_reader$ DECLARE reader oid; total integer; relations integer; candidates integer; valid boolean; BEGIN
  SELECT count(*),count(DISTINCT c.oid),count(DISTINCT a.grantee),min(a.grantee::bigint)::oid,
   bool_and(a.grantor=${id.ownerOid}::oid AND a.privilege_type='SELECT' AND NOT a.is_grantable AND r.rolcanlogin
    AND NOT(r.rolsuper OR r.rolcreaterole OR r.rolcreatedb OR r.rolreplication OR r.rolbypassrls))
  INTO total,relations,candidates,reader,valid
  FROM pg_class c CROSS JOIN LATERAL aclexplode(c.relacl) a LEFT JOIN pg_roles r ON r.oid=a.grantee
  WHERE c.oid IN ('public.jg_contract_direct_review_retention_binding_v1'::regclass,'public.jg_contract_direct_archive_binding_v1'::regclass,
   'public.jg_contract_direct_archive_retention_binding_v1'::regclass)
   AND a.grantee<>${id.ownerOid}::oid AND a.grantee<>to_regrole(${lit(appName)})::oid;
  IF total<>3 OR relations<>3 OR candidates<>1 OR valid IS DISTINCT FROM true OR reader IS DISTINCT FROM ${readerOid}::oid
   OR EXISTS(SELECT 1 FROM public.jg_contract_direct_pending_binding_v1 p WHERE p."protocolVersion"=1 AND reader=ANY(p."fileCallerOids"))
  THEN RAISE EXCEPTION 'FROZEN_POST213_BACKUP_READER'; END IF;
  PERFORM set_config('jg.post213_backup_reader_oid',reader::text,true);
 END $backup_reader$;\n${frozenTables}\n${setup}\n${body}\nCOMMIT;`;
}
module.exports=Object.freeze({renderFrozenPost213});
