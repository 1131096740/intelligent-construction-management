'use strict';
const {assertCurrent259BusinessIssuer:businessIssuer}=require('./task16-current259-business-continuity.cjs');

const {createHash,randomBytes}=require('node:crypto');
const {lstatSync,readFileSync}=require('node:fs');
const path=require('node:path');
const {isDeepStrictEqual:equal,types}=require('node:util');
// Import the fixed role producer before the owned resource. The technical
// profile rejects any earlier resource load in the same process.
const {claimCurrent259ProvisionedRoles}=require('./task16-current259-role-provision.cjs');
const {claimCurrent259TechnicalResource,closeCurrent259OwnedResource}=require('./task16-current259-owned-resource.cjs');
const {loadCurrent259CatalogMaterial,current259Schema205WitnessSql,current259AclRowsSql}=require('./task16-current259-catalog.cjs');
const {isExactCurrentArchiveProfile}=require('./task16-current259-profile.cjs');
const {PAYMENT262_FAULT_RUNTIME_PROFILE}=require('./task16-current262-native-fault-profile.cjs');
const {isExactCurrentPaymentRuntimeSource,isCurrentPaymentRuntimeMode,isCurrentPaymentVoucherMode}=require('./task16-current261-competition-profile.cjs');
const {renderCurrent259SevenPreimage,renderProduction259SevenPreimage,parseCurrent259SevenPreimage,describeCurrent259SevenPreimageFailure}=require('./task16-current259-seven-preimage.cjs');
const {functionProofSql}=require('./task16-registered-access-check.cjs');
const {renderProductionIdentityWitness,productionWitnessMismatchSql,productionWitnessCleanupSql}=require('./task16-production-identity-witness.cjs');
const {renderProductionUpwardTransfer,renderProductionUpwardTransferCleanup}=require('./task16-production-upward-transfer.cjs');
const {registeredObjectWitnessSql,schema205RegistrySql,schema205RegistryValid,schema205EnforceConfigSql,SCHEMA205_DEPARSE_LOCAL}=require('./task16-registered-object-witness.cjs');
const {schema205ScopeSql,schema205SevenDeltaSql}=require('./task16-schema205-scope.cjs');

const CODE='CURRENT259_SEVEN_INSTALL';
const ROOT=path.resolve(__dirname,'../../..');
const PENDING='public.jg_contract_direct_pending_binding_v1';
const REGISTRY='public.jg_file_business_binding_columns()';
const ALIAS='public.jg_file_business_binding_columns_before_registered_payment()';
const VOUCHER='public."RegisteredPaymentVoucher"';
const VOUCHER_GUARD='public.jg_registered_payment_voucher_file_immutable()';
const TEMP='pg_temp."jg_current259_seven_reference"';
const RELATION='public."InterEntityRelationshipEntry"';
const OWNER='jg_task01_owner';
const config=['search_path=pg_catalog, public, pg_temp'];
const phases=['current259-seven-before','current259-seven-install','current259-seven-committed'];
const fragmentNames=['funding','history-revision','write-authority','canonical-proof','intercompany','canonical-adapter','voucher'];
const newTables=['RegisteredPaymentFunding','RegisteredFundPaymentAllocation','RegisteredPaymentEvent','RegisteredPaymentVoucher','RegisteredContractHistoryRevision'];
const archiveBindings=['jg_contract_direct_archive_intent_binding_v1','jg_contract_direct_archive_native_nonce_v1','jg_contract_direct_upward_issuer_binding_v2','jg_contract_direct_upward_closure_v2','jg_contract_direct_upward_execution_binding_v2'];
const installed=new WeakMap();
const attempted=new WeakSet();
const sevenFailures=new WeakMap();
const hash=value=>createHash('sha256').update(value).digest('hex');
const hex=(value,n)=>typeof value==='string'&&value.length===n&&/^[0-9a-f]+$/u.test(value);
const bounded=(value,max)=>typeof value==='string'&&/^[1-9][0-9]{0,19}$/u.test(value)&&BigInt(value)<=max;
const oid=value=>bounded(value,0xffffffffn);
const xid=value=>bounded(value,0xffffffffffffffffn);
const quote=value=>"'"+value.replaceAll("'","''")+"'";
const json=value=>quote(JSON.stringify(value))+'::jsonb';
const shaSql=value=>`encode(sha256(convert_to((${value})::text,'UTF8')),'hex')`;
const error=part=>Object.assign(new Error(`${CODE}_${part}`),{code:`${CODE}_${part}`});
const need=(ok,part='QUALIFICATION')=>{if(!ok)throw error(part);};

// Recover the legacy predecessors from the pinned seven fragment postimages.
function priorRewriteBodies(rows){
 const rewind=(body,after,before,count=1)=>{need(body.split(after).length===count+1);return body.replaceAll(after,()=>before);};
 return rows.filter(row=>!row.signature.includes('guard_inter_entity_relationship_')).map(row=>{
  let body=row.body;
  if(row.signature.includes('validateOperatingFactReferences')){
   const ordinary=`CASE WHEN NEW."actualPayerSubjectKind" = 'participating_company' THEN NEW."actualPayerSubjectId" ELSE NULL END`;
   const edited=`CASE WHEN NEW."actualPayerSubjectKind" = 'participating_company' THEN CASE WHEN NEW."sourceType" = 'payment_execution' AND public."jg_registered_payment_source_matches"(NEW."sourceBusinessId",NEW."projectId",NEW."amountCents",NEW."actualPayerSubjectKind",NEW."actualPayerSubjectId") THEN NULL ELSE NEW."actualPayerSubjectId" END ELSE NULL END`;
   body=rewind(body,edited,ordinary,3);
   body=rewind(body,`candidate_subject->>'kind' NOT IN ('owner', 'construction_enterprise', 'participating_company', 'downstream_counterparty', 'employee', 'public_cash')`,
    `candidate_subject->>'kind' NOT IN ('owner', 'construction_enterprise', 'participating_company', 'downstream_counterparty', 'employee')`);
  }else if(row.signature.includes('validateOperatingImpactEntryReferences')){
   const condition=`IF NOT FOUND AND NOT coalesce(NEW."sourceType" = 'payment_execution' AND NEW."subjectRole" = 'actual_payer' AND public."jg_registered_payment_impact_matches"(NEW."sourceBusinessId",NEW."projectId",NEW."amountCents",NEW."subjectKind",NEW."subjectId",NEW."impactKind",NEW."sourceImpactKey",NEW."direction",NEW."idempotencyKey"),FALSE) THEN\n      RAISE EXCEPTION '影响分录引用的我方公司未在本项目事实日参与'`;
   body=rewind(body,condition,`IF NOT FOUND THEN\n      RAISE EXCEPTION '影响分录引用的我方公司未在本项目事实日参与'`);
   body=rewind(body,`'downstream_counterparty', 'employee', 'public_cash'\n     ) THEN`,`'downstream_counterparty', 'employee'\n     ) THEN`);
  }else{
   need(row.signature.includes('jg_registered_fund_immutable'));
   const added=`IF TG_TABLE_NAME = 'RegisteredFundAccount' THEN
   IF TG_OP = 'UPDATE' AND
      (to_jsonb(NEW) - 'writeRevision') IS NOT DISTINCT FROM (to_jsonb(OLD) - 'writeRevision') AND
      NEW."writeRevision" = OLD."writeRevision" + 1 THEN RETURN NEW; END IF;
 END IF;
 `;
   body=rewind(body,added,'');
  }
  return [row.signature,body];
 });
}
const currentRewriteMigrations=[
 ['20261110140000_contract_generated_outside_assignment_instant_v1','112730295233ceec97131d9b8d86a49cdc452a729e287fd62cb432d557837dcd'],
 ['20261111082000_contract_direct_outside_operating_reference_clock_v2','c6362d1f1dc687cbbe30440d72750028d68ed6e37e17c1e4f127c8100a8d4bfa'],
];
const currentRewriteProofs={
 fact:{signature:'public."validateOperatingFactReferences"()',legacy:'e098668fa9795944775b1eff529d462d6c284aaa6cc400a2f169acd147ee2590',
  before:'26a0fe0d77faa0cb21df9098d339f6350e45e9468504d1cc9d66afee4171a975',archiveMiddle:'a9f2052a70675effdd906929c1b3490c4f4f81867b65b29ea13c9e3a935f7434',
  after:'bff34d39844c0dad082ec64b068c221585a3ac8d6dbd783af2a152835ac8516c',archiveAfter:'a59d505c02c2e0ff453ed0ccf29b25909449aa9cf1149f4a414844abc0541e1b',
  standalone:[['decl',1],['lookup',1],['interval',1]],archive:[['decl',1],['flag',1],['day',7],['instant',2]]},
 impact:{signature:'public."validateOperatingImpactEntryReferences"()',legacy:'ae881290f233d871b20633b6b0bd01eaea779b51d112780389160814cda80ea8',
  before:'d6666bbad410b5f1cacc8e40fe29dbaea990e2e101f9857cb14585d6a6a9d92b',archiveMiddle:'e6d843c9d702ce00f88e79b1e7f83eac977df271c3962bb949b9299d78d9de3c',
  after:'e54970be19b1d3d8a9dd58e4ed6d7f92777300a6b8fef6f8714ddd085f89ea7e',archiveAfter:'78d1efbfb923ee5417b580e51e87dee29d33277fe510136c7f562e61007ae1da',
  standalone:[['decl',1],['lookup',1],['interval',1]],archive:[['decl',1],['lookup',1],['day',1],['instant',2]]},
};
function currentRewriteBodies(ledger,changedRoutines,candidateProfile,sealedPrefix,voucherHistory){
 const [assignmentSql,referenceSql]=currentRewriteMigrations.map(([name,digest],index)=>{
  const candidate=index===1&&candidateProfile;
  const candidateDigest='a56a1f0f95956023890b6731b81def7b236a16f079705fa3965f4dd03c1dfdc6';
  const expected=candidate?candidateDigest:digest;
  need(ledger.some(row=>row.name===name&&row.sha256===expected),'ROUTINE_SOURCE');
  const bytes=readFileSync(path.join(__dirname,'migrations',name,'migration.sql'));
  need(hash(bytes)===expected,'ROUTINE_SOURCE');
  if(!candidate)return bytes.toString('utf8');
  // Only the old splice material is historical; the candidate migration and
  // ledger above remain independently pinned to the current candidate bytes.
  const relative=`services/api/prisma/migrations/${name}/migration.sql`;
  const preimage=path.join(__dirname,'prepared','task16',name+'.preimage.sql');
  if(sealedPrefix||voucherHistory){
   const file=require('./task16-runtime-inputs.cjs').readQualifiedTask16File(voucherHistory?path.join(voucherHistory,'migrations',name,'migration.sql'):preimage,{maxBytes:2*1024*1024,collect:true,code:CODE+'_ROUTINE_SOURCE'});
   need(file.sha256===digest,'ROUTINE_SOURCE');
   return file.bytes.toString('utf8');
  }
  const result=require('node:child_process').spawnSync('/usr/bin/git',['--no-replace-objects','-C',ROOT,'show',`37da07d23d38f55ab7395d0ca7667cba4fa7524d:${relative}`],{timeout:30000,maxBuffer:2*1024*1024});
  need(!result.error&&result.status===0&&Buffer.isBuffer(result.stdout)&&hash(result.stdout)===digest,'ROUTINE_SOURCE');
  return result.stdout.toString('utf8');
 });
 const legacyBodies=new Map(priorRewriteBodies(changedRoutines));
 const splice=(body,sql,kind,steps,labels)=>steps.reduce((text,[key,count])=>{
  const [before,after]=labels.map(label=>{
   const assignment=new RegExp(`\\b${kind}_${key}_${label}\\s+TEXT\\s*:=\\s*\\$(\\w+)\\$([\\s\\S]*?)\\$\\1\\$;`,'giu');
   const matches=[...sql.matchAll(assignment)];
   need(matches.length===1&&matches[0][2].length>0,'ROUTINE_SOURCE');
   return matches[0][2];
  });
  need(text.split(before).length===count+1,'ROUTINE_SOURCE');
  return text.replaceAll(before,()=>after);
 },body);
 const archiveRewrites=new Map();
 const beforeBodies=new Map(legacyBodies),afterProofs=new Map(),archiveAfterProofs=new Map();
 for(const [kind,proof] of Object.entries(currentRewriteProofs)){
  const legacy=legacyBodies.get(proof.signature),legacyPost=changedRoutines.find(row=>row.signature===proof.signature);
  need(typeof legacy==='string'&&legacyPost&&hash(legacy)===proof.legacy,'ROUTINE_SOURCE');
  const applyAssignment=body=>splice(body,assignmentSql,kind,proof.standalone,['before','after']);
  const applyReference=body=>splice(body,referenceSql,kind,proof.archive,['old','new']);
  const before=applyAssignment(legacy),archiveMiddle=applyReference(before);
  const after=applyAssignment(legacyPost.body),archiveAfter=applyReference(after);
  need(hash(before)===proof.before&&hash(archiveMiddle)===proof.archiveMiddle&&
   hash(after)===proof.after&&hash(archiveAfter)===proof.archiveAfter,'ROUTINE_SOURCE');
  beforeBodies.set(proof.signature,before);
  archiveRewrites.set(proof.signature,{before,archiveMiddle:proof.archiveMiddle});
  afterProofs.set(proof.signature,{...legacyPost,body:after,bodySha256:proof.after});
  archiveAfterProofs.set(proof.signature,{...legacyPost,body:archiveAfter,bodySha256:proof.archiveAfter});
 }
 const prior=[...beforeBodies].map(([signature,body])=>[signature,hash(body)]);
 return {
  priorRoutines:prior,
  archivePriorRoutines:prior.map(([signature,digest])=>[signature,archiveRewrites.get(signature)?.archiveMiddle??digest]),
  archiveRewrites,
  changedRoutines:changedRoutines.map(row=>afterProofs.get(row.signature)??row),
  archiveChangedRoutines:changedRoutines.map(row=>archiveAfterProofs.get(row.signature)??row),
 };
}
function material(witness,archive,paymentProfile,isolation,sealedPrefix=false){
 const profile=witness.profile;
 const voucherHistory=isolation&&require('./task16-backup-acl-baseline.cjs').voucherShardHistoricalRoot(isolation.baseline,isolation.identity);
 const qualified=archive?paymentProfile===undefined&&isExactCurrentArchiveProfile(profile):isExactCurrentPaymentRuntimeSource(profile,paymentProfile);
 need(qualified&&
  profile.candidateSha===witness.candidateSha&&profile.sealSha256===witness.sourceSealSha256);
 const catalog=loadCurrent259CatalogMaterial({candidateSha:witness.candidateSha,sealSha256:witness.sourceSealSha256,schemaSha256:profile.schemaSha256,
  migrations:profile.ledger.map(row=>({path:`services/api/prisma/migrations/${row.name}/migration.sql`,sha256:row.sha256}))},paymentProfile,isolation,sealedPrefix);
 const files=new Map(catalog.sevenFragments.map(({path:relative,sha256})=>{
  const name=fragmentNames.find(name=>relative===`services/api/prisma/prepared/task16/registered-${name}.sql`);
  const bytes=readFileSync(path.join(ROOT,relative));need(name&&hash(bytes)===sha256);
  return [name,bytes.toString('utf8')];
 }));
 need(files.size===fragmentNames.length);
 const legacyBytes=readFileSync(path.join(__dirname,'task16-registered-access.json'));
 need(hash(legacyBytes)==='d19fe664e58659b3008ab2ef2769c6d3e421cb8504d3f98b8fd332133291b5eb');
 const {functionProofs}=JSON.parse(legacyBytes);
 const newRoutines=functionProofs.filter(row=>/^public\."?jg_(registered|assert_registered)_/u.test(row.signature)&&!row.signature.includes('jg_registered_fund_immutable'));
 const changedRoutines=functionProofs.filter(row=>/^public\.(guard_inter_entity_relationship_|"(?:validateOperating(?:Fact|ImpactEntry)References|jg_registered_fund_immutable))/u.test(row.signature));
 need(newRoutines.length===35&&changedRoutines.length===6);
 const intercompany=files.get('intercompany');
 const constraintEdit=intercompany.match(/ALTER TABLE public\."InterEntityRelationshipEntry" ALTER COLUMN "evidenceFileId" DROP NOT NULL;\nDO \$\$\nDECLARE constraint_name[\s\S]+?\nEND \$\$;/u)?.[0];
 need(constraintEdit&&constraintEdit.split(RELATION).length===4);
 return {ledger:catalog.ledger,fragments:fragmentNames.map(name=>files.get(name)),newRoutines,
  ...currentRewriteBodies(catalog.ledger,changedRoutines,profile.profile===require('./task16-current259-profile.cjs').CANDIDATE_PROFILE,sealedPrefix,voucherHistory),referenceEdit:`ALTER TABLE ${TEMP} ADD COLUMN "confirmedByUserId" text, ADD COLUMN "confirmedAt" timestamp(3), ADD COLUMN "status" text NOT NULL;\n${constraintEdit.replaceAll(RELATION,TEMP)}`};
}
function inputOf(lease,view,archive=false,authOnly=false){
 const {completion:roleCompletion,source,paymentProfile}=lease;
 const competition=lease.competition===true;
 need(roleCompletion.paymentProfile===paymentProfile&&isCurrentPaymentRuntimeMode(paymentProfile,competition));
 need(roleCompletion.status===(authOnly?'CURRENT261_AUTH_ONLY_ROLES_PROVISIONED_NOT_ADMISSION':'CURRENT259_ROLES_PROVISIONED_NOT_ADMISSION')&&roleCompletion.sourceSha===source.candidateSha&&equal(source,view.source));
 need(hex(roleCompletion.sourceSha,40)&&roleCompletion.runId===view.runId&&/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/u.test(roleCompletion.runId));
 const id=roleCompletion.databaseIdentity;
 need(id.database===`jg_task01_${roleCompletion.runId.replaceAll('-', '')}`&&id.database===view.resource.databaseName&&roleCompletion.containerId===view.resource.containerId&&hex(roleCompletion.containerId,64));
 need(oid(id.databaseOid)&&oid(id.namespaceOid)&&id.ownerOid==='10'&&xid(id.systemIdentifier)&&xid(roleCompletion.commitXid));
 need(Array.isArray(roleCompletion.databaseAcl?.after));
 const ordinary=roleCompletion.ordinary;
 need(oid(ordinary?.oid)&&typeof ordinary.name==='string'&&/^jg_fixture_app_[a-f0-9]{24}$/u.test(ordinary.name)&&ordinary.login===true&&ordinary.limit===0&&ordinary.password==='absent');
 const role=name=>{const matches=roleCompletion.roles.filter(r=>r.name===name);
  const limit=competition&&name==='jg_task01_runtime'?2:1;
  need(matches.length===1&&oid(matches[0].oid)&&oid(matches[0].xmin)&&matches[0].login===true&&matches[0].limit===limit&&matches[0].password==='scram');
  return matches[0];};
 const runtime=role('jg_task01_runtime'),observer=role('jg_task01_observer');
 need(new Set(['10',ordinary.oid,runtime.oid,observer.oid]).size===4);
 const xmin=String(BigInt(roleCompletion.commitXid)%4294967296n);
 need(runtime.xmin===xmin&&observer.xmin===xmin);
 return {source,id,ordinary,runtime,observer,roleCompletion,competition,paymentProfile,material:material(source,archive,paymentProfile)};
}

function productionRegistryDefaultProvenance(input){
 const signatures=['public.jg_file_business_binding_columns()','public.jg_file_business_binding_columns_before_contract_archive_v2()'];
 return `(SELECT count(*)=2 AND coalesce(bool_and(p.proowner=${input.id.ownerOid}::oid AND p.pronamespace=${input.id.namespaceOid}::oid
  AND p.oid::text=h.value->>'oid' AND encode(sha256(convert_to(p.prosrc,'UTF8')),'hex')=h.value->>'bodySha256'
  AND COALESCE(to_jsonb(p.proacl),'null'::jsonb)=h.value->'acl'
  AND NOT EXISTS((SELECT a.grantor,a.grantee,a.privilege_type,a.is_grantable FROM aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a)
   EXCEPT (SELECT a.grantor,a.grantee,a.privilege_type,a.is_grantable FROM aclexplode(acldefault('f',p.proowner)) a))
  AND NOT EXISTS((SELECT a.grantor,a.grantee,a.privilege_type,a.is_grantable FROM aclexplode(acldefault('f',p.proowner)) a)
   EXCEPT (SELECT a.grantor,a.grantee,a.privilege_type,a.is_grantable FROM aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a))),false)
  FROM ${PENDING} b CROSS JOIN (VALUES ${signatures.map(sig=>`(${quote(sig)})`).join(',')}) fixed(signature)
  JOIN pg_proc p ON p.oid=to_regprocedure(fixed.signature)
  CROSS JOIN LATERAL (SELECT b."bindings"->'routines'->fixed.signature AS value) h
  WHERE b."protocolVersion"=1 AND b."recipeVersion"='contract-direct-pending-input-v1/1')`;
}
function scopeGuards(input,phase,archiveXid){
 const {roleCompletion,id,runtime,observer,ordinary}=input;
 const checkedRoles=[{...ordinary,xmin:null},runtime,observer].map(role=>input.production?
  ({name:role.name,oid:role.oid,login:role.login,limit:role.limit,password:role.password,xmin:role.xmin}):role);
 const databaseAcl=`(SELECT jsonb_agg(jsonb_build_object('oid',d.oid::text,'name',d.datname,'owner',d.datdba::text,
   'acl',coalesce((SELECT jsonb_agg(jsonb_build_array(a.grantor::text,a.grantee::text,a.privilege_type,a.is_grantable)
    ORDER BY a.grantor,a.grantee,a.privilege_type COLLATE "C",a.is_grantable) FROM aclexplode(coalesce(d.datacl,acldefault('d',d.datdba))) a),'[]'::jsonb))
   ORDER BY d.datname COLLATE "C") FROM pg_database d)`;
 const archivePredicates=archiveBindings.map((table,index)=>archiveXid&&index<2
    ?`(SELECT count(*)=1 AND bool_and(xmin::text::numeric=mod((${archiveXid})::text::numeric,4294967296)) FROM public.${table}) IS DISTINCT FROM true`
    :`EXISTS(SELECT 1 FROM public.${table})`);
 const roleMismatch=roles=>input.production?`pg_temp.jg_roles_mismatch(${json(roles)})`:`EXISTS(SELECT 1 FROM jsonb_to_recordset(${json(roles)}) e(name text,oid text,login boolean,"limit" integer,password text,xmin text)
    WHERE NOT EXISTS(SELECT 1 FROM pg_authid r WHERE r.oid=e.oid::oid AND r.rolname::text=e.name AND r.rolcanlogin=e.login AND r.rolconnlimit=e."limit"
       AND NOT (r.rolsuper OR r.rolinherit OR r.rolcreatedb OR r.rolcreaterole OR r.rolreplication OR r.rolbypassrls)
       AND r.rolvaliduntil IS NULL AND (e.xmin IS NULL OR r.xmin::text=e.xmin)
       AND CASE e.password WHEN 'absent' THEN r.rolpassword IS NULL ELSE r.rolpassword LIKE 'SCRAM-SHA-256$%' END
       AND NOT EXISTS(SELECT 1 FROM pg_auth_members m WHERE m.member=r.oid OR m.roleid=r.oid)
       AND NOT EXISTS(SELECT 1 FROM pg_stat_activity a WHERE a.usesysid=r.oid)))`;
 const priorBodyMismatch=routines=>`EXISTS(SELECT 1 FROM (VALUES ${routines.map(([signature,digest])=>`(${quote(signature)},${quote(digest)})`).join(',')}) e(signature,body_sha)
     WHERE NOT EXISTS(SELECT 1 FROM pg_proc p WHERE p.oid=to_regprocedure(e.signature) AND p.proowner=${id.ownerOid} AND p.pronamespace=to_regnamespace('public')
       AND encode(sha256(convert_to(p.prosrc,'UTF8')),'hex')=e.body_sha))`;
 const priorRoutines=archiveXid?input.material.archivePriorRoutines:input.material.priorRoutines;
 const scopeGroups=[
  ['OWNER_SESSION',`current_user IS DISTINCT FROM ${quote(id.ownerName??OWNER)} OR session_user IS DISTINCT FROM current_user OR current_user::regrole::oid<>${id.ownerOid}`],
  ['DATABASE_IDENTITY',`current_database() IS DISTINCT FROM ${quote(id.database)} OR to_regnamespace('public')::oid IS DISTINCT FROM ${id.namespaceOid}::oid
  OR NOT EXISTS(SELECT 1 FROM pg_database WHERE datname=current_database() AND oid=${id.databaseOid}::oid AND datdba=${id.ownerOid})`],
  ...(input.production?[['WITNESS_IDENTITY',productionWitnessMismatchSql(id.adminOid,id.ownerOid)]]:[]),
  ['CLUSTER_IDENTITY',input.production?`pg_temp.jg_cluster_mismatch(${quote(id.systemIdentifier)})`:`(SELECT system_identifier::text FROM pg_control_system()) IS DISTINCT FROM ${quote(id.systemIdentifier)}`],
  ['TLS_ENDPOINT',input.production?`((host(inet_client_addr()) IS DISTINCT FROM '127.0.0.1' OR host(inet_server_addr()) IS DISTINCT FROM '127.0.0.1' OR inet_server_port() IS DISTINCT FROM 5432)
    AND NOT COALESCE((${id.adminOid}::oid=10::oid AND inet_client_addr() IS NULL AND inet_server_addr() IS NULL
      AND current_setting('port')::int=${id.serverPort} AND system_user='peer:'||(SELECT rolname FROM pg_roles WHERE oid=${id.adminOid}::oid)),false))`:
    `host(inet_client_addr()) IS DISTINCT FROM '127.0.0.1' OR host(inet_server_addr()) IS DISTINCT FROM '127.0.0.1' OR inet_server_port() IS DISTINCT FROM 5432`],
  ['TLS_SESSION',input.production?`NOT pg_temp.jg_session_tls_ok()`:`NOT EXISTS(SELECT 1 FROM pg_stat_ssl WHERE pid=pg_backend_pid() AND ssl)`],
  ['SERVER_REPLICATION',`current_setting('server_version_num')::integer NOT BETWEEN 160000 AND 169999 OR current_setting('session_replication_role')<>'origin'`],
  ['TRANSACTION_MODE',`current_setting('transaction_isolation')<>'${phase===2?'repeatable read':'serializable'}' OR current_setting('transaction_read_only')<>'${phase===2?'on':'off'}'`],
  ['ROLE_XID',`pg_xact_status(${quote(roleCompletion.commitXid)}::xid8) IS DISTINCT FROM 'committed'`],
  ['CURRENT_ROLES',roleMismatch(checkedRoles)],
  ['ROLE_SETTINGS',`(SELECT coalesce(jsonb_agg(jsonb_build_array(s.setrole::text,s.setdatabase::text,s.setconfig) ORDER BY s.setrole,s.setdatabase),'[]'::jsonb)
       FROM pg_db_role_setting s WHERE s.setrole IN (${runtime.oid}::oid,${observer.oid}::oid)) IS DISTINCT FROM ${json([[observer.oid,'0',['default_transaction_read_only=on']]])}`],
  ['DATABASE_ACL',`${databaseAcl} IS DISTINCT FROM ${json(roleCompletion.databaseAcl.after)}`],
  ['MIGRATION_LEDGER',`(SELECT jsonb_agg(jsonb_build_object('name',migration_name,'sha256',checksum,'finished',finished_at IS NOT NULL,'rolledBack',rolled_back_at IS NOT NULL)
    ORDER BY migration_name COLLATE "C"${input.recoveryLedger?',started_at,id':''}) FROM public._prisma_migrations) IS DISTINCT FROM ${json(input.material.ledger)}`],
  ...(input.production&&phase===0?[['REGISTRY_DEFAULT_PROVENANCE',`EXISTS(SELECT 1 FROM pg_proc p CROSS JOIN LATERAL aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a WHERE p.oid=to_regprocedure('public.jg_file_business_binding_columns()') AND a.grantee=0) AND NOT ${productionRegistryDefaultProvenance(input)}`]]:[]),
  ['PENDING_BINDING',`(SELECT count(*) FROM ${PENDING} b WHERE b."protocolVersion"=1 AND b."applicationRoleOid"=${ordinary.oid}::oid
    AND b."databaseOid"=${id.databaseOid}::oid AND b."anchorNamespaceOid"=${id.namespaceOid}::oid AND b."anchorOwnerOid"=${id.ownerOid})<>1`],
  ['ARCHIVE_BINDINGS',archivePredicates.join('\n  OR ')],
  ...(phase===2?[]:[['SCHEMA205_ROUTINE',`NOT (${schema205EnforceConfigSql(false)})`],
   ['PRIOR_ROUTINE_BODIES',priorBodyMismatch(priorRoutines)]]),
 ];
 if(phase===0){
  const roleReasons=['ORDINARY_ROLE','RUNTIME_ROLE','OBSERVER_ROLE'];
  const archiveReasons=['ARCHIVE_INTENT_BINDING','ARCHIVE_NATIVE_NONCE','UPWARD_ISSUER_BINDING','UPWARD_CLOSURE_BINDING','UPWARD_EXECUTION_BINDING'];
  const routineReasons=new Map([
   ['public."validateOperatingFactReferences"()','OPERATING_FACT_ROUTINE'],
   ['public."validateOperatingImpactEntryReferences"()','OPERATING_IMPACT_ROUTINE'],
   ['public."jg_registered_fund_immutable"()','FUND_IMMUTABLE_ROUTINE'],
  ]);
  need(input.material.priorRoutines.length===routineReasons.size&&
   new Set(input.material.priorRoutines.map(([signature])=>signature)).size===routineReasons.size&&
   input.material.priorRoutines.every(([signature])=>routineReasons.has(signature)));
  const prestateGroups=scopeGroups.flatMap(([reason,predicate])=>{
   if(reason==='CURRENT_ROLES')return checkedRoles.map((role,index)=>[roleReasons[index],roleMismatch([role])]);
   if(reason==='ARCHIVE_BINDINGS')return archivePredicates.map((expression,index)=>[archiveReasons[index],expression]);
   if(reason==='PRIOR_ROUTINE_BODIES')return input.material.priorRoutines.map(routine=>[routineReasons.get(routine[0]),priorBodyMismatch([routine])]);
   return [[reason,predicate]];
  });
  return `DO $current259_seven_scope$
BEGIN
 ${prestateGroups.map(([reason,predicate],i)=>`${i?'ELSIF':'IF'} ${predicate}
  THEN RAISE EXCEPTION '${CODE}_SCOPE' USING DETAIL = 'CURRENT259_SEVEN_SCOPE_${reason}';`).join('\n ')}
 END IF;
END $current259_seven_scope$;`;
 }
 const predicates=scopeGroups.map(([reason,predicate],index)=>index===0?predicate:
  (reason==='PRIOR_ROUTINE_BODIES'?'\n   OR ':'\n  OR ')+predicate).join('');
 return `DO $current259_seven_scope$
BEGIN
 IF ${predicates}${phase===2?'\n  ':''} THEN RAISE EXCEPTION '${CODE}_SCOPE'; END IF;
END $current259_seven_scope$;`;
}
function newObjects(input){
 const names=input.material.newRoutines.map(row=>/^public\."?([a-z_0-9]+)"?\(/u.exec(row.signature)?.[1]);
 need(names.every(Boolean));
 return `DO $current259_seven_fresh$
BEGIN
 IF EXISTS(SELECT 1 FROM pg_class WHERE relnamespace=to_regnamespace('public') AND relname IN (${newTables.map(quote).join(',')}))
   OR EXISTS(SELECT 1 FROM pg_proc WHERE pronamespace=to_regnamespace('public') AND proname IN (${[...new Set(names),'jg_file_business_binding_columns_before_registered_payment'].map(quote).join(',')}))
   THEN RAISE EXCEPTION '${CODE}_FRESH_OBJECTS'; END IF;
END $current259_seven_fresh$;`;
}
const fileRolesSql=input=>`(SELECT jsonb_agg(allowed::text ORDER BY allowed) FROM (
 SELECT unnest(b."fileCallerOids") AS allowed FROM ${PENDING} b WHERE b."protocolVersion"=1
 UNION SELECT ${input.ordinary.oid}::oid UNION SELECT ${input.id.ownerOid}::oid) role_ids)`;
function stableSql(input,registry=schema205RegistrySql(),schemaWitness=current259Schema205WitnessSql(),archiveMiddle=false){
 const routines=[...input.material.newRoutines,...input.material.changedRoutines].map(row=>`to_regprocedure(${quote(row.signature)})`).join(',');
 // Scope already proves the exact archive middle bodies. Reconstruct only
 // their original prosrc in the midstate digest; all other row fields stay live.
 const routineRow=archiveMiddle?`CASE
  ${[...input.material.archiveRewrites].map(([signature,{before,archiveMiddle}])=>
   `WHEN p.oid=to_regprocedure(${quote(signature)}) AND encode(sha256(convert_to(p.prosrc,'UTF8')),'hex')=${quote(archiveMiddle)}
   THEN jsonb_set(to_jsonb(p),'{prosrc}',to_jsonb(${quote(before)}::text))`).join('\n  ')}
  ELSE to_jsonb(p) END`:'to_jsonb(p)';
 return shaSql(`jsonb_build_array(${registeredObjectWitnessSql()},${schema205ScopeSql()},${schemaWitness},${registry},
  (SELECT to_jsonb(b) FROM ${PENDING} b WHERE b."protocolVersion"=1),
  (SELECT jsonb_agg(${routineRow} ORDER BY p.oid) FROM pg_proc p WHERE p.oid IN (${routines})),
  (SELECT c.relacl FROM pg_class c WHERE c.oid=to_regclass(${quote(VOUCHER)})),
  (SELECT jsonb_agg(jsonb_build_array(a.attnum,a.attacl) ORDER BY a.attnum) FROM pg_attribute a
    WHERE a.attrelid=to_regclass(${quote(VOUCHER)}) AND a.attnum>0 AND NOT a.attisdropped))`);
}
function readbackSql(input,phase,nonce,prior,reference){
 const before=phase===0,committed=phase===2;
 const writeXid=before?'NULL::text':committed?quote(prior.installXid):'pg_current_xact_id()::text';
 const pre=before?`(SELECT * FROM (${reference}) w)`:'NULL::jsonb';
 return `SELECT jsonb_build_object('nonce',${quote(nonce)},'phase',${quote(phases[phase])},
 'backendPid',pg_backend_pid(),'backendStart',${input.production ? 'pg_temp.jg_session_backend_start()' : `to_char(a.backend_start AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`},
 'pre',${pre},'registry',${before?schema205RegistrySql():'NULL::jsonb'},'fileRoles',${before?fileRolesSql(input):'NULL::jsonb'},
 'catalogSha256',${stableSql(input)},'installXid',${writeXid},'commitStatus',${committed?`pg_xact_status(${quote(prior.installXid)}::xid8)`:'NULL::text'})
 FROM pg_stat_activity a WHERE a.pid=pg_backend_pid();`;
}
function preimageGuard(input,prior,reference){
 const {registry,fileRoles,pre}=prior;
 return `DO $current259_seven_preimage$
DECLARE observation jsonb;
BEGIN
 SELECT value INTO STRICT observation FROM (${reference}) w(value);
 IF observation->'actual' IS DISTINCT FROM ${json(pre.actual)} OR observation->'guards' IS DISTINCT FROM ${json(pre.guards)}
   OR observation->'deparsePremises' IS DISTINCT FROM 'true'::jsonb OR ${schema205RegistrySql()} IS DISTINCT FROM ${json(registry)}
   OR ${stableSql(input)} IS DISTINCT FROM ${quote(prior.catalogSha256)} OR ${fileRolesSql(input)} IS DISTINCT FROM ${json(fileRoles)}
   OR EXISTS(SELECT 1 FROM jsonb_array_elements_text(${json(fileRoles)}) x(role_oid)
      WHERE NOT EXISTS(SELECT 1 FROM pg_roles r WHERE r.oid=x.role_oid::oid AND has_function_privilege(r.oid,to_regprocedure(${quote(REGISTRY)}),'EXECUTE')))
   THEN RAISE EXCEPTION '${CODE}_PREIMAGE_DRIFT'; END IF;
END $current259_seven_preimage$;`;
}
function bridgeSql(input,prior,executorOid){
 const {registry}=prior;
 const fileRoles=executorOid?[...prior.fileRoles,executorOid].sort((a,b)=>Number(a)-Number(b)):prior.fileRoles;
 const expectedOwner=[[input.id.ownerOid,input.id.ownerOid,'EXECUTE',false]];
 const expectedAcl=fileRoles.map(id=>[input.id.ownerOid,id,'EXECUTE',false]);
 const alias=executorOid?`((SELECT registry->'publicRoutine' FROM pg_temp.jg_current259_seven_archive_registry)||${json({name:'jg_file_business_binding_columns_before_registered_payment',config})})`
  :json({...registry.publicRoutine,name:'jg_file_business_binding_columns_before_registered_payment',config});
 const grantRoles=fileRoles.filter(id=>id!==input.id.ownerOid);
 return `DO $current259_seven_bridge$
DECLARE witness jsonb; role_name text; item text;
BEGIN
 witness := ${schema205RegistrySql()};
 IF witness->'alias' IS DISTINCT FROM ${alias} OR witness->'publicDefault' IS DISTINCT FROM ${json(registry.publicDefault)}
  OR witness->'globalDefault'->'acl' IS DISTINCT FROM ${json(expectedOwner)}
  OR witness->'publicRoutine'->>'oid'=witness->'alias'->>'oid' OR witness->'publicRoutine'->'shapeVerified' IS DISTINCT FROM 'true'::jsonb
  OR witness->'publicRoutine'->'config' IS DISTINCT FROM ${json(config)}
  OR encode(sha256(convert_to(witness->'publicRoutine'->'definition'->>'prosrc','UTF8')),'hex') IS DISTINCT FROM '46e6f6acb43b69175637009a272eec11a945928f055272aeea13ea86c384a4a3'
  OR witness->'publicRoutine'->'acl' IS DISTINCT FROM ${json(expectedOwner)}
  OR ((witness->'publicRoutine'->'definition')-'prosrc') IS DISTINCT FROM ((witness->'alias'->'definition')-'prosrc')
  THEN RAISE EXCEPTION '${CODE}_REGISTRY_INTERMEDIATE'; END IF;
 FOR item IN SELECT value FROM jsonb_array_elements_text(${json(grantRoles)}) LOOP
  SELECT rolname INTO STRICT role_name FROM pg_roles WHERE oid=item::oid;
  EXECUTE format('GRANT EXECUTE ON FUNCTION ${REGISTRY} TO %I',role_name);
  EXECUTE format('GRANT SELECT ("fileId") ON TABLE ${VOUCHER} TO %I',role_name);
 END LOOP;
 witness := ${schema205RegistrySql()};
 IF witness->'alias' IS DISTINCT FROM ${alias} OR witness->'publicRoutine'->'acl' IS DISTINCT FROM ${json(expectedAcl)}
  OR EXISTS(SELECT 1 FROM pg_proc p CROSS JOIN LATERAL aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a
    WHERE p.oid=${quote(VOUCHER_GUARD)}::regprocedure AND (a.grantee<>${input.id.ownerOid} OR a.grantor<>${input.id.ownerOid} OR a.is_grantable))
  OR NOT EXISTS(SELECT 1 FROM pg_class c WHERE c.oid=${quote(VOUCHER)}::regclass AND c.relowner=${input.id.ownerOid} AND c.relkind='r' AND NOT c.relrowsecurity AND NOT c.relforcerowsecurity
    AND NOT EXISTS(SELECT 1 FROM aclexplode(coalesce(c.relacl,acldefault('r',c.relowner))) a WHERE a.grantee<>${input.id.ownerOid} OR a.grantor<>${input.id.ownerOid} OR a.is_grantable))
  OR (SELECT coalesce(jsonb_agg(jsonb_build_array(a.grantor::text,a.grantee::text,a.privilege_type,a.is_grantable) ORDER BY a.grantee),'[]'::jsonb)
   FROM pg_attribute c CROSS JOIN LATERAL aclexplode(c.attacl) a
   WHERE c.attrelid=${quote(VOUCHER)}::regclass AND c.attnum>0 AND NOT c.attisdropped AND c.attname='fileId') IS DISTINCT FROM ${json(grantRoles.map(id=>[input.id.ownerOid,id,'SELECT',false]))}
  OR EXISTS(SELECT 1 FROM pg_attribute c CROSS JOIN LATERAL aclexplode(c.attacl) a WHERE c.attrelid=${quote(VOUCHER)}::regclass AND c.attnum>0 AND NOT c.attisdropped AND c.attname<>'fileId')
  OR EXISTS(SELECT 1 FROM jsonb_array_elements_text(${json(grantRoles)}) x(id)
   WHERE NOT has_function_privilege(x.id::oid,to_regprocedure(${quote(ALIAS)}),'EXECUTE') OR NOT has_function_privilege(x.id::oid,to_regprocedure(${quote(REGISTRY)}),'EXECUTE')
    OR NOT has_column_privilege(x.id::oid,${quote(VOUCHER)},'fileId','SELECT') OR has_table_privilege(x.id::oid,${quote(VOUCHER)},'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
    OR has_any_column_privilege(x.id::oid,${quote(VOUCHER)},'INSERT,UPDATE,REFERENCES,SELECT WITH GRANT OPTION'))
  THEN RAISE EXCEPTION '${CODE}_VOUCHER_ACL'; END IF;
END $current259_seven_bridge$;`;
}
function checkTransition(input,prior,reference,archiveMiddle){
 const priorActual=prior.pre.actual;
 const columns=priorActual.columns.map(column=>column.name==='evidenceFileId'?{...column,notNull:false}:column);
 const changedRoutines=archiveMiddle?input.material.archiveChangedRoutines:input.material.changedRoutines;
 const proofs=[...input.material.newRoutines,...changedRoutines];
 const postBodies=functionProofSql({functionProofs:input.production?proofs.map(row=>{need(row.owner===OWNER,'PROOF_OWNER_SOURCE');return {...row,owner:input.id.ownerName};}):proofs});
 return `DO $current259_seven_postimage$
DECLARE observation jsonb; item jsonb; original jsonb; compiled jsonb; actual_scope jsonb; prior_scope jsonb; delta jsonb;
BEGIN
 SELECT value INTO STRICT observation FROM (${reference}) w(value);
 SELECT payload INTO STRICT prior_scope FROM pg_temp.jg_current259_seven_scope;
 actual_scope := ${schema205ScopeSql()}; delta := ${input.production?schema205SevenDeltaSql(input.id.ownerOid):schema205SevenDeltaSql()};
 IF observation->'actual'->'relation' IS DISTINCT FROM ${json(priorActual.relation)}
   OR observation->'actual'->'columns' IS DISTINCT FROM ${json(columns)} OR observation->'actual'->'triggers' IS DISTINCT FROM ${json(priorActual.triggers)}
   OR jsonb_array_length(observation->'actual'->'checks')<>5 OR jsonb_array_length(observation->'expected'->'checks')<>5
   OR delta IS NULL OR EXISTS(SELECT 1 FROM jsonb_each_text(delta) x WHERE x.value IS NULL) OR (SELECT count(DISTINCT value) FROM jsonb_each_text(delta))<>4
   OR (actual_scope-ARRAY['constraints','triggers']) IS DISTINCT FROM (prior_scope-ARRAY['constraints','triggers'])
   OR (SELECT coalesce(jsonb_agg(row ORDER BY ord),'[]'::jsonb) FROM jsonb_array_elements(actual_scope->'constraints') WITH ORDINALITY q(row,ord) WHERE row->>'id'<>delta->>'foreignKey') IS DISTINCT FROM prior_scope->'constraints'
   OR (SELECT coalesce(jsonb_agg(row ORDER BY ord),'[]'::jsonb) FROM jsonb_array_elements(actual_scope->'triggers') WITH ORDINALITY q(row,ord)
       WHERE row->>'id' NOT IN (delta->>'voucherGuard',delta->>'restrictDelete',delta->>'restrictUpdate')) IS DISTINCT FROM prior_scope->'triggers'
   OR ${current259Schema205WitnessSql()} IS DISTINCT FROM (SELECT witness FROM pg_temp.jg_current259_seven_scope)
   OR NOT (${schema205EnforceConfigSql(true)}) OR NOT (${postBodies}) THEN RAISE EXCEPTION '${CODE}_POSTIMAGE'; END IF;
 FOR item IN SELECT value FROM jsonb_array_elements(observation->'actual'->'checks') LOOP
  SELECT x INTO STRICT original FROM jsonb_array_elements(${json(priorActual.checks)}) x WHERE x->>'name'=item->>'name';
  SELECT x INTO STRICT compiled FROM jsonb_array_elements(observation->'expected'->'checks') x WHERE x->>'name'=item->>'name';
  IF (item-ARRAY['oid','key','tree','expression','definition']) IS DISTINCT FROM (original-ARRAY['oid','key','tree','expression','definition'])
   OR item->>'oid'=original->>'oid' OR item->>'expression' IS DISTINCT FROM compiled->>'expression' OR item->>'definition' IS DISTINCT FROM compiled->>'definition'
   OR (SELECT array_agg(a.attname::text ORDER BY a.attname COLLATE "C") FROM jsonb_array_elements_text(item->'key') k(n)
       JOIN pg_attribute a ON a.attrelid=${quote(RELATION)}::regclass AND a.attnum=k.n::smallint)
     IS DISTINCT FROM (SELECT array_agg(a.attname::text ORDER BY a.attname COLLATE "C") FROM jsonb_array_elements_text(compiled->'key') k(n)
       JOIN pg_attribute a ON a.attrelid=${quote(TEMP)}::regclass AND a.attnum=k.n::smallint)
   OR NOT EXISTS(SELECT 1 FROM pg_constraint c WHERE c.oid=(item->>'oid')::oid AND c.xmin::text::numeric=mod(pg_current_xact_id()::text::numeric,4294967296))
   THEN RAISE EXCEPTION '${CODE}_CHECK_TRANSITION'; END IF;
 END LOOP;
END $current259_seven_postimage$;`;
}
const newConstraints=[
 ['RegisteredPaymentFunding','p',['executionId']],['RegisteredPaymentFunding','u',['executionId','accountId']],
 ['RegisteredPaymentFunding','c',['openingTreatment']],['RegisteredPaymentFunding','c',['openingReason']],
 ['RegisteredPaymentFunding','c',['openingEvidence']],['RegisteredPaymentFunding','c',['payloadFingerprint']],
 ['RegisteredPaymentFunding','f',['executionId'],'PaymentExecution',['id'],'r','c'],
 ['RegisteredPaymentFunding','f',['accountId'],'RegisteredFundAccount',['id'],'r','c'],
 ['RegisteredPaymentFunding','f',['balanceRegistrationId','accountId'],'FundAccountBalanceRegistration',['id','accountId'],'r','c'],
 ['RegisteredFundPaymentAllocation','p',['id']],['RegisteredFundPaymentAllocation','u',['executionId','sourceBatchId']],
 ['RegisteredFundPaymentAllocation','c',['amountCents']],
 ['RegisteredFundPaymentAllocation','f',['sourceBatchId'],'FundAccountSourceBatch',['id'],'r','c'],
 ['RegisteredFundPaymentAllocation','f',['executionId','accountId'],'RegisteredPaymentFunding',['executionId','accountId'],'r','c'],
 ['RegisteredFundPaymentAllocation','f',['accountId'],'RegisteredFundAccount',['id'],'r','c'],
 ['RegisteredPaymentEvent','p',['executionId']],['RegisteredPaymentEvent','c',['eventType']],
 ['RegisteredPaymentEvent','f',['executionId'],'PaymentExecution',['id'],'r','c'],
 ['RegisteredPaymentVoucher','p',['executionId']],['RegisteredPaymentVoucher','u',['fileId']],
 ['RegisteredPaymentVoucher','c',['contentSha256']],
 ['RegisteredPaymentVoucher','f',['executionId'],'PaymentExecution',['id'],'r','c'],
 ['RegisteredPaymentVoucher','f',['fileId'],'FileObject',['id'],'r','r'],
 ['RegisteredContractHistoryRevision','p',['contractId']],['RegisteredContractHistoryRevision','c',['revision']],
 ['RegisteredContractHistoryRevision','f',['contractId'],'Contract',['id'],'c','a'],
];
function newConstraintSql(){
 const expected=newConstraints.map(row=>row.length===3?[...row,null,null,null,null]:row);
 const names=(relation,columns)=>`(SELECT jsonb_agg(a.attname ORDER BY n.ord) FROM unnest(${columns}) WITH ORDINALITY n(attnum,ord)
   JOIN pg_attribute a ON a.attrelid=${relation} AND a.attnum=n.attnum AND NOT a.attisdropped)`;
 return `NOT EXISTS(WITH actual AS (
   SELECT jsonb_build_array(c.relname,k.contype,${names('k.conrelid','k.conkey')},dst.relname,${names('k.confrelid','k.confkey')},
     CASE WHEN k.contype='f' THEN k.confdeltype END,CASE WHEN k.contype='f' THEN k.confupdtype END) AS row,
     k.convalidated AND NOT k.condeferrable AND NOT k.condeferred AND k.conislocal AND k.coninhcount=0 AND k.conparentid=0
      AND (k.contype<>'f' OR (k.confmatchtype='s' AND dst.relnamespace=c.relnamespace)) AS valid
   FROM pg_constraint k JOIN pg_class c ON c.oid=k.conrelid LEFT JOIN pg_class dst ON dst.oid=k.confrelid
   WHERE c.relnamespace=to_regnamespace('public') AND c.relname IN (${newTables.map(quote).join(',')}) AND k.contype IN ('p','u','f','c')
  ), expected AS (SELECT value AS row FROM jsonb_array_elements(${json(expected)}))
  SELECT row FROM actual WHERE valid IS DISTINCT FROM true
  UNION ALL (SELECT row FROM actual EXCEPT ALL SELECT row FROM expected)
  UNION ALL (SELECT row FROM expected EXCEPT ALL SELECT row FROM actual))`;
}
function installObjectsSql(input){
 return `(SELECT count(*)=${newTables.length} AND bool_and(c.relowner=${input.id.ownerOid} AND c.relkind='r' AND c.relpersistence='p' AND NOT c.relrowsecurity AND NOT c.relforcerowsecurity
   AND c.xmin::text::numeric=mod(__INSTALL_XID__::text::numeric,4294967296)) FROM pg_class c WHERE c.relnamespace=to_regnamespace('public') AND c.relname IN (${newTables.map(quote).join(',')}))
 AND (SELECT count(*)=${input.material.newRoutines.length+1} AND bool_and(p.proowner=${input.id.ownerOid} AND p.pronamespace=to_regnamespace('public')
   AND p.xmin::text::numeric=mod(__INSTALL_XID__::text::numeric,4294967296)) FROM pg_proc p WHERE p.oid IN
   (${[REGISTRY,...input.material.newRoutines.map(row=>row.signature)].map(signature=>`to_regprocedure(${quote(signature)})`).join(',')}))
 AND (${newConstraintSql()})`;
}
function installedCheckSql(input,xidSql){
 const predicate=installObjectsSql(input).replaceAll('__INSTALL_XID__',`(${xidSql})`);
 return `DO $current259_seven_objects$ BEGIN IF (${predicate}) IS DISTINCT FROM true THEN RAISE EXCEPTION '${CODE}_XMIN'; END IF; END $current259_seven_objects$;`;
}
function syntheticVoucherAclSql(input){
 if(input.frozenBackupReaderOid)return `DO $voucher_defaults$
 DECLARE rel oid:=${quote(VOUCHER)}::regclass; BEGIN
  IF NOT EXISTS(SELECT FROM pg_class WHERE oid=rel AND relowner=${input.id.ownerOid}::oid AND relkind='r')
   OR EXISTS(SELECT FROM pg_class c CROSS JOIN LATERAL aclexplode(c.relacl) a WHERE c.oid=rel AND a.grantee<>c.relowner AND
    (a.grantor<>c.relowner OR a.is_grantable OR NOT ((a.grantee=${input.ordinary.oid}::oid AND a.privilege_type IN ('SELECT','INSERT','UPDATE','DELETE'))
      OR (a.grantee=${input.frozenBackupReaderOid}::oid AND a.privilege_type='SELECT'))
     OR NOT EXISTS(SELECT FROM pg_default_acl d CROSS JOIN LATERAL aclexplode(d.defaclacl) x WHERE d.defaclrole=c.relowner AND d.defaclobjtype='r'
      AND d.defaclnamespace IN (0,c.relnamespace) AND x.grantor=a.grantor AND x.grantee=a.grantee AND x.privilege_type=a.privilege_type AND NOT x.is_grantable)))
   THEN RAISE EXCEPTION '${CODE}_VOUCHER_ACL'; END IF;
  EXECUTE format('REVOKE SELECT,INSERT,UPDATE,DELETE ON TABLE ${VOUCHER} FROM %I RESTRICT',${quote(input.ordinary.name)});
  EXECUTE format('REVOKE SELECT ON TABLE ${VOUCHER} FROM %I RESTRICT',pg_get_userbyid(${input.frozenBackupReaderOid}::oid));
 END $voucher_defaults$;`;
 return input.syntheticVoucherSelect?`DO $voucher_inherited_select$
 BEGIN
  IF NOT EXISTS(SELECT 1 FROM pg_class c WHERE c.oid=${quote(VOUCHER)}::regclass AND c.relowner=${input.id.ownerOid}
   AND NOT EXISTS(SELECT 1 FROM aclexplode(coalesce(c.relacl,acldefault('r',c.relowner))) a
    WHERE a.grantor<>c.relowner OR a.is_grantable OR (a.grantee<>c.relowner AND NOT (a.grantee=${input.ordinary.oid}::oid AND a.privilege_type='SELECT'))))
  THEN RAISE EXCEPTION '${CODE}_VOUCHER_ACL'; END IF;
  EXECUTE format('REVOKE SELECT ON TABLE ${VOUCHER} FROM %I',${quote(input.ordinary.name)});
 END $voucher_inherited_select$;`:'';
}
function applyFragments(input,prior,reference,executorOid){
 return [
  `CREATE TEMP TABLE jg_current259_seven_scope ON COMMIT DROP AS SELECT ${schema205ScopeSql()} AS payload,${current259Schema205WitnessSql()} AS witness;`,
  input.production?`DO $owner_default$ BEGIN EXECUTE format('ALTER DEFAULT PRIVILEGES FOR ROLE %I REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC',${quote(input.id.ownerName)}); END $owner_default$;`:'ALTER DEFAULT PRIVILEGES FOR ROLE jg_task01_owner REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC;',
  `DO $current259_seven_runtime$ BEGIN PERFORM pg_catalog.set_config('jg.task16_runtime_role',${quote(input.runtime.name)},true); END $current259_seven_runtime$;`,
  ...input.material.fragments,input.material.referenceEdit,checkTransition(input,prior,reference,Boolean(executorOid)),syntheticVoucherAclSql(input),bridgeSql(input,prior,executorOid),
  installedCheckSql(input,'pg_current_xact_id()'),
 ];
}
function render(input,phase,nonce,prior){
 const before=phase===0,write=phase===1;
 const start=phase===2?'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;':'BEGIN ISOLATION LEVEL SERIALIZABLE READ WRITE;';
 const common=[start,SCHEMA205_DEPARSE_LOCAL,'SET LOCAL standard_conforming_strings=on;',
  ...(phase===2?[]:[`LOCK TABLE public._prisma_migrations, ${PENDING}, ${archiveBindings.map(table=>`public.${table}`).join(', ')} IN SHARE MODE NOWAIT;`]),scopeGuards(input,phase)];
 const pre=before||write?(input.production?renderProduction259SevenPreimage(nonce,input.id.ownerOid):renderCurrent259SevenPreimage(nonce)):null;
 const ref=pre?.witnessSql.trim().slice(0,-1);
 if(before)return [...common,newObjects(input),pre.setupSql,readbackSql(input,phase,nonce,prior,ref),pre.cleanupSql,'ROLLBACK;'].join('\n');
 const xidSql=write?'pg_current_xact_id()':`${quote(prior.installXid)}::xid8`;
 if(!write)return [...common,installedCheckSql(input,xidSql),readbackSql(input,phase,nonce,prior),'ROLLBACK;'].join('\n');
 return [...common,newObjects(input),pre.setupSql,preimageGuard(input,prior,ref),...applyFragments(input,prior,ref),
  readbackSql(input,phase,nonce,prior),pre.cleanupSql,'COMMIT;'].join('\n');
}
function readResult(result,input,phase,nonce){
 need(typeof result?.stdout==='string'&&Buffer.byteLength(result.stdout)<=256*1024,'OUTPUT');
 const row=JSON.parse(result.stdout);
 need(row&&Object.keys(row).length===10&&row.phase===phases[phase]&&row.nonce===nonce&&
  Number.isInteger(row.backendPid)&&row.backendPid>0&&row.backendPid<=2147483647&&typeof row.backendStart==='string'&&
  /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{6}Z$/u.test(row.backendStart)&&Number.isFinite(Date.parse(row.backendStart))&&hex(row.catalogSha256,64),'OUTPUT');
 if(phase!==0){
  need(row.pre===null&&row.registry===null&&row.fileRoles===null&&xid(row.installXid)&&row.commitStatus===(phase===2?'committed':null),'OUTPUT');
  return row;
 }
 const {registry,fileRoles}=row;
 need(row.installXid===null&&row.commitStatus===null&&schema205RegistryValid(registry,input.id.ownerOid,'first')&&registry.namespaceOid===input.id.namespaceOid,'BEFORE');
 const publicAcl=registry.publicRoutine.acl,defaultAcl=[[input.id.ownerOid,'0','EXECUTE',false],[input.id.ownerOid,input.id.ownerOid,'EXECUTE',false]];
 const sameAcl=(a,b)=>equal(a.map(JSON.stringify).sort(),b.map(JSON.stringify).sort());
 const publicDefault=input.production&&sameAcl(publicAcl,defaultAcl);
 need(registry.publicDefault===null&&(!registry.globalDefault||registry.globalDefault.acl.every(a=>a[0]===input.id.ownerOid&&[input.id.ownerOid,'0'].includes(a[1])&&!a[3]))&&
  !publicAcl.some(a=>[input.runtime.oid,input.observer.oid].includes(a[1]))&&(!publicAcl.some(a=>a[1]==='0')||publicDefault),'REGISTRY');
 need(Array.isArray(fileRoles)&&fileRoles.length>=2&&fileRoles.every((id,i)=>oid(id)&&(!i||Number(id)>Number(fileRoles[i-1])))&&
  [input.id.ownerOid,input.ordinary.oid].every(id=>fileRoles.includes(id))&&![input.runtime.oid,input.observer.oid].some(id=>fileRoles.includes(id)),'FILE_CALLERS');
 return {...row,pre:parseCurrent259SevenPreimage(JSON.stringify(row.pre),input.id.ownerOid,nonce)};
}
function archiveSevenMaterial(lease,view,nonce){need(arguments.length===3);return archiveMaterial(lease,view,nonce,false);}
function archiveSevenAuthOnlyDiagnosticMaterial(lease,view,nonce){need(arguments.length===3&&lease&&!types.isProxy(lease)&&Object.getOwnPropertyDescriptor(lease,'executionPurpose')?.value==='AUTH_ONLY_DIAGNOSTIC');return archiveMaterial(lease,view,nonce,true);}
function archiveMaterial(lease,view,nonce,authOnly){
 const input=inputOf(lease,view,true,authOnly);
 return archiveInputMaterial(input,nonce);
}
function archiveInputMaterial(input,nonce){
 need(!input.competition,'ARCHIVE_EXECUTOR');
 const executor=input.roleCompletion.roles.find(role=>role.name===(input.production?input.roleCompletion.executorRoleName:'jg_c259_outside_executor_owner'));
 need(hex(nonce,64)&&executor?.login===false&&oid(executor.oid)&&![input.ordinary.oid,input.runtime.oid,input.observer.oid,input.id.ownerOid].includes(executor.oid));
 const pre=input.production?renderProduction259SevenPreimage(nonce,input.id.ownerOid):renderCurrent259SevenPreimage(nonce),reference=pre.witnessSql.trim().slice(0,-1);
 return Object.freeze({
  beforeSql:render(input,0,nonce),
  readBefore(result){
   const prior=readResult(result,input,0,nonce);
   need(!prior.fileRoles.includes(executor.oid)&&!prior.registry.publicRoutine.acl.some(row=>row[1]===executor.oid),'ARCHIVE_EXECUTOR');
   const oldRegistry=prior.registry.publicRoutine;
   const archiveAclRoutines=[
    'public.jg_has_exclusive_file_business_binding(pg_catalog.text)',
    'public.jg_enforce_exclusive_file_business_binding()',
    'public.jg_contract_direct_pending_input_v1(pg_catalog.text)',
   ].map(signature=>`pg_catalog.to_regprocedure(${quote(signature)})`);
   const routineFilter=`p.oid IN (${archiveAclRoutines.join(',')})`;
   const executorAcl=`a.grantee=${executor.oid}::oid`;
   const ownerExecute="a.grantor=p.proowner AND a.privilege_type='EXECUTE' AND NOT a.is_grantable";
   const exactExecutorAcl=`(SELECT count(*)=${archiveAclRoutines.length} FROM pg_catalog.pg_proc p
    WHERE ${routineFilter} AND p.proowner=${input.id.ownerOid}
     AND (SELECT count(*)=1 AND bool_and(${ownerExecute})
      FROM ${current259AclRowsSql('p.proacl')} a WHERE ${executorAcl}) IS TRUE)`;
   const witness=current259Schema205WitnessSql(),acl="coalesce(p.proacl,pg_catalog.acldefault('f',p.proowner))";
   need(witness.split(acl).length===2,'ARCHIVE_WITNESS');
   // The historical witness overlaps two collision grants and the direct
   // pending-input grant. Project those exact rows out of the digest only.
   const historicArchiveAcl=`CASE WHEN ${routineFilter} THEN (
    SELECT pg_catalog.array_agg(u.entry ORDER BY u.ord)
    FROM pg_catalog.unnest(p.proacl) WITH ORDINALITY u(entry,ord)
    WHERE NOT EXISTS(SELECT 1 FROM pg_catalog.aclexplode(ARRAY[u.entry]) a
     WHERE ${executorAcl} AND ${ownerExecute}))
    ELSE ${acl} END`;
   const historicWitness=witness.replace(acl,()=>historicArchiveAcl);
   const overlay=[...oldRegistry.acl,[input.id.ownerOid,executor.oid,'EXECUTE',false]].sort((a,b)=>Number(a[0])-Number(b[0])||Number(a[1])-Number(b[1])||a[2].localeCompare(b[2])||Number(a[3])-Number(b[3]));
   const expectedMiddle={...prior.registry,publicRoutine:{...oldRegistry,acl:overlay}};
   const midGuard=`CREATE TEMP TABLE jg_current259_seven_archive_registry ON COMMIT DROP AS SELECT ${schema205RegistrySql()} AS registry;
DO $current259_seven_archive_mid$
DECLARE observed jsonb;
BEGIN
 SELECT registry INTO STRICT observed FROM pg_temp.jg_current259_seven_archive_registry;
 IF jsonb_set(observed,'{publicRoutine,rawAcl}',${json(oldRegistry.rawAcl)}) IS DISTINCT FROM ${json(expectedMiddle)}
 THEN RAISE EXCEPTION '${CODE}_ARCHIVE_PREIMAGE_DRIFT REGISTRY';
 ELSIF ${fileRolesSql(input)} IS DISTINCT FROM ${json(prior.fileRoles)}
 THEN RAISE EXCEPTION '${CODE}_ARCHIVE_PREIMAGE_DRIFT FILE_ROLES';
 ELSIF ${exactExecutorAcl} IS DISTINCT FROM true
   OR ${stableSql(input,json(prior.registry),historicWitness,true)} IS DISTINCT FROM ${quote(prior.catalogSha256)}
 THEN RAISE EXCEPTION '${CODE}_ARCHIVE_PREIMAGE_DRIFT DIGEST';
 END IF;
END $current259_seven_archive_mid$;`;
   return Object.freeze({
    backendPid:prior.backendPid,backendStart:prior.backendStart,
    writerBefore:[SCHEMA205_DEPARSE_LOCAL,'SET LOCAL standard_conforming_strings=on;',scopeGuards(input,1),
     newObjects(input),pre.setupSql,preimageGuard(input,prior,reference)].join('\n'),
    writerMiddle:[SCHEMA205_DEPARSE_LOCAL,scopeGuards(input,1,'pg_current_xact_id()'),midGuard,
     ...applyFragments(input,prior,reference,executor.oid),pre.cleanupSql].join('\n'),
    committedCheck(installXid){need(xid(installXid));return installedCheckSql(input,`${quote(installXid)}::xid8`);},
    // Render with the same deparse settings after M259 on both backends.
    finalCatalog:stableSql(input),
   });
  },
 });
}
const SEVEN_SCOPE_REASONS = new Set(['OWNER_SESSION','DATABASE_IDENTITY','CLUSTER_IDENTITY','TLS_ENDPOINT','TLS_SESSION',
  'SERVER_REPLICATION','TRANSACTION_MODE','ROLE_XID','ORDINARY_ROLE','RUNTIME_ROLE',
  'OBSERVER_ROLE','ROLE_SETTINGS','DATABASE_ACL','MIGRATION_LEDGER','PENDING_BINDING',
  'ARCHIVE_INTENT_BINDING','ARCHIVE_NATIVE_NONCE','UPWARD_ISSUER_BINDING','UPWARD_CLOSURE_BINDING','UPWARD_EXECUTION_BINDING',
  'SCHEMA205_ROUTINE','OPERATING_FACT_ROUTINE','OPERATING_IMPACT_ROUTINE','FUND_IMMUTABLE_ROUTINE']);
const ownFailureField=(value,key)=>value&&typeof value==='object'&&!types.isProxy(value)?Object.getOwnPropertyDescriptor(value,key)?.value:undefined;
function describeCurrent259SevenFailure(failure){
 return sevenFailures.get(failure);
}
function sevenFailureDetail(failure,phase,boundary){
 const code=ownFailureField(failure,'code'),postgres=ownFailureField(failure,'sevenOwnerFailure');
 const sqlState=ownFailureField(postgres,'sqlState'),guard=ownFailureField(postgres,'guard'),section=ownFailureField(postgres,'section');
 const scopeReason=ownFailureField(postgres,'scopeReason');
 const beforeSql=phase===phases[0]&&boundary==='OWNER_SQL'&&code==='TASK01_RESOURCE_COMMAND_FAILED';
 const preimage=phase===phases[0]&&boundary==='READBACK'&&code==='TASK16_CURRENT259_SEVEN_PREIMAGE'
  ?describeCurrent259SevenPreimageFailure(failure):undefined;
 return Object.freeze({phase,boundary,
  ...(preimage?{causeCode:code,...preimage}:{}),
  ...(typeof code==='string'&&/^(?:CURRENT259_SEVEN_INSTALL_(?:QUALIFICATION|ROUTINE_SOURCE|OUTPUT|BEFORE|REGISTRY|FILE_CALLERS|STAGED|COMMITTED)|TASK01_RESOURCE_(?:COMMAND_FAILED|COMMAND_TIMEOUT|ABORTED|ABORTED_OR_TIMEOUT|OUTPUT_LIMIT|LOOPBACK_FORWARD_FAILED))$/u.test(code)?{causeCode:code}:{}),
  ...(beforeSql&&typeof sqlState==='string'&&/^(?:P0001|55000|55P03|57014|22023|42501|42601|42702|42703|42704|42725|42804|42883|42P01)$/u.test(sqlState)?{sqlState}:{}),
  ...(beforeSql&&['CURRENT259_SEVEN_INSTALL_SCOPE','CURRENT259_SEVEN_INSTALL_FRESH_OBJECTS','TASK16_CURRENT259_SEVEN_PREIMAGE'].includes(guard)?{guard}:{}),
  ...(beforeSql&&['OWNED_SCOPE_LOCK','SCOPE_GUARD','FRESH_OBJECTS','REFERENCE_SETUP','CATALOG_READBACK','REFERENCE_CLEANUP','ROLLBACK'].includes(section)?{section}:{}),
  ...(beforeSql&&sqlState==='P0001'&&guard==='CURRENT259_SEVEN_INSTALL_SCOPE'&&section==='SCOPE_GUARD'&&SEVEN_SCOPE_REASONS.has(scopeReason)?{scopeReason}:{})});
}
function describeCurrent259SevenPrestateCommandFailure(failure){
 return sevenFailureDetail(failure,phases[0],'OWNER_SQL');
}
function describeCurrent259SevenPrestateReadbackFailure(failure){
 return sevenFailureDetail(failure,phases[0],'READBACK');
}
async function installCurrent259SevenFragments(roleCompletion,handle){
 need(arguments.length===2&&handle&&typeof handle==='object'&&!types.isProxy(handle)&&!attempted.has(handle),'HANDLE');
 const lease=claimCurrent259ProvisionedRoles(roleCompletion,handle);
 attempted.add(handle);
 let writing=false,phase=phases[0],boundary='INPUT';
 try{
  const view=claimCurrent259TechnicalResource(handle);
  const check=()=>{lease.check();view.check();};
 const checkContinuity=token=>{businessIssuer(token,handle);lease.checkContinuity(token);view.checkLifetime();};
  check();
  const input=inputOf(lease,view),nonce=randomBytes(32).toString('hex');
  const run=async(index,prior)=>{
   phase=phases[index];boundary='RENDER';check();const sql=render(input,index,nonce,prior);check();
   if(index===1)writing=true;
   boundary='OWNER_SQL';
   const result=await view.resource.execOwnerSql(sql,phase);
   boundary='READBACK';check();return readResult(result,input,index,nonce);
  };
  const before=await run(0);
  const staged=await run(1,before);
  need(staged.installXid!==input.roleCompletion.commitXid&&staged.catalogSha256!==before.catalogSha256&&
   before.backendPid!==staged.backendPid&&before.backendStart!==staged.backendStart,'STAGED');
  const committed=await run(2,staged);
  need([before,staged].every(row=>row.backendPid!==committed.backendPid&&row.backendStart!==committed.backendStart)&&
   committed.installXid===staged.installXid&&committed.catalogSha256===staged.catalogSha256,'COMMITTED');
  check();
  const completion=Object.freeze({status:'CURRENT259_SEVEN_INSTALLED_NOT_ADMISSION',sourceSha:input.roleCompletion.sourceSha,
   runId:input.roleCompletion.runId,containerId:input.roleCompletion.containerId,installXid:committed.installXid,catalogSha256:committed.catalogSha256,nativeAdmission:false});
  installed.set(completion,{handle,check,checkContinuity,source:input.source,roleCompletion:input.roleCompletion,
   competition:input.competition,paymentProfile:input.paymentProfile,...(input.competition?{input}:{})});
  return completion;
 }catch(cause){
  const primary=error(writing?'COMMIT_UNCONFIRMED':'PRESTATE_REJECTED');
  sevenFailures.set(primary,sevenFailureDetail(cause,phase,boundary));
  try{await closeCurrent259OwnedResource(handle);}catch{Object.defineProperty(primary,'resourceCleanup',{value:Object.freeze({status:'UNKNOWN'}),enumerable:true});}
  throw primary;
 }
}
function claimCurrent259SevenInstallation(completion,handle){
 need(arguments.length===2,'HANDLE');
 return claimSevenInstallation(completion,handle,false);
}
function claimCurrent259VoucherSevenInstallation(completion,handle){
 need(arguments.length===2,'HANDLE');
 return claimSevenInstallation(completion,handle,true);
}
function claimSevenInstallation(completion,handle,voucher){
 need(completion&&!types.isProxy(completion)&&installed.has(completion),'HANDLE');
 const receipt=installed.get(completion);
 need(receipt.handle===handle&&(!voucher||receipt.competition)&&isCurrentPaymentVoucherMode(receipt.paymentProfile,voucher),'HANDLE');
 installed.delete(completion);receipt.check();
 const {check,checkContinuity,source,roleCompletion,competition,paymentProfile}=receipt;
 return Object.freeze({completion,check,checkContinuity,source,roleCompletion,...(competition?{competition:true}:{}),
  ...(paymentProfile?{paymentProfile}:{}),
  ...(voucher?{voucherPreimageSql:voucherSevenPreimageSql(receipt.input,completion.catalogSha256)}:{})});
}
function voucherSevenPreimageSql(input,catalogSha256){
 const {current259VoucherAcl}=require('./task16-current259-voucher-acl.cjs');
 const {bindingSha256Sql}=current259VoucherAcl();
 return `${SCHEMA205_DEPARSE_LOCAL}
CREATE TEMP TABLE pg_temp.jg_c259_voucher_preimage ON COMMIT DROP AS
 SELECT ${stableSql(input)} AS catalog_sha256, ${bindingSha256Sql} AS binding_sha256;
DO $current259_voucher_seven_preimage$
BEGIN
 IF NOT EXISTS (SELECT FROM pg_temp.jg_c259_voucher_preimage
   WHERE catalog_sha256=${quote(catalogSha256)} AND binding_sha256 IS NOT NULL)
 THEN RAISE EXCEPTION '${CODE}_VOUCHER_PREIMAGE_DRIFT'; END IF;
END $current259_voucher_seven_preimage$;
SET LOCAL search_path=pg_catalog,pg_temp;`;
}
// Pure native diagnostic SQL/readback only. No installed WeakMap entry or
// original owned-resource continuation is issued by these data functions.
function nativeSevenContext(text){
 need(typeof text==='string'&&Buffer.byteLength(text)<=512*1024,'NATIVE_INPUT');const value=JSON.parse(text);
 need(value&&Object.getPrototypeOf(value)===Object.prototype&&equal(Object.keys(value).sort(),['source','id','ordinary','runtime','observer','roleCommitXid','databaseAclAfter'].sort()),'NATIVE_INPUT');
 const {source,id,ordinary,runtime,observer}=value;
 need(id&&id.tls===true&&id.clientAddress==='127.0.0.1'&&id.serverAddress==='127.0.0.1'&&Number.isInteger(id.serverPort)&&id.serverPort>1024&&id.serverPort<=65535&&id.serverPort!==5432,'NATIVE_INPUT');
 need(source&&id&&ordinary&&runtime&&observer&&id.ownerOid==='10'&&oid(id.databaseOid)&&oid(id.namespaceOid)&&xid(id.systemIdentifier)&&/^jg_task01_[a-f0-9]{32}$/u.test(id.database)&&
  /^jg_fixture_app_[a-f0-9]{24}$/u.test(ordinary.name)&&oid(ordinary.oid)&&ordinary.limit===0&&ordinary.password==='absent'&&
  runtime.name==='jg_task01_runtime'&&observer.name==='jg_task01_observer'&&[runtime,observer].every(r=>oid(r.oid)&&r.limit===1&&r.login===true&&r.password==='scram')&&
  new Set(['10',ordinary.oid,runtime.oid,observer.oid]).size===4,'NATIVE_INPUT');
 need(xid(value.roleCommitXid)&&Array.isArray(value.databaseAclAfter)&&value.databaseAclAfter.length>=1&&value.databaseAclAfter.length<=4,'NATIVE_INPUT');
 return {...value,roleCompletion:{commitXid:value.roleCommitXid,databaseAcl:{after:value.databaseAclAfter}},competition:false};
}
function nativeSevenInput(text,paymentProfile=require('./task16-current259-profile.cjs').PAYMENT261_RUNTIME_PROFILE){
 need([require('./task16-current259-profile.cjs').PAYMENT261_RUNTIME_PROFILE,require('./task16-current261-competition-profile.cjs').PAYMENT261_ATTRIBUTION_GAP_RUNTIME_PROFILE,PAYMENT262_FAULT_RUNTIME_PROFILE].includes(paymentProfile),'NATIVE_INPUT');
 const context=nativeSevenContext(text);
 return {...context,paymentProfile,material:material(context.source,false,paymentProfile)};
}
function renderNativeTask16Seven(inputJson,phase,nonce,priorStdout){
 need(arguments.length===4&&[0,1,2].includes(phase)&&hex(nonce,64)&&(phase===0?priorStdout===null:typeof priorStdout==='string'),'NATIVE_INPUT');
 return renderNativeTask16SingleLaneSeven(inputJson,phase,nonce,priorStdout);
}
function renderNativeTask16Fault262Seven(inputJson,phase,nonce,priorStdout){
 need(arguments.length===4&&[0,1,2].includes(phase)&&hex(nonce,64)&&(phase===0?priorStdout===null:typeof priorStdout==='string'),'NATIVE_INPUT');
 return renderNativeTask16SingleLaneSeven(inputJson,phase,nonce,priorStdout,PAYMENT262_FAULT_RUNTIME_PROFILE);
}
function renderNativeTask16SingleLaneSeven(inputJson,phase,nonce,priorStdout,paymentProfile){
 const input=nativeSevenInput(inputJson,paymentProfile),prior=phase===0?undefined:readResult({stdout:priorStdout},input,phase-1,nonce);
 const sql=render(input,phase,nonce,prior);
 // Native-only endpoint binding; the original private-runner guard stays byte-identical.
 const original="host(inet_client_addr()) IS DISTINCT FROM '127.0.0.1' OR host(inet_server_addr()) IS DISTINCT FROM '127.0.0.1' OR inet_server_port() IS DISTINCT FROM 5432";
 const parts=sql.split(original);need(parts.length>1,'NATIVE_ENDPOINT_RENDER');
 return parts.join(original.replace('5432',String(input.id.serverPort)));
}
function bindNativeTask12ArchiveEndpointSql(sql,port,required=true){
 need(typeof sql==='string'&&Number.isInteger(port)&&port>1024&&port<=65535&&port!==5432,'NATIVE_ENDPOINT');
 const patterns=[
  "host(inet_client_addr()) IS DISTINCT FROM '127.0.0.1' OR host(inet_server_addr()) IS DISTINCT FROM '127.0.0.1' OR inet_server_port() IS DISTINCT FROM 5432",
  "pg_catalog.host(pg_catalog.inet_client_addr()) IS DISTINCT FROM '127.0.0.1'\n OR pg_catalog.host(pg_catalog.inet_server_addr()) IS DISTINCT FROM '127.0.0.1' OR pg_catalog.inet_server_port() IS DISTINCT FROM 5432"
 ];
 let count=0;for(const original of patterns){const parts=sql.split(original);count+=parts.length-1;sql=parts.join(original.replace('5432',String(port)));}
 need((!required||count>0)&&!/(?:pg_catalog\.)?inet_server_port\(\)\s*(?:IS DISTINCT FROM|=|<>)\s*5432/u.test(sql),'NATIVE_ENDPOINT_RENDER');return sql;
}
function createNativeTask12ArchiveSevenMaterial(text,nonce){
 need(arguments.length===2&&typeof text==='string'&&Buffer.byteLength(text)<=1024*1024,'NATIVE_INPUT');const value=JSON.parse(text);
 need(equal(Object.keys(value).sort(),['source','completion','serverPort'].sort()),'NATIVE_INPUT');
 const {source,completion,serverPort}=value,id=completion.databaseIdentity;
 need(id&&id.serverPort===serverPort&&id.actorOid==='10'&&id.actor==='jg_task01_owner'&&id.sessionActor===id.actor&&Array.isArray(completion.roles)&&completion.roles.length===9,'NATIVE_INPUT');
 const role=name=>{const rows=completion.roles.filter(row=>row.name===name);need(rows.length===1,'NATIVE_INPUT');return rows[0];};
 const context=nativeSevenContext(JSON.stringify({source,id,ordinary:completion.ordinary,runtime:role('jg_task01_runtime'),observer:role('jg_task01_observer'),roleCommitXid:completion.commitXid,databaseAclAfter:completion.databaseAcl.after}));
 const sealedPrefix=context.source.profile.profile===require('./task16-current259-profile.cjs').CANDIDATE_PROFILE &&
   Boolean(lstatSync(path.join(__dirname,'prepared','task16','candidate354-schema.prisma'),{throwIfNoEntry:false}));
 const input={...context,material:material(context.source,true,undefined,undefined,sealedPrefix),roleCompletion:{...context.roleCompletion,roles:completion.roles}};
 const original=archiveInputMaterial(input,nonce);
 return Object.freeze({beforeSql:bindNativeTask12ArchiveEndpointSql(original.beforeSql,serverPort),readBefore(result){
  const found=original.readBefore(result);return Object.freeze({...found,
   writerBefore:bindNativeTask12ArchiveEndpointSql(found.writerBefore,serverPort),
   writerMiddle:bindNativeTask12ArchiveEndpointSql(found.writerMiddle,serverPort),
   committedCheck:installXid=>bindNativeTask12ArchiveEndpointSql(found.committedCheck(installXid),serverPort,false)});
 }});
}
// This renders SQL only. The supervisor must establish the pinned temporary
// administrator witnesses in the same transaction before switching to owner.
function createProductionArchiveSevenMaterial(text,nonce,isolation){
 need((arguments.length===2||(arguments.length===3&&isolation))&&typeof text==='string'&&Buffer.byteLength(text)<=1024*1024&&hex(nonce,64),'PRODUCTION_INPUT');
 const value=JSON.parse(text);
 need(value&&Object.getPrototypeOf(value)===Object.prototype&&equal(Object.keys(value).sort(),['completion','serverPort','source'].sort()),'PRODUCTION_INPUT');
 const {source,completion,serverPort}=value,id=completion?.databaseIdentity;
 const roleName=name=>typeof name==='string'&&/^[a-z_][a-z0-9_]{0,62}$/u.test(name);
 need(id&&oid(id.ownerOid)&&oid(id.actorOid)&&oid(id.adminOid)&&id.ownerOid===id.actorOid&&id.adminOid!==id.ownerOid&&
  roleName(id.ownerName)&&id.actor===id.ownerName&&id.sessionActor===id.actor&&oid(id.databaseOid)&&oid(id.namespaceOid)&&xid(id.systemIdentifier)&&
  roleName(id.database)&&id.tls===true&&id.clientAddress==='127.0.0.1'&&id.serverAddress==='127.0.0.1'&&
  Number.isInteger(serverPort)&&serverPort>1024&&serverPort<=65535&&id.serverPort===serverPort,'PRODUCTION_INPUT');
 need(Array.isArray(completion.roles)&&completion.roles.length===9&&xid(completion.commitXid)&&Array.isArray(completion.databaseAcl?.after)&&
  completion.databaseAcl.after.length>0&&completion.databaseAcl.after.length<=4,'PRODUCTION_INPUT');
 const role=name=>{need(roleName(name),'PRODUCTION_INPUT');const matches=completion.roles.filter(row=>row.name===name);need(matches.length===1&&oid(matches[0].oid),'PRODUCTION_INPUT');return matches[0];};
 const ordinary=completion.ordinary,runtime=role(completion.runtimeRoleName),observer=role(completion.observerRoleName),executor=role(completion.executorRoleName);
 const upwardIssuerOwner=role(completion.upwardIssuerOwnerRoleName),upwardIssuerLogin=role(completion.upwardIssuerLoginRoleName),outsideIssuerOwner=role(completion.outsideIssuerOwnerRoleName);
 need(ordinary&&roleName(ordinary.name)&&oid(ordinary.oid)&&ordinary.login===true&&Number.isInteger(ordinary.limit)&&['absent','scram'].includes(ordinary.password)&&
  runtime.login===true&&observer.login===true&&executor.login===false&&outsideIssuerOwner.login===false&&upwardIssuerOwner.login===false&&upwardIssuerLogin.login===true&&
  typeof completion.channelNonce==='string'&&/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/u.test(completion.channelNonce)&&
  [runtime,observer].every(row=>row.limit===1&&row.password==='scram'&&xid(row.xmin))&&
  new Set([id.ownerOid,id.adminOid,ordinary.oid,runtime.oid,observer.oid,executor.oid,outsideIssuerOwner.oid,upwardIssuerOwner.oid,upwardIssuerLogin.oid]).size===9,'PRODUCTION_INPUT');
 const roleXmin=String(BigInt(completion.commitXid)%4294967296n);
 need(runtime.xmin===roleXmin&&observer.xmin===roleXmin,'PRODUCTION_INPUT');
 need(completion.roles.every(row=>row&&roleName(row.name)&&oid(row.oid)&&typeof row.login==='boolean'&&row.xmin===roleXmin)&&
  new Set(completion.roles.map(row=>row.name)).size===completion.roles.length&&
  new Set(completion.roles.map(row=>row.oid)).size===completion.roles.length&&
  !completion.roles.some(row=>[id.ownerOid,id.adminOid,ordinary.oid].includes(row.oid)),'PRODUCTION_INPUT');
 const witnessRoles=[{name:ordinary.name,oid:ordinary.oid,login:ordinary.login,limit:ordinary.limit,password:ordinary.password,xmin:null},
  ...completion.roles.map(row=>({name:row.name,oid:row.oid,login:row.login,limit:row.login?1:0,
   password:[runtime.name,observer.name].includes(row.name)?'scram':'absent',xmin:row.xmin}))];
 const roleCompletion={commitXid:completion.commitXid,databaseAcl:{after:completion.databaseAcl.after},roles:completion.roles,executorRoleName:completion.executorRoleName};
 let qualifiedMaterial=material(source,true,undefined,isolation?.baseline?.scope==='FROZEN_BACKUP'?undefined:isolation);
 if(isolation?.baseline?.syntheticExpenseMode==='recovery'){
  need(isolation.baseline.scope==='SYNTHETIC_TEST_ONLY'&&isolation.syntheticRecoverySource&&equal(isolation.syntheticRecoverySource,source),'PRODUCTION_INPUT');
  const ledger=require('./task16-backup-acl-baseline.cjs').syntheticRecoveryExpectedLedger(isolation.baseline,isolation.identity,isolation.syntheticRecoverySource,262);
  qualifiedMaterial={...qualifiedMaterial,ledger};
 }
 const input={source,id,ordinary,runtime,observer,roleCompletion,competition:false,production:true,material:qualifiedMaterial,
  recoveryLedger:isolation?.baseline?.syntheticExpenseMode==='recovery'};
 if(isolation?.baseline?.scope==='FROZEN_BACKUP'){
  need(isolation.baseline.runtimeName===ordinary.name&&isolation.identity.ownerOid===id.ownerOid&&
   isolation.identity.databaseOid===id.databaseOid&&isolation.identity.systemIdentifier===id.systemIdentifier,'PRODUCTION_INPUT');
  input.frozenBackupReaderOid=require('./task16-backup-acl-baseline.cjs').requireBackupReaderOid(isolation.readerProof,isolation.baseline,isolation.identity);
 }
 if(isolation?.syntheticWindow){
  const w=isolation.syntheticWindow;
  need(isolation.baseline?.scope==='SYNTHETIC_TEST_ONLY'&&equal(w.identity,isolation.identity)&&
   equal(w.source,source)&&isolation.baseline.runtimeName===ordinary.name&&w.identity.ownerOid===id.ownerOid&&
   w.identity.databaseOid===id.databaseOid&&w.identity.systemIdentifier===id.systemIdentifier,'PRODUCTION_INPUT');
  const proven=require('./task16-frozen-prefix203.cjs').assertSyntheticWindowProof(w.proof,{...w,baseline:isolation.baseline});
  input.syntheticVoucherSelect=proven.defaultSelect===true;
 }
 const temporaryRoleOids=[outsideIssuerOwner.oid,executor.oid,upwardIssuerOwner.oid];
 const identityWitnessSql=renderProductionIdentityWitness({ownerName:id.ownerName,ownerOid:id.ownerOid,databaseOid:id.databaseOid,systemIdentifier:id.systemIdentifier,adminOid:id.adminOid,roles:witnessRoles,temporaryRoleOids});
 const readbackWitnessSql=renderProductionIdentityWitness({ownerName:id.ownerName,ownerOid:id.ownerOid,databaseOid:id.databaseOid,systemIdentifier:id.systemIdentifier,adminOid:id.adminOid,roles:witnessRoles,temporaryRoleOids,readback:true});
 const upwardTransferSql=renderProductionUpwardTransfer({adminOid:id.adminOid,ownerOid:id.ownerOid,ownerName:id.ownerName,databaseOid:id.databaseOid,databaseName:id.database,systemIdentifier:id.systemIdentifier,issuerOwnerOid:upwardIssuerOwner.oid,issuerLoginOid:upwardIssuerLogin.oid,channelNonce:completion.channelNonce});
 const result=archiveInputMaterial(input,nonce);
 const bind=(sql,required=true)=>serverPort===5432?sql:bindNativeTask12ArchiveEndpointSql(sql,serverPort,required);
 return Object.freeze({identityWitnessSql,readbackWitnessSql,cleanupWitnessSql:productionWitnessCleanupSql(id.adminOid,id.ownerOid),upwardTransferSql,cleanupUpwardTransferSql:renderProductionUpwardTransferCleanup(id.adminOid),beforeSql:bind(result.beforeSql),readBefore(observation){
  const found=result.readBefore(observation);return Object.freeze({...found,writerBefore:bind(found.writerBefore),writerMiddle:bind(found.writerMiddle),committedCheck:installXid=>bind(found.committedCheck(installXid),false)});
 }});
}
function parseNativeTask16Seven(inputJson,phase,nonce,stdout){
 need(arguments.length===4&&[0,1,2].includes(phase)&&hex(nonce,64),'NATIVE_INPUT');return readResult({stdout},nativeSevenInput(inputJson),phase,nonce);
}
function parseNativeTask16Fault262Seven(inputJson,phase,nonce,stdout){
 need(arguments.length===4&&[0,1,2].includes(phase)&&hex(nonce,64),'NATIVE_INPUT');
 return readResult({stdout},nativeSevenInput(inputJson,PAYMENT262_FAULT_RUNTIME_PROFILE),phase,nonce);
}
function renderNativeTask16GapSeven(inputJson,phase,nonce,priorStdout){
 need(arguments.length===4&&[0,1,2].includes(phase)&&hex(nonce,64)&&(phase===0?priorStdout===null:typeof priorStdout==='string'),'NATIVE_INPUT');
 const input=nativeSevenInput(inputJson,require('./task16-current261-competition-profile.cjs').PAYMENT261_ATTRIBUTION_GAP_RUNTIME_PROFILE),prior=phase===0?undefined:readResult({stdout:priorStdout},input,phase-1,nonce);
 const sql=render(input,phase,nonce,prior);
 // Native-only endpoint binding; the original private-runner guard stays byte-identical.
 const original="host(inet_client_addr()) IS DISTINCT FROM '127.0.0.1' OR host(inet_server_addr()) IS DISTINCT FROM '127.0.0.1' OR inet_server_port() IS DISTINCT FROM 5432";
 const parts=sql.split(original);need(parts.length>1,'NATIVE_ENDPOINT_RENDER');
 return parts.join(original.replace('5432',String(input.id.serverPort)));
}
function parseNativeTask16GapSeven(inputJson,phase,nonce,stdout){
 need(arguments.length===4&&[0,1,2].includes(phase)&&hex(nonce,64),'NATIVE_INPUT');return readResult({stdout},nativeSevenInput(inputJson,require('./task16-current261-competition-profile.cjs').PAYMENT261_ATTRIBUTION_GAP_RUNTIME_PROFILE),phase,nonce);
}
function nativeCompetitionSevenInput(text,paymentProfile=require('./task16-current261-competition-profile.cjs').PAYMENT261_COMPETITION_RUNTIME_PROFILE){
 need(typeof text==='string'&&Buffer.byteLength(text)<=512*1024,'NATIVE_INPUT');const value=JSON.parse(text);
 need(value&&Object.getPrototypeOf(value)===Object.prototype&&equal(Object.keys(value).sort(),['source','id','ordinary','runtime','observer','roleCommitXid','databaseAclAfter'].sort()),'NATIVE_INPUT');
 const {source,id,ordinary,runtime,observer}=value;
 need(id&&id.tls===true&&id.clientAddress==='127.0.0.1'&&id.serverAddress==='127.0.0.1'&&Number.isInteger(id.serverPort)&&id.serverPort>1024&&id.serverPort<=65535&&id.serverPort!==5432,'NATIVE_INPUT');
 need(source&&id&&ordinary&&runtime&&observer&&id.ownerOid==='10'&&oid(id.databaseOid)&&oid(id.namespaceOid)&&xid(id.systemIdentifier)&&/^jg_task01_[a-f0-9]{32}$/u.test(id.database)&&
  /^jg_fixture_app_[a-f0-9]{24}$/u.test(ordinary.name)&&oid(ordinary.oid)&&ordinary.limit===0&&ordinary.password==='absent'&&
  runtime.name==='jg_task01_runtime'&&observer.name==='jg_task01_observer'&&[runtime,observer].every(r=>oid(r.oid)&&r.limit===(r===runtime?2:1)&&r.login===true&&r.password==='scram')&&
  new Set(['10',ordinary.oid,runtime.oid,observer.oid]).size===4,'NATIVE_INPUT');
 need(xid(value.roleCommitXid)&&Array.isArray(value.databaseAclAfter)&&value.databaseAclAfter.length>=1&&value.databaseAclAfter.length<=4,'NATIVE_INPUT');
 return {...value,roleCompletion:{commitXid:value.roleCommitXid,databaseAcl:{after:value.databaseAclAfter}},competition:true,paymentProfile,material:material(source,false,paymentProfile)};
}
function renderNativeTask16CompetitionSeven(inputJson,phase,nonce,priorStdout){
 need(arguments.length===4&&[0,1,2].includes(phase)&&hex(nonce,64)&&(phase===0?priorStdout===null:typeof priorStdout==='string'),'NATIVE_INPUT');
 const input=nativeCompetitionSevenInput(inputJson),prior=phase===0?undefined:readResult({stdout:priorStdout},input,phase-1,nonce);
 const sql=render(input,phase,nonce,prior);
 // Native-only endpoint binding; the original private-runner guard stays byte-identical.
 const original="host(inet_client_addr()) IS DISTINCT FROM '127.0.0.1' OR host(inet_server_addr()) IS DISTINCT FROM '127.0.0.1' OR inet_server_port() IS DISTINCT FROM 5432";
 const parts=sql.split(original);need(parts.length>1,'NATIVE_ENDPOINT_RENDER');
 return parts.join(original.replace('5432',String(input.id.serverPort)));
}
function parseNativeTask16CompetitionSeven(inputJson,phase,nonce,stdout){
 need(arguments.length===4&&[0,1,2].includes(phase)&&hex(nonce,64),'NATIVE_INPUT');return readResult({stdout},nativeCompetitionSevenInput(inputJson),phase,nonce);
}
function renderNativeTask16CashSeven(inputJson,phase,nonce,priorStdout){
 need(arguments.length===4&&[0,1,2].includes(phase)&&hex(nonce,64)&&(phase===0?priorStdout===null:typeof priorStdout==='string'),'NATIVE_INPUT');
 const input=nativeCompetitionSevenInput(inputJson,require('./task16-current261-competition-profile.cjs').PAYMENT261_CASH_RUNTIME_PROFILE),prior=phase===0?undefined:readResult({stdout:priorStdout},input,phase-1,nonce);
 const sql=render(input,phase,nonce,prior);
 // Native-only endpoint binding; the original private-runner guard stays byte-identical.
 const original="host(inet_client_addr()) IS DISTINCT FROM '127.0.0.1' OR host(inet_server_addr()) IS DISTINCT FROM '127.0.0.1' OR inet_server_port() IS DISTINCT FROM 5432";
 const parts=sql.split(original);need(parts.length>1,'NATIVE_ENDPOINT_RENDER');
 return parts.join(original.replace('5432',String(input.id.serverPort)));
}
function parseNativeTask16CashSeven(inputJson,phase,nonce,stdout){
 need(arguments.length===4&&[0,1,2].includes(phase)&&hex(nonce,64),'NATIVE_INPUT');return readResult({stdout},nativeCompetitionSevenInput(inputJson,require('./task16-current261-competition-profile.cjs').PAYMENT261_CASH_RUNTIME_PROFILE),phase,nonce);
}
function renderNativeTask16VoucherSeven(inputJson,phase,nonce,priorStdout){
 need(arguments.length===4&&[0,1,2].includes(phase)&&hex(nonce,64)&&(phase===0?priorStdout===null:typeof priorStdout==='string'),'NATIVE_INPUT');
 const input=nativeCompetitionSevenInput(inputJson,require('./task16-current261-competition-profile.cjs').PAYMENT261_VOUCHER_RUNTIME_PROFILE),prior=phase===0?undefined:readResult({stdout:priorStdout},input,phase-1,nonce);
 const sql=render(input,phase,nonce,prior);
 // Native-only endpoint binding; the original private-runner guard stays byte-identical.
 const original="host(inet_client_addr()) IS DISTINCT FROM '127.0.0.1' OR host(inet_server_addr()) IS DISTINCT FROM '127.0.0.1' OR inet_server_port() IS DISTINCT FROM 5432";
 const parts=sql.split(original);need(parts.length>1,'NATIVE_ENDPOINT_RENDER');
 return parts.join(original.replace('5432',String(input.id.serverPort)));
}
function parseNativeTask16VoucherSeven(inputJson,phase,nonce,stdout){
 need(arguments.length===4&&[0,1,2].includes(phase)&&hex(nonce,64),'NATIVE_INPUT');return readResult({stdout},nativeCompetitionSevenInput(inputJson,require('./task16-current261-competition-profile.cjs').PAYMENT261_VOUCHER_RUNTIME_PROFILE),phase,nonce);
}
function renderNativeTask16VoucherSevenPreimage(inputJson,nonce,committedStdout){
 need(arguments.length===3&&hex(nonce,64),'NATIVE_INPUT');
 const input=nativeCompetitionSevenInput(inputJson,require('./task16-current261-competition-profile.cjs').PAYMENT261_VOUCHER_RUNTIME_PROFILE);
 const committed=readResult({stdout:committedStdout},input,2,nonce);
 return voucherSevenPreimageSql(input,committed.catalogSha256);
}
function renderNativeTask16RevocationSeven(inputJson,phase,nonce,priorStdout){
 need(arguments.length===4&&[0,1,2].includes(phase)&&hex(nonce,64)&&(phase===0?priorStdout===null:typeof priorStdout==='string'),'NATIVE_INPUT');
 const input=nativeCompetitionSevenInput(inputJson,require('./task16-current261-competition-profile.cjs').PAYMENT261_VOUCHER_REVOCATION_RUNTIME_PROFILE),prior=phase===0?undefined:readResult({stdout:priorStdout},input,phase-1,nonce);
 const sql=render(input,phase,nonce,prior);
 // Native-only endpoint binding; the original private-runner guard stays byte-identical.
 const original="host(inet_client_addr()) IS DISTINCT FROM '127.0.0.1' OR host(inet_server_addr()) IS DISTINCT FROM '127.0.0.1' OR inet_server_port() IS DISTINCT FROM 5432";
 const parts=sql.split(original);need(parts.length>1,'NATIVE_ENDPOINT_RENDER');
 return parts.join(original.replace('5432',String(input.id.serverPort)));
}
function parseNativeTask16RevocationSeven(inputJson,phase,nonce,stdout){
 need(arguments.length===4&&[0,1,2].includes(phase)&&hex(nonce,64),'NATIVE_INPUT');return readResult({stdout},nativeCompetitionSevenInput(inputJson,require('./task16-current261-competition-profile.cjs').PAYMENT261_VOUCHER_REVOCATION_RUNTIME_PROFILE),phase,nonce);
}
function renderNativeTask16RevocationSevenPreimage(inputJson,nonce,committedStdout){
 need(arguments.length===3&&hex(nonce,64),'NATIVE_INPUT');
 const input=nativeCompetitionSevenInput(inputJson,require('./task16-current261-competition-profile.cjs').PAYMENT261_VOUCHER_REVOCATION_RUNTIME_PROFILE);
 const committed=readResult({stdout:committedStdout},input,2,nonce);
 return voucherSevenPreimageSql(input,committed.catalogSha256);
}
module.exports=Object.freeze({createProductionArchiveSevenMaterial,renderNativeTask16Fault262Seven,parseNativeTask16Fault262Seven,renderNativeTask16RevocationSeven,parseNativeTask16RevocationSeven,renderNativeTask16RevocationSevenPreimage,renderNativeTask16CashSeven,parseNativeTask16CashSeven,renderNativeTask16VoucherSeven,parseNativeTask16VoucherSeven,renderNativeTask16VoucherSevenPreimage,bindNativeTask12ArchiveEndpointSql,createNativeTask12ArchiveSevenMaterial,renderNativeTask16GapSeven,parseNativeTask16GapSeven,renderNativeTask16CompetitionSeven,parseNativeTask16CompetitionSeven,renderNativeTask16Seven,parseNativeTask16Seven,installCurrent259SevenFragments,claimCurrent259SevenInstallation,archiveSevenMaterial,archiveSevenAuthOnlyDiagnosticMaterial,
 claimCurrent259VoucherSevenInstallation,describeCurrent259SevenFailure,describeCurrent259SevenPrestateCommandFailure,describeCurrent259SevenPrestateReadbackFailure});
