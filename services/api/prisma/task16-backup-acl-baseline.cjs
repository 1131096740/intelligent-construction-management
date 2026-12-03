'use strict';
// Backup restore is isolated and read-only with respect to production. The
// resulting in-process proof cannot be reconstructed from a JSON file.
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),{spawnSync}=require('node:child_process'),{createHash,randomBytes}=require('node:crypto');
const IMAGE='sha256:3950ad7c3148ca2175ef1b6c36c9efbf78957ae8fbe8b3a5d7c35af50500382f';
const TARGET_IMAGE='sha256:bd3b83cb7f3beb13a152c1dfe5e1b91a6d66e612a6bec2ffc790cf18de62706d';
const proofs=new WeakSet(),targets=new WeakMap(),syntheticRecovery=new WeakMap(),recoveryTokens=new WeakMap(),recoverySessions=new WeakMap(),syntheticReaders=new WeakMap(),issue413Catalogs=new WeakMap(),issue413Expense=new WeakMap(),issue413B7=new WeakMap(),issue413History=new WeakMap(),issue413HistoryStages=new WeakMap(),sha=b=>createHash('sha256').update(b).digest('hex');
const frozenTailBaselines=new WeakMap();
const voucherShardTargets=new WeakMap(),voucherShardSources=new WeakMap();
const voucherShardRecoveries=new WeakMap();
// The frozen restore path is private to the fixed child process below. Its
// output is an observation, never a transferable production capability.
const frozenRestoreInvocation=Object.freeze({});
const need=(v,code)=>{if(!v)throw Error('TASK16_BACKUP_ACL_'+code);};
const lit=s=>"'"+s.replaceAll("'","''")+"'",ident=s=>'"'+s.replaceAll('"','""')+'"';
const freeze=v=>{if(v&&typeof v==='object'){Object.values(v).forEach(freeze);Object.freeze(v);}return v;};
function readPrivate(file,expected){
 need(typeof file==='string'&&path.isAbsolute(file)&&typeof expected==='string'&&/^[a-f0-9]{64}$/u.test(expected),'INPUT');
 const fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);
 try{const a=fs.fstatSync(fd);need(a.isFile()&&a.uid===process.getuid()&&(a.mode&0o077)===0&&a.nlink===1&&a.size<=100*1024*1024,'FILE');
  const bytes=fs.readFileSync(fd),b=fs.fstatSync(fd);need(a.dev===b.dev&&a.ino===b.ino&&a.size===b.size&&a.mtimeMs===b.mtimeMs&&a.ctimeMs===b.ctimeMs&&sha(bytes)===expected,'DIGEST');return bytes;
 }finally{fs.closeSync(fd);}
}
function synthetic197Locks(check=need){
  const locks={ApprovalInstance:'updatedAt',CompanyEntity:'updatedAt',Contract:'updatedAt',ContractSealTask:'updatedAt',ContractVersion:'updatedAt',FileObject:'createdAt',Project:'updatedAt',ProjectParticipatingCompany:'updatedAt'};
  const matrix=JSON.parse(fs.readFileSync(path.join(__dirname,'local-staged-migration-qualification.json'),'utf8'));
  check(JSON.stringify(matrix.lock_columns)===JSON.stringify(locks),'LOCK_SOURCE');
  return locks;
}
function finishSynthetic197Owner(run,owner,admin,ownerName,locks,check=need){
  check(['jg_fixture_owner','jg_task01_owner'].includes(ownerName),'INPUT');
  // Existing runtime ACL preimage from configure-operating-ledger-runtime-role.sh.
  run(owner,Buffer.from(`GRANT USAGE ON SCHEMA public TO jg_fixture_runtime;
    GRANT SELECT ON ALL TABLES IN SCHEMA public TO jg_fixture_runtime;
    ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT ON TABLES TO jg_fixture_runtime;
    REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public."OperatingFact", public."OperatingImpactEntry" FROM jg_fixture_runtime;
    GRANT EXECUTE ON FUNCTION public."appendOperatingFactThroughService"(public."OperatingLedgerFactWritePayload",text,text), public."appendOperatingImpactThroughService"(public."OperatingLedgerImpactWritePayload",text,text) TO jg_fixture_runtime;
    DO $fixture$ BEGIN IF to_regprocedure('public."serializeProjectParticipatingCompanyMutation"(text)') IS NOT NULL THEN
      GRANT EXECUTE ON FUNCTION public."serializeProjectParticipatingCompanyMutation"(text) TO jg_fixture_runtime;
      REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public."ProjectParticipatingCompanyMutationFence" FROM jg_fixture_runtime;
    END IF; END $fixture$;
    REVOKE ALL ON FUNCTION public."authorizeOperatingLedgerWrite"(text,text),public."assertOperatingLedgerWriteContext"(text) FROM jg_fixture_runtime;
    REVOKE ALL ON public."OperatingLedgerWriteSecret",public."OperatingLedgerWriteContext" FROM jg_fixture_runtime;
    DO $fixture$ BEGIN IF to_regclass('public.jg_expense_public_cash_voucher_witness') IS NOT NULL THEN REVOKE ALL ON public.jg_expense_public_cash_voucher_witness FROM jg_fixture_runtime; END IF; END $fixture$;`));
  // Match the original 204 qualification fixture's column-only lock access.
  for(const [table,column] of Object.entries(locks))run(owner,Buffer.from(`GRANT UPDATE ("${column}") ON public."${table}" TO jg_fixture_runtime;`));
  const lockPairs=Object.entries(locks).map(([table,column])=>`('${table}','${column}')`).join(',');
  const lockCheck=`WITH expected(rel,col) AS (VALUES ${lockPairs}), actual AS (
    SELECT c.relname::text AS rel,a.attname::text AS col FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
    JOIN pg_attribute a ON a.attrelid=c.oid AND a.attnum>0 AND NOT a.attisdropped
    WHERE n.nspname='public' AND c.relname IN (SELECT rel FROM expected)
     AND has_column_privilege('jg_fixture_runtime',c.oid,a.attnum,'UPDATE'))
    SELECT NOT EXISTS ((SELECT * FROM expected EXCEPT SELECT * FROM actual) UNION ALL (SELECT * FROM actual EXCEPT SELECT * FROM expected))
     AND NOT EXISTS (SELECT FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace JOIN pg_attribute a ON a.attrelid=c.oid AND a.attnum>0 AND NOT a.attisdropped WHERE n.nspname='public' AND c.relname IN (SELECT rel FROM expected) AND (has_column_privilege('jg_fixture_runtime',c.oid,a.attnum,'INSERT') OR has_column_privilege('jg_fixture_runtime',c.oid,a.attnum,'UPDATE WITH GRANT OPTION')))
     AND NOT EXISTS (SELECT FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public'
      AND c.relname IN (SELECT rel FROM expected) AND (has_table_privilege('jg_fixture_runtime',c.oid,'INSERT')
       OR has_table_privilege('jg_fixture_runtime',c.oid,'UPDATE') OR has_table_privilege('jg_fixture_runtime',c.oid,'DELETE')
       OR has_table_privilege('jg_fixture_runtime',c.oid,'TRUNCATE')));`;
  check(run(admin,Buffer.from(lockCheck)).toString().trim()==='t','LOCK_ACL');
  check(run(admin,Buffer.from("SELECT rolcanlogin AND rolconnlimit=0 FROM pg_roles WHERE rolname='jg_fixture_runtime';")).toString().trim()==='t','STOPPED_APP');
  run(admin,Buffer.from(`ALTER ROLE ${ownerName} NOSUPERUSER;`));
  check(run(admin,Buffer.from(`SELECT rolcanlogin AND NOT rolinherit AND NOT rolsuper AND NOT rolcreaterole AND NOT rolcreatedb AND NOT rolreplication AND NOT rolbypassrls FROM pg_roles WHERE rolname='${ownerName}';`)).toString().trim()==='t','OWNER');
}
const syntheticFixture=(()=>{
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {spawnSync}=require('node:child_process'),{createHash}=require('node:crypto');
const {assertReleaseSource}=require('./task16-frozen-prefix203.cjs');
const IMAGE='sha256:bd3b83cb7f3beb13a152c1dfe5e1b91a6d66e612a6bec2ffc790cf18de62706d';
const proofs=new WeakMap();
const root=path.resolve(__dirname,'../../..'),hash=b=>createHash('sha256').update(b).digest('hex');
const need=(v,c)=>{if(!v)throw Error('SYNTHETIC_197_'+c);};
async function createSynthetic197({source,outputDir,image=IMAGE,expenseLane,expenseMode,paymentValid=false}) {
  assertReleaseSource(source);
  need(expenseLane===undefined?expenseMode===undefined:['execution','finance','receipt'].includes(expenseLane)&&['app','valid','recovery'].includes(expenseMode??'valid')&&(expenseMode!=='recovery'||expenseLane!=='receipt'),'INPUT');
  need(typeof paymentValid==='boolean'&&(!paymentValid||expenseLane===undefined),'INPUT');
  need(path.isAbsolute(outputDir)&&fs.statSync(outputDir).isDirectory()&&(fs.statSync(outputDir).mode&0o077)===0,'OUTPUT');
  need(/^sha256:[a-f0-9]{64}$/u.test(image),'IMAGE');
  const rows=source.profile.ledger.slice(0,197);need(rows.length===197,'SOURCE');
  const locks=synthetic197Locks(need);
  let retained,recoveryModule,recovery;
  if(expenseMode==='recovery'){
    const pins={execution:'1af16f07d094ec18f85025c1b5c15352ff48e2e3fffa1735b32d9acd2f6aa224',finance:'132f52f374dd40b62bc737beef5d68866fbd5b61bd00ac026397fb1e5f6f706c'};
    const file=path.join(root,'.github/task12-install-290/expense/recovery',`task12-expense-${expenseLane}-recovery.cjs`);
    need(hash(fs.readFileSync(file))===pins[expenseLane],'RECOVERY_SOURCE');recoveryModule=require(file);
  }
  if(expenseLane&&(expenseMode??'valid')==='valid'){
    const files={execution:['task12-expense-execution-retained-valid.json','6628e9cd7512d80a1c078f9d816a6e6397a0c54c8bfeca11f291cb6d54b9cce4'],finance:['task12-expense-finance-retained-valid.json','7bd2f78236db2c38d0e7a616f1569f45bf6907daaa772c7a9d85a11ef6c4ce42'],receipt:['task12-expense-receipt-retained-seed.json','19a02261145cce67ef8250e89020e1aa55b1015f30d19d7e97c3acb979a761b8']};
    const [name,digest]=files[expenseLane],bytes=fs.readFileSync(path.join(root,'.github/task12-install-290/expense/valid',name));need(hash(bytes)===digest,'RETAINED_SOURCE');
    const material=JSON.parse(bytes.toString('utf8'));
    if(expenseLane==='execution'){
      need(material.prefix===110&&JSON.stringify(rows[109])===JSON.stringify({...material.preceding,finished:true,rolledBack:false})&&JSON.stringify(rows[110])===JSON.stringify({...material.target,finished:true,rolledBack:false}),'RETAINED_SOURCE');
      retained={prefix:110,seed:material.seed,readback:material.readback,expected:material.expected};
    }else if(expenseLane==='finance'){
      need(material.prefix===111&&rows[110].name==='20260728140000_project_expense_execution_idempotency'&&rows[110].sha256==='b18cb2fe11c734bf144bff12181c4179a0c30089cd517361f53c601bce9cd7fe'&&rows[111].name==='20260728150000_project_expense_finance_idempotency'&&rows[111].sha256==='3455616a471743268c4bf0ab7ef7ce06ba57d880d5033f90dcd4c25f0d2fe7e5'&&hash(material.seed)===material.seedSha256&&hash(material.readback)===material.readbackSha256&&material.expected==='1|1|400','RETAINED_SOURCE');
      retained={prefix:111,seed:material.seed,readback:material.readback,expected:material.expected};
    }else{
      need(rows[112].name==='20260728160000_project_expense_receipt_confirmation'&&rows[112].sha256==='96c4e08921d9bca2e67fe3b2695ce2d7243865c00c66de1b22a48aec83ad7875'&&typeof material==='string'&&hash(material)==='e1fb6f43ae3f784aef2902cb9902f80966f1a5a069bdc7675667423e8743d9ee','RETAINED_SOURCE');
      retained={prefix:112,seed:material,readback:`SELECT COALESCE("receiptConfirmationIdempotencyKey", '<NULL>') FROM "ProjectExpenseRequest" WHERE "id"='receipt_valid_request';`,expected:'<NULL>'};
    }
    need(typeof retained.seed==='string'&&typeof retained.readback==='string'&&typeof retained.expected==='string','RETAINED_SOURCE');
  }
  let paymentMaterial,paymentChecks;
  if(paymentValid){
    const dir=path.join(root,'.github/task12-install-290/payment'),moduleFile=path.join(dir,'retained-payment.cjs'),dataFile=path.join(dir,'retained-payment.json');
    need(hash(fs.readFileSync(moduleFile))==='92a57c8f027e9d21b9919466bba267d5e051a41fb14f84a9c405099f811f431c','RETAINED_SOURCE');
    need(hash(fs.readFileSync(dataFile))==='65abe64ccd8d0d3f2a169d783317930514a5200855c0f8a92d5d540dfe1a6d80','RETAINED_SOURCE');
    need(rows[109].name==='20260728139000_payment_execution_idempotency'&&rows[109].sha256==='e95d42ff64463872ab135552f64450b81d83a63cde1d900cbc5644fa54841522','RETAINED_SOURCE');
    const original=require(moduleFile);paymentMaterial=original.load(dataFile);paymentChecks=original.verifyFacts;
    retained={prefix:109,seed:paymentMaterial.cases[0].sql};
  }
  const stage=fs.mkdtempSync(path.join(os.tmpdir(),'jg-synthetic197-'));fs.chmodSync(stage,0o755);
  const env={PATH:'/usr/local/bin:/usr/bin:/bin',LANG:'C',LC_ALL:'C'};
  const docker=['/usr/local/bin/docker','/usr/bin/docker'].find(p=>fs.existsSync(p));need(docker,'DOCKER');
  const run=(args,input,timeout=180000)=>{const p=spawnSync(docker,args,{input,env,timeout,maxBuffer:100*1024*1024});need(!p.error&&p.status===0,'ISOLATED_COMMAND');return p.stdout;};
  let cid,retainedProof;
  try {
    fs.mkdirSync(path.join(stage,'migrations'),{mode:0o755});
    fs.copyFileSync(path.join(__dirname,'schema.prisma'),path.join(stage,'schema.prisma'));
    for(const row of rows){
      need(/^\d{14}_[a-z0-9_]+$/u.test(row.name),'SOURCE');
      const bytes=fs.readFileSync(path.join(__dirname,'migrations',row.name,'migration.sql'));
      need(hash(bytes)===row.sha256,'SOURCE');const dest=path.join(stage,'migrations',row.name);
      fs.mkdirSync(dest,{mode:0o755});fs.writeFileSync(path.join(dest,'migration.sql'),bytes,{mode:0o644,flag:'wx'});
    }
    const recoveryPrefix=expenseMode==='recovery'?(expenseLane==='execution'?110:111):null;
    if(retained||recoveryPrefix)for(const count of retained?[retained.prefix,retained.prefix+1]:[recoveryPrefix,recoveryPrefix+1]){
      const prefix=path.join(stage,'prefix-'+count);fs.mkdirSync(prefix,{mode:0o755});fs.mkdirSync(path.join(prefix,'migrations'),{mode:0o755});
      fs.copyFileSync(path.join(stage,'schema.prisma'),path.join(prefix,'schema.prisma'));
      for(const row of rows.slice(0,count)){const dest=path.join(prefix,'migrations',row.name);fs.mkdirSync(dest,{mode:0o755});fs.copyFileSync(path.join(stage,'migrations',row.name,'migration.sql'),path.join(dest,'migration.sql'));}
    }
    need(run(['image','inspect',image,'--format','{{.Id}}']).toString().trim()===image,'IMAGE');
    if(image!==IMAGE) need(run(['image','inspect',image,'--format','{{index .Config.Labels "org.jiangkong.contract-finance.source-sha"}}']).toString().trim()===source.candidateSha,'IMAGE_SOURCE');
    cid=run(['run','-d','--rm','--platform','linux/amd64','--network','none','--read-only','--cap-drop','ALL','--security-opt','no-new-privileges','--user','999:999','--tmpfs','/tmp:rw,nosuid,nodev,size=2g,mode=1777,uid=999,gid=999','--entrypoint','sleep',image,'1800']).toString().trim();
    need(/^[a-f0-9]{64}$/u.test(cid),'CONTAINER');
    run(['exec',cid,'bash','-c',"mkdir -m 700 /tmp/pgdata && /usr/lib/postgresql/16/bin/initdb -D /tmp/pgdata -U postgres --auth=trust >/dev/null && openssl req -x509 -newkey rsa:2048 -nodes -days 1 -subj /CN=localhost -addext 'subjectAltName=DNS:localhost,IP:127.0.0.1' -keyout /tmp/pgdata/server.key -out /tmp/pgdata/server.crt >/dev/null 2>&1 && chmod 600 /tmp/pgdata/server.key && /usr/lib/postgresql/16/bin/pg_ctl -D /tmp/pgdata -l /tmp/pgdata/log -o '-c listen_addresses=127.0.0.1 -c unix_socket_directories=/tmp -c ssl=on' start >/dev/null"]);
    const initialGlobals='CREATE ROLE postgres;\nCREATE ROLE jg_fixture_owner LOGIN NOINHERIT;\nCREATE ROLE jg_fixture_runtime LOGIN NOINHERIT CONNECTION LIMIT 0;\n';
    const psql=['exec','-i','-e','PGSSLMODE=require',cid,'psql','-X','-qAt','-v','ON_ERROR_STOP=1','-h','127.0.0.1','-U','postgres','-d','postgres'];
    run(psql,Buffer.from(initialGlobals.replace('CREATE ROLE postgres;\n','')+'CREATE DATABASE rehearsal OWNER jg_fixture_owner;\nALTER ROLE jg_fixture_owner SUPERUSER;\n'));
    run(['exec',cid,'mkdir','-m','755','/tmp/migrations']);
    const tar=spawnSync('/usr/bin/tar',['-cf','-','-C',stage,'.'],{env,timeout:60000,maxBuffer:64*1024*1024});need(!tar.error&&tar.status===0,'ARCHIVE');
    run(['exec','-i',cid,'tar','-xf','-','-C','/tmp/migrations'],tar.stdout);
    const prisma='/qualification/source/node_modules/.pnpm/prisma@5.22.0/node_modules/prisma/build/index.js';
    const engine='/qualification/source/node_modules/.pnpm/@prisma+engines@5.22.0/node_modules/@prisma/engines/schema-engine-debian-openssl-3.0.x';
    const deploy=schema=>run(['exec','-e','DATABASE_URL=postgresql://jg_fixture_owner@127.0.0.1/rehearsal?sslmode=require','-e','PRISMA_SCHEMA_ENGINE_BINARY='+engine,'-e','CHECKPOINT_DISABLE=1','-e','PRISMA_HIDE_UPDATE_MESSAGE=1',cid,'node',prisma,'migrate','deploy','--schema',schema],undefined,1800000);
    const query="SELECT coalesce(json_agg(json_build_object('name',migration_name,'sha256',checksum,'finished',finished_at IS NOT NULL,'rolledBack',rolled_back_at IS NOT NULL) ORDER BY migration_name COLLATE \"C\",started_at,id),'[]'::json) FROM public._prisma_migrations;";
    const admin=[...psql.slice(0,-1),'rehearsal'],owner=[...admin];owner[owner.indexOf('-U')+1]='jg_fixture_owner';
    const identitySql="SELECT json_build_object('databaseOid',d.oid::text,'ownerOid',d.datdba::text,'systemIdentifier',(SELECT system_identifier::text FROM pg_control_system()),'started',extract(epoch from pg_postmaster_start_time())::numeric::text) FROM pg_database d WHERE datname=current_database();";
    const readIdentity=()=>JSON.parse(run(admin,Buffer.from(identitySql)).toString()),readLedger=()=>JSON.parse(run(admin,Buffer.from(query)).toString());
    const initial=readIdentity(),check=count=>{const expected=recovery?recoveryModule.expectedLedger(rows,count):rows.slice(0,count);need(JSON.stringify(readIdentity())===JSON.stringify(initial)&&JSON.stringify(readLedger())===JSON.stringify(expected),'RETAINED_IDENTITY');
      need(run(owner,Buffer.from("SELECT (current_user=session_user AND current_user='jg_fixture_owner' AND EXISTS(SELECT FROM pg_stat_ssl WHERE pid=pg_backend_pid() AND ssl))::text;")).toString().trim()==='true','RETAINED_IDENTITY');};
    if(recoveryModule){
      // Match the original failure observer's fixed PostgreSQL marker format.
      run(admin,Buffer.from("ALTER SYSTEM SET log_line_prefix = 'NATIVE_TASK16 [%p] %e ';"));
      run(admin,Buffer.from("ALTER SYSTEM SET log_error_verbosity = 'verbose';"));
      run(admin,Buffer.from('SELECT pg_reload_conf();'));
      const schema=`/tmp/migrations/prefix-${recoveryPrefix+1}/schema.prisma`;
      const command=(args,input)=>spawnSync(docker,args,{input,env,timeout:1800000,maxBuffer:16*1024*1024});
      const runPrisma=(operation,args)=>command(['exec','-e','DATABASE_URL=postgresql://jg_fixture_owner@127.0.0.1/rehearsal?sslmode=require','-e','PRISMA_SCHEMA_ENGINE_BINARY='+engine,'-e','CHECKPOINT_DISABLE=1','-e','PRISMA_HIDE_UPDATE_MESSAGE=1',cid,'node',prisma,'migrate',operation,...args]);
      const sql=async query=>({stdout:run(owner,Buffer.from(query)).toString()});
      const inspect='__SYNTHETIC_RECOVERY_IDENTITY_AND_LEDGER__';
      const jsonSql=async query=>query===inspect?{...readIdentity(),ledger:readLedger()}:JSON.parse((await sql(query)).stdout);
      const deployStage=async(count,_target,allowFailure=false)=>{
        need([recoveryPrefix,recoveryPrefix+1].includes(count),'RECOVERY_SCOPE');
        const before=run(['exec',cid,'cat','/tmp/pgdata/log']).toString();
        const result=runPrisma('deploy',['--schema',`/tmp/migrations/prefix-${count}/schema.prisma`]);
        need(!result.error&&Number.isInteger(result.status),'RECOVERY_COMMAND');
        if(!allowFailure){need(result.status===0,'RECOVERY_COMMAND');return;}
        need(result.status!==0,'RECOVERY_FAILURE_EXPECTED');
        const stdout=String(result.stdout??''),stderr=String(result.stderr??''),after=run(['exec',cid,'cat','/tmp/pgdata/log']).toString();
        need(after.startsWith(before),'RECOVERY_LOG');
        return {prismaCode:(stdout+'\n'+stderr).match(/\bP[0-9]{4}\b/u)?.[0],markerInPrismaStdout:stdout.includes('project_expense_'+expenseLane+'_audit_missing'),markerInPrismaStderr:stderr.includes('project_expense_'+expenseLane+'_audit_missing'),markerInPostgres:recoveryModule.hasPostgresMarker(after.slice(before.length))};
      };
      const resolve=async name=>{need(name===rows[recoveryPrefix].name,'RECOVERY_SCOPE');const result=runPrisma('resolve',['--rolled-back',name,'--schema',schema]);need(!result.error&&result.status===0,'RECOVERY_RESOLVE');};
      recovery=await recoveryModule.recover({ledger:rows,deploy:deployStage,resolve,sql,jsonSql,inspect,enter:()=>{},identity:row=>({databaseOid:row.databaseOid,ownerOid:row.ownerOid,systemIdentifier:row.systemIdentifier,started:row.started})});
      need(recovery?.receipt?.expectedFailure===true&&recovery.receipt.PrismaResolve===true,'RECOVERY_PROOF');check(recoveryPrefix+1);
    }
    if(retained){
      deploy(`/tmp/migrations/prefix-${retained.prefix}/schema.prisma`);check(retained.prefix);
      run(owner,Buffer.from(retained.seed));check(retained.prefix);
      deploy(`/tmp/migrations/prefix-${retained.prefix+1}/schema.prisma`);check(retained.prefix+1);
      if(paymentValid)await paymentChecks(paymentMaterial,async sql=>({stdout:run(owner,Buffer.from(sql)).toString()}));
      else need(run(owner,Buffer.from(retained.readback)).toString().trim()===retained.expected,'RETAINED_READBACK');
      if(expenseLane==='finance')need(run(owner,Buffer.from(`SELECT status::text FROM public."ProjectExpenseRequest" WHERE id='finance_valid_request';`)).toString().trim()==='payment_blocked','RETAINED_READBACK');
    }
    deploy('/tmp/migrations/schema.prisma');
    const actual=readLedger();
    need(JSON.stringify(actual)===JSON.stringify(recovery?recoveryModule.expectedLedger(rows,197):rows),'LEDGER');
    if(recovery){check(197);await recovery.verify();}
    if(retained){check(197);if(paymentValid)await paymentChecks(paymentMaterial,async sql=>({stdout:run(owner,Buffer.from(sql)).toString()}));else need(run(owner,Buffer.from(retained.readback)).toString().trim()===retained.expected,'RETAINED_READBACK');}
    finishSynthetic197Owner(run,owner,admin,'jg_fixture_owner',locks,need);
    // Include the exact roles and memberships created by the fixed 197
    // synthetic migrations; their object ownership and ACLs are in the dump.
    const globals=run(['exec','-e','PGSSLMODE=require',cid,'pg_dumpall','-h','127.0.0.1','-U','postgres','--roles-only','--no-role-passwords'],undefined,300000);
    need(globals.toString('utf8').split('\n').filter(x=>x==='CREATE ROLE postgres;').length===1&&!/\bPASSWORD\b/iu.test(globals.toString('utf8')),'ROLES');
    const dump=run(['exec','-e','PGSSLMODE=require',cid,'pg_dump','-h','127.0.0.1','-U','postgres','-Fc','-d','rehearsal'],undefined,300000);
    const catalog=Buffer.from(JSON.stringify({runtime:'jg_fixture_runtime',owner:'jg_fixture_owner',runtimeExists:true,apiExists:true,apiRole:'jg_fixture_runtime'}));
    const values={dump,globals:Buffer.from(globals),catalog};const output={scope:'SYNTHETIC_TEST_ONLY'};
    for(const [key,bytes] of Object.entries(values)){const file=path.join(outputDir,`synthetic197-${key}`);fs.writeFileSync(file,bytes,{flag:'wx',mode:0o600});output[key+'Path']=file;output[key+'Sha256']=hash(bytes);}
    const syntheticProof=Object.freeze({});proofs.set(syntheticProof,{image,sourceSha:source.candidateSha,dumpSha256:output.dumpSha256,globalsSha256:output.globalsSha256,catalogSha256:output.catalogSha256,...(expenseLane||paymentValid?{...(expenseLane?{expenseLane,expenseMode:expenseMode??'valid'}:{paymentValid:true}),cid,docker,env,initial,...(recovery?{recovery,recoveryRows:JSON.parse(JSON.stringify(rows))}: {})}: {})});
    if(expenseLane||paymentValid)retainedProof=syntheticProof;
    return Object.freeze({...output,syntheticProof});
  } finally {
    try { if(cid&&!retainedProof)run(['stop',cid],undefined,30000); }
    finally { try{fs.rmSync(stage,{recursive:true,force:true});}catch(e){if(cid&&retainedProof)run(['stop',cid],undefined,30000);throw e;} }
  }
}
function inspectSynthetic197(proof,{dumpSha256,globalsSha256,catalogSha256,sourceSha}){
  const record=proofs.get(proof);need(record&&record.dumpSha256===dumpSha256&&record.globalsSha256===globalsSha256&&record.catalogSha256===catalogSha256&&record.sourceSha===sourceSha,'PROOF');const {cid,docker,env,initial,recovery,recoveryRows,...publicRecord}=record;return Object.freeze(publicRecord);
}
function takeTarget(proof){const record=proofs.get(proof);need(record&&(record.expenseLane||record.paymentValid)&&record.cid,'PROOF');const {cid,docker,env,image,initial,recovery,recoveryRows}=record;delete record.cid;return {cid,docker,env,image,initial,recovery,recoveryRows};}
function closeUnclaimed(proof){const record=proofs.get(proof);if(!record?.cid)return;const p=spawnSync(record.docker,['stop',record.cid],{env:record.env,timeout:30000});need(!p.error&&p.status===0,'CLEANUP_UNKNOWN');delete record.cid;}
return Object.freeze({createSynthetic197,inspectSynthetic197,takeTarget,closeUnclaimed});
})();
function createSynthetic197(args){return syntheticFixture.createSynthetic197(args);}
function inspectSynthetic197(proof,tuple){return syntheticFixture.inspectSynthetic197(proof,tuple);}
function closeSynthetic197(proof){return syntheticFixture.closeUnclaimed(proof);}
function frozenAclSnapshotSql(runtime){
 return `SELECT set_config('jg.runtime',${lit(runtime)},false);
 WITH direct AS (SELECT c.oid,c.relname,c.relkind,c.relowner,NULL::text AS col,a.grantor,a.privilege_type,a.is_grantable FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace CROSS JOIN LATERAL aclexplode(coalesce(c.relacl,acldefault(CASE WHEN c.relkind='S' THEN 's'::"char" ELSE 'r'::"char" END,c.relowner))) a WHERE n.nspname='public' AND a.grantee=to_regrole(current_setting('jg.runtime'))::oid
 UNION ALL SELECT c.oid,c.relname,c.relkind,c.relowner,t.attname::text,a.grantor,a.privilege_type,a.is_grantable FROM pg_attribute t JOIN pg_class c ON c.oid=t.attrelid JOIN pg_namespace n ON n.oid=c.relnamespace CROSS JOIN LATERAL aclexplode(t.attacl) a WHERE n.nspname='public' AND t.attnum>0 AND NOT t.attisdropped AND a.grantee=to_regrole(current_setting('jg.runtime'))::oid),
 effective AS (SELECT 'table' AS kind,c.relname::text AS object,c.oid::text AS oid,v.privilege,has_table_privilege(current_setting('jg.runtime'),c.oid,v.privilege||' WITH GRANT OPTION') AS grantable FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace CROSS JOIN (VALUES('SELECT'),('INSERT'),('UPDATE'),('DELETE'),('TRUNCATE'),('REFERENCES'),('TRIGGER')) v(privilege) WHERE n.nspname='public' AND c.relkind IN ('r','p','v','m','f') AND has_table_privilege(current_setting('jg.runtime'),c.oid,v.privilege)
 UNION ALL SELECT 'sequence',c.relname::text,c.oid::text,v.privilege,has_sequence_privilege(current_setting('jg.runtime'),c.oid,v.privilege||' WITH GRANT OPTION') FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace CROSS JOIN (VALUES('SELECT'),('USAGE'),('UPDATE')) v(privilege) WHERE n.nspname='public' AND c.relkind='S' AND has_sequence_privilege(current_setting('jg.runtime'),c.oid,v.privilege))
 SELECT json_build_object('runtimeOid',to_regrole(current_setting('jg.runtime'))::oid::text,
 'ownerTableDefaults',(SELECT coalesce(json_agg(DISTINCT a.privilege_type ORDER BY a.privilege_type),'[]'::json)
  FROM pg_default_acl d CROSS JOIN LATERAL aclexplode(d.defaclacl) a
  WHERE d.defaclrole=(SELECT datdba FROM pg_database WHERE datname=current_database()) AND d.defaclobjtype='r'
    AND d.defaclnamespace IN (0,to_regnamespace('public')) AND a.grantor=d.defaclrole AND NOT a.is_grantable
    AND a.grantee=to_regrole(current_setting('jg.runtime'))::oid),
 'entries',(SELECT coalesce(json_agg(json_build_object('objectOid',d.oid::text,'name',d.relname,'kind',d.relkind,'column',d.col,'ownerOid',d.relowner::text,'ownerName',o.rolname,'grantorOid',d.grantor::text,'grantorName',g.rolname,'privilege',d.privilege_type,'grantable',d.is_grantable) ORDER BY d.oid,d.col,d.privilege_type),'[]'::json) FROM direct d JOIN pg_roles o ON o.oid=d.relowner JOIN pg_roles g ON g.oid=d.grantor),
 'effectiveTablePrivileges',(SELECT coalesce(json_agg(row_to_json(e) ORDER BY e.kind,e.object,e.privilege),'[]'::json) FROM effective e),
 'effectiveColumnPrivileges',(SELECT coalesce(json_agg(json_build_object('object',c.relname::text,'column',a.attname::text,'oid',c.oid::text,'privilege',v.privilege,
  'grantable',has_column_privilege(current_setting('jg.runtime'),c.oid,a.attnum,v.privilege||' WITH GRANT OPTION')) ORDER BY c.relname,a.attnum,v.privilege),'[]'::json)
  FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace JOIN pg_attribute a ON a.attrelid=c.oid AND a.attnum>0 AND NOT a.attisdropped
  CROSS JOIN (VALUES('SELECT'),('INSERT'),('UPDATE'),('REFERENCES')) v(privilege)
  WHERE n.nspname='public' AND c.relkind IN ('r','p','v','m','f') AND has_column_privilege(current_setting('jg.runtime'),c.oid,a.attnum,v.privilege)));`;
}
function restoreNativeFrozenDatabase({root,token,dump,lines,catalog,dumpSha256,globalsSha256,catalogSha256}){
 need(process.platform==='linux'&&process.pid===1&&process.getuid()===0&&typeof root==='string'&&
  /^\/tmp\/jg-frozen-restore-[A-Za-z0-9_-]+$/u.test(root)&&fs.realpathSync(root)===root&&
  typeof token==='string'&&/^[a-f0-9]{64}$/u.test(token),'ISOLATED');
 const env={PATH:'/usr/bin:/bin',LANG:'C',LC_ALL:'C',HOME:'/work'};
 function pg(program,args,input,timeout=180000){
  const command=['--no-new-privs','--','/usr/sbin/chroot','--userspec=jg_restore:jg_restore','--groups=jg_restore',
   root,'/usr/lib/postgresql/16/bin/'+program,...args];
  const result=spawnSync('/usr/bin/setpriv',command,{input,encoding:'utf8',env,timeout,maxBuffer:16*1024*1024});
  need(!result.error&&result.status===0,'ISOLATED');return result.stdout.trim();
 }
 const cluster=token.slice(0,48);
 pg('initdb',['-D','/work/db','-U','postgres','--auth-local=trust','--auth-host=reject','--locale=C','--encoding=UTF8','--no-sync']);
 const options="-c listen_addresses='' -c unix_socket_directories=/work -c unix_socket_permissions=0700 -c port=5432 -c cluster_name="+cluster;
 pg('pg_ctl',['start','-D','/work/db','-l','/work/server.log','-w','-t','30','-o',options]);
 const stop=()=>pg('pg_ctl',['stop','-D','/work/db','-m','fast','-w','-t','30']);
 const connect=['-h','/work','-p','5432','-U','postgres'];
 const sql=(text,db='rehearsal')=>pg('psql',['-X','-w','-qAt','-v','ON_ERROR_STOP=1',...connect,'-d',db],text);
 try{
  const server=JSON.parse(sql("SELECT json_build_array(current_setting('cluster_name'),current_setting('data_directory'),inet_server_addr() IS NULL,current_setting('server_version_num')::int / 10000);",'postgres'));
  need(JSON.stringify(server)===JSON.stringify([cluster,'/work/db',true,16]),'TARGET');
  sql(lines.filter(line=>line!=='CREATE ROLE postgres;').join('\n')+'\nCREATE DATABASE rehearsal OWNER '+ident(catalog.owner)+';','postgres');
  installFrozenCrypto(catalog,sql);
  // pg_restore can finish a custom archive before Node finishes writing its stdin.
  const work=path.join(root,'work');
  const archive=path.join(work,'frozen-backup.dump');
  const {uid,gid}=fs.statSync(work);
  fs.writeFileSync(archive,dump,{flag:'wx',mode:0o600});
  try{
   fs.chownSync(archive,uid,gid);
   pg('pg_restore',[...connect,'-w','-d','rehearsal','--exit-on-error','/work/frozen-backup.dump'],undefined,300000);
  }finally{
   fs.unlinkSync(archive);
  }
  const snapshot=JSON.parse(sql(frozenAclSnapshotSql(catalog.runtime)).split('\n').at(-1));
  const baseline=freeze({...snapshot,runtimeName:catalog.runtime,databaseOwnerName:catalog.owner,dumpSha256,globalsSha256,catalogSha256,
   sameSnapshot:false,scope:'FROZEN_RESTORE_OBSERVATION_ONLY',oidScope:'isolated restored instance only'});
  const identify=()=>JSON.parse(sql("SELECT json_build_object('databaseOid',d.oid::text,'ownerOid',d.datdba::text,'namespaceOid',to_regnamespace('public')::oid::text,'adminOid',current_user::regrole::oid::text,'started',extract(epoch from pg_postmaster_start_time())::numeric::text,'systemIdentifier',(SELECT system_identifier::text FROM pg_control_system()),'cluster',current_setting('cluster_name'),'privateSocket',inet_server_addr() IS NULL) FROM pg_database d WHERE datname=current_database();"));
  const identity=identify();need(identity.cluster===cluster&&identity.privateSocket===true,'TARGET');
  proofs.add(baseline);targets.set(baseline,{native:{sql,identify,stop},identity,owner:catalog.owner});
  return baseline;
 }catch(error){stop();throw error;}
}
function createBackupAclBaseline({dumpPath,dumpSha256,globalsPath,globalsSha256,catalogPath,catalogSha256,scope,retainTarget=false,syntheticProof,sourceSha,frozenProof,frozenTempPath,frozenRunToken}){
 // A frozen-point claim needs the separate, verified freeze receipt; until
 // that producer is connected, accept online rehearsal material only.
 need((['ONLINE_REHEARSAL_ONLY','SYNTHETIC_TEST_ONLY'].includes(scope)||(scope==='FROZEN_RESTORE_OBSERVATION_ONLY'&&frozenProof===frozenRestoreInvocation&&retainTarget===true))&&typeof retainTarget==='boolean','INPUT');
 const synthetic=scope==='SYNTHETIC_TEST_ONLY' ? syntheticFixture.inspectSynthetic197(syntheticProof,{dumpSha256,globalsSha256,catalogSha256,sourceSha}) : null;
 const dump=readPrivate(dumpPath,dumpSha256),globals=readPrivate(globalsPath,globalsSha256),catalog=JSON.parse(readPrivate(catalogPath,catalogSha256).toString('utf8'));
 need(catalog&&typeof catalog.runtime==='string'&&typeof catalog.owner==='string'&&catalog.runtime!==catalog.owner&&catalog.runtimeExists===true&&
  catalog.apiExists===true&&catalog.apiRole===catalog.runtime&&[catalog.runtime,catalog.owner].every(x=>/^[a-z_][a-z0-9_$]{0,62}$/u.test(x)),'ROLES');
 const lines=globals.toString('utf8').split('\n');need(lines.filter(x=>x==='CREATE ROLE postgres;').length===1&&!/\bPASSWORD\b/iu.test(globals.toString('utf8')),'ROLES');
 if(scope==='FROZEN_RESTORE_OBSERVATION_ONLY')return restoreNativeFrozenDatabase({root:frozenTempPath,token:frozenRunToken,dump,lines,catalog,dumpSha256,globalsSha256,catalogSha256});
 const docker=['/usr/local/bin/docker','/usr/bin/docker'].find(file=>fs.existsSync(file));need(docker,'DOCKER');
 let adopted;
 const temp=fs.mkdtempSync(path.join(os.tmpdir(),'jg-backup-acl-'));fs.chmodSync(temp,0o700);
 const snapshot=path.join(temp,'snapshot.dump');
 if(!retainTarget)fs.writeFileSync(snapshot,dump,{mode:0o600});
 let cid,cleanupError=false,retained=false;
 const env={PATH:'/usr/local/bin:/usr/bin:/bin',LANG:'C',LC_ALL:'C'};
 function run(args,input,timeout=180000){const p=spawnSync(docker,args,{input,encoding:'utf8',env,timeout,maxBuffer:16*1024*1024});need(!p.error&&p.status===0&&typeof p.stdout==='string','ISOLATED');return p.stdout.trim();}
 try{
  const image=retainTarget?(synthetic?.image??TARGET_IMAGE):IMAGE;need(run(['image','inspect',image,'--format','{{.Id}}'])===image,'IMAGE');
  const startup="openssl req -x509 -newkey rsa:2048 -nodes -keyout /tmp/key -out /tmp/cert -days 1 -subj /CN=localhost -addext 'subjectAltName=DNS:localhost,IP:127.0.0.1' >/dev/null 2>&1; chmod 600 /tmp/key; chown postgres:postgres /tmp/key /tmp/cert; docker-entrypoint.sh postgres -c ssl=on -c ssl_cert_file=/tmp/cert -c ssl_key_file=/tmp/key -c listen_addresses=127.0.0.1";
  if(synthetic?.expenseLane||synthetic?.paymentValid){need(retainTarget,'TARGET');adopted=syntheticFixture.takeTarget(syntheticProof);cid=adopted.cid;need(adopted.image===image,'TARGET');}
  cid=adopted?adopted.cid:retainTarget?run(['run','-d','--rm','--platform','linux/amd64','--network','none','--read-only','--cap-drop','ALL','--security-opt','no-new-privileges',
   '--user','999:999','--tmpfs','/tmp:rw,nosuid,nodev,size=2g,mode=1777,uid=999,gid=999','--entrypoint','sleep',image,'1800']):
   run(['run','-d','--rm','--network','none','-e','POSTGRES_HOST_AUTH_METHOD=trust','-v',snapshot+':/snapshot.dump:ro',image,'sh','-c',startup]);
  need(/^[a-f0-9]{64}$/u.test(cid),'ISOLATED');
  if(retainTarget&&!adopted)run(['exec',cid,'bash','-c',"mkdir -m 700 /tmp/pgdata && /usr/lib/postgresql/16/bin/initdb -D /tmp/pgdata -U postgres --auth=trust >/dev/null && openssl req -x509 -newkey rsa:2048 -nodes -days 1 -subj /CN=localhost -addext 'subjectAltName=DNS:localhost,IP:127.0.0.1' -keyout /tmp/pgdata/server.key -out /tmp/pgdata/server.crt >/dev/null 2>&1 && chmod 600 /tmp/pgdata/server.key && /usr/lib/postgresql/16/bin/pg_ctl -D /tmp/pgdata -l /tmp/pgdata/log -o '-c listen_addresses=127.0.0.1 -c unix_socket_directories=/tmp -c ssl=on' start >/dev/null"]);
  let ready=false;for(let i=0;i<30;i++){const p=spawnSync(docker,['exec',cid,'pg_isready','-q',...(retainTarget?['-h','127.0.0.1']:[])],{env,timeout:5000});if(p.status===0){ready=true;break;}Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,1000);}need(ready,'ISOLATED');
  const common=['exec','-i',...(retainTarget?['-e','PGSSLMODE=require']:[]),cid,'psql','-X','-qAt','-v','ON_ERROR_STOP=1',...(retainTarget?['-h','127.0.0.1']:[]),'-U','postgres'];
  if(!adopted)run([...common,'-d','postgres'],lines.filter(x=>x!=='CREATE ROLE postgres;').join('\n')+'\nCREATE DATABASE rehearsal OWNER '+ident(catalog.owner)+';');
  if(retainTarget&&!adopted)run(['exec','-i','-e','PGSSLMODE=require',cid,'pg_restore','-h','127.0.0.1','-U','postgres','-d','rehearsal','--exit-on-error'],dump,300000);
  else if(!retainTarget)run(['exec',cid,'pg_restore','-U','postgres','-d','rehearsal','--schema-only','--exit-on-error','/snapshot.dump'],undefined,300000);
  const sql=frozenAclSnapshotSql(catalog.runtime);
  const out=run([...common,'-d','rehearsal'],sql).split('\n').at(-1),result=JSON.parse(out);
  need(result&&/^[1-9][0-9]*$/u.test(result.runtimeOid)&&Array.isArray(result.entries)&&Array.isArray(result.effectiveTablePrivileges)&&Array.isArray(result.effectiveColumnPrivileges),'OUTPUT');
  const baseline=freeze({...result,runtimeName:catalog.runtime,databaseOwnerName:catalog.owner,dumpSha256,catalogSha256,globalsSha256,...(synthetic?{syntheticSourceSha:synthetic.sourceSha}:{}),...(synthetic?.expenseLane?{syntheticExpenseLane:synthetic.expenseLane,syntheticExpenseMode:synthetic.expenseMode}:{}),...(synthetic?.paymentValid?{syntheticPaymentValid:true}:{}),
   sameSnapshot:false,scope,oidScope:'isolated restored instance only'});proofs.add(baseline);
  if(retainTarget){
   const identity=JSON.parse(run([...common,'-d','rehearsal'],"SELECT json_build_object('databaseOid',(SELECT oid::text FROM pg_database WHERE datname=current_database()),'systemIdentifier',(SELECT system_identifier::text FROM pg_control_system()),'ownerOid',(SELECT datdba::text FROM pg_database WHERE datname=current_database()),'namespaceOid',to_regnamespace('public')::oid::text,'adminOid',current_user::regrole::oid::text,'started',extract(epoch from pg_postmaster_start_time())::numeric::text);"));
   if(adopted)need(['databaseOid','ownerOid','systemIdentifier','started'].every(k=>identity[k]===adopted.initial[k]),'TARGET');
   need(identity&&/^[1-9][0-9]*$/u.test(identity.databaseOid)&&/^[1-9][0-9]*$/u.test(identity.systemIdentifier)&&/^[1-9][0-9]*$/u.test(identity.ownerOid),'ISOLATED');
   targets.set(baseline,{cid,temp,env,docker,identity,owner:catalog.owner,image,synthetic:Boolean(synthetic),accountBatch:synthetic?.paymentValid===true});
   if(adopted?.recovery)syntheticRecovery.set(baseline,{lane:synthetic.expenseLane,sourceSha:synthetic.sourceSha,recovery:adopted.recovery,rows:adopted.recoveryRows});
   retained=true;
  }
  return baseline;
 }finally{
  if(!retained){if(cid){const p=spawnSync(docker,['stop',cid],{env,timeout:30000});if(p.error||p.status!==0)cleanupError=true;}
   fs.rmSync(temp,{recursive:true,force:true});if(cleanupError)throw Error('TASK16_BACKUP_ACL_CLEANUP_UNKNOWN');}
 }
}
// The trusted frozen parent supplies the captured, restore-verified source
// projection over its private channel; no role names enter a public receipt.
function createFrozenAclBaseline({target,identity,source,dumpSha256,aclSource,backupRole}){
 need(target&&target.scope==='FROZEN_PEER_PREFIX_NOT_ADMISSION'&&identity&&source&&
  /^[a-f0-9]{64}$/u.test(dumpSha256??'')&&/^[a-z_][a-z0-9_$]{0,62}$/u.test(backupRole??'')&&
  aclSource&&/^[1-9][0-9]*$/u.test(aclSource.runtimeOid??'')&&
  ['entries','effectiveTablePrivileges','effectiveColumnPrivileges'].every(key=>Array.isArray(aclSource[key])),'PROOF');
 const resource=require('./task16-production-archive-supervisor.cjs').frozenPeerPrefixResource(target,identity,source);
 resource.assertBackupAclTarget(target,identity);
 const baseline=freeze({...JSON.parse(JSON.stringify(aclSource)),runtimeName:target.runtimeName,databaseOwnerName:identity.ownerName,
  dumpSha256,sameSnapshot:true,scope:'FROZEN_BACKUP'});
 proofs.add(baseline);frozenTailBaselines.set(baseline,{target,targetIdentity:identity,identity:{...identity},source,resource,backupRole});
 return baseline;
}
function bindFrozenAclPrefixLedger(baseline,identity,rows){
 const frozen=frozenTailBaselines.get(baseline);need(frozen,'PROOF');
 assertBackupAclTarget(baseline,identity);
 return frozen.resource.bindPrefixLedger(frozen.target,identity,rows);
}
function frozenArchiveIsolation(baseline,identity){
 const frozen=frozenTailBaselines.get(baseline);need(frozen,'PROOF');
 assertBackupAclTarget(baseline,identity);
 return {baseline:frozen.target,identity:frozen.targetIdentity};
}
function assertBackupAclBaseline(value,dumpSha256){need(value&&proofs.has(value)&&value.dumpSha256===dumpSha256,'PROOF');return value;}
function waitAccountTargetRemoved(target,run=spawnSync,pause=()=>Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,100)){
 for(let i=0;i<30;i++){const p=run(target.docker,['ps','-a','--no-trunc','-q','--filter',`id=${target.cid}`],{env:target.env,encoding:'utf8',timeout:10000});if(p.error||p.status!==0)throw Error('TASK16_BACKUP_ACL_CLEANUP_UNKNOWN');if(p.stdout.trim()==='')return;pause();}
 throw Error('TASK16_BACKUP_ACL_CLEANUP_UNKNOWN');
}
function voucherShardRecoveryModule(lane){
 const files={
  execution:['task12-expense-execution-recovery.cjs','1af16f07d094ec18f85025c1b5c15352ff48e2e3fffa1735b32d9acd2f6aa224'],
  finance:['task12-expense-finance-recovery.cjs','132f52f374dd40b62bc737beef5d68866fbd5b61bd00ac026397fb1e5f6f706c'],
  pfq:['task12-pfq-recovery.cjs','02f3d7fa16c12e81d3006668e9a9c7ad6eb711e2b78f7b538fa50f95c87606f3']
 };
 need(Object.hasOwn(files,lane),'RECOVERY_SOURCE');
 const [name,digest]=files[lane],file=path.join('/qualification',name);
 need(fs.realpathSync(file)===file&&sha(fs.readFileSync(file))===digest,'RECOVERY_SOURCE');
 return require(file);
}
function voucherShardRecoveryLedger(lane,rows,count){
 return voucherShardRecoveryModule(lane).expectedLedger(rows,count);
}
async function runVoucherShardRecovery(lane,args){
 const original=voucherShardRecoveryModule(lane),source=require('/qualification/contract-finance-source.json');
 need(args.ledger.length===262&&require('node:util').isDeepStrictEqual(args.ledger,source.ledger.slice(0,262)),'RECOVERY_SOURCE');
 const recovery=await original.recover(args);
 voucherShardRecoveries.set(recovery,{lane,sourceSha:source.sourceSha});
 return recovery;
}
function createVoucherShard197(options){
 const {recovery}=options,proof=recovery&&voucherShardRecoveries.get(recovery),lane=proof?.lane;
 need(recovery===undefined||(proof&&proof.sourceSha===options.source?.candidateSha),'RECOVERY_PROOF');
 const target=require('./task16-voucher-shard-target.cjs').openVoucherShard({...options,expenseRecoveryLane:lane});
 if(recovery){
  const bound=recovery.binding;
  need(['database','databaseOid','namespaceOid','ownerOid','systemIdentifier'].every(k=>bound[k]===target.identity[k])&&bound.actorOid===target.identity.ownerOid,'RECOVERY_PROOF');
  voucherShardRecoveries.delete(recovery);
 }
 const run=(actor,bytes)=>target.sql(actor,bytes.toString('utf8'));
 target.sql('admin','CREATE ROLE jg_fixture_runtime LOGIN NOINHERIT CONNECTION LIMIT 0;');
 finishSynthetic197Owner(run,'owner','admin','jg_task01_owner',synthetic197Locks());
 const restricted=JSON.parse(target.sql('admin',`SELECT to_json(r.rolcanlogin AND NOT (r.rolsuper OR r.rolinherit OR r.rolcreaterole OR r.rolcreatedb OR r.rolreplication OR r.rolbypassrls)
   AND NOT EXISTS(SELECT FROM pg_auth_members m WHERE r.oid IN (m.member,m.roleid))) FROM pg_roles r WHERE r.oid=${target.identity.ownerOid}::oid;`));
 need(restricted===true&&require('node:util').isDeepStrictEqual(target.identify(),target.identity),'TARGET');
 const acl=JSON.parse(target.sql('admin',frozenAclSnapshotSql(target.runtime)).split('\n').at(-1));
 need(acl&&/^[1-9][0-9]*$/u.test(acl.runtimeOid)&&Array.isArray(acl.entries)&&Array.isArray(acl.effectiveTablePrivileges)&&Array.isArray(acl.effectiveColumnPrivileges),'OUTPUT');
 const baseline=freeze({...acl,runtimeName:target.runtime,databaseOwnerName:'jg_task01_owner',dumpSha256:target.dumpDigest(),syntheticSourceSha:options.source.candidateSha,
  ...(recovery?{syntheticExpenseMode:'recovery',syntheticExpenseLane:lane}:{}),
  scope:'SYNTHETIC_TEST_ONLY',sameSnapshot:false,oidScope:'original isolated voucher shard only'});
 proofs.add(baseline);voucherShardTargets.set(baseline,target);voucherShardSources.set(options.source,{baseline,target,rows:target.rows});
 if(recovery)syntheticRecovery.set(baseline,{lane,sourceSha:options.source.candidateSha,rows:target.rows.slice(0,197),recovery});
 return baseline;
}
function voucherShardFixtureRoles(baseline,identity){
 assertBackupAclTarget(baseline,identity);const shard=voucherShardTargets.get(baseline);need(shard,'TARGET');return shard.fixtureRoles;
}
function voucherShardHistoricalRoot(baseline,identity){
 if(!voucherShardTargets.has(baseline))return undefined;
 assertBackupAclTarget(baseline,identity);return '/qualification/source/services/api/prisma';
}
function voucherShardReleaseRows(source){
 const entry=voucherShardSources.get(source);
 if(!entry||!voucherShardTargets.has(entry.baseline))return undefined;
 need(require('node:util').isDeepStrictEqual(entry.target.identify(),entry.target.identity),'TARGET');return entry.rows;
}
function closeBackupAclTarget(baseline){
 if(voucherShardTargets.has(baseline)){voucherShardTargets.delete(baseline);proofs.delete(baseline);return;}
 const target=targets.get(baseline);need(target,'TARGET');
 if(target.native){target.native.stop();targets.delete(baseline);return;}
 if(!target.stopped){const p=spawnSync(target.docker,['stop',target.cid],{env:target.env,timeout:30000});
  if(p.error||p.status!==0)throw Error('TASK16_BACKUP_ACL_CLEANUP_UNKNOWN');target.stopped=true;}
 if(target.accountBatch)waitAccountTargetRemoved(target);
 fs.rmSync(target.temp,{recursive:true,force:true});targets.delete(baseline);
}
function assertBackupAclTarget(baseline,identity){
 const shard=voucherShardTargets.get(baseline);
 if(shard){need(require('node:util').isDeepStrictEqual(identity,shard.identity)&&require('node:util').isDeepStrictEqual(shard.identify(),identity),'TARGET');return true;}
 const frozen=frozenTailBaselines.get(baseline);
 if(frozen){need(identity&&['databaseOid','ownerOid','systemIdentifier','adminOid','started'].every(k=>identity[k]===frozen.identity[k]),'TARGET');
  frozen.resource.assertBackupAclTarget(frozen.target,identity);return true;}
 const t=targets.get(baseline);need(t&&!t.stopped&&!t.invalid&&identity&&identity.database==='rehearsal'&&identity.databaseOid===t.identity.databaseOid&&
  identity.ownerOid===t.identity.ownerOid&&identity.systemIdentifier===t.identity.systemIdentifier,'TARGET');
 if(t.native){need(require('node:util').isDeepStrictEqual(t.native.identify(),t.identity),'TARGET');return true;}
 const p=spawnSync(t.docker,['inspect','--format','{{.Image}} {{.HostConfig.NetworkMode}} {{.State.Running}} {{.HostConfig.ReadonlyRootfs}} {{.Config.User}}',t.cid],{env:t.env,encoding:'utf8',timeout:10000});
 need(!p.error&&p.status===0&&p.stdout.trim()===`${t.image} none true true 999:999`,'TARGET');
 const sql="SELECT json_build_object('databaseOid',(SELECT oid::text FROM pg_database WHERE datname=current_database()),'systemIdentifier',(SELECT system_identifier::text FROM pg_control_system()),'ownerOid',(SELECT datdba::text FROM pg_database WHERE datname=current_database()),'namespaceOid',to_regnamespace('public')::oid::text,'adminOid',current_user::regrole::oid::text,'started',extract(epoch from pg_postmaster_start_time())::numeric::text,'tls',(SELECT ssl FROM pg_stat_ssl WHERE pid=pg_backend_pid()));";
 const live=spawnSync(t.docker,['exec','-i','-e','PGSSLMODE=require',t.cid,'psql','-X','-qAt','-v','ON_ERROR_STOP=1','-h','127.0.0.1','-U','postgres','-d','rehearsal'],{input:sql,env:t.env,encoding:'utf8',timeout:10000});
 need(!live.error&&live.status===0,'TARGET');let observed;try{observed=JSON.parse(live.stdout);}catch{throw Error('TASK16_BACKUP_ACL_TARGET');}
 need(observed.tls===true&&Object.keys(t.identity).every(k=>observed[k]===t.identity[k]),'TARGET');return true;
}
async function verifySyntheticExpenseRecovery(baseline,identity,lane,sourceSha){
 const proof=syntheticRecovery.get(baseline);
 need(proof&&proof.lane===lane&&proof.sourceSha===sourceSha&&baseline.syntheticExpenseMode==='recovery'&&baseline.syntheticExpenseLane===lane&&baseline.syntheticSourceSha===sourceSha,'RECOVERY_PROOF');
 assertBackupAclTarget(baseline,identity);await proof.recovery.verify();assertBackupAclTarget(baseline,identity);
}
async function checkSyntheticRecoveryLedger(baseline,identity,source,record){
 require('./task16-frozen-prefix203.cjs').assertReleaseSource(source);
 need(record&&source.candidateSha===record.sourceSha&&JSON.stringify(source.profile.ledger.slice(0,197))===JSON.stringify(record.rows),'RECOVERY_PROOF');
 await verifySyntheticExpenseRecovery(baseline,identity,record.lane,record.sourceSha);
 const expected=expectedRecoveryRows(baseline,record.lane,record.rows,197);
 const query=`SELECT coalesce(json_agg(json_build_object('name',migration_name,'sha256',checksum,'finished',finished_at IS NOT NULL,'rolledBack',rolled_back_at IS NOT NULL) ORDER BY migration_name COLLATE "C",started_at,id),'[]'::json) FROM public._prisma_migrations;`;
 const actual=JSON.parse(runBackupAclTargetSql(baseline,identity,'owner',query));
 need(JSON.stringify(actual)===JSON.stringify(expected),'RECOVERY_LEDGER');
}
async function issueSyntheticExpenseRecoveryProof(baseline,identity,source){
 const record=syntheticRecovery.get(baseline);need(record&&!record.issued,'RECOVERY_PROOF');record.issued=true;
 await checkSyntheticRecoveryLedger(baseline,identity,source,record);
 const token=Object.freeze({});recoveryTokens.set(token,{baseline,identity,source,sourceSha:record.sourceSha,record});return token;
}
async function consumeSyntheticExpenseRecoveryProof(token,baseline,identity,source){
 const entry=recoveryTokens.get(token);recoveryTokens.delete(token);
 need(entry&&entry.baseline===baseline&&entry.source===source&&entry.sourceSha===source?.candidateSha&&entry.identity===identity&&!recoverySessions.has(baseline),'RECOVERY_PROOF');
 await checkSyntheticRecoveryLedger(baseline,identity,source,entry.record);
 recoverySessions.set(baseline,Object.freeze({identity,source,record:entry.record}));return entry.record.lane;
}
function expectedRecoveryRows(baseline,lane,rows,count){
 if(voucherShardTargets.has(baseline))return voucherShardRecoveryLedger(lane,rows,count);
 const file=path.resolve(__dirname,'../../../.github/task12-install-290/expense/recovery',`task12-expense-${lane}-recovery.cjs`);
 return require(file).expectedLedger(rows,count);
}
function syntheticRecoveryExpectedLedger(baseline,identity,source,count){
 const session=recoverySessions.get(baseline);
 need(session&&require('node:util').isDeepStrictEqual(session.identity,identity)&&session.source===source&&baseline.scope==='SYNTHETIC_TEST_ONLY'&&
  source?.candidateSha===session.record.sourceSha&&Number.isInteger(count)&&count>=197&&count<=354,'RECOVERY_PROOF');
 assertBackupAclTarget(baseline,identity);
 const prefix=require('./task16-frozen-prefix203.cjs');
 const rows=prefix.verifiedReleaseRows(source);
 need(rows.length===354&&JSON.stringify(rows.slice(0,197))===JSON.stringify(session.record.rows),'RECOVERY_PROOF');
 return freeze(expectedRecoveryRows(baseline,session.record.lane,rows,count));
}
function assertSyntheticStageLedger(baseline,identity,count,actual){
 if(baseline.syntheticExpenseMode==='recovery'){
  const session=recoverySessions.get(baseline);
  need(session&&require('node:util').isDeepStrictEqual(actual,syntheticRecoveryExpectedLedger(baseline,identity,session.source,count)),'RECOVERY_LEDGER');
 }else require('../../../.github/task12-install-295/contract-finance/voucher-354-profile.cjs').assertPrefix(count,actual);
}
async function verifySyntheticRecoveryOutside289(baseline,identity,source){
 const session=recoverySessions.get(baseline);
 need(session&&session.source===source&&baseline.syntheticExpenseMode==='recovery','RECOVERY_PROOF');
 const ledgerSql=`BEGIN READ ONLY; SELECT coalesce(json_agg(json_build_object('name',migration_name,'sha256',checksum,'finished',finished_at IS NOT NULL,'rolledBack',rolled_back_at IS NOT NULL) ORDER BY migration_name COLLATE "C",started_at,id),'[]'::json) FROM public._prisma_migrations; ROLLBACK;`;
 const read=sql=>JSON.parse(runBackupAclTargetSql(baseline,identity,'owner',sql));
 assertSyntheticStageLedger(baseline,identity,289,read(ledgerSql));
 await verifySyntheticExpenseRecovery(baseline,identity,session.record.lane,source.candidateSha);
 const witness=require('../../../.github/task12-install-295/contract-finance/issue-ordered/post-business-checks.cjs').orderedOutsideWitness289();
 witness.assert(read(`BEGIN READ ONLY;\n${witness.sql}\nROLLBACK;`));
 assertSyntheticStageLedger(baseline,identity,289,read(ledgerSql));
 assertBackupAclTarget(baseline,identity);return true;
}
async function verifySyntheticRecoveryOutside354(baseline,identity,source){
 const session=recoverySessions.get(baseline);
 need(session&&session.source===source&&baseline.syntheticExpenseMode==='recovery','RECOVERY_PROOF');
 const ledgerSql=`BEGIN READ ONLY; SELECT coalesce(json_agg(json_build_object('name',migration_name,'sha256',checksum,'finished',finished_at IS NOT NULL,'rolledBack',rolled_back_at IS NOT NULL) ORDER BY migration_name COLLATE "C",started_at,id),'[]'::json) FROM public._prisma_migrations; ROLLBACK;`;
 const read=sql=>JSON.parse(runBackupAclTargetSql(baseline,identity,'owner',sql));
 assertSyntheticStageLedger(baseline,identity,354,read(ledgerSql));
 await verifySyntheticExpenseRecovery(baseline,identity,session.record.lane,source.candidateSha);
 const witness=require('../../../.github/task12-install-295/contract-finance/issue-ordered/post-business-checks.cjs').orderedOutsideWitness289('final354');
 witness.assert(read(`BEGIN READ ONLY;\n${witness.sql}\nROLLBACK;`));
 assertSyntheticStageLedger(baseline,identity,354,read(ledgerSql));
 assertBackupAclTarget(baseline,identity);return true;
}
function getBackupAclTargetIdentity(baseline){
 const shard=voucherShardTargets.get(baseline);
 if(shard){assertBackupAclTarget(baseline,shard.identity);return shard.identity;}
 const t=targets.get(baseline);need(t,'TARGET');
 const identity=Object.freeze({...t.identity,database:'rehearsal',ownerName:t.owner,adminName:'postgres',serverPort:5432});
 assertBackupAclTarget(baseline,identity);return identity;
}
function runBackupAclTargetSql(baseline,identity,actor,sql,{runtimeRole=false,adminPeer=false,expectedPeerRollback=false}={}){
 assertBackupAclTarget(baseline,identity);const frozen=frozenTailBaselines.get(baseline);
 const shard=voucherShardTargets.get(baseline);
 if(shard){need(!expectedPeerRollback&&(!adminPeer||actor==='admin'),'TARGET');const result=shard.sql(actor,sql,runtimeRole,adminPeer);assertBackupAclTarget(baseline,identity);return result;}
 if(frozen){need(!adminPeer&&!expectedPeerRollback,'TARGET');return frozen.resource.runBackupAclTargetSql(frozen.target,identity,actor,sql,{runtimeRole});}
 const t=targets.get(baseline);
 need(['owner','admin'].includes(actor)&&typeof runtimeRole==='boolean'&&typeof adminPeer==='boolean'&&typeof expectedPeerRollback==='boolean'&&typeof sql==='string'&&Buffer.byteLength(sql)<=16*1024*1024,'TARGET');
 if(t.native){need(actor==='admin'&&!runtimeRole&&!adminPeer&&!expectedPeerRollback,'TARGET');return t.native.sql(sql);}
 if(adminPeer)need(t.synthetic&&baseline.scope==='SYNTHETIC_TEST_ONLY'&&t.adminPeerEnabled===true&&actor==='admin'&&!runtimeRole,'SYNTHETIC_TARGET');
 if(expectedPeerRollback)need(adminPeer&&sql.split('SYNTHETIC_PEER_FORCED_ROLLBACK').length===2,'SYNTHETIC_TARGET');
 let p;
 if(adminPeer){
  p=spawnSync(t.docker,['exec','-i',t.cid,'psql','-X','-qAt','-v','ON_ERROR_STOP=1','-h','/tmp','-U','postgres','-d','rehearsal'],{input:sql,env:t.env,encoding:'utf8',timeout:180000,maxBuffer:16*1024*1024});
 }else if(actor==='owner'&&t.ownerSecret){
  const encoded=Buffer.from(sql).toString('base64'),runtime=runtimeRole?`export OPERATING_LEDGER_RUNTIME_ROLE='${baseline.runtimeName}'\n`:'';
  const script=`export PGSSLMODE=require PGPASSWORD='${t.ownerSecret}'\n${runtime}printf '%s' '${encoded}' | base64 -d | psql -X -qAt -v ON_ERROR_STOP=1 -h 127.0.0.1 -U '${t.owner}' -d rehearsal\n`;
  p=spawnSync(t.docker,['exec','-i',t.cid,'bash','-s'],{input:script,env:t.env,encoding:'utf8',timeout:180000,maxBuffer:16*1024*1024});
 }else p=spawnSync(t.docker,['exec','-i','-e','PGSSLMODE=require',...(runtimeRole?['-e','OPERATING_LEDGER_RUNTIME_ROLE='+baseline.runtimeName]:[]),t.cid,'psql','-X','-qAt','-v','ON_ERROR_STOP=1','-h','127.0.0.1',
  '-U',actor==='admin'?'postgres':t.owner,'-d','rehearsal'],{input:sql,env:t.env,encoding:'utf8',timeout:180000,maxBuffer:16*1024*1024});
 if(expectedPeerRollback){
  need(!p.error&&p.status!==0&&typeof p.stderr==='string'&&/(?:^|\n)ERROR:\s+(?:P0001:\s+)?SYNTHETIC_PEER_FORCED_ROLLBACK(?:\r?\n|$)/u.test(p.stderr),'TARGET_SQL_UNKNOWN');
  assertBackupAclTarget(baseline,identity);return '';
 }
 need(!p.error&&p.status===0&&typeof p.stdout==='string','TARGET_SQL_UNKNOWN');assertBackupAclTarget(baseline,identity);return p.stdout;
}
function enableSyntheticAdminPeer(baseline,identity){
 assertBackupAclTarget(baseline,identity);const t=targets.get(baseline);
 need(t.synthetic&&baseline.scope==='SYNTHETIC_TEST_ONLY'&&!t.adminPeerEnabled,'SYNTHETIC_TARGET');
 try{
  const script="set -eu\n{ printf '%s\\n' 'local all postgres peer'; cat /tmp/pgdata/pg_hba.conf; } > /tmp/pgdata/pg_hba.new\nchmod 600 /tmp/pgdata/pg_hba.new\nmv /tmp/pgdata/pg_hba.new /tmp/pgdata/pg_hba.conf\n/usr/lib/postgresql/16/bin/pg_ctl -D /tmp/pgdata reload >/dev/null\n";
  const p=spawnSync(t.docker,['exec','-i',t.cid,'bash','-s'],{input:script,env:t.env,encoding:'utf8',timeout:30000,maxBuffer:4096});
  need(!p.error&&p.status===0,'SYNTHETIC_TARGET');t.adminPeerEnabled=true;
  let verified=false;
  for(let i=0;i<20;i++){
   const observed=runBackupAclTargetSql(baseline,identity,'admin',`BEGIN READ ONLY; SELECT COALESCE(current_user=session_user AND current_user::regrole::oid=10 AND system_user='peer:'||current_user AND inet_client_addr() IS NULL AND inet_server_addr() IS NULL,false)::text; ROLLBACK;`,{adminPeer:true}).trim();
   if(observed==='t'||observed==='true'){verified=true;break;}
   Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,100);
  }
  need(verified,'SYNTHETIC_TARGET');
 }catch{t.invalid=true;throw Error('TASK16_BACKUP_ACL_SYNTHETIC_TARGET');}
}
function enableSyntheticOwnerScram(baseline,identity){
 assertBackupAclTarget(baseline,identity);const t=targets.get(baseline);
 need(t.synthetic&&baseline.scope==='SYNTHETIC_TEST_ONLY'&&!t.ownerSecret&&/^[a-z_][a-z0-9_]{0,62}$/u.test(t.owner),'SYNTHETIC_TARGET');
 const secret=randomBytes(32).toString('hex');
 try{
  runBackupAclTargetSql(baseline,identity,'admin',`SET password_encryption='scram-sha-256'; ALTER ROLE ${ident(t.owner)} PASSWORD ${lit(secret)};`);
  const configure=`set -eu\n{ printf '%s\\n' 'hostssl rehearsal ${t.owner} 127.0.0.1/32 scram-sha-256'; cat /tmp/pgdata/pg_hba.conf; } > /tmp/pgdata/pg_hba.new\nchmod 600 /tmp/pgdata/pg_hba.new\nmv /tmp/pgdata/pg_hba.new /tmp/pgdata/pg_hba.conf\n/usr/lib/postgresql/16/bin/pg_ctl -D /tmp/pgdata reload >/dev/null\n`;
  const configured=spawnSync(t.docker,['exec','-i',t.cid,'bash','-s'],{input:configure,env:t.env,encoding:'utf8',timeout:30000,maxBuffer:4096});
  need(!configured.error&&configured.status===0,'SYNTHETIC_SCRAM');
  const configuredGuard=runBackupAclTargetSql(baseline,identity,'admin',`SELECT (EXISTS(SELECT FROM pg_authid WHERE rolname=${lit(t.owner)} AND rolpassword LIKE 'SCRAM-SHA-256$%') AND EXISTS(SELECT FROM pg_hba_file_rules WHERE line_number=1 AND type='hostssl' AND database=ARRAY['rehearsal'] AND user_name=ARRAY[${lit(t.owner)}] AND auth_method='scram-sha-256' AND error IS NULL))::text;`).trim();
  need(configuredGuard==='true'||configuredGuard==='t','SYNTHETIC_SCRAM');
  t.ownerSecret=secret;
  const valid=runBackupAclTargetSql(baseline,identity,'owner',"SELECT (current_user=session_user AND EXISTS(SELECT FROM pg_stat_ssl WHERE pid=pg_backend_pid() AND ssl))::text;").trim();
  need(valid==='true'||valid==='t','SYNTHETIC_SCRAM');
  const bad=`export PGSSLMODE=require PGPASSWORD='${randomBytes(32).toString('hex')}'\nexec psql -X -qAt -w -h 127.0.0.1 -U '${t.owner}' -d rehearsal -c 'SELECT 1'\n`;
  const denied=spawnSync(t.docker,['exec','-i',t.cid,'bash','-s'],{input:bad,env:t.env,timeout:30000,maxBuffer:4096});
  need(!denied.error&&denied.status!==0&&/password authentication failed/u.test(String(denied.stderr)),'SYNTHETIC_SCRAM');assertBackupAclTarget(baseline,identity);
 }catch{t.invalid=true;throw Error('TASK16_BACKUP_ACL_SYNTHETIC_SCRAM');}
}
function bindSyntheticArchiveScram(baseline,identity,capability,suppliedSecrets){
 assertBackupAclTarget(baseline,identity);const t=targets.get(baseline);
 need(t.synthetic&&baseline.scope==='SYNTHETIC_TEST_ONLY'&&!t.archiveSecrets,'SYNTHETIC_TARGET');
 const roles=require('./task16-production-archive-supervisor.cjs').claimSyntheticInstallationCapability(capability,baseline,identity);
 const names=['jg_c259_outside_issuer_login','jg_c259_outside_executor_login','jg_c259_upward_issuer_login','jg_c259_upward_runtime_login'];
 const selected=names.map(name=>roles.find(role=>role.name===name));
 need(selected.every(r=>r&&/^[1-9][0-9]*$/u.test(r.oid)&&/^[1-9][0-9]*$/u.test(r.xmin)),'SYNTHETIC_TARGET');
 const secrets=suppliedSecrets===undefined?names.map(()=>randomBytes(48).toString('hex')):suppliedSecrets;
 need(Array.isArray(secrets)&&secrets.length===4&&secrets.every(secret=>typeof secret==='string'&&/^[a-f0-9]{96}$/u.test(secret))&&new Set(secrets).size===4,'SYNTHETIC_SCRAM');
 try{
  const guards=selected.map(r=>`IF NOT EXISTS(SELECT 1 FROM pg_authid WHERE oid=${r.oid}::oid AND rolname=${lit(r.name)} AND xmin::text=${lit(r.xmin)} AND rolcanlogin AND rolconnlimit=1 AND rolpassword IS NULL AND NOT (rolsuper OR rolcreaterole OR rolcreatedb OR rolinherit OR rolreplication OR rolbypassrls) AND rolvaliduntil IS NULL) THEN RAISE EXCEPTION 'ROLE_GUARD'; END IF;`).join('\n');
  const alters=names.map((name,i)=>`ALTER ROLE ${ident(name)} PASSWORD ${lit(secrets[i])};`).join('\n');
  const after=selected.map(r=>`IF NOT EXISTS(SELECT 1 FROM pg_authid WHERE oid=${r.oid}::oid AND rolname=${lit(r.name)} AND rolcanlogin AND rolconnlimit=1 AND rolpassword LIKE 'SCRAM-SHA-256$%' AND NOT (rolsuper OR rolcreaterole OR rolcreatedb OR rolinherit OR rolreplication OR rolbypassrls) AND rolvaliduntil IS NULL) THEN RAISE EXCEPTION 'ROLE_POSTCHECK'; END IF;`).join('\n');
  runBackupAclTargetSql(baseline,identity,'admin',`SET log_statement='none'; SET log_min_error_statement='panic'; SET log_error_verbosity='terse'; SET log_duration=off; SET log_min_duration_statement=-1; SET log_min_duration_sample=-1; SET log_statement_sample_rate=0; SET log_transaction_sample_rate=0; SET log_parameter_max_length_on_error=0; SET debug_print_parse=off; SET debug_print_rewritten=off; SET debug_print_plan=off; BEGIN; SET LOCAL password_encryption='scram-sha-256'; DO $guard$ BEGIN IF EXISTS(SELECT 1 FROM pg_stat_activity WHERE backend_type='client backend' AND pid<>pg_backend_pid()) THEN RAISE EXCEPTION 'OTHER_SESSION'; END IF; ${guards} END; $guard$; ${alters} DO $guard$ BEGIN ${after} END; $guard$; COMMIT;`);
  const hba=names.map(name=>`hostssl rehearsal ${name} 127.0.0.1/32 scram-sha-256`).join('\n');
  const configure=`set -eu\n{ printf '%s\\n' ${lit(hba)}; cat /tmp/pgdata/pg_hba.conf; } > /tmp/pgdata/pg_hba.new\nchmod 600 /tmp/pgdata/pg_hba.new\nmv /tmp/pgdata/pg_hba.new /tmp/pgdata/pg_hba.conf\n/usr/lib/postgresql/16/bin/pg_ctl -D /tmp/pgdata reload >/dev/null\n`;
  const configured=spawnSync(t.docker,['exec','-i',t.cid,'bash','-s'],{input:configure,env:t.env,timeout:30000,maxBuffer:4096});need(!configured.error&&configured.status===0,'SYNTHETIC_SCRAM');
  for(let i=0;i<names.length;i++){
   const login=secret=>`export PGSSLMODE=require PGPASSWORD=${lit(secret)}\nexec psql -X -qAt -w -h 127.0.0.1 -U ${lit(names[i])} -d rehearsal -c "SELECT (current_user=session_user AND current_user::regrole::oid=${selected[i].oid}::oid AND EXISTS(SELECT FROM pg_stat_ssl WHERE pid=pg_backend_pid() AND ssl))::text"\n`;
   const run=secret=>spawnSync(t.docker,['exec','-i',t.cid,'bash','-s'],{input:login(secret),env:t.env,encoding:'utf8',timeout:30000,maxBuffer:4096});
   const good=run(secrets[i]),bad=run(randomBytes(48).toString('hex'));
   need(!good.error&&good.status===0&&['t','true'].includes(good.stdout.trim())&&!bad.error&&bad.status!==0&&/password authentication failed/u.test(String(bad.stderr)),'SYNTHETIC_SCRAM');
  }
  const logs=spawnSync(t.docker,['exec',t.cid,'cat','/tmp/pgdata/log'],{env:t.env,encoding:'utf8',timeout:30000,maxBuffer:32*1024*1024});
  need(!logs.error&&logs.status===0&&typeof logs.stdout==='string'&&secrets.every(secret=>!logs.stdout.includes(secret)),'SYNTHETIC_SCRAM');
  assertBackupAclTarget(baseline,identity);t.archiveSecrets=secrets;
 }catch{t.invalid=true;throw Error('TASK16_BACKUP_ACL_SYNTHETIC_SCRAM');}
}
function bindSyntheticRuntimeScram(baseline,identity,receipt){
 assertBackupAclTarget(baseline,identity);const t=targets.get(baseline),rid=receipt?.databaseIdentity;
 need(t.synthetic&&baseline.scope==='SYNTHETIC_TEST_ONLY'&&!t.runtimeSecret&&receipt?.sourceSha===baseline.syntheticSourceSha&&rid&&
  ['databaseOid','systemIdentifier','ownerOid','adminOid'].every(k=>rid[k]===identity[k])&&Array.isArray(receipt.roles),'SYNTHETIC_TARGET');
 const role=receipt.roles.find(r=>r.name==='jg_task01_runtime');need(role&&/^[1-9][0-9]{0,9}$/u.test(role.oid),'SYNTHETIC_TARGET');
 const credentials=require('./task16-current259-role-provision.cjs').takeProductionRoleCredentials(receipt);
 need(credentials&&/^[a-f0-9]{96}$/u.test(credentials.runtime),'SYNTHETIC_TARGET');
 try{
  const configure="set -eu\n{ printf '%s\\n' 'hostssl rehearsal jg_task01_runtime 127.0.0.1/32 scram-sha-256'; cat /tmp/pgdata/pg_hba.conf; } > /tmp/pgdata/pg_hba.new\nchmod 600 /tmp/pgdata/pg_hba.new\nmv /tmp/pgdata/pg_hba.new /tmp/pgdata/pg_hba.conf\n/usr/lib/postgresql/16/bin/pg_ctl -D /tmp/pgdata reload >/dev/null\n";
  const configured=spawnSync(t.docker,['exec','-i',t.cid,'bash','-s'],{input:configure,env:t.env,encoding:'utf8',timeout:30000,maxBuffer:4096});
  need(!configured.error&&configured.status===0,'SYNTHETIC_SCRAM');
  const guarded=runBackupAclTargetSql(baseline,identity,'admin',`SELECT (EXISTS(SELECT FROM pg_authid WHERE oid=${role.oid}::oid AND rolname='jg_task01_runtime' AND rolpassword LIKE 'SCRAM-SHA-256$%' AND rolcanlogin AND NOT (rolsuper OR rolcreaterole OR rolcreatedb OR rolreplication OR rolbypassrls)) AND EXISTS(SELECT FROM pg_hba_file_rules WHERE line_number=1 AND type='hostssl' AND database=ARRAY['rehearsal'] AND user_name=ARRAY['jg_task01_runtime'] AND auth_method='scram-sha-256' AND error IS NULL))::text;`).trim();
  need(guarded==='t'||guarded==='true','SYNTHETIC_SCRAM');
  const login=secret=>`export PGSSLMODE=require PGPASSWORD='${secret}'\nexec psql -X -qAt -w -h 127.0.0.1 -U jg_task01_runtime -d rehearsal -c "SELECT (current_user=session_user AND current_user::regrole::oid=${role.oid}::oid AND EXISTS(SELECT FROM pg_stat_ssl WHERE pid=pg_backend_pid() AND ssl))::text"\n`;
  const good=spawnSync(t.docker,['exec','-i',t.cid,'bash','-s'],{input:login(credentials.runtime),env:t.env,encoding:'utf8',timeout:30000,maxBuffer:4096});
  need(!good.error&&good.status===0&&['t','true'].includes(good.stdout.trim()),'SYNTHETIC_SCRAM');
  const bad=spawnSync(t.docker,['exec','-i',t.cid,'bash','-s'],{input:login(randomBytes(48).toString('hex')),env:t.env,timeout:30000,maxBuffer:4096});
  need(!bad.error&&bad.status!==0&&/password authentication failed/u.test(String(bad.stderr)),'SYNTHETIC_SCRAM');
  assertBackupAclTarget(baseline,identity);t.runtimeSecret=credentials.runtime;
 }catch{t.invalid=true;throw Error('TASK16_BACKUP_ACL_SYNTHETIC_SCRAM');}
}
function createSyntheticBackupReader(baseline,identity){
 assertBackupAclTarget(baseline,identity);need(baseline.scope==='SYNTHETIC_TEST_ONLY','TARGET');
 const name='jg_synthetic_backup_'+randomBytes(12).toString('hex');
 const sql=`BEGIN ISOLATION LEVEL SERIALIZABLE;
 DO $guard$ BEGIN IF EXISTS(SELECT 1 FROM pg_class c CROSS JOIN LATERAL aclexplode(c.relacl) a
  WHERE c.oid IN ('public.jg_contract_direct_review_retention_binding_v1'::regclass,'public.jg_contract_direct_archive_binding_v1'::regclass,'public.jg_contract_direct_archive_retention_binding_v1'::regclass)
   AND a.grantee<>c.relowner AND a.grantee<>to_regrole(${lit(baseline.runtimeName)})::oid) THEN RAISE EXCEPTION 'SYNTHETIC_READER_PREIMAGE'; END IF; END $guard$;
 CREATE ROLE ${name} LOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
 GRANT SELECT ON public.jg_contract_direct_review_retention_binding_v1,public.jg_contract_direct_archive_binding_v1,public.jg_contract_direct_archive_retention_binding_v1 TO ${name};
 SELECT oid::text FROM pg_roles WHERE rolname=${lit(name)}; COMMIT;`;
 const value=runBackupAclTargetSql(baseline,identity,'admin',sql).trim();need(/^[1-9][0-9]{0,9}$/u.test(value),'TARGET');
 const proof=Object.freeze({status:'SYNTHETIC_READER_NOT_ADMISSION',executionAllowed:false});syntheticReaders.set(proof,{baseline,identity,oid:value});return proof;
}
// Online rehearsal only: the comparison is performed through a private pipe;
// neither the identity nor the configuration value is returned or persisted.
const ONLINE_DUMP='83c2b8e05ef700f1868c92fcf9e701b8c6b89410fbb92c14c6bcbdf1a21ae098';
const ONLINE_GLOBALS='ea63c7fe115b477be2dbb6dc3d55ae1dd6ff8a776e2e60186201779e11508813';
const REMOTE_READER_COMPARE=String.raw`
import hashlib,hmac,os,re,stat,subprocess,sys,urllib.parse
try:
 choices=sys.stdin.buffer.read(8193).splitlines()
 if not 1<=len(choices)<=64 or len(set(choices))!=len(choices) or not all(re.fullmatch(rb'[a-f0-9]{64}',c) for c in choices): raise ValueError()
 fd=os.open('/etc/machine-id',os.O_RDONLY|os.O_NOFOLLOW)
 try: machine=os.read(fd,256).strip()
 finally: os.close(fd)
 if hashlib.sha256(machine).hexdigest()!='f909d7eaa061e2fe304778b77da1e767585fef7218d36493796efa9bfa8bb916': raise ValueError()
 fd=os.open('/etc/jiangkong/db-backup-database.env',os.O_RDONLY|os.O_NOFOLLOW)
 try:
  a=os.fstat(fd)
  if not stat.S_ISREG(a.st_mode) or a.st_uid!=0 or a.st_mode&0o077 or a.st_nlink!=1 or a.st_size>262144: raise ValueError()
  raw=b''
  while len(raw)<=262144:
   b=os.read(fd,65536)
   if not b: break
   raw+=b
  z=os.fstat(fd)
  if len(raw)!=a.st_size or (a.st_dev,a.st_ino,a.st_size,a.st_mtime_ns,a.st_ctime_ns)!=(z.st_dev,z.st_ino,z.st_size,z.st_mtime_ns,z.st_ctime_ns): raise ValueError()
 finally: os.close(fd)
 values=[x[13:] for x in raw.decode('utf8').splitlines() if x.startswith('DATABASE_URL=')]
 if len(values)!=1: raise ValueError()
 value=values[0]
 if value.startswith(('"',"'")):
  if len(value)<2 or value[-1]!=value[0]: raise ValueError()
  value=value[1:-1]
 u=urllib.parse.urlsplit(value)
 if u.scheme not in ('postgres','postgresql') or u.hostname not in ('localhost','127.0.0.1','::1') or (5432 if u.port is None else u.port)!=5432 or not u.username or u.fragment or not u.path.startswith('/'): raise ValueError()
 params=urllib.parse.parse_qsl(u.query,keep_blank_values=True,strict_parsing=True) if u.query else []
 if len({k for k,v in params})!=len(params) or any(k not in ('schema','sslmode','connection_limit','pool_timeout','connect_timeout') for k,v in params): raise ValueError()
 role=urllib.parse.unquote(u.username);db=urllib.parse.unquote(u.path[1:])
 if not re.fullmatch('[a-z_][a-z0-9_$]{0,62}',role) or not re.fullmatch('[A-Za-z0-9_]+',db): raise ValueError()
 sql="BEGIN READ ONLY; SELECT encode(sha256(convert_to(system_identifier::text||'|'||current_database()||'|public','UTF8')),'hex')='90e196a0abec5871d16acf38c54f4a496f749b498aaa53dbccd21c0cd75fdeb9' FROM pg_control_system(); ROLLBACK;"
 q=subprocess.run(['/usr/sbin/runuser','-u','postgres','--','/usr/bin/psql','-X','-qAt','-w','-v','ON_ERROR_STOP=1','-h','/var/run/postgresql','-p','5432','-d',db],input=sql.encode(),stdout=subprocess.PIPE,stderr=subprocess.DEVNULL,timeout=15,env={'PATH':'/usr/bin:/bin','LANG':'C','LC_ALL':'C'})
 if q.returncode!=0 or q.stdout.strip()!=b't': raise ValueError()
 actual=hashlib.sha256(role.encode('utf8')).hexdigest().encode()
 match=next((i for i,c in enumerate(choices) if hmac.compare_digest(actual,c)),None)
 print('DIFFERENT' if match is None else 'SAME' if len(choices)==1 else 'MATCH '+str(match))
except BaseException: print('UNKNOWN')
`;
function matchedOnlineBackupRole(digests){
 const encoded=Buffer.from(REMOTE_READER_COMPARE).toString('base64');
 const command=`'exec(__import__("base64").b64decode("${encoded}"))'`;
 const p=spawnSync('/usr/bin/ssh',['-T','-o','BatchMode=yes','-o','StrictHostKeyChecking=yes','-o','ClearAllForwardings=yes','-o','ConnectTimeout=10',
  'jgzg-prod','sudo','-n','/usr/bin/python3','-I','-B','-c',command],{input:digests.join('\n')+'\n',encoding:'utf8',timeout:50000,maxBuffer:1024,env:{PATH:'/usr/bin:/bin',LANG:'C',LC_ALL:'C'}});
 need(!p.error&&p.status===0,'PROOF');
 if(digests.length===1){need(p.stdout==='SAME\n','PROOF');return digests[0];}
 const result=/^MATCH (0|[1-9]\d?)\n$/u.exec(p.stdout);
 need(result&&Number(result[1])<digests.length,'PROOF');return digests[Number(result[1])];
}
function createOnlineBackupReader(baseline,identity){
 assertBackupAclTarget(baseline,identity);need(baseline.scope==='ONLINE_REHEARSAL_ONLY'&&baseline.dumpSha256===ONLINE_DUMP&&
  baseline.globalsSha256===ONLINE_GLOBALS&&
  baseline.catalogSha256==='a58255d4af69a705ea278c8ee9efaa1c2e63476fb7871175e63f11eb1e82e2b6','PROOF');
 const sql=`BEGIN READ ONLY; SELECT coalesce(json_agg(json_build_object('object',c.relname,'name',r.rolname,'oid',r.oid::text,
 'valid',a.grantor=c.relowner AND a.privilege_type='SELECT' AND NOT a.is_grantable AND r.rolcanlogin AND NOT(r.rolsuper OR r.rolcreaterole OR r.rolcreatedb OR r.rolreplication OR r.rolbypassrls),
 'caller',EXISTS(SELECT 1 FROM public.jg_contract_direct_pending_binding_v1 p WHERE p."protocolVersion"=1 AND a.grantee=ANY(p."fileCallerOids"))) ORDER BY c.relname),'[]'::json)
 FROM pg_class c CROSS JOIN LATERAL aclexplode(c.relacl) a LEFT JOIN pg_roles r ON r.oid=a.grantee
 WHERE c.oid IN ('public.jg_contract_direct_review_retention_binding_v1'::regclass,'public.jg_contract_direct_archive_binding_v1'::regclass,'public.jg_contract_direct_archive_retention_binding_v1'::regclass)
 AND a.grantee<>c.relowner AND a.grantee<>to_regrole(${lit(baseline.runtimeName)})::oid; ROLLBACK;`;
 let rows;try{rows=JSON.parse(runBackupAclTargetSql(baseline,identity,'admin',sql));}catch{throw Error('TASK16_BACKUP_ACL_PROOF');}
 const names=['jg_contract_direct_review_retention_binding_v1','jg_contract_direct_archive_binding_v1','jg_contract_direct_archive_retention_binding_v1'];
 need(Array.isArray(rows)&&rows.length===3&&new Set(rows.map(x=>x.object)).size===3&&rows.every(x=>names.includes(x.object)&&x.valid===true&&x.caller===false&&
  typeof x.name==='string'&&/^[a-z_][a-z0-9_$]{0,62}$/u.test(x.name)&&/^[1-9][0-9]{0,9}$/u.test(x.oid)&&x.name===rows[0].name&&x.oid===rows[0].oid),'PROOF');
 matchedOnlineBackupRole([sha(rows[0].name)]);assertBackupAclTarget(baseline,identity);
 const proof=Object.freeze({status:'ONLINE_READER_NOT_FREEZE',executionAllowed:false});syntheticReaders.set(proof,{baseline,identity,oid:rows[0].oid});return proof;
}
function createFrozenBackupReader(baseline,identity){
 const frozen=frozenTailBaselines.get(baseline);need(frozen&&baseline.scope==='FROZEN_BACKUP','PROOF');
 assertBackupAclTarget(baseline,identity);
 frozen.resource.bindPrefixLedger(frozen.target,identity,frozen.source.profile.ledger.slice(0,213));
 const sql=`BEGIN READ ONLY; SELECT coalesce(json_agg(json_build_object('object',c.relname,'name',r.rolname,'oid',r.oid::text,
 'valid',a.grantor=c.relowner AND a.privilege_type='SELECT' AND NOT a.is_grantable AND r.rolcanlogin AND NOT(r.rolsuper OR r.rolcreaterole OR r.rolcreatedb OR r.rolreplication OR r.rolbypassrls),
 'caller',EXISTS(SELECT 1 FROM public.jg_contract_direct_pending_binding_v1 p WHERE p."protocolVersion"=1 AND a.grantee=ANY(p."fileCallerOids"))) ORDER BY c.relname),'[]'::json)
 FROM pg_class c CROSS JOIN LATERAL aclexplode(c.relacl) a LEFT JOIN pg_roles r ON r.oid=a.grantee
 WHERE c.oid IN ('public.jg_contract_direct_review_retention_binding_v1'::regclass,'public.jg_contract_direct_archive_binding_v1'::regclass,'public.jg_contract_direct_archive_retention_binding_v1'::regclass)
 AND a.grantee<>c.relowner AND a.grantee<>to_regrole(${lit(baseline.runtimeName)})::oid; ROLLBACK;`;
 let rows;try{rows=JSON.parse(runBackupAclTargetSql(baseline,identity,'admin',sql));}catch{throw Error('TASK16_BACKUP_ACL_PROOF');}
 const names=['jg_contract_direct_review_retention_binding_v1','jg_contract_direct_archive_binding_v1','jg_contract_direct_archive_retention_binding_v1'];
 need(Array.isArray(rows)&&rows.length===3&&new Set(rows.map(x=>x.object)).size===3&&rows.every(x=>names.includes(x.object)&&x.valid===true&&x.caller===false&&
  x.name===frozen.backupRole&&/^[1-9][0-9]{0,9}$/u.test(x.oid)&&x.oid===rows[0].oid),'PROOF');
 const proof=Object.freeze({status:'FROZEN_READER_NOT_ADMISSION',executionAllowed:false});syntheticReaders.set(proof,{baseline,identity:{...identity},oid:rows[0].oid});return proof;
}
function requireBackupReaderOid(proof,baseline,identity){
 const saved=proof&&syntheticReaders.get(proof);need(saved&&saved.baseline===baseline&&identity&&
  ['databaseOid','systemIdentifier','ownerOid','adminOid','started'].every(k=>saved.identity[k]===identity[k])&&['SYNTHETIC_TEST_ONLY','ONLINE_REHEARSAL_ONLY','FROZEN_BACKUP'].includes(baseline.scope),'PROOF');
 assertBackupAclTarget(baseline,identity);return saved.oid;
}
function runBackupAclTargetPrisma(baseline,identity,stage,databaseUrl){
 assertBackupAclTarget(baseline,identity);const frozen=frozenTailBaselines.get(baseline);
 const shard=voucherShardTargets.get(baseline);
 if(shard){shard.migrate(stage,databaseUrl);assertBackupAclTarget(baseline,identity);return true;}
 if(frozen)return frozen.resource.runBackupAclTargetPrisma(frozen.target,identity,stage,databaseUrl);
 const t=targets.get(baseline);let url;
 try{url=new URL(databaseUrl);}catch{throw Error('TASK16_BACKUP_ACL_TARGET');}
 need(path.isAbsolute(stage)&&url.protocol==='postgresql:'&&url.hostname==='127.0.0.1'&&decodeURIComponent(url.username)===t.owner&&
  !url.password&&url.pathname==='/rehearsal'&&url.searchParams.get('sslmode')==='require','TARGET');
 const dest='/tmp/jg-prefix-'+randomBytes(12).toString('hex');
 let p=spawnSync(t.docker,['exec',t.cid,'mkdir','-m','755',dest],{env:t.env,timeout:10000});need(!p.error&&p.status===0,'TARGET');
 const archive=spawnSync('/usr/bin/tar',['-cf','-','-C',stage,'.'],{env:t.env,timeout:60000,maxBuffer:64*1024*1024});
 need(!archive.error&&archive.status===0&&Buffer.isBuffer(archive.stdout),'TARGET');
 p=spawnSync(t.docker,['exec','-i',t.cid,'tar','-xf','-','-C',dest],{input:archive.stdout,env:t.env,timeout:60000});need(!p.error&&p.status===0,'TARGET');
 const prisma='/qualification/source/node_modules/.pnpm/prisma@5.22.0/node_modules/prisma/build/index.js';
 const engine='/qualification/source/node_modules/.pnpm/@prisma+engines@5.22.0/node_modules/@prisma/engines/schema-engine-debian-openssl-3.0.x';
 p=spawnSync(t.docker,['exec','-i','-e','DATABASE_URL='+databaseUrl,'-e','CI=true','-e','CHECKPOINT_DISABLE=1','-e','PRISMA_HIDE_UPDATE_MESSAGE=1',
  '-e','PRISMA_SCHEMA_ENGINE_BINARY='+engine,t.cid,'node',prisma,'migrate','deploy','--schema',dest+'/schema.prisma'],{env:t.env,timeout:1800000,maxBuffer:1024*1024});
 need(!p.error&&p.status===0,'TARGET_PRISMA_UNKNOWN');assertBackupAclTarget(baseline,identity);return true;
}
function remainingFundsFailureClass(child,report){
 if(child?.error?.code==='ETIMEDOUT')return 'TIMEOUT';
 if(child?.signal)return 'SIGNAL';
 if(!report||!Array.isArray(report.testResults))return 'REPORT_UNAVAILABLE';
 const messages=report.testResults.flatMap(s=>(s.assertionResults??[]).flatMap(a=>a.failureMessages??[])).filter(x=>typeof x==='string').join('\n');
 for(const code of ['42501','23505','23503','P2002','P2003','P2025','P2034'])if(new RegExp(`\\b${code}\\b`,'u').test(messages))return `DATABASE_${code}`;
 return report.success===false?'ASSERTION_OR_BUSINESS':'SCOPE_OR_EXIT';
}
function remainingFundsFailedOrdinals(rows,titles){
 if(!Array.isArray(rows))return [];
 return rows.map((row,index)=>row.status==='failed'?(titles?titles.indexOf(row.title)+1:index+1):0).filter(n=>Number.isInteger(n)&&n>0&&n<=100);
}
function remainingPol05Diagnostic(report){
 const messages=(report?.testResults??[]).flatMap(s=>(s.assertionResults??[]).filter(a=>a.status==='failed').flatMap(a=>a.failureMessages??[])).filter(x=>typeof x==='string').join('\n');
 const lines=[...messages.matchAll(/pol05-operating-source-facts\.spec\.ts:(\d{1,4}):\d{1,4}/gu)].map(m=>Number(m[1])).filter(n=>n>0&&n<=2000);
 const objects=[['OPERATING_FACT',/permission denied for (?:table|relation) ["']?OperatingFact["']?\b/iu],['OPERATING_IMPACT',/permission denied for (?:table|relation) ["']?OperatingImpactEntry["']?\b/iu],['SECRET',/permission denied for (?:table|relation) ["']?OperatingLedgerWriteSecret["']?\b/iu],['ROUTINE',/permission denied for function/iu],['ROLE',/permission denied to set role/iu]];
 return {lines:[...new Set(lines)].sort((a,b)=>a-b),objects:objects.filter(([,pattern])=>pattern.test(messages)).map(([name])=>name)};
}
function remainingDraftDiagnostic(report){
 const messages=(report?.testResults??[]).flatMap(s=>(s.assertionResults??[]).filter(a=>a.status==='failed').flatMap(a=>a.failureMessages??[])).filter(x=>typeof x==='string').join('\n');
 const lines=[...messages.matchAll(/contract-draft-aggregate-concurrency\.spec\.ts:(\d{1,4}):\d{1,4}/gu)].map(m=>Number(m[1])).filter(n=>n>0&&n<=2000);
 const categories=[['EXPECT',/expect\(/u],['EXPECTED_RECEIVED',/Expected:[\s\S]*Received:/u],['DATABASE',/\b(?:42501|23502|23503|23505|23514|P2002|P2003|P2010|P2025|P2034)\b/u],['TIMEOUT',/Exceeded timeout|timed out/iu],['TYPE',/TypeError/u]];
 return {lines:[...new Set(lines)].sort((a,b)=>a-b),categories:categories.filter(([,pattern])=>pattern.test(messages)).map(([name])=>name)};
}
function withRemainingFundsIssuerMembership(run,owner,body){
 const issuer='jg_payment_execution_payer_issuer';let attempted=false;
 const preimage=`SELECT (EXISTS(SELECT FROM pg_roles WHERE rolname=${lit(issuer)} AND NOT (rolcanlogin OR rolsuper OR rolcreaterole OR rolcreatedb OR rolreplication OR rolbypassrls)) AND EXISTS(SELECT FROM pg_roles WHERE rolname=${lit(owner)} AND NOT rolsuper) AND NOT pg_has_role(${lit(owner)},${lit(issuer)},'MEMBER'))::text;`;
 const member=`SELECT pg_has_role(${lit(owner)},${lit(issuer)},'MEMBER')::text;`;
 try{need(run(preimage).trim()==='true','SYNTHETIC_BUSINESS_ROLE');attempted=true;run(`GRANT ${ident(issuer)} TO ${ident(owner)} WITH INHERIT FALSE, SET TRUE;`);return body();}
 finally{if(attempted){const state=run(member).trim();need(state==='true'||state==='false','SYNTHETIC_BUSINESS_ROLE');if(state==='true')run(`REVOKE ${ident(issuer)} FROM ${ident(owner)};`);need(run(preimage).trim()==='true','SYNTHETIC_BUSINESS_ROLE');}}
}

// Runs two fixed original owner lanes on one isolated target, in their original order.
const remainingAccountTargets=new WeakSet();
function cleanupRemainingTakeover({secretAttempted,configAttempted,privateSecretSql,truth,secret,secretEmpty,configEmpty,owner,adminSql}){
 let failed=false;
 if(secretAttempted)try{privateSecretSql(`DELETE FROM public."OperatingLedgerWriteSecret" WHERE "id"=1 AND public.crypt('${secret}',"secretHash")="secretHash";`);need(truth('owner',secretEmpty),'SYNTHETIC_BUSINESS_SECRET');}catch{failed=true;}
 if(configAttempted)try{adminSql(`ALTER ROLE ${ident(owner)} RESET ALL;`);need(truth('admin',configEmpty),'SYNTHETIC_BUSINESS_LOG');}catch{failed=true;}
 return !failed;
}
function historicalFinancialPreimageSql(){const tables=['User','CompanyEntity','Project','ProjectAffiliateAssignment','BusinessParty','BusinessPartyVersion','Contract','ContractVersion','PaymentTermsVersion','FileObject','WageApprovedSourceVersion','WageStatement','WageStatementVersion','WagePersonLine','WageCreditorBreakdown','WageServiceBasisBinding','WageProjectAllocation','WagePayableRef','PaymentRequest','PaymentExecution','PayableSettlementCase','PayableSettlementAllocation'];const predicates=tables.map(table=>`SELECT 1 FROM public.${ident(table)} WHERE "id"::text LIKE '22400000-0000-4000-8000-%'`);predicates.push(`SELECT 1 FROM public."CompanyEntity" WHERE "unifiedSocialCreditCode"='91310000POL224TEST'`,`SELECT 1 FROM public."Project" WHERE "code"='POL224-PG'`,`SELECT 1 FROM public."Contract" WHERE "code"='POL224-CONTRACT'`,`SELECT 1 FROM public."PaymentRequest" WHERE "code"='POL224-PAYMENT-REQUEST'`,`SELECT 1 FROM public."FileObject" WHERE "objectKey" IN ('pol224/payment-voucher.pdf','pol224/wage-source.json')`,`SELECT 1 FROM public."WageApprovedSourceVersion" WHERE "externalReference"='POL224-WAGE-SOURCE'`);return `SELECT to_json(NOT EXISTS(${predicates.join(' UNION ALL ')}));`; }
function runSyntheticRemainingFunds354(baseline,identity,{accountBatch=false,affiliateBatch=false,takeoverBatch=false,definitionBatch=false,profileBatch=false,draftBatch=false,financialBatch=false}={}){
 assertBackupAclTarget(baseline,identity);const t=targets.get(baseline);need(t.synthetic&&baseline.scope==='SYNTHETIC_TEST_ONLY','SYNTHETIC_TARGET');
 need([accountBatch,affiliateBatch,takeoverBatch,definitionBatch,profileBatch,draftBatch,financialBatch].filter(Boolean).length<=1,'SYNTHETIC_BUSINESS_SCOPE');
 if(accountBatch||affiliateBatch||takeoverBatch||definitionBatch||profileBatch||draftBatch||financialBatch){need(!remainingAccountTargets.has(baseline),'SYNTHETIC_BUSINESS_TARGET_USED');remainingAccountTargets.add(baseline);t.accountBatch=true;}
 const root=path.resolve(__dirname,'../../..'),profilePath=path.join(root,'.github/task12-install-289/remaining-owner-modes.json');
 need(sha(fs.readFileSync(profilePath))==='12e71b888d13296d49dc769d9dd61e4b7be00832ad1ce597f27f456fbe87593c','SYNTHETIC_BUSINESS_SOURCE');
 const profiles=JSON.parse(fs.readFileSync(profilePath,'utf8')),files=financialBatch?[
  ['financial-special','src/operating-takeover/historical-financial-takeover.pg.spec.ts',4,'RUN_POL224_HISTORICAL_FINANCIAL_PG','POL224_HISTORICAL_FINANCIAL_DATABASE_URL','JG_GENERIC_289_RUN_ID']
 ]:draftBatch?[
  ['draft-special','src/database/contract-draft-aggregate-concurrency.spec.ts',8,'RUN_CONTRACT_DRAFT_AGGREGATE_DATABASE','CONTRACT_DRAFT_AGGREGATE_DATABASE_URL','JG_REMAINING_289_PRIMARY_ID']
 ]:profileBatch?[
  ['participant-history','src/database/project-operating-profile-db.spec.ts',19,'RUN_PROJECT_OPERATING_PROFILE_DB_TESTS','DATABASE_URL','JG_PARTICIPANT_HISTORY_289_RUN_ID']
 ]:definitionBatch?[
  ['business-definition','src/database/business-entry-definition-postgres.owned282.spec.ts',8,'RUN_PROJECT_OPERATING_PROFILE_DB_TESTS','DATABASE_URL','TASK_BUSINESS_DEFINITION_282_RUN_ID']
 ]:takeoverBatch?[
  ['takeover-task1','src/database/contract-takeover-confirmation-concurrency.spec.ts',3,'RUN_CONTRACT_TAKEOVER_CONFIRMATION_CONCURRENCY','CONTRACT_TAKEOVER_CONFIRMATION_DATABASE_URL','JG_TAKEOVER_TASK1_289_RUN_ID'],
  ['takeover-task1','src/database/contract-takeover-balance-concurrency.spec.ts',2,'RUN_CONTRACT_TAKEOVER_BALANCE_CONCURRENCY','CONTRACT_TAKEOVER_BALANCE_DATABASE_URL','JG_TAKEOVER_TASK1_289_RUN_ID'],
  ['takeover-correction','src/database/contract-takeover-correction-concurrency.spec.ts',2,'RUN_CONTRACT_TAKEOVER_CORRECTION_CONCURRENCY','CONTRACT_TAKEOVER_CORRECTION_DATABASE_URL','JG_TAKEOVER_CORRECTION_289_RUN_ID'],
  ['spot-material','src/database/spot-material-classification-concurrency.owned282.spec.ts',1,'RUN_SPOT_MATERIAL_CLASSIFICATION_DATABASE','SPOT_MATERIAL_CLASSIFICATION_DATABASE_URL','TASK_SPOT_MATERIAL_282_RUN_ID'],
  ['generic-batch','src/database/clearing-concurrency.spec.ts',1,'RUN_CLEARING_DATABASE','DATABASE_URL','JG_GENERIC_289_RUN_ID'],
  ['generic-batch','src/database/operating-source-replay-consistency.spec.ts',1,'RUN_OPERATING_SOURCE_REPLAY_DATABASE','OPERATING_LEDGER_DATABASE_URL','JG_GENERIC_289_RUN_ID'],
  ['generic-batch','src/database/pol05-operating-source-facts.spec.ts',2,'RUN_POL05_OPERATING_SOURCE_DATABASE','OPERATING_LEDGER_DATABASE_URL','JG_GENERIC_289_RUN_ID']
 ]:affiliateBatch?[
  ['affiliate-subject','src/database/project-affiliate-subject-db.spec.ts',2,'RUN_PROJECT_AFFILIATE_DB_TESTS','DATABASE_URL','JG_GENERIC_289_RUN_ID'],
  ['generic-batch','src/database/project-affiliate-business-fact-db.spec.ts',3,'RUN_PROJECT_AFFILIATE_BUSINESS_DB_TESTS','DATABASE_URL','JG_GENERIC_289_RUN_ID'],
  ['generic-batch','src/database/project-external-upstream-db.spec.ts',2,'RUN_PROJECT_EXTERNAL_UPSTREAM_DB_TESTS','DATABASE_URL','JG_GENERIC_289_RUN_ID']
 ]:accountBatch?[
  ['generic-batch','src/database/project-upstream-fund-fact-db.spec.ts',2,'RUN_PROJECT_UPSTREAM_FUND_DB_TESTS','DATABASE_URL','JG_GENERIC_289_RUN_ID'],
  ['generic-batch','src/database/fund-account-postgres.spec.ts',12,'RUN_REGISTERED_FUND_ACCOUNT_DATABASE','DATABASE_URL','JG_GENERIC_289_RUN_ID']
 ]:[
  ['project-funding','src/database/project-funding-availability-concurrency.spec.ts',1,'RUN_PROJECT_FUNDING_DATABASE','PROJECT_FUNDING_DATABASE_URL','JG_PROJECT_FUNDING_289_RUN_ID'],
  ['payable-settlement','src/database/payable-settlement-concurrency.spec.ts',20,'RUN_PAYABLE_SETTLEMENT_DATABASE','PAYABLE_SETTLEMENT_DATABASE_URL','JG_PAYABLE_SETTLEMENT_289_RUN_ID']
 ];
 const specialPath=path.join(root,'.github/task12-install-289/remaining-special.json');let draftSpecial,draftHelper,draftTitles;
 if(draftBatch){need(sha(fs.readFileSync(specialPath))==='a0348d49dd259e5372e01125d3159259b2001a5c8bf41d08ca8f24a2c724ba01','SYNTHETIC_BUSINESS_SOURCE');draftSpecial=JSON.parse(fs.readFileSync(specialPath,'utf8')).cleanup.mounts;const base=path.join(root,'.github/task12-install-289/remaining-special/cleanup');const load=name=>{const bytes=fs.readFileSync(path.join(base,name),'utf8');need(sha(bytes)===draftSpecial[name]?.sha256,'SYNTHETIC_BUSINESS_SOURCE');return bytes;};draftHelper=load('fixtures/remaining-289-cleanup-fixture.ts');const inventory=JSON.parse(load('original-jest-inventory.json'));const row=inventory.find(v=>v.file==='src/database/contract-draft-aggregate-concurrency.spec.ts');draftTitles=row?.registered?.map(v=>v.title);need(draftTitles?.length===8,'SYNTHETIC_BUSINESS_SOURCE');}
 const financialPath=path.join(root,'.github/task12-install-295/contract-finance/historical-financial-profile.json');let financialProfile;if(financialBatch){need(sha(fs.readFileSync(financialPath))==='bd6a758fd4af6d6b8f5d36d9dfd57b4c1db75471810439ca5c87424ac6b8ba89','SYNTHETIC_BUSINESS_SOURCE');financialProfile=JSON.parse(fs.readFileSync(financialPath,'utf8')).financial;need(financialProfile?.spec==='src/operating-takeover/historical-financial-takeover.pg.spec.ts'&&financialProfile.titles?.length===4,'SYNTHETIC_BUSINESS_SOURCE');}
 const original=files.map(([lane,file,count,flag,urlFlag,runFlag])=>{const expected=financialBatch?{count:4,sha:financialProfile.sha,titles:financialProfile.titles}:draftBatch?{count:8,sha:draftSpecial['fixtures/contract-draft-aggregate-concurrency.spec.ts']?.sha256,titles:draftTitles}:profiles[lane]?.files?.[file];need((profileBatch?expected?.count===32:expected?.count===count)&&/^[a-f0-9]{64}$/u.test(expected.sha),'SYNTHETIC_BUSINESS_SOURCE');let content=fs.readFileSync(financialBatch?path.join(root,'services/api',file):draftBatch?path.join(root,'.github/task12-install-289/remaining-special/cleanup/fixtures/contract-draft-aggregate-concurrency.spec.ts'):path.join(root,'.github/task12-install-289/remaining-fixtures',file),'utf8');need(sha(content)===expected.sha,'SYNTHETIC_BUSINESS_SOURCE');let titles=expected.titles;if(takeoverBatch&&file.endsWith('contract-takeover-confirmation-concurrency.spec.ts')){content=fs.readFileSync(path.join(root,'services/api',file),'utf8');need(sha(content)==='457588e2260de310af13f40120757ca0715ca72e018397fcc67558616a46dff4','SYNTHETIC_BUSINESS_SOURCE');}if(lane==='payable-settlement'){content=fs.readFileSync(path.join(root,'services/api',file),'utf8');need(sha(content)==='189ced1c5be9d482ff2b4558da5a342bb790b4245bc907f98639f6e6f9e35393','SYNTHETIC_BUSINESS_SOURCE');titles=[...expected.titles.slice(0,16),'replays one historical allocation and immutable receipt under an idempotent race','retains historical cross-company evidence and rejects fresh settlement commands','task07 retains frozen cross-company payment evidence after both companies leave new selections','rejects fresh dedicated allocation without creating any cases, allocations, receipts or audit events'];}const replace=(a,b)=>{need(content.split(a).length===2,'SYNTHETIC_BUSINESS_SOURCE');content=content.replace(a,b);};if(accountBatch){if(file.endsWith('fund-account-postgres.spec.ts')){replace('target.pathname === `/jg_task01_${process.env.JG_GENERIC_289_RUN_ID}`',`target.pathname === ${JSON.stringify('/'+identity.database)}`);replace('target.username === "jg_task01_owner"',`target.username === ${JSON.stringify(identity.ownerName)}`);}}else if(financialBatch){}else if(draftBatch){replace('expect(saved.draftOperationAvailableActions).not.toContain("submit_contract_draft");','expect(saved.draftOperationAvailableActions).toContain("submit_contract_draft");');for(const [before,after] of [['port !== "5432"','port === "5432"'],['url.username === "jg_task01_owner"',`url.username === ${JSON.stringify(identity.ownerName)}`],['url.pathname === "/jg_task01_" + runId',`url.pathname === ${JSON.stringify('/'+identity.database)}`]]){need(draftHelper.split(before).length===2,'SYNTHETIC_BUSINESS_SOURCE');draftHelper=draftHelper.replace(before,after);}}else if(profileBatch){replace('url.pathname === `/jg_task01_${runId}`',`url.pathname === ${JSON.stringify('/'+identity.database)}`);replace('url.username === "jg_task01_owner"',`url.username === ${JSON.stringify(identity.ownerName)}`);}else if(definitionBatch){replace('url.pathname !== `/jg_task01_${ownedRun}`',`url.pathname !== ${JSON.stringify('/'+identity.database)}`);replace('url.username !== "jg_task01_owner"',`url.username !== ${JSON.stringify(identity.ownerName)}`);}else if(takeoverBatch&&lane==='generic-batch'){replace('parsed.pathname === `/jg_task01_${process.env.JG_GENERIC_289_RUN_ID}`',`parsed.pathname === ${JSON.stringify('/'+identity.database)}`);replace('parsed.username === "jg_task01_owner"',`parsed.username === ${JSON.stringify(identity.ownerName)}`);}else if(takeoverBatch&&lane==='spot-material'){replace('url.pathname === "/jg_task01_" + process.env.TASK_SPOT_MATERIAL_282_RUN_ID',`url.pathname === ${JSON.stringify('/'+identity.database)}`);replace('url.username === "jg_task01_owner"',`url.username === ${JSON.stringify(identity.ownerName)}`);}else if(!affiliateBatch){replace('url.pathname === `/jg_task01_${ownedRun}`',`url.pathname === ${JSON.stringify('/'+identity.database)}`);replace('url.username === "jg_task01_owner"',`url.username === ${JSON.stringify(identity.ownerName)}`);}return {file,count,flag,urlFlag,runFlag,content,titles};});
 const label=spawnSync(t.docker,['image','inspect',t.image,'--format','{{index .Config.Labels "org.jiangkong.contract-finance.source-sha"}}'],{env:t.env,encoding:'utf8',timeout:10000});need(!label.error&&label.status===0&&label.stdout.trim()===baseline.syntheticSourceSha,'SYNTHETIC_BUSINESS_SOURCE');
 const checks=require('../../../.github/task12-install-295/contract-finance/issue-ordered/post-business-checks.cjs');
 const read=q=>JSON.parse(runBackupAclTargetSql(baseline,identity,'owner',`BEGIN READ ONLY;\n${q}\nROLLBACK;`));
 const ledger=()=>{const rows=read(`SELECT coalesce(json_agg(json_build_object('name',migration_name,'sha256',checksum,'finished',finished_at IS NOT NULL,'rolledBack',rolled_back_at IS NOT NULL) ORDER BY migration_name COLLATE "C",started_at,id),'[]'::json) FROM public._prisma_migrations;`);assertSyntheticStageLedger(baseline,identity,354,rows);};
 const b7=captureIssue413B7(baseline,identity),multi=captureIssue413MultiWitness(baseline,identity),history=captureIssue413History(baseline,identity);
 const fundSql=checks.orderedFundCatalogs(identity.ownerOid),fund=()=>Object.fromEntries(Object.entries(fundSql).map(([k,q])=>[k,read(q)])),fundBefore=fund();checks.assertOrderedFundCatalogs(fundBefore,fundBefore);ledger();
 if(accountBatch)need(read(`SELECT count(*)::int FROM public."RegisteredFundAccount" WHERE "scopeKey"='public_cash' OR "kind"='public_cash';`)===0,'SYNTHETIC_BUSINESS_PREIMAGE');
 if(financialBatch)need(read(historicalFinancialPreimageSql())===true,'SYNTHETIC_BUSINESS_PREIMAGE');
 if(accountBatch||affiliateBatch||takeoverBatch||definitionBatch||profileBatch||draftBatch||financialBatch){const active=runBackupAclTargetSql(baseline,identity,'admin',"SELECT count(*)::int FROM pg_stat_activity WHERE backend_type='client backend' AND pid<>pg_backend_pid();").trim();need(active==='0','SYNTHETIC_BUSINESS_EXCLUSIVE');}
 const secret=takeoverBatch?randomBytes(32).toString('hex'):null;let configAttempted=false,secretAttempted=false;
 const secretEmpty=`SELECT NOT EXISTS(SELECT FROM public."OperatingLedgerWriteSecret");`;
 const privateSecretSql=sql=>runBackupAclTargetSql(baseline,identity,'admin',`BEGIN;\nSET LOCAL log_statement='none';\nSET LOCAL log_min_error_statement='panic';\nSET LOCAL log_min_duration_statement=-1;\nSET LOCAL log_min_duration_sample=-1;\nSET LOCAL log_duration=off;\nSET LOCAL log_parameter_max_length_on_error=0;\nSET LOCAL ROLE ${ident(identity.ownerName)};\n${sql}\nCOMMIT;`);
 const truth=(actor,query)=>['true','t'].includes(runBackupAclTargetSql(baseline,identity,actor,query).trim());
 const configEmpty=`SELECT rolconfig IS NULL FROM pg_roles WHERE rolname=${lit(identity.ownerName)};`;
 const logSettings=[['log_statement','none'],['log_min_error_statement','panic'],['log_min_duration_statement','-1'],['log_min_duration_sample','-1'],['log_duration','off'],['log_statement_sample_rate','0'],['log_transaction_sample_rate','0'],['log_parameter_max_length_on_error','0'],['debug_print_parse','off'],['debug_print_rewritten','off'],['debug_print_plan','off']];
 if(takeoverBatch){need(truth('admin',configEmpty)&&truth('owner',secretEmpty),'SYNTHETIC_BUSINESS_PREIMAGE');need(truth('owner',`SELECT NOT has_table_privilege(${lit(baseline.runtimeName)},'public."OperatingLedgerWriteSecret"','SELECT,INSERT,UPDATE,DELETE') AND NOT has_any_column_privilege(${lit(baseline.runtimeName)},'public."OperatingLedgerWriteSecret"','SELECT,INSERT,UPDATE');`),'SYNTHETIC_BUSINESS_SECRET');}
 try{
  if(takeoverBatch){configAttempted=true;runBackupAclTargetSql(baseline,identity,'admin',`BEGIN; ${logSettings.map(([name,value])=>`ALTER ROLE ${ident(identity.ownerName)} SET ${name}=${lit(value)};`).join(' ')} COMMIT;`);need(truth('owner',`SELECT ${logSettings.map(([name,value])=>`current_setting(${lit(name)})=${lit(value)}`).join(' AND ')};`),'SYNTHETIC_BUSINESS_LOG');secretAttempted=true;privateSecretSql(`INSERT INTO public."OperatingLedgerWriteSecret" ("id","secretHash") VALUES (1,public.crypt('${secret}',public.gen_salt('bf')));`);need(['t','true'].includes(privateSecretSql(`SELECT EXISTS(SELECT FROM public."OperatingLedgerWriteSecret" WHERE "id"=1 AND public.crypt('${secret}',"secretHash")="secretHash");`).trim()),'SYNTHETIC_BUSINESS_SECRET');}

  const setup=spawnSync(t.docker,['exec',t.cid,'bash','-c','mkdir -p /tmp/qualification/source/packages /tmp/qualification/source/services; test -e /tmp/qualification/source/node_modules || ln -s /qualification/source/node_modules /tmp/qualification/source/node_modules; test -e /tmp/qualification/source/packages/shared-domain || ln -s /qualification/source/packages/shared-domain /tmp/qualification/source/packages/shared-domain; test -d /tmp/qualification/source/services/api || cp -a /qualification/source/services/api /tmp/qualification/source/services/api'],{env:t.env,timeout:60000});need(!setup.error&&setup.status===0,'SYNTHETIC_BUSINESS_SETUP');
  if(takeoverBatch){const ca=spawnSync(t.docker,['exec',t.cid,'cp','/tmp/pgdata/server.crt','/tmp/qualification/ca.crt'],{env:t.env,timeout:10000});need(!ca.error&&ca.status===0,'SYNTHETIC_BUSINESS_SETUP');}
  if(draftBatch){enableSyntheticOwnerScram(baseline,identity);const ca=spawnSync(t.docker,['exec',t.cid,'bash','-c','mkdir -p /tmp/jg394-synthetic && cp /tmp/pgdata/server.crt /tmp/jg394-synthetic/ca.crt'],{env:t.env,timeout:10000});need(!ca.error&&ca.status===0,'SYNTHETIC_BUSINESS_SETUP');const helper=spawnSync(t.docker,['exec','-i',t.cid,'tee','/tmp/qualification/source/services/api/src/database/remaining-289-cleanup-fixture.ts'],{env:t.env,input:draftHelper,timeout:10000,maxBuffer:1024*1024});need(!helper.error&&helper.status===0,'SYNTHETIC_BUSINESS_SETUP');}
  const cert=draftBatch?'%2Ftmp%2Fjg394-synthetic%2Fca.crt':takeoverBatch?'%2Ftmp%2Fqualification%2Fca.crt':'%2Ftmp%2Fpgdata%2Fserver.crt';const password=draftBatch?`:${encodeURIComponent(t.ownerSecret)}`:'';const url=`postgresql://${encodeURIComponent(identity.ownerName)}${password}@127.0.0.1:5432/rehearsal?sslmode=require&sslaccept=strict&sslcert=${cert}${definitionBatch?'&connection_limit=2':''}`,runId=randomBytes(16).toString('hex');
  for(const [index,item] of original.entries()){
   const file='/tmp/qualification/source/services/api/'+item.file,w=spawnSync(t.docker,['exec','-i',t.cid,'tee',file],{env:t.env,input:item.content,timeout:10000,maxBuffer:1024*1024});need(!w.error&&w.status===0,'SYNTHETIC_BUSINESS_SETUP');
   const script=`export PATH='/usr/local/bin:/usr/bin:/bin' NODE_ENV=test CI=true ${financialBatch?`GIT_COMMIT_SHA='${baseline.syntheticSourceSha}'`:''} ${draftBatch?'JG_REMAINING_289_CA_FILE=/tmp/jg394-synthetic/ca.crt JG_REMAINING_289_PG_PORT=5432':''} ${profileBatch?'RUN_PARTICIPANT_HISTORY_INTEGRITY_DATABASE=0':''} ${takeoverBatch?`OPERATING_LEDGER_DB_WRITE_SECRET='${secret}'`:''} ${item.flag}=1 ${item.urlFlag}='${url}' ${item.runFlag}='${runId}' DATABASE_URL='${url}'; unset BUILD_COMMIT_SHA; cd /tmp/qualification/source/services/api; exec node node_modules/jest/bin/jest.js --no-cache --runInBand --runTestsByPath ${item.file} --json --outputFile=/tmp/jg-remaining-fund-report.json`;
   const execute=()=>spawnSync(t.docker,['exec','-i',t.cid,'bash','-s'],{env:t.env,input:script,timeout:900000,maxBuffer:16*1024*1024});
   const child=index===1&&!accountBatch&&!affiliateBatch&&!takeoverBatch&&!definitionBatch&&!profileBatch&&!draftBatch&&!financialBatch?withRemainingFundsIssuerMembership(q=>runBackupAclTargetSql(baseline,identity,'admin',q),identity.ownerName,execute):execute();
   const bytes=spawnSync(t.docker,['exec',t.cid,'cat','/tmp/jg-remaining-fund-report.json'],{env:t.env,encoding:'utf8',timeout:10000,maxBuffer:16*1024*1024});let report;try{if(!bytes.error&&bytes.status===0)report=JSON.parse(bytes.stdout);}catch{report=undefined;}
   const rows=report?.testResults?.[0]?.assertionResults,passed=!child.error&&!child.signal&&child.status===0&&report?.success===true&&report.numTotalTests===(profileBatch?32:item.count)&&report.numPassedTests===item.count&&report.numPendingTests===(profileBatch?13:0)&&report.testResults?.length===1&&report.testResults[0].name===file&&rows?.length===(profileBatch?32:item.count)&&(profileBatch?item.titles?.length===32&&item.titles.every((title,i)=>rows.filter(row=>row.title===title&&row.status===(i<19?'passed':'pending')).length===1):rows.every(x=>x.status==='passed')&&(!item.titles||item.titles.length===item.count&&item.titles.every(title=>rows.filter(row=>row.title===title&&row.status==='passed').length===1)));
   if(!passed){const ordinals=remainingFundsFailedOrdinals(rows,item.titles);process.stderr.write(`REMAINING_FUNDS_FAILURE file=${index+1} tests=${ordinals.join(',')||'unknown'} class=${remainingFundsFailureClass(child,report)}\n`);}
   if(!passed&&item.file.endsWith('/pol05-operating-source-facts.spec.ts')){const diagnostic=remainingPol05Diagnostic(report);process.stderr.write(`REMAINING_POL05_DIAGNOSTIC lines=${diagnostic.lines.join(',')||'unknown'} objects=${diagnostic.objects.join(',')||'unknown'}\n`);}
   if(!passed&&draftBatch){const diagnostic=remainingDraftDiagnostic(report);process.stderr.write(`REMAINING_DRAFT_DIAGNOSTIC lines=${diagnostic.lines.join(',')||'unknown'} categories=${diagnostic.categories.join(',')||'unknown'}\n`);}
   need(passed,'SYNTHETIC_BUSINESS_FAILED');
  }
 }finally{const cleanupFailed=takeoverBatch&&!cleanupRemainingTakeover({secretAttempted,configAttempted,privateSecretSql,truth,secret,secretEmpty,configEmpty,owner:identity.ownerName,adminSql:q=>runBackupAclTargetSql(baseline,identity,'admin',q)});verifyIssue413B7(b7,baseline,identity);verifyIssue413MultiWitness(multi,baseline,identity);verifyIssue413History(history,baseline,identity);checks.assertOrderedFundCatalogs(fundBefore,fund());ledger();assertBackupAclTarget(baseline,identity);need(!cleanupFailed,'SYNTHETIC_BUSINESS_CLEANUP_UNKNOWN');}
 return Object.freeze({scope:financialBatch?'remaining_financial4_354':draftBatch?'remaining_draft8_354':profileBatch?'remaining_profile19_354':definitionBatch?'remaining_definition_354':takeoverBatch?'remaining_takeover_354':affiliateBatch?'remaining_affiliate_354':accountBatch?'remaining_accounts_354':'remaining_funds_354',tests:financialBatch?4:draftBatch?8:profileBatch?19:definitionBatch?8:takeoverBatch?12:affiliateBatch?7:accountBatch?14:21,status:profileBatch?'PASSED_SYNTHETIC_354_PARTIAL':'PASSED_SYNTHETIC_354_ONLY'});
}

// Recheck the original retained payment on the same synthetic 109→354 target.
async function verifySyntheticPaymentRetained(baseline,identity){
 assertBackupAclTarget(baseline,identity);const t=targets.get(baseline);
 need(t.synthetic&&baseline.scope==='SYNTHETIC_TEST_ONLY'&&baseline.syntheticPaymentValid===true,'SYNTHETIC_TARGET');
 const dir=path.resolve(__dirname,'../../../.github/task12-install-290/payment'),moduleFile=path.join(dir,'retained-payment.cjs'),dataFile=path.join(dir,'retained-payment.json');
 need(sha(fs.readFileSync(moduleFile))==='92a57c8f027e9d21b9919466bba267d5e051a41fb14f84a9c405099f811f431c'&&sha(fs.readFileSync(dataFile))==='65abe64ccd8d0d3f2a169d783317930514a5200855c0f8a92d5d540dfe1a6d80','RETAINED_SOURCE');
 const rows=JSON.parse(runBackupAclTargetSql(baseline,identity,'owner',`SELECT coalesce(json_agg(json_build_object('name',migration_name,'sha256',checksum,'finished',finished_at IS NOT NULL,'rolledBack',rolled_back_at IS NOT NULL) ORDER BY migration_name COLLATE "C",started_at,id),'[]'::json) FROM public._prisma_migrations;`));
 assertSyntheticStageLedger(baseline,identity,354,rows);
 const original=require(moduleFile);await original.verifyFacts(original.load(dataFile),async sql=>({stdout:runBackupAclTargetSql(baseline,identity,'owner',`BEGIN READ ONLY;\n${sql}\nROLLBACK;`)}));
 assertBackupAclTarget(baseline,identity);
 return Object.freeze({scope:'payment_valid_354',status:'PASSED_SYNTHETIC_354_ONLY'});
}

// Exact parameter ACL plan used only inside the disposable v7 test window.
function fundV7ReplicaParameterPlan(ownerName,ownerOid,runtimeName,adminOid){
 need(/^[a-z_][a-z0-9_]{0,62}$/u.test(ownerName)&&/^[a-z_][a-z0-9_]{0,62}$/u.test(runtimeName)&&ownerName!==runtimeName&&/^[1-9][0-9]*$/u.test(ownerOid)&&/^[1-9][0-9]*$/u.test(adminOid)&&ownerOid!==adminOid,'SYNTHETIC_BUSINESS_ACL');
 const parameter='session_replication_role',owner=lit(ownerName),runtime=lit(runtimeName);
 const snapshotSql=`SELECT json_build_object(
  'raw',(SELECT to_jsonb(p.paracl) FROM pg_parameter_acl p WHERE p.parname=${lit(parameter)}),
  'entries',coalesce((SELECT json_agg(json_build_object('grantor',a.grantor::text,'grantee',a.grantee::text,'privilege',a.privilege_type,'grantable',a.is_grantable) ORDER BY a.grantor,a.grantee,a.privilege_type,a.is_grantable) FROM pg_parameter_acl p CROSS JOIN LATERAL aclexplode(p.paracl) a WHERE p.parname=${lit(parameter)}),'[]'::json),
  'ownerValid',EXISTS(SELECT FROM pg_roles r WHERE r.oid=${ownerOid}::oid AND r.rolname=${owner} AND r.rolcanlogin AND NOT(r.rolsuper OR r.rolcreaterole OR r.rolcreatedb OR r.rolreplication OR r.rolbypassrls)),
  'ownerCanSet',has_parameter_privilege(${owner},${lit(parameter)},'SET'),
  'runtimeCanSet',has_parameter_privilege(${runtime},${lit(parameter)},'SET'));`;
 const validate=x=>need(x&&typeof x==='object'&&Array.isArray(x.entries)&&x.ownerValid===true&&typeof x.ownerCanSet==='boolean'&&typeof x.runtimeCanSet==='boolean','SYNTHETIC_BUSINESS_ACL');
 const before=x=>{validate(x);need(x.raw===null&&x.entries.length===0&&!x.ownerCanSet&&!x.runtimeCanSet,'SYNTHETIC_BUSINESS_ACL');};
 const granted=(x,original)=>{validate(x);before(original);need(x.ownerCanSet&&!x.runtimeCanSet,'SYNTHETIC_BUSINESS_ACL');
  // The first explicit parameter grant materializes PostgreSQL's two
  // administrator defaults alongside the one restricted owner grant.
  const actual=x.entries.map(e=>JSON.stringify(e)).sort(),expected=[{grantor:adminOid,grantee:adminOid,privilege:'ALTER SYSTEM',grantable:false},{grantor:adminOid,grantee:adminOid,privilege:'SET',grantable:false},{grantor:adminOid,grantee:ownerOid,privilege:'SET',grantable:false}].map(e=>JSON.stringify(e)).sort();
  need(require('node:util').isDeepStrictEqual(actual,expected),'SYNTHETIC_BUSINESS_ACL');};
 const restored=(x,original)=>{validate(x);need(require('node:util').isDeepStrictEqual(x,original),'SYNTHETIC_BUSINESS_CLEANUP_UNKNOWN');};
 return Object.freeze({snapshotSql,grantSql:`GRANT SET ON PARAMETER ${parameter} TO ${ident(ownerName)};`,revokeSql:`REVOKE SET ON PARAMETER ${parameter} FROM ${ident(ownerName)};`,before,granted,restored});
}

// Fixed original fresh payment tests; no caller-provided commands or paths.
function runSyntheticPaymentFresh(baseline,identity){
 assertBackupAclTarget(baseline,identity);const t=targets.get(baseline);
 need(t.synthetic&&baseline.scope==='SYNTHETIC_TEST_ONLY'&&!remainingAccountTargets.has(baseline),'SYNTHETIC_TARGET');
 remainingAccountTargets.add(baseline);t.accountBatch=true;
 const checks=require('../../../.github/task12-install-295/contract-finance/issue-ordered/post-business-checks.cjs');
 const sources=checks.orderedPaymentFreshSources({ownerName:identity.ownerName,ownerOid:identity.ownerOid});
 const read=q=>JSON.parse(runBackupAclTargetSql(baseline,identity,'owner',`BEGIN READ ONLY;\n${q}\nROLLBACK;`));
 const ledger=()=>assertSyntheticStageLedger(baseline,identity,354,read(`SELECT coalesce(json_agg(json_build_object('name',migration_name,'sha256',checksum,'finished',finished_at IS NOT NULL,'rolledBack',rolled_back_at IS NOT NULL) ORDER BY migration_name COLLATE "C",started_at,id),'[]'::json) FROM public._prisma_migrations;`));
 const b7=captureIssue413B7(baseline,identity),multi=captureIssue413MultiWitness(baseline,identity),history=captureIssue413History(baseline,identity);
 const fundSql=checks.orderedFundCatalogs(identity.ownerOid),fund=()=>Object.fromEntries(Object.entries(fundSql).map(([k,q])=>[k,read(q)])),fundBefore=fund();
 checks.assertOrderedFundCatalogs(fundBefore,fundBefore);ledger();
 need(runBackupAclTargetSql(baseline,identity,'admin',"SELECT count(*)::int FROM pg_stat_activity WHERE backend_type='client backend' AND pid<>pg_backend_pid();").trim()==='0','SYNTHETIC_BUSINESS_EXCLUSIVE');
 const roleClean=()=>['t','true'].includes(runBackupAclTargetSql(baseline,identity,'admin',`SELECT rolconfig IS NULL FROM pg_roles WHERE rolname=${lit(identity.ownerName)};`).trim());
 need(roleClean(),'SYNTHETIC_BUSINESS_PREIMAGE');
 const logSettings=[['log_statement','none'],['log_min_error_statement','panic'],['log_min_duration_statement','-1'],['log_min_duration_sample','-1'],['log_duration','off'],['log_statement_sample_rate','0'],['log_transaction_sample_rate','0'],['log_parameter_max_length_on_error','0'],['debug_print_parse','off'],['debug_print_rewritten','off'],['debug_print_plan','off']];
 let configAttempted=false;
 try{
  enableSyntheticOwnerScram(baseline,identity);
  const setup=spawnSync(t.docker,['exec',t.cid,'bash','-c','mkdir -p /tmp/qualification/source/packages /tmp/qualification/source/services; test -e /tmp/qualification/source/node_modules || ln -s /qualification/source/node_modules /tmp/qualification/source/node_modules; test -e /tmp/qualification/source/packages/shared-domain || ln -s /qualification/source/packages/shared-domain /tmp/qualification/source/packages/shared-domain; test -d /tmp/qualification/source/services/api || cp -a /qualification/source/services/api /tmp/qualification/source/services/api'],{env:t.env,timeout:60000});
  need(!setup.error&&setup.status===0,'SYNTHETIC_BUSINESS_SETUP');
  const runId=require('node:crypto').randomUUID(),dir='/tmp/jg394-'+runId.replaceAll('-',''),ca=dir+'/ca.crt';
  const prep=spawnSync(t.docker,['exec',t.cid,'bash','-c',`mkdir -p ${dir}/storage/private && cp /tmp/pgdata/server.crt ${ca}`],{env:t.env,timeout:10000});need(!prep.error&&prep.status===0,'SYNTHETIC_BUSINESS_SETUP');
  for(const [name,content] of Object.entries({'payment-execution-concurrency.spec.ts':sources.spec,'task12-owned-280.test-support.ts':sources.owned,'contract-finance-owned.test-support.ts':sources.ledger})){
   const out=spawnSync(t.docker,['exec','-i',t.cid,'tee',`/tmp/qualification/source/services/api/src/database/${name}`],{env:t.env,input:content,timeout:10000,maxBuffer:1024*1024});need(!out.error&&out.status===0,'SYNTHETIC_BUSINESS_SETUP');
  }
  configAttempted=true;runBackupAclTargetSql(baseline,identity,'admin',`BEGIN; ${logSettings.map(([name,value])=>`ALTER ROLE ${ident(identity.ownerName)} SET ${name}=${lit(value)};`).join(' ')} COMMIT;`);
  const roleSettings=runBackupAclTargetSql(baseline,identity,'owner',`SELECT ${logSettings.map(([name,value])=>`current_setting(${lit(name)})=${lit(value)}`).join(' AND ')};`).trim();need(['t','true'].includes(roleSettings),'SYNTHETIC_BUSINESS_LOG');
  const url=`postgresql://${encodeURIComponent(identity.ownerName)}:${encodeURIComponent(t.ownerSecret)}@127.0.0.1:5432/rehearsal?sslmode=require&sslaccept=strict&sslcert=${encodeURIComponent(ca)}`;
  const prefix=`export PATH='/usr/local/bin:/usr/bin:/bin' NODE_ENV=test CI=true DATABASE_URL='${url}' FILE_STORAGE_DRIVER=local FILE_STORAGE_ROOT='${dir}/storage/private' RUN_PAYMENT_EXECUTION_CONCURRENCY=1 JG_TASK12_OWNED_280_RUN_ID='${runId}' JG_CONTRACT_FINANCE_LEDGER=354 JG_CONTRACT_FINANCE_SCOPE=payment OPERATING_LEDGER_DB_WRITE_SECRET='${randomBytes(32).toString('hex')}' SEED_PASSWORD='${randomBytes(32).toString('hex')}';`;
  const exec=script=>spawnSync(t.docker,['exec','-i',t.cid,'bash','-s'],{env:t.env,input:prefix+'\n'+script,timeout:300000,maxBuffer:8*1024*1024});
  const must=(child,code)=>need(!child.error&&child.status===0&&!child.signal,code);
  must(exec('cd /tmp/qualification/source/services/api; exec node node_modules/typescript/bin/tsc --target ES2022 --module commonjs --moduleResolution node --skipLibCheck --strict --noUnusedLocals --noUnusedParameters --types node,jest --removeComments --experimentalDecorators --emitDecoratorMetadata --declaration --sourceMap --rootDir src --outDir dist src/database/core-flow-seed-data.ts src/database/seed-auth-runtime.ts src/contract-document/seed-layout-docx-source.ts src/contract-document/layout-preview-docx.ts src/contract-document/libreoffice-converter.ts src/contract-document/layout-preview-values.ts src/contract-document/contract-document.service.ts'),'SYNTHETIC_BUSINESS_BUILD');
  must(exec('cd /tmp/qualification/source/services/api; exec node ../../node_modules/.pnpm/prisma@5.22.0/node_modules/prisma/build/index.js migrate status --schema prisma/schema.prisma'),'SYNTHETIC_BUSINESS_STATUS');
  for(let i=0;i<2;i++){
   must(exec(`cd ${dir}; exec node /tmp/qualification/source/services/api/prisma/seed.cjs`),'SYNTHETIC_BUSINESS_SEED');
   need(runBackupAclTargetSql(baseline,identity,'owner',`BEGIN READ ONLY;\n${sources.readback}\nROLLBACK;`).trim()==='1|1|12800000|1|exact','SYNTHETIC_BUSINESS_SEED_READBACK');
  }
  const child=exec('cd /tmp/qualification/source/services/api; exec node node_modules/jest/bin/jest.js --runInBand --runTestsByPath src/database/payment-execution-concurrency.spec.ts --json --outputFile=/tmp/jg-payment-fresh-report.json');
  const raw=spawnSync(t.docker,['exec',t.cid,'cat','/tmp/jg-payment-fresh-report.json'],{env:t.env,encoding:'utf8',timeout:10000,maxBuffer:8*1024*1024});let report;try{if(!raw.error&&raw.status===0)report=JSON.parse(raw.stdout);}catch{}
  const titles=['keeps remaining amount, idempotency, voucher and funding facts atomic on the fully migrated schema','task07 preserves remaining-amount and idempotency races for approved frozen inactive-company payments'];
  need(checks.orderedSuiteComplete(report,child,'/tmp/qualification/source/services/api/src/database/payment-execution-concurrency.spec.ts',titles),'SYNTHETIC_BUSINESS_FAILED');
 }finally{
  let cleanupFailed=false;const attempt=fn=>{try{fn();}catch{cleanupFailed=true;}};
  if(configAttempted)attempt(()=>runBackupAclTargetSql(baseline,identity,'admin',`BEGIN; ${logSettings.map(([name])=>`ALTER ROLE ${ident(identity.ownerName)} RESET ${name};`).join(' ')} COMMIT;`));
  attempt(()=>need(roleClean(),'SYNTHETIC_BUSINESS_CLEANUP_UNKNOWN'));
  attempt(()=>verifyIssue413B7(b7,baseline,identity));attempt(()=>verifyIssue413MultiWitness(multi,baseline,identity));attempt(()=>verifyIssue413History(history,baseline,identity));attempt(()=>checks.assertOrderedFundCatalogs(fundBefore,fund()));attempt(ledger);attempt(()=>assertBackupAclTarget(baseline,identity));
  need(!cleanupFailed,'SYNTHETIC_BUSINESS_CLEANUP_UNKNOWN');
 }
 return Object.freeze({scope:'payment_fresh_354',tests:2,status:'PASSED_SYNTHETIC_354_ONLY'});
}

// Fixed v7 suite, on a disposable synthetic target only. Its result is not a production receipt.
function runSyntheticFundV7(baseline,identity){
 assertBackupAclTarget(baseline,identity);const t=targets.get(baseline);
 need(t.synthetic&&baseline.scope==='SYNTHETIC_TEST_ONLY'&&!remainingAccountTargets.has(baseline),'SYNTHETIC_TARGET');
 remainingAccountTargets.add(baseline);t.accountBatch=true;
 const checks=require('../../../.github/task12-install-295/contract-finance/issue-ordered/post-business-checks.cjs');
 const sources=checks.orderedFundV7Sources(baseline.syntheticSourceSha);
 const read=q=>JSON.parse(runBackupAclTargetSql(baseline,identity,'owner',`BEGIN READ ONLY;\n${q}\nROLLBACK;`));
 const ledger=()=>assertSyntheticStageLedger(baseline,identity,354,read(`SELECT coalesce(json_agg(json_build_object('name',migration_name,'sha256',checksum,'finished',finished_at IS NOT NULL,'rolledBack',rolled_back_at IS NOT NULL) ORDER BY migration_name COLLATE "C",started_at,id),'[]'::json) FROM public._prisma_migrations;`));
 const b7=captureIssue413B7(baseline,identity),multi=captureIssue413MultiWitness(baseline,identity),history=captureIssue413History(baseline,identity);
 const fundSql=checks.orderedFundCatalogs(identity.ownerOid),fund=()=>Object.fromEntries(Object.entries(fundSql).map(([k,q])=>[k,read(q)])),fundBefore=fund();
 checks.assertOrderedFundCatalogs(fundBefore,fundBefore);ledger();
 need(runBackupAclTargetSql(baseline,identity,'admin',"SELECT count(*)::int FROM pg_stat_activity WHERE backend_type='client backend' AND pid<>pg_backend_pid();").trim()==='0','SYNTHETIC_BUSINESS_EXCLUSIVE');
 const beforeConfig=runBackupAclTargetSql(baseline,identity,'admin',`SELECT rolconfig IS NULL FROM pg_roles WHERE rolname=${lit(identity.ownerName)};`).trim();
 need(beforeConfig==='t'||beforeConfig==='true','SYNTHETIC_BUSINESS_PREIMAGE');
 const prefixBefore=JSON.parse(runBackupAclTargetSql(baseline,identity,'admin',`SELECT json_build_object('value',current_setting('log_line_prefix'),'autoCount',(SELECT count(*) FROM pg_file_settings WHERE name='log_line_prefix' AND sourcefile LIKE '%/postgresql.auto.conf' AND applied));`));
 need(typeof prefixBefore.value==='string'&&prefixBefore.autoCount===0,'SYNTHETIC_BUSINESS_LOG');
 const prefix=()=>runBackupAclTargetSql(baseline,identity,'admin',"SELECT current_setting('log_line_prefix');").replace(/\n$/u,'');
 const waitPrefix=expected=>{for(let i=0;i<30;i++){if(prefix()===expected)return;Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,100);}throw Error('TASK16_BACKUP_ACL_SYNTHETIC_BUSINESS_LOG');};
 const log=()=>{const r=spawnSync(t.docker,['exec',t.cid,'cat','/tmp/pgdata/log'],{env:t.env,encoding:'utf8',timeout:10000,maxBuffer:16*1024*1024});need(!r.error&&r.status===0,'SYNTHETIC_BUSINESS_LOG');return r.stdout;};
 const replicaPlan=fundV7ReplicaParameterPlan(identity.ownerName,identity.ownerOid,baseline.runtimeName,identity.adminOid);
 const parameterSnapshot=()=>JSON.parse(runBackupAclTargetSql(baseline,identity,'admin',replicaPlan.snapshotSql));
 const parameterBefore=parameterSnapshot();replicaPlan.before(parameterBefore);
 let configAttempted=false,prefixAttempted=false,parameterAttempted=false;
 try{
  enableSyntheticOwnerScram(baseline,identity);
  const setup=spawnSync(t.docker,['exec',t.cid,'bash','-c','mkdir -p /tmp/qualification/source/packages /tmp/qualification/source/services; test -e /tmp/qualification/source/node_modules || ln -s /qualification/source/node_modules /tmp/qualification/source/node_modules; test -e /tmp/qualification/source/packages/shared-domain || ln -s /qualification/source/packages/shared-domain /tmp/qualification/source/packages/shared-domain; test -d /tmp/qualification/source/services/api || cp -a /qualification/source/services/api /tmp/qualification/source/services/api'],{env:t.env,timeout:60000});
  need(!setup.error&&setup.status===0,'SYNTHETIC_BUSINESS_SETUP');
  for(const [name,content] of Object.entries(sources.fixtures)){
   const out=spawnSync(t.docker,['exec','-i',t.cid,'tee',`/tmp/qualification/source/services/api/src/fund-execution/${name}`],{env:t.env,input:content,timeout:10000,maxBuffer:1024*1024});need(!out.error&&out.status===0,'SYNTHETIC_BUSINESS_SETUP');
  }
  configAttempted=true;runBackupAclTargetSql(baseline,identity,'admin',`ALTER ROLE ${ident(identity.ownerName)} SET log_error_verbosity='verbose';`);
  prefixAttempted=true;runBackupAclTargetSql(baseline,identity,'admin',"ALTER SYSTEM SET log_line_prefix = 'NATIVE_TASK16 [%p] %e ';");
  need(['t','true'].includes(runBackupAclTargetSql(baseline,identity,'admin','SELECT pg_reload_conf();').trim()),'SYNTHETIC_BUSINESS_LOG');waitPrefix('NATIVE_TASK16 [%p] %e ');
  parameterAttempted=true;runBackupAclTargetSql(baseline,identity,'admin',replicaPlan.grantSql);replicaPlan.granted(parameterSnapshot(),parameterBefore);
  const beforeLog=log(),url=`postgresql://${encodeURIComponent(identity.ownerName)}:${encodeURIComponent(t.ownerSecret)}@127.0.0.1:5432/rehearsal?sslmode=require&sslaccept=strict&sslcert=%2Ftmp%2Fpgdata%2Fserver.crt&connection_limit=2`;
  const script=`export PATH='/usr/local/bin:/usr/bin:/bin' NODE_ENV=test CI=true RUN_FUND_EXECUTION_V7_PG=1 DATABASE_URL='${url}' OPERATING_LEDGER_DB_WRITE_SECRET='fund-execution-v7-pg-test-write-secret'; cd /tmp/qualification/source/services/api; exec node node_modules/jest/bin/jest.js --runInBand --runTestsByPath src/fund-execution/fund-execution-service.pg.spec.ts --json --outputFile=/tmp/jg-fundv7-report.json`;
  const child=spawnSync(t.docker,['exec','-i',t.cid,'bash','-s'],{env:t.env,input:script,timeout:300000,maxBuffer:8*1024*1024});
  const afterLog=log(),raw=spawnSync(t.docker,['exec',t.cid,'cat','/tmp/jg-fundv7-report.json'],{env:t.env,encoding:'utf8',timeout:10000,maxBuffer:8*1024*1024});
  let report;try{if(!raw.error&&raw.status===0)report=JSON.parse(raw.stdout);}catch{}
  const observation=checks.classifyOrderedFundV7(beforeLog,afterLog,report,child);
  if(!Object.values(observation).every(Boolean)){process.stderr.write(`FUND_V7_OBSERVATION ${JSON.stringify(observation)}\n`);process.stderr.write(`FUND_V7_FAILURE ${JSON.stringify(checks.classifyOrderedFundV7Failure(report,child))}\n`);}
  checks.assertOrderedFundV7Result(beforeLog,afterLog,report,child);
 }finally{
  let cleanupFailed=false;const attempt=fn=>{try{fn();}catch{cleanupFailed=true;}};
  if(parameterAttempted)attempt(()=>runBackupAclTargetSql(baseline,identity,'admin',replicaPlan.revokeSql));
  attempt(()=>replicaPlan.restored(parameterSnapshot(),parameterBefore));
  if(configAttempted)attempt(()=>runBackupAclTargetSql(baseline,identity,'admin',`ALTER ROLE ${ident(identity.ownerName)} RESET log_error_verbosity;`));
  if(prefixAttempted)attempt(()=>{runBackupAclTargetSql(baseline,identity,'admin','ALTER SYSTEM RESET log_line_prefix;');need(['t','true'].includes(runBackupAclTargetSql(baseline,identity,'admin','SELECT pg_reload_conf();').trim()),'SYNTHETIC_BUSINESS_LOG');waitPrefix(prefixBefore.value);});
  attempt(()=>need(['t','true'].includes(runBackupAclTargetSql(baseline,identity,'admin',`SELECT rolconfig IS NULL FROM pg_roles WHERE rolname=${lit(identity.ownerName)};`).trim()),'SYNTHETIC_BUSINESS_CLEANUP_UNKNOWN'));
  attempt(()=>verifyIssue413B7(b7,baseline,identity));attempt(()=>verifyIssue413MultiWitness(multi,baseline,identity));attempt(()=>verifyIssue413History(history,baseline,identity));attempt(()=>checks.assertOrderedFundCatalogs(fundBefore,fund()));attempt(ledger);attempt(()=>assertBackupAclTarget(baseline,identity));
  need(!cleanupFailed,'SYNTHETIC_BUSINESS_CLEANUP_UNKNOWN');
 }
 return Object.freeze({scope:'fund_execution_v7_354',tests:26,status:'PASSED_SYNTHETIC_354_ONLY'});
}

// Runs fixed original tests whose fixtures use independent, self-cleaning schemas.
function runSyntheticRemainingSchemas354(baseline,identity){
 assertBackupAclTarget(baseline,identity);const t=targets.get(baseline);need(t.synthetic&&baseline.scope==='SYNTHETIC_TEST_ONLY','SYNTHETIC_TARGET');
 const root=path.resolve(__dirname,'../../..'),profilePath=path.join(root,'.github/task12-install-289/remaining-owner-modes.json');
 need(sha(fs.readFileSync(profilePath))==='12e71b888d13296d49dc769d9dd61e4b7be00832ad1ce597f27f456fbe87593c','SYNTHETIC_BUSINESS_SOURCE');
 const profiles=JSON.parse(fs.readFileSync(profilePath,'utf8')),files=[
  ['generic-batch','src/contract/contract-approval-route.service.spec.ts',24],
  ['generic-batch','src/database/settlement-contract-cap-concurrency.spec.ts',1],
  ['generic-batch','src/database/contract-change-limit-transaction.spec.ts',1],
  ['generic-batch','src/database/approval-review-concurrency.spec.ts',5],
  ['generic-batch','src/database/contract-change-baseline-concurrency.spec.ts',1],
  ['generic-batch','src/database/contract-governance-file-concurrency.spec.ts',1],
  ['file-binding-manifest','src/database/file-binding-manifest.spec.ts',1]
 ];
 const original=files.map(([lane,file,count])=>{const expected=profiles[lane]?.files?.[file];need(expected?.count===count&&/^[a-f0-9]{64}$/u.test(expected.sha),'SYNTHETIC_BUSINESS_SOURCE');const content=fs.readFileSync(path.join(root,'.github/task12-install-289/remaining-fixtures',file));need(sha(content)===expected.sha,'SYNTHETIC_BUSINESS_SOURCE');return {file,count,content};});
 const label=spawnSync(t.docker,['image','inspect',t.image,'--format','{{index .Config.Labels "org.jiangkong.contract-finance.source-sha"}}'],{env:t.env,encoding:'utf8',timeout:10000});
 need(!label.error&&label.status===0&&label.stdout.trim()===baseline.syntheticSourceSha,'SYNTHETIC_BUSINESS_SOURCE');
 const checks=require('../../../.github/task12-install-295/contract-finance/issue-ordered/post-business-checks.cjs');
 const read=q=>JSON.parse(runBackupAclTargetSql(baseline,identity,'owner',`BEGIN READ ONLY;\n${q}\nROLLBACK;`));
 const ledger=()=>{const rows=read(`SELECT coalesce(json_agg(json_build_object('name',migration_name,'sha256',checksum,'finished',finished_at IS NOT NULL,'rolledBack',rolled_back_at IS NOT NULL) ORDER BY migration_name COLLATE "C",started_at,id),'[]'::json) FROM public._prisma_migrations;`);assertSyntheticStageLedger(baseline,identity,354,rows);};
 const schemas=()=>read(`SELECT coalesce(json_agg(nspname ORDER BY nspname),'[]'::json) FROM pg_namespace WHERE nspname ~ '^(contract_route|settlement_cap|change_limit|approval_review|change_baseline|contract_governance|file_binding_manifest)_[0-9a-f]{32}$';`);
 const beforeSchemas=schemas(),b7=captureIssue413B7(baseline,identity),multi=captureIssue413MultiWitness(baseline,identity),history=captureIssue413History(baseline,identity);
 const fundSql=checks.orderedFundCatalogs(identity.ownerOid),fund=()=>Object.fromEntries(Object.entries(fundSql).map(([k,q])=>[k,read(q)])),fundBefore=fund();checks.assertOrderedFundCatalogs(fundBefore,fundBefore);ledger();
 try{
  const setup=spawnSync(t.docker,['exec',t.cid,'bash','-c','mkdir -p /tmp/qualification/source/packages /tmp/qualification/source/services; test -e /tmp/qualification/source/node_modules || ln -s /qualification/source/node_modules /tmp/qualification/source/node_modules; test -e /tmp/qualification/source/packages/shared-domain || ln -s /qualification/source/packages/shared-domain /tmp/qualification/source/packages/shared-domain; test -d /tmp/qualification/source/services/api || cp -a /qualification/source/services/api /tmp/qualification/source/services/api'],{env:t.env,timeout:60000});need(!setup.error&&setup.status===0,'SYNTHETIC_BUSINESS_SETUP');
  for(const item of original){const target='/tmp/qualification/source/services/api/'+item.file,w=spawnSync(t.docker,['exec','-i',t.cid,'tee',target],{env:t.env,input:item.content,timeout:10000,maxBuffer:1024*1024});need(!w.error&&w.status===0,'SYNTHETIC_BUSINESS_SETUP');}
  const url=`postgresql://${encodeURIComponent(identity.ownerName)}@127.0.0.1:5432/rehearsal?sslmode=require&sslaccept=strict&sslcert=%2Ftmp%2Fpgdata%2Fserver.crt`;
  const flags='RUN_CONTRACT_ROUTE_CONCURRENCY=1 RUN_SETTLEMENT_CONTRACT_CAP_CONCURRENCY=1 RUN_CONTRACT_CHANGE_LIMIT_DATABASE=1 RUN_APPROVAL_REVIEW_CONCURRENCY=1 RUN_CONTRACT_CHANGE_BASELINE_CONCURRENCY=1 RUN_CONTRACT_GOVERNANCE_CONCURRENCY=1 RUN_FILE_BINDING_MANIFEST_DATABASE=1';
  const script=`export PATH='/usr/local/bin:/usr/bin:/bin' NODE_ENV=test CI=true ${flags} DATABASE_URL='${url}'; cd /tmp/qualification/source/services/api; exec node node_modules/jest/bin/jest.js --no-cache --runInBand --runTestsByPath ${original.map(x=>x.file).join(' ')} --json --outputFile=/tmp/jg-remaining-schema-report.json`;
  const child=spawnSync(t.docker,['exec','-i',t.cid,'bash','-s'],{env:t.env,input:script,timeout:900000,maxBuffer:16*1024*1024});
  const reportBytes=spawnSync(t.docker,['exec',t.cid,'cat','/tmp/jg-remaining-schema-report.json'],{env:t.env,encoding:'utf8',timeout:10000,maxBuffer:16*1024*1024});
  need(!reportBytes.error&&reportBytes.status===0,'SYNTHETIC_BUSINESS_FAILED');let report;try{report=JSON.parse(reportBytes.stdout);}catch{throw Error('TASK16_BACKUP_ACL_SYNTHETIC_BUSINESS_FAILED');}
  need(!child.error&&!child.signal&&child.status===0&&report.success===true&&report.numTotalTests===34&&report.numPassedTests===34&&report.numPendingTests===0&&report.testResults?.length===original.length,'SYNTHETIC_BUSINESS_FAILED');
  for(const item of original){const rows=report.testResults.filter(s=>s.name==='/tmp/qualification/source/services/api/'+item.file);need(rows.length===1&&rows[0].assertionResults?.length===item.count&&rows[0].assertionResults.every(x=>x.status==='passed'),'SYNTHETIC_BUSINESS_FAILED');}
 }finally{
  need(require('node:util').isDeepStrictEqual(schemas(),beforeSchemas),'SYNTHETIC_BUSINESS_CLEANUP_UNKNOWN');
  verifyIssue413B7(b7,baseline,identity);verifyIssue413MultiWitness(multi,baseline,identity);verifyIssue413History(history,baseline,identity);checks.assertOrderedFundCatalogs(fundBefore,fund());ledger();assertBackupAclTarget(baseline,identity);
 }
 return Object.freeze({scope:'remaining_schema_354',tests:34,status:'PASSED_SYNTHETIC_354_ONLY'});
}

// Runs only the unchanged funded business case in an already-proved synthetic target.
function runSyntheticFunded354(baseline,identity){
 assertBackupAclTarget(baseline,identity);const t=targets.get(baseline);need(t.synthetic,'SYNTHETIC_TARGET');
 const checks=require('../../../.github/task12-install-295/contract-finance/issue-ordered/post-business-checks.cjs');
 const funded=require('./task16-funded-354-spec.cjs');
 const read=q=>JSON.parse(runBackupAclTargetSql(baseline,identity,'owner',`BEGIN READ ONLY;\n${q}\nROLLBACK;`));
 const b7=captureIssue413B7(baseline,identity),multi=captureIssue413MultiWitness(baseline,identity),history=captureIssue413History(baseline,identity);
 const fundSql=checks.orderedFundCatalogs(identity.ownerOid),fund=()=>Object.fromEntries(Object.entries(fundSql).map(([k,q])=>[k,read(q)]));
 const fundsBefore=fund(),guardsBefore=read(checks.paymentGuardsSql);
 checks.assertOrderedFundCatalogs(fundsBefore,fundsBefore);
 const names=['public.jg_read_payment_refund_capacity_v1(text,text)','public.jg_read_payment_projection_corrections_v1(text,text[],timestamptz)','public.jg_find_payment_projection_correction_executions_v1(text,timestamptz,text,integer)'];
 const rights=()=>names.map(name=>runBackupAclTargetSql(baseline,identity,'owner',`SELECT has_function_privilege(${lit(baseline.runtimeName)},${lit(name)},'EXECUTE')::text;`).trim());
 need(rights().every(v=>v==='false'||v==='f'),'SYNTHETIC_BUSINESS_ACL');
 const log=()=>{const r=spawnSync(t.docker,['exec',t.cid,'cat','/tmp/pgdata/log'],{env:t.env,encoding:'utf8',timeout:10000,maxBuffer:16*1024*1024});need(!r.error&&r.status===0,'SYNTHETIC_BUSINESS_LOG');return String(r.stdout??'');};
 const check=()=>{
  const text=runBackupAclTargetSql(baseline,identity,'owner',`SELECT coalesce(json_agg(json_build_object('name',migration_name,'sha256',checksum,'finished',finished_at IS NOT NULL,'rolledBack',rolled_back_at IS NOT NULL) ORDER BY migration_name COLLATE "C",started_at,id),'[]'::json) FROM public._prisma_migrations;`);
  assertSyntheticStageLedger(baseline,identity,354,JSON.parse(text));
 };
 check();
 const source=fs.readFileSync(path.join(__dirname,'../src/database/issue400-funded-correction.http.pg.spec.ts'),'utf8');
 const spec=funded.adaptFunded354(source,{database:identity.database,ownerName:identity.ownerName,runtimeName:baseline.runtimeName});
 const short=randomBytes(16).toString('hex'),secret=randomBytes(32).toString('hex');
 runBackupAclTargetSql(baseline,identity,'admin',`ALTER DATABASE "rehearsal" SET jg.task398_run_id='${short}';`);
 const url=user=>`postgresql://${encodeURIComponent(user)}@127.0.0.1:5432/rehearsal?sslmode=require&sslaccept=strict&sslcert=%2Ftmp%2Fpgdata%2Fserver.crt`;
 const setup=spawnSync(t.docker,['exec',t.cid,'bash','-c','mkdir -p /tmp/qualification/source/packages /tmp/qualification/source/services && ln -s /qualification/source/node_modules /tmp/qualification/source/node_modules && ln -s /qualification/source/packages/shared-domain /tmp/qualification/source/packages/shared-domain && cp -a /qualification/source/services/api /tmp/qualification/source/services/api && mkdir -m 700 /tmp/jg-funded-files'],{env:t.env,timeout:60000});
 need(!setup.error&&setup.status===0,'SYNTHETIC_BUSINESS_SETUP');
 const specPath='/tmp/qualification/source/services/api/src/database/issue400-funded-correction.http.pg.spec.ts';
 const write=spawnSync(t.docker,['exec','-i',t.cid,'tee',specPath],{env:t.env,input:spec,timeout:10000,maxBuffer:1024*1024});
 need(!write.error&&write.status===0,'SYNTHETIC_BUSINESS_SETUP');
 // Pass generated secrets over stdin to the owned container, never as process arguments or output.
 const script=`export PATH='/usr/local/bin:/usr/bin:/bin' NODE_ENV=test CI=true RUN_TASK400_FUNDED_CORRECTION=1 TASK398_OWNED_280=1 TASK398_RUN_ID='${short}' FILE_STORAGE_DRIVER=local FILE_STORAGE_ROOT=/tmp/jg-funded-files OPERATING_LEDGER_DB_WRITE_SECRET='${secret}' JWT_ACCESS_SECRET='${secret}' JWT_REFRESH_SECRET='${secret}' FILE_DOWNLOAD_SECRET='${secret}' SMS_ENABLED=false APPROVAL_SMS_ENABLED=false DATABASE_URL='${url(baseline.runtimeName)}' TASK398_OWNER_URL='${url(identity.ownerName)}'; cd /tmp/qualification/source/services/api; exec node node_modules/jest/bin/jest.js --no-cache --runInBand --runTestsByPath src/database/issue400-funded-correction.http.pg.spec.ts --json --outputFile=/tmp/jg-funded-report.json`;
 const grants=fs.readFileSync(path.join(__dirname,'payment-financial-runtime-grants.sql'),'utf8');
 need(sha(grants)===require('../../../.github/task12-install-295/contract-finance/payment-refund-353-profile.cjs').grantsSha256,'SYNTHETIC_BUSINESS_SOURCE');
 const marker='\\getenv runtime_role OPERATING_LEDGER_RUNTIME_ROLE';need(grants.split(marker).length===2,'SYNTHETIC_BUSINESS_SOURCE');
 const boundGrants=grants.replace(marker,`\\set runtime_role ${baseline.runtimeName}`);
 const patch=fs.readFileSync(path.resolve(__dirname,'../../../.github/task12-install-295/contract-finance/task398-text-direct-330.patch'),'utf8');
 const acl=funded.funded330Acl(patch,baseline.runtimeName),columnsBefore=read(acl.snapshotSql),functionBefore=read(acl.functionSql);
 const tablesBefore=read(acl.tableSnapshotSql);acl.validateTables(tablesBefore);
 const versionUpdateBefore=read(acl.versionUpdateSql);
 acl.validate(columnsBefore);acl.validateFunction(functionBefore);
 runBackupAclTargetSql(baseline,identity,'admin',"ALTER SYSTEM SET log_line_prefix = 'NATIVE_TASK16 [%p] %e ';");
 need(runBackupAclTargetSql(baseline,identity,'admin','SELECT pg_reload_conf();').trim()==='t','SYNTHETIC_BUSINESS_LOG');
 const expectedPrefix='NATIVE_TASK16 [%p] %e ';
 const checkLogPrefix=()=>need(runBackupAclTargetSql(baseline,identity,'admin',"SELECT current_setting('log_line_prefix');").replace(/\n$/u,'')===expectedPrefix,'SYNTHETIC_BUSINESS_LOG');
 checkLogPrefix();const beforeLog=log();let result,afterLog;
 const runtimeStateSql=`SELECT json_build_object('oid',r.oid::text,'login',r.rolcanlogin,'limit',r.rolconnlimit,'super',r.rolsuper,'createRole',r.rolcreaterole,'createDb',r.rolcreatedb,'replication',r.rolreplication,'bypass',r.rolbypassrls,'connections',(SELECT count(*) FROM pg_stat_activity a WHERE a.usesysid=r.oid)) FROM pg_roles r WHERE r.rolname=${lit(baseline.runtimeName)};`;
 const runtimeState=()=>JSON.parse(runBackupAclTargetSql(baseline,identity,'admin',runtimeStateSql));
 const runtimeBefore=runtimeState();need(runtimeBefore&&runtimeBefore.login&&runtimeBefore.limit===0&&runtimeBefore.connections===0&&!runtimeBefore.super&&!runtimeBefore.createRole&&!runtimeBefore.createDb&&!runtimeBefore.replication&&!runtimeBefore.bypass,'SYNTHETIC_BUSINESS_ROLE');
 const protection=funded.fundedProtectionFixture(baseline.runtimeName);
 const isTrue=(actor,sql)=>['t','true'].includes(runBackupAclTargetSql(baseline,identity,actor,sql).trim());
 const secretEmpty=`SELECT NOT EXISTS(SELECT FROM public."OperatingLedgerWriteSecret");`;
 const privateSecretSql=sql=>runBackupAclTargetSql(baseline,identity,'admin',`BEGIN;\nSET LOCAL log_statement='none';\nSET LOCAL log_min_error_statement='panic';\nSET LOCAL log_min_duration_statement=-1;\nSET LOCAL log_min_duration_sample=-1;\nSET LOCAL log_duration=off;\nSET LOCAL log_parameter_max_length_on_error=0;\nSET LOCAL ROLE ${ident(identity.ownerName)};\n${sql}\nCOMMIT;`);
 need(isTrue('owner',secretEmpty),'SYNTHETIC_BUSINESS_SECRET');
 need(isTrue('owner',`SELECT NOT has_table_privilege(${lit(baseline.runtimeName)},'public."OperatingLedgerWriteSecret"','SELECT,INSERT,UPDATE,DELETE') AND NOT has_any_column_privilege(${lit(baseline.runtimeName)},'public."OperatingLedgerWriteSecret"','SELECT,INSERT,UPDATE');`),'SYNTHETIC_BUSINESS_SECRET');
 need(isTrue('owner',protection.absentSql),'SYNTHETIC_BUSINESS_GUARDS');let protectionInstalled=false,secretInstalled=false,tablesRevoked=false;
 try{
  privateSecretSql(`INSERT INTO public."OperatingLedgerWriteSecret" ("id","secretHash") VALUES (1,public.crypt('${secret}',public.gen_salt('bf')));`);secretInstalled=true;
  need(['t','true'].includes(privateSecretSql(`SELECT EXISTS(SELECT FROM public."OperatingLedgerWriteSecret" WHERE "id"=1 AND public.crypt('${secret}',"secretHash")="secretHash");`).trim()),'SYNTHETIC_BUSINESS_SECRET');
  runBackupAclTargetSql(baseline,identity,'owner',`BEGIN;\n${protection.installSql}\nCOMMIT;`);protectionInstalled=true;
  need(isTrue('owner',protection.verifySql),'SYNTHETIC_BUSINESS_GUARDS');
  runBackupAclTargetSql(baseline,identity,'admin',`ALTER ROLE ${ident(baseline.runtimeName)} CONNECTION LIMIT -1;`);
  const active=runtimeState();need(require('node:util').isDeepStrictEqual(active,{...runtimeBefore,limit:-1}),'SYNTHETIC_BUSINESS_ROLE');
  runBackupAclTargetSql(baseline,identity,'owner',acl.lockSql);
  need(isTrue('owner',acl.lockGuardSql),'SYNTHETIC_BUSINESS_ACL');
  acl.checkVersionUpdate(versionUpdateBefore,read(acl.versionUpdateSql));
  runBackupAclTargetSql(baseline,identity,'owner',acl.userSql);
  need(isTrue('owner',acl.userGuardSql),'SYNTHETIC_BUSINESS_ACL');
  runBackupAclTargetSql(baseline,identity,'owner',acl.auditSql);
  need(isTrue('owner',acl.auditGuardSql),'SYNTHETIC_BUSINESS_ACL');
  runBackupAclTargetSql(baseline,identity,'owner',acl.tokenSql);
  need(isTrue('owner',acl.tokenGuardSql),'SYNTHETIC_BUSINESS_ACL');
  runBackupAclTargetSql(baseline,identity,'owner',acl.fileSql);
  need(isTrue('owner',acl.fileGuardSql),'SYNTHETIC_BUSINESS_ACL');
  runBackupAclTargetSql(baseline,identity,'owner',acl.signatureSql);
  need(isTrue('owner',acl.signatureGuardSql),'SYNTHETIC_BUSINESS_ACL');
  runBackupAclTargetSql(baseline,identity,'owner',acl.approvalSql);
  need(isTrue('owner',acl.approvalGuardSql),'SYNTHETIC_BUSINESS_ACL');
  runBackupAclTargetSql(baseline,identity,'owner',acl.signatureLockSql);
  need(isTrue('owner',acl.signatureLockGuardSql),'SYNTHETIC_BUSINESS_ACL');
  runBackupAclTargetSql(baseline,identity,'owner',acl.submissionSql);
  need(isTrue('owner',acl.submissionGuardSql),'SYNTHETIC_BUSINESS_ACL');
  runBackupAclTargetSql(baseline,identity,'owner',acl.fundOpeningSql);
  need(isTrue('owner',acl.fundOpeningGuardSql),'SYNTHETIC_BUSINESS_ACL');
  runBackupAclTargetSql(baseline,identity,'owner',acl.revokeTablesSql);tablesRevoked=true;
  runBackupAclTargetSql(baseline,identity,'owner',acl.correctionSelectSql);
  runBackupAclTargetSql(baseline,identity,'owner',funded.originalFunded330Grants(patch,baseline.runtimeName));
  runBackupAclTargetSql(baseline,identity,'owner',boundGrants);
  need(rights().every(v=>v==='true'||v==='t'),'SYNTHETIC_BUSINESS_ACL');
  result=spawnSync(t.docker,['exec','-i',t.cid,'bash','-s'],{env:t.env,input:script,timeout:1800000,maxBuffer:4*1024*1024});
 } finally{
  let cleanupFailed=false;const attempt=fn=>{try{fn();}catch{cleanupFailed=true;}};
  attempt(()=>runBackupAclTargetSql(baseline,identity,'admin',`ALTER ROLE ${ident(baseline.runtimeName)} CONNECTION LIMIT 0;`));
  attempt(()=>need(require('node:util').isDeepStrictEqual(runtimeState(),runtimeBefore),'SYNTHETIC_BUSINESS_ROLE'));
  attempt(()=>runBackupAclTargetSql(baseline,identity,'owner',checks.paymentRuntimeRevokeSql.replaceAll('jg_task01_runtime',baseline.runtimeName)));
  attempt(()=>need(rights().every(v=>v==='false'||v==='f'),'SYNTHETIC_BUSINESS_ACL'));
  attempt(()=>{const sql=acl.revoke(columnsBefore);if(sql)runBackupAclTargetSql(baseline,identity,'owner',sql);});
  if(tablesRevoked)attempt(()=>{runBackupAclTargetSql(baseline,identity,'owner',acl.restoreTablesSql);const after=read(acl.tableSnapshotSql);acl.validateTables(after);need(require('node:util').isDeepStrictEqual(after,tablesBefore),'SYNTHETIC_BUSINESS_ACL');});
  attempt(()=>{const sql=acl.revokeFunction(functionBefore);if(sql)runBackupAclTargetSql(baseline,identity,'owner',sql);});
  attempt(()=>{const after=read(acl.snapshotSql);acl.validate(after);need(require('node:util').isDeepStrictEqual(after,columnsBefore),'SYNTHETIC_BUSINESS_ACL');});
  attempt(()=>need(require('node:util').isDeepStrictEqual(read(acl.versionUpdateSql),versionUpdateBefore),'SYNTHETIC_BUSINESS_ACL'));
  attempt(()=>{const after=read(acl.functionSql);acl.validateFunction(after);need(require('node:util').isDeepStrictEqual(after,functionBefore),'SYNTHETIC_BUSINESS_ACL');});
  if(secretInstalled)attempt(()=>{privateSecretSql(`DELETE FROM public."OperatingLedgerWriteSecret" WHERE "id"=1 AND public.crypt('${secret}',"secretHash")="secretHash";`);need(isTrue('owner',secretEmpty),'SYNTHETIC_BUSINESS_SECRET');});
  attempt(()=>need(require('node:util').isDeepStrictEqual(read(checks.paymentGuardsSql),guardsBefore),'SYNTHETIC_BUSINESS_GUARDS'));
  if(protectionInstalled)attempt(()=>{need(isTrue('owner',protection.verifySql),'SYNTHETIC_BUSINESS_GUARDS');runBackupAclTargetSql(baseline,identity,'owner',`BEGIN;\n${protection.removeSql}\nCOMMIT;`);need(isTrue('owner',protection.absentSql),'SYNTHETIC_BUSINESS_GUARDS');});
  attempt(()=>{checkLogPrefix();afterLog=log();});
  need(!cleanupFailed,'SYNTHETIC_BUSINESS_CLEANUP_UNKNOWN');
 }
 const classified=funded.classifyFundedSyntheticLog(beforeLog,afterLog);
 const report=spawnSync(t.docker,['exec',t.cid,'cat','/tmp/jg-funded-report.json'],{env:t.env,encoding:'utf8',timeout:10000,maxBuffer:8*1024*1024});
 need(!report.error&&report.status===0,'SYNTHETIC_BUSINESS_FAILED');let parsed;
 try{parsed=JSON.parse(report.stdout);}catch{throw Error('TASK16_BACKUP_ACL_SYNTHETIC_BUSINESS_FAILED');}
 need(checks.orderedSuiteComplete(parsed,result,specPath,['corrects an actually funded payment and preserves account facts']),'SYNTHETIC_BUSINESS_FAILED');
 verifyIssue413B7(b7,baseline,identity);verifyIssue413MultiWitness(multi,baseline,identity);verifyIssue413History(history,baseline,identity);
 checks.assertOrderedFundCatalogs(fundsBefore,fund());check();assertBackupAclTarget(baseline,identity);
 return Object.freeze({business:'FUNDED_354_PASSED',ledgerCount:354,postgresFailure:classified});
}
function issue413MultiWitnessSnapshot(baseline,identity){
 assertBackupAclTarget(baseline,identity);const target=targets.get(baseline);
 need(target.synthetic&&baseline.scope==='SYNTHETIC_TEST_ONLY'&&/^[a-f0-9]{40}$/u.test(baseline.syntheticSourceSha),'SYNTHETIC_TARGET');
 const checks=require('../../../.github/task12-install-295/contract-finance/issue-ordered/post-business-checks.cjs');
 const profile=require('../../../.github/task12-install-295/contract-finance/common/multi-witness.cjs');
 const text=runBackupAclTargetSql(baseline,identity,'owner',`BEGIN READ ONLY;\n${checks.multiWitnessCatalogForOwner(identity.ownerOid)}\nROLLBACK;`);
 let value;try{value=JSON.parse(text);}catch{throw Error('TASK16_BACKUP_ACL_SYNTHETIC_CATALOG');}
 need(profile.valid(value,true),'SYNTHETIC_CATALOG');return value;
}
function captureIssue413MultiWitness(baseline,identity){
 const snapshot=issue413MultiWitnessSnapshot(baseline,identity),proof=Object.freeze({status:'SYNTHETIC_CATALOG_BASELINE'});
 issue413Catalogs.set(proof,{baseline,identity:Object.freeze({...identity}),snapshot});return proof;
}
function verifyIssue413MultiWitness(proof,baseline,identity){
 const saved=proof&&issue413Catalogs.get(proof);need(saved&&saved.baseline===baseline&&identity&&
  ['databaseOid','systemIdentifier','ownerOid','adminOid','started'].every(k=>saved.identity[k]===identity[k]),'SYNTHETIC_CATALOG');
 const after=issue413MultiWitnessSnapshot(baseline,identity);
 need(require('node:util').isDeepStrictEqual(saved.snapshot,after),'SYNTHETIC_CATALOG');issue413Catalogs.delete(proof);return true;
}
function captureIssue413ExpenseCheckpoint(baseline,identity,count){
 assertBackupAclTarget(baseline,identity);const target=targets.get(baseline),prior=issue413Expense.get(baseline);
 need(target.synthetic&&baseline.scope==='SYNTHETIC_TEST_ONLY'&&/^[a-f0-9]{40}$/u.test(baseline.syntheticSourceSha)&&
  Number.isInteger(count)&&count>=334&&count<=349&&(!prior?count===334:count===(prior.count===334?341:prior.count+1)),'SYNTHETIC_CATALOG');
 if(prior)need(['databaseOid','systemIdentifier','ownerOid','adminOid','started'].every(k=>prior.identity[k]===identity[k]),'SYNTHETIC_CATALOG');
 const base='../../../.github/task12-install-295/contract-finance/';
 const checks=require(base+'issue-ordered/post-business-checks.cjs'),sql=checks.orderedHistoryCatalogSql();
 const expense=require(base+'expense-witness-346-profile.cjs'),precision=require(base+'expense-witness-349-profile.cjs');
 const read=query=>JSON.parse(runBackupAclTargetSql(baseline,identity,'owner',`BEGIN READ ONLY;\n${query}\nROLLBACK;`));
 const ledger=read(`SELECT coalesce(json_agg(json_build_object('name',migration_name,'sha256',checksum,'finished',finished_at IS NOT NULL,'rolledBack',rolled_back_at IS NOT NULL) ORDER BY migration_name COLLATE "C",started_at,id),'[]'::json) FROM public._prisma_migrations;`);
 assertSyntheticStageLedger(baseline,identity,count,ledger);
 const current=read(sql.expense);if(count<=346)expense.assertCatalog(count,current,prior?.lastExpense);
 let cash344=prior?.cash344;
 if(count>=344){const cash=read(expense.cashSql);expense.assertCash(cash);if(count===344)cash344=cash;else need(require('node:util').isDeepStrictEqual(cash344,cash),'SYNTHETIC_CATALOG');}
 const checkpoints=prior?{...prior.checkpoints}:{};let expense346=prior?.expense346;
 if(count>=346){
  const observed=read(precision.catalogSql);precision.assertCheckpoint(count,observed,checkpoints[346],checkpoints[347],checkpoints[348]);checkpoints[count]=observed;
  if(count===346)expense346=current;
  else precision.assertExpenseCatalog(current,expense346,count<348?expense346.costValidator.body:checkpoints[346].expectedCostValidatorAfter348);
 }
 const signedBefore=count===349?read(sql.signed):undefined;
 if(count===349){const historical=issue413HistoryStages.get(baseline),equal=require('node:util').isDeepStrictEqual;
  need(historical?.count===334&&['databaseOid','systemIdentifier','ownerOid','adminOid','started'].every(k=>historical.identity[k]===identity[k])&&
   equal(signedBefore.expense,checkpoints[349])&&equal(signedBefore.historical,historical.settlement),'SYNTHETIC_CATALOG');}
 assertBackupAclTarget(baseline,identity);issue413Expense.set(baseline,{count,identity:Object.freeze({...identity}),lastExpense:current,expense346,checkpoints,cash344,signedBefore});
}
function captureIssue413SignedCheckpoint(baseline,identity){
 assertBackupAclTarget(baseline,identity);const target=targets.get(baseline),saved=issue413Expense.get(baseline);
 need(target.synthetic&&baseline.scope==='SYNTHETIC_TEST_ONLY'&&saved?.count===349&&saved.signedBefore&&
  ['databaseOid','systemIdentifier','ownerOid','adminOid','started'].every(k=>saved.identity[k]===identity[k]),'SYNTHETIC_CATALOG');
 const base='../../../.github/task12-install-295/contract-finance/';
 const sql=require(base+'issue-ordered/post-business-checks.cjs').orderedHistoryCatalogSql();
 const read=query=>JSON.parse(runBackupAclTargetSql(baseline,identity,'owner',`BEGIN READ ONLY;\n${query}\nROLLBACK;`));
 const ledger=read(`SELECT coalesce(json_agg(json_build_object('name',migration_name,'sha256',checksum,'finished',finished_at IS NOT NULL,'rolledBack',rolled_back_at IS NOT NULL) ORDER BY migration_name COLLATE "C",started_at,id),'[]'::json) FROM public._prisma_migrations;`);
 assertSyntheticStageLedger(baseline,identity,350,ledger);
 const expense=require(base+'expense-witness-346-profile.cjs'),cash=read(expense.cashSql);expense.assertCash(cash);
 need(require('node:util').isDeepStrictEqual(cash,saved.cash344),'SYNTHETIC_CATALOG');
 const after=read(sql.signed);require(base+'signed-settlement-350-profile.cjs').assertCatalog(after,saved.signedBefore);
 assertBackupAclTarget(baseline,identity);issue413Expense.set(baseline,{...saved,count:350,signedAfter:after});
}
function captureIssue413HistoricalCheckpoint(baseline,identity,count){
 assertBackupAclTarget(baseline,identity);const target=targets.get(baseline),prior=issue413HistoryStages.get(baseline);
 need(target.synthetic&&baseline.scope==='SYNTHETIC_TEST_ONLY'&&/^[a-f0-9]{40}$/u.test(baseline.syntheticSourceSha)&&
  (!prior?count===332:count===prior.count+1)&&count<=334,'SYNTHETIC_CATALOG');
 if(prior)need(['databaseOid','systemIdentifier','ownerOid','adminOid','started'].every(k=>prior.identity[k]===identity[k]),'SYNTHETIC_CATALOG');
 const base='../../../.github/task12-install-295/contract-finance/',checks=require(base+'issue-ordered/post-business-checks.cjs'),sql=checks.orderedHistoryCatalogSql();
 const read=query=>JSON.parse(runBackupAclTargetSql(baseline,identity,'owner',`BEGIN READ ONLY;\n${query}\nROLLBACK;`));
 const ledger=read(`SELECT coalesce(json_agg(json_build_object('name',migration_name,'sha256',checksum,'finished',finished_at IS NOT NULL,'rolledBack',rolled_back_at IS NOT NULL) ORDER BY migration_name COLLATE "C",started_at,id),'[]'::json) FROM public._prisma_migrations;`);
 assertSyntheticStageLedger(baseline,identity,count,ledger);
 const takeover=read(sql.takeover);require(base+'historical-takeover-333-profile.cjs').assertCatalog(takeover,count>=333);
 if(count===334)need(require('node:util').isDeepStrictEqual(takeover,prior.takeover),'SYNTHETIC_CATALOG');
 let settlement;if(count>=333){settlement=read(sql.settlement);require(base+'historical-settlement-334-profile.cjs').assertCatalog(settlement,count===334?prior.settlement:undefined);}
 assertBackupAclTarget(baseline,identity);issue413HistoryStages.set(baseline,{count,identity:Object.freeze({...identity}),takeover,settlement});
}
function readIssue413B7(baseline,identity){
 assertBackupAclTarget(baseline,identity);const target=targets.get(baseline),stages=issue413Expense.get(baseline);
 need(target.synthetic&&baseline.scope==='SYNTHETIC_TEST_ONLY'&&stages?.count===350&&
  ['databaseOid','systemIdentifier','ownerOid','adminOid','started'].every(k=>stages.identity[k]===identity[k]),'SYNTHETIC_CATALOG');
 const base='../../../.github/task12-install-295/contract-finance/',checks=require(base+'issue-ordered/post-business-checks.cjs');
 const read=query=>JSON.parse(runBackupAclTargetSql(baseline,identity,'owner',`BEGIN READ ONLY;\n${query}\nROLLBACK;`));
 const ledger=read(`SELECT coalesce(json_agg(json_build_object('name',migration_name,'sha256',checksum,'finished',finished_at IS NOT NULL,'rolledBack',rolled_back_at IS NOT NULL) ORDER BY migration_name COLLATE "C",started_at,id),'[]'::json) FROM public._prisma_migrations;`);
 assertSyntheticStageLedger(baseline,identity,354,ledger);
 const value=read(checks.orderedB7Sql354()),expected={upward:true,tls:true,a08VoucherOwnerOnly:true,registeredVoucherScopeClosed:true,
  registeredVoucherReadScopeClosed:true,procurementArchiveScopeClosed:true,procurementDedicatedGuard:true,legacyExpenseScopeClosed:true,
  legacyExpenseDedicatedGuard:true,projectArchiveExactSuccessor:true,projectDraftScopeClosed:true,projectDraftDeferredCompletion:true,
  projectDraftFootprint:true,projectLegacyReviewClosed:true};
 need(require('node:util').isDeepStrictEqual(value,expected),'SYNTHETIC_CATALOG');assertBackupAclTarget(baseline,identity);return value;
}
function captureIssue413B7(baseline,identity){const value=readIssue413B7(baseline,identity),proof=Object.freeze({status:'SYNTHETIC_B7_BASELINE'});
 issue413B7.set(proof,{baseline,identity:Object.freeze({...identity}),value});return proof;}
function verifyIssue413B7(proof,baseline,identity){const saved=proof&&issue413B7.get(proof);
 need(saved&&saved.baseline===baseline&&identity&&['databaseOid','systemIdentifier','ownerOid','adminOid','started'].every(k=>saved.identity[k]===identity[k]),'SYNTHETIC_CATALOG');
 need(require('node:util').isDeepStrictEqual(saved.value,readIssue413B7(baseline,identity)),'SYNTHETIC_CATALOG');issue413B7.delete(proof);return true;}
function cash354Matches(current,previous,proof){
 if(!current?.writer||!previous?.writer||proof?.valid!==true||!Array.isArray(proof.priorAcl)||
  !require('node:util').isDeepStrictEqual(current.writer.acl,proof.currentAcl))return false;
 return require('node:util').isDeepStrictEqual({...current,writer:{...current.writer,acl:proof.priorAcl}},previous);
}
function cash354GrantProof(baseline,identity){
 assertBackupAclTarget(baseline,identity);
 need(baseline.scope==='SYNTHETIC_TEST_ONLY'&&/^[a-f0-9]{40}$/u.test(baseline.syntheticSourceSha)&&
  typeof baseline.runtimeName==='string'&&/^[a-z_][a-z0-9_]{0,62}$/u.test(baseline.runtimeName),'SYNTHETIC_CATALOG');
 const file='services/api/prisma/general-procurement-runtime-grants.sql';
 const source=spawnSync('/usr/bin/git',['--no-replace-objects','-C',path.resolve(__dirname,'../../..'),'show',`${baseline.syntheticSourceSha}:${file}`],{timeout:30000,maxBuffer:1024*1024});
 need(!source.error&&source.status===0&&Buffer.isBuffer(source.stdout)&&sha(source.stdout)==='1160b6af200aeda110c7c82d13f37658721d888d39f3edbf8d1305a44b5d9680','SYNTHETIC_CATALOG');
 const sql=`BEGIN READ ONLY; SELECT jsonb_build_object('valid',
  p.proowner=${identity.ownerOid}::oid AND b."applicationRoleOid"=to_regrole(${lit(baseline.runtimeName)})::oid
  AND b."applicationRoleOid"<>p.proowner AND (SELECT count(*)=2 AND count(*) FILTER(WHERE a.grantee=p.proowner)=1
    AND count(*) FILTER(WHERE a.grantee=b."applicationRoleOid")=1
    AND bool_and(a.grantor=p.proowner AND a.privilege_type='EXECUTE' AND NOT a.is_grantable)
    FROM aclexplode(p.proacl) a),
  'currentAcl',to_jsonb(p.proacl),
  'priorAcl',to_jsonb(ARRAY(SELECT u.entry FROM unnest(p.proacl) WITH ORDINALITY u(entry,ord)
    WHERE NOT EXISTS(SELECT 1 FROM aclexplode(ARRAY[u.entry]) a WHERE a.grantee=b."applicationRoleOid"
      AND a.grantor=p.proowner AND a.privilege_type='EXECUTE' AND NOT a.is_grantable) ORDER BY u.ord)))
 FROM pg_proc p CROSS JOIN public.jg_contract_direct_pending_binding_v1 b
 WHERE p.oid=to_regprocedure('public.jg_record_expense_public_cash_voucher(text,text,bigint,timestamp,text,text,text,text,text)')
  AND b."protocolVersion"=1 AND b."anchorOwnerOid"=${identity.ownerOid}::oid AND b."databaseOid"=${identity.databaseOid}::oid;
 ROLLBACK;`;
 let proof;try{proof=JSON.parse(runBackupAclTargetSql(baseline,identity,'owner',sql));}catch{throw Error('TASK16_BACKUP_ACL_SYNTHETIC_CATALOG');}
 return proof;
}
function readIssue413History(baseline,identity){
 assertBackupAclTarget(baseline,identity);const target=targets.get(baseline),stages=issue413Expense.get(baseline);
 const history=issue413HistoryStages.get(baseline);
 need(target.synthetic&&baseline.scope==='SYNTHETIC_TEST_ONLY'&&stages?.count===350&&stages.signedAfter&&history?.count===334&&
  ['databaseOid','systemIdentifier','ownerOid','adminOid','started'].every(k=>stages.identity[k]===identity[k]),'SYNTHETIC_CATALOG');
 need(['databaseOid','systemIdentifier','ownerOid','adminOid','started'].every(k=>history.identity[k]===identity[k]),'SYNTHETIC_CATALOG');
 const base='../../../.github/task12-install-295/contract-finance/',checks=require(base+'issue-ordered/post-business-checks.cjs');
 const read=query=>JSON.parse(runBackupAclTargetSql(baseline,identity,'owner',`BEGIN READ ONLY;\n${query}\nROLLBACK;`));
 const ledger=read(`SELECT coalesce(json_agg(json_build_object('name',migration_name,'sha256',checksum,'finished',finished_at IS NOT NULL,'rolledBack',rolled_back_at IS NOT NULL) ORDER BY migration_name COLLATE "C",started_at,id),'[]'::json) FROM public._prisma_migrations;`);
 assertSyntheticStageLedger(baseline,identity,354,ledger);
 const sql=checks.orderedHistoryCatalogSql(),result=Object.fromEntries(Object.entries(sql).map(([key,query])=>[key,read(query)]));
 const expense=require(base+'expense-witness-346-profile.cjs'),cash=read(expense.cashSql);expense.assertCash(cash);
 need(cash354Matches(cash,stages.cash344,cash354GrantProof(baseline,identity)),'SYNTHETIC_CATALOG');
 need(require('node:util').isDeepStrictEqual(result.takeover,history.takeover),'SYNTHETIC_CATALOG');
 need(require('node:util').isDeepStrictEqual(result.signed,stages.signedAfter),'SYNTHETIC_CATALOG');
 checks.assertOrderedHistoryPostchecks({before:result,after:result,expense346:stages.expense346,validatorBody:stages.checkpoints[346].expectedCostValidatorAfter348});
 assertBackupAclTarget(baseline,identity);return result;
}
function captureIssue413History(baseline,identity){const value=readIssue413History(baseline,identity),proof=Object.freeze({status:'SYNTHETIC_HISTORY_BASELINE'});
 issue413History.set(proof,{baseline,identity:Object.freeze({...identity}),value});return proof;}
function verifyIssue413History(proof,baseline,identity){const saved=proof&&issue413History.get(proof),stages=issue413Expense.get(baseline);
 need(saved&&saved.baseline===baseline&&identity&&['databaseOid','systemIdentifier','ownerOid','adminOid','started'].every(k=>saved.identity[k]===identity[k]),'SYNTHETIC_CATALOG');
 const after=readIssue413History(baseline,identity);
 require('../../../.github/task12-install-295/contract-finance/issue-ordered/post-business-checks.cjs').assertOrderedHistoryPostchecks({before:saved.value,after,expense346:stages.expense346,validatorBody:stages.checkpoints[346].expectedCostValidatorAfter348});
 issue413History.delete(proof);return true;}
function adaptIssue413Spec(source,identity){
 need(typeof source==='string'&&sha(source)==='6210834ce2bc42f60ff8521588c0e8d6b3c07f4a4231fcffea000c33a582c1aa'&&
  identity&&identity.database==='rehearsal'&&/^[a-z_][a-z0-9_]{0,62}$/u.test(identity.ownerName),'SYNTHETIC_BUSINESS_SOURCE');
 const replace=(before,after)=>{need(source.split(before).length===2,'SYNTHETIC_BUSINESS_SOURCE');source=source.replace(before,after);};
 replace('!/^jg_task01_[a-f0-9]{32}$/u.test(orderedDatabase)',`orderedDatabase !== ${JSON.stringify(identity.database)}`);
 replace('parsed.username !== "jg_task01_owner"',`parsed.username !== ${JSON.stringify(identity.ownerName)}`);
 return source;
}
function verifySyntheticExpenseRetained(baseline,identity,lane){
 assertBackupAclTarget(baseline,identity);const target=targets.get(baseline);
 need(target.synthetic&&baseline.scope==='SYNTHETIC_TEST_ONLY'&&baseline.syntheticExpenseLane===lane&&baseline.syntheticExpenseMode==='valid'&&['execution','finance','receipt'].includes(lane),'SYNTHETIC_TARGET');
 const base='../../../.github/task12-install-295/contract-finance/',read=query=>runBackupAclTargetSql(baseline,identity,'owner',`BEGIN READ ONLY;\n${query}\nROLLBACK;`).trim();
 const ledger=JSON.parse(read(`SELECT coalesce(json_agg(json_build_object('name',migration_name,'sha256',checksum,'finished',finished_at IS NOT NULL,'rolledBack',rolled_back_at IS NOT NULL) ORDER BY migration_name COLLATE "C",started_at,id),'[]'::json) FROM public._prisma_migrations;`));
 assertSyntheticStageLedger(baseline,identity,354,ledger);
 const files={execution:['task12-expense-execution-retained-valid.json','6628e9cd7512d80a1c078f9d816a6e6397a0c54c8bfeca11f291cb6d54b9cce4'],finance:['task12-expense-finance-retained-valid.json','7bd2f78236db2c38d0e7a616f1569f45bf6907daaa772c7a9d85a11ef6c4ce42'],receipt:['task12-expense-receipt-retained-seed.json','19a02261145cce67ef8250e89020e1aa55b1015f30d19d7e97c3acb979a761b8']};
 const [file,digest]=files[lane],bytes=fs.readFileSync(path.resolve(__dirname,'../../../.github/task12-install-290/expense/valid',file));need(sha(bytes)===digest,'SYNTHETIC_BUSINESS_SOURCE');
 const material=JSON.parse(bytes.toString('utf8'));
 if(lane==='receipt')need(read(`SELECT COALESCE("receiptConfirmationIdempotencyKey", '<NULL>') FROM "ProjectExpenseRequest" WHERE "id"='receipt_valid_request';`)==='<NULL>','SYNTHETIC_RETAINED');
 else{need(read(material.readback)===material.expected,'SYNTHETIC_RETAINED');if(lane==='finance')need(read(`SELECT status::text FROM public."ProjectExpenseRequest" WHERE id='finance_valid_request';`)==='payment_blocked','SYNTHETIC_RETAINED');}
 assertBackupAclTarget(baseline,identity);return true;
}
function adaptIssueFixture(source,identity,profile,scope,sourceSha){
 const allowed={issue426_company_refund_353:['src/database/issue426-company-refund-projection.pg.spec.ts','issue426-company-refund-353.fixture.patch'],issue426_legacy_projection_353:['src/database/issue411-third-company-repayment.pg.spec.ts','issue411.fixture.patch'],issue434_353:['src/database/general-procurement-http-postgres.spec.ts','issue434_349.fixture.patch'],issue435_353:['src/database/issue411-third-company-repayment.pg.spec.ts','issue411.fixture.patch'],issue418_source_unique_353:['src/database/issue418-signed-operating.pg.spec.ts','issue418_source_unique.fixture.patch'],issue400_353:['src/database/issue400-financial-correction-refund.pg.spec.ts','issue400-353.fixture.patch'],issue414_353:['src/database/issue414-construction-enterprise-deduction.pg.spec.ts','issue414.fixture.patch'],issue404_353:['src/database/issue404-reimbursement.pg.spec.ts','issue404.fixture.patch'],issue403_353:['src/database/issue403-actual-purchase-batch.pg.spec.ts','issue403.fixture.patch'],issue405_353:['src/database/issue405-other-project-payment.pg.spec.ts','issue405.fixture.patch'],issue411_353:['src/database/issue411-third-company-repayment.pg.spec.ts','issue411.fixture.patch'],issue416_his_353:['src/database/issue416-his-gap.pg.spec.ts','issue416-his-353.fixture.patch'],issue416_handover_353:['src/database/issue416-takeover-handover.pg.spec.ts','issue416_handover.fixture.patch'],issue420_353:['src/database/issue420-approval-center.http.pg.spec.ts','issue420.fixture.patch'],issue421_353:['src/database/issue421-signed-settlement-ledger.http.pg.spec.ts','issue421-349.fixture.patch'],issue421b_353:['src/database/issue421b-four-ledger.http.pg.spec.ts','issue421b.fixture.patch'],issue422_353:['src/database/issue422-archives.http.pg.spec.ts','issue422.fixture.patch']};
 need(Object.hasOwn(allowed,scope)&&typeof source==='string'&&sha(source)===profile.sourceDigest&&profile.file===allowed[scope][0]&&
  profile.fixturePatch===allowed[scope][1]&&identity?.database==='rehearsal'&&/^[a-z_][a-z0-9_]{0,62}$/u.test(identity.ownerName),'SYNTHETIC_BUSINESS_SOURCE');
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'jg414-fixture-'));
 try{
  let result;
  if(scope==='issue426_legacy_projection_353'){
   need(profile.fixtureGenerator==='issue426-legacy'&&/^[a-f0-9]{40}$/u.test(sourceSha),'SYNTHETIC_BUSINESS_SOURCE');
   result=spawnSync('/usr/bin/python3',[path.resolve(__dirname,'../../../.github/task12-install-295/contract-finance/forward-352/build-426-legacy-projection-fixture.py'),sourceSha,path.join(dir,'fixture.ts')],{timeout:30000,maxBuffer:1024*1024,env:{PATH:'/usr/bin:/bin',LANG:'C',LC_ALL:'C'}});
  }else if(scope==='issue411_353'||scope==='issue435_353'){
   const generator=scope==='issue411_353'?'issue411':'issue435';need(profile.fixtureGenerator===generator&&/^[a-f0-9]{40}$/u.test(sourceSha),'SYNTHETIC_BUSINESS_SOURCE');
   result=spawnSync('/usr/bin/python3',[path.resolve(__dirname,'../../../.github/task12-install-295/contract-finance/forward-352/build-435-fixture.py'),sourceSha,path.join(dir,'fixture.ts'),generator],{timeout:30000,maxBuffer:1024*1024,env:{PATH:'/usr/bin:/bin',LANG:'C',LC_ALL:'C'}});
  }else{
   fs.writeFileSync(path.join(dir,'fixture.ts'),source,{mode:0o600});
   const patch=fs.readFileSync(path.resolve(__dirname,'../../../.github/task12-install-295/contract-finance/issue-ordered',allowed[scope][1]));
   result=spawnSync('/usr/bin/git',['apply','--no-index','--unidiff-zero','-'],{cwd:dir,input:patch,timeout:10000,maxBuffer:1024*1024,env:{PATH:'/usr/bin:/bin',LANG:'C',LC_ALL:'C'}});
  }
  need(!result.error&&result.status===0,'SYNTHETIC_BUSINESS_SOURCE');source=fs.readFileSync(path.join(dir,'fixture.ts'),'utf8');
  need(sha(source)===profile.fixtureDigest,'SYNTHETIC_BUSINESS_SOURCE');
 }finally{fs.rmSync(dir,{recursive:true,force:true});}
 if(scope==='issue403_353'||scope==='issue418_source_unique_353')return source;
 const replace=(before,after)=>{need(source.split(before).length===2,'SYNTHETIC_BUSINESS_SOURCE');source=source.replace(before,after);};
 if(scope==='issue426_company_refund_353'){
  replace('expect(roles[0].currentUser).not.toBe("jg_task01_owner");',`expect(roles[0].currentUser).not.toBe(${JSON.stringify(identity.ownerName)});`);return source;
 }
 if(scope==='issue400_353'){
  replace('assert.match(ordered ?? "", /^jg_task01_[a-f0-9]{32}$/u);',`assert.equal(ordered, ${JSON.stringify(identity.database)});`);
  replace('assert.equal(target.username, "jg_task01_owner");',`assert.equal(target.username, ${JSON.stringify(identity.ownerName)});`);return source;
 }
 if(scope==='issue434_353'){
  replace('/^jg_task01_[0-9a-f]{32}$/u.test(orderedIssue434Database)',`orderedIssue434Database === ${JSON.stringify(identity.database)}`);
  replace('url.username === "jg_task01_owner"',`url.username === ${JSON.stringify(identity.ownerName)}`);return source;
 }
 if(scope==='issue416_his_353'){
  need(/^[1-9][0-9]{0,9}$/u.test(identity.ownerOid),'SYNTHETIC_BUSINESS_SOURCE');
  replace('/^jg_task01_[0-9a-f]{32}$/u.test(ordered)',`ordered === ${JSON.stringify(identity.database)}`);
  replace('target.username === "jg_task01_owner"',`target.username === ${JSON.stringify(identity.ownerName)}`);
  replace("current_user = 'jg_task01_owner'",`current_user = '${identity.ownerName}'`);
  replace('current_user::regrole::oid = 10',`current_user::regrole::oid = ${identity.ownerOid}`);
  replace('datname = current_database() AND datdba = 10',`datname = current_database() AND datdba = ${identity.ownerOid}`);
  replace('SELECT count(*) = 353','SELECT count(*) = 354');return source;
 }
 if(scope==='issue404_353'){
  replace('!/^jg_task01_[a-f0-9]{32}$/u.test(orderedDatabase)',`orderedDatabase !== ${JSON.stringify(identity.database)}`);
  replace('url.username !== "jg_task01_owner"',`url.username !== ${JSON.stringify(identity.ownerName)}`);
  replace('!/^\\/tmp\\/jg394-[A-Za-z0-9]+\\/ca\\.crt$/u.test(url.searchParams.get("sslcert") ?? "")','url.searchParams.get("sslcert") !== "/tmp/pgdata/server.crt"');return source;
 }
 if(scope==='issue416_handover_353'){
  replace('!/^jg_task01_[a-f0-9]{32}$/u.test(orderedDatabase)',`orderedDatabase !== ${JSON.stringify(identity.database)}`);
  replace('target.username !== "jg_task01_owner"',`target.username !== ${JSON.stringify(identity.ownerName)}`);return source;
 }
 if(['issue420_353','issue421_353','issue421b_353','issue422_353'].includes(scope)){
  replace(scope==='issue422_353'?'/^jg_task01_[a-f0-9]{32}$/u.test(orderedDatabase)':'/^jg_task01_[a-f0-9]{32}$/u.test(orderedDatabase ?? "")',`orderedDatabase === ${JSON.stringify(identity.database)}`);
  replace('target.username === "jg_task01_owner"',`target.username === ${JSON.stringify(identity.ownerName)}`);return source;
 }
 if(scope==='issue405_353'||scope==='issue411_353'||scope==='issue435_353'||scope==='issue426_legacy_projection_353'){
  replace('!/^jg_task01_[a-f0-9]{32}$/u.test(database)',`database !== ${JSON.stringify(identity.database)}`);
  replace('target.username !== "jg_task01_owner"',`target.username !== ${JSON.stringify(identity.ownerName)}`);return source;
 }
 replace('!/^jg_task01_[a-f0-9]{32}$/u.test(orderedDatabase)',`orderedDatabase !== ${JSON.stringify(identity.database)}`);
 replace('parsed.username !== "jg_task01_owner"',`parsed.username !== ${JSON.stringify(identity.ownerName)}`);
 replace('!/^\\/tmp\\/jg394-[A-Za-z0-9]+\\/ca\\.crt$/u.test(parsed.searchParams.get("sslcert") ?? "")',
  'parsed.searchParams.get("sslcert") !== "/tmp/pgdata/server.crt"');
 return source;
}
function adaptIssue403Guard(source,identity){
 need(typeof source==='string'&&sha(source)==='6ce8dddb52ce5af7f0f8a366f7ed262a02635b1b2c6cfc9175db040c8695e18f'&&identity?.database==='rehearsal'&&/^[a-z_][a-z0-9_]{0,62}$/u.test(identity.ownerName),'SYNTHETIC_BUSINESS_SOURCE');
 const replace=(before,after)=>{need(source.split(before).length===2,'SYNTHETIC_BUSINESS_SOURCE');source=source.replace(before,after);};
 replace('!/^jg_task01_[a-f0-9]{32}$/.test(database)',`database !== ${JSON.stringify(identity.database)}`);
 replace('target.username !== "jg_task01_owner"',`target.username !== ${JSON.stringify(identity.ownerName)}`);
 replace('target.searchParams.get("sslcert") !== join(workDir, "ca.crt")','target.searchParams.get("sslcert") !== "/tmp/pgdata/server.crt"');
 return source;
}
function adaptIssue426A01Spec(source,identity){
 need(typeof source==='string'&&sha(source)==='501f200bedadd2b7804fc024f407a65381426a8b23e35fc82a5efe57715bc284'&&identity?.database==='rehearsal'&&/^[a-z_][a-z0-9_]{0,62}$/u.test(identity.ownerName),'SYNTHETIC_BUSINESS_SOURCE');
 const replace=(before,after)=>{need(source.split(before).length===2,'SYNTHETIC_BUSINESS_SOURCE');source=source.replace(before,after);};
 replace('url.username !== "jg_task01_owner"',`url.username !== ${JSON.stringify(identity.ownerName)}`);
 replace('!/^jg_task01_[a-f0-9]{32}$/u.test(database ?? "")',`database !== ${JSON.stringify(identity.database)}`);return source;
}
function stageSyntheticExpenseApp(baseline,identity,lane){
 assertBackupAclTarget(baseline,identity);const t=targets.get(baseline);
 need(t.synthetic&&baseline.scope==='SYNTHETIC_TEST_ONLY'&&baseline.syntheticExpenseLane===lane&&['execution','finance','receipt'].includes(lane),'SYNTHETIC_TARGET');
 const state=JSON.parse(runBackupAclTargetSql(baseline,identity,'owner',`BEGIN READ ONLY; SELECT json_build_object('role',current_user,'sameSession',current_user=session_user,'ownerOid',(SELECT datdba::text FROM pg_database WHERE datname=current_database()),'tls',(SELECT ssl FROM pg_stat_ssl WHERE pid=pg_backend_pid()),'ledger',(SELECT coalesce(json_agg(json_build_object('name',migration_name,'sha256',checksum,'finished',finished_at IS NOT NULL,'rolledBack',rolled_back_at IS NOT NULL) ORDER BY migration_name COLLATE "C",started_at,id),'[]'::json) FROM public._prisma_migrations)); ROLLBACK;`));
 need(state.role===identity.ownerName&&state.sameSession===true&&state.ownerOid===identity.ownerOid&&state.tls===true,'SYNTHETIC_TARGET');
 assertSyntheticStageLedger(baseline,identity,354,state.ledger);
 const root=path.resolve(__dirname,'../../..'),plan=path.join(root,'.github/task12-install-295/contract-finance'),archive=path.join(root,'.github/task12-install-290/expense'),stage=fs.mkdtempSync(path.join(os.tmpdir(),'jg-expense-stage-'));
 try{
  const p=spawnSync('/usr/bin/python3',[path.join(plan,'stage-expense.py'),archive,path.join(plan,'common'),stage,'--payment-refund-353'],{env:{PATH:'/usr/bin:/bin',LANG:'C',LC_ALL:'C'},timeout:60000,maxBuffer:1024*1024});
  need(!p.error&&p.status===0,'SYNTHETIC_EXPENSE_SOURCE');
  const profiles=JSON.parse(fs.readFileSync(path.join(stage,'app','profiles.json'),'utf8')),profile=profiles[lane];
  const specs={execution:'project-expense-execution-concurrency.owned282.spec.ts',finance:'project-expense-finance-concurrency.owned282.spec.ts',receipt:'project-expense-receipt-concurrency.spec.ts'};
  need(profile&&profile.spec===specs[lane]&&/^[a-f0-9]{64}$/u.test(profile.sha256),'SYNTHETIC_EXPENSE_SOURCE');
  const spec=fs.readFileSync(path.join(stage,'app',lane,profile.spec));need(sha(spec)===profile.sha256,'SYNTHETIC_EXPENSE_SOURCE');
  assertBackupAclTarget(baseline,identity);return Object.freeze({profile:Object.freeze({...profile}),source:adaptSyntheticExpenseGuard(spec.toString('utf8'),identity,lane)});
 }finally{fs.rmSync(stage,{recursive:true,force:true});}
}
function adaptSyntheticExpenseGuard(source,identity,lane){
 need(typeof source==='string'&&['execution','finance','receipt'].includes(lane)&&identity?.database==='rehearsal'&&/^[a-z_][a-z0-9_]{0,62}$/u.test(identity.ownerName)&&/^[1-9][0-9]*$/u.test(identity.ownerOid),'SYNTHETIC_BUSINESS_SOURCE');
 const replace=(before,after)=>{need(source.split(before).length===2,'SYNTHETIC_BUSINESS_SOURCE');source=source.replace(before,after);};
 if(lane==='receipt'){
  replace('parsed.username !== "jg_task01_owner" || parsed.pathname !== `/jg_task01_${ownedRun}`',`parsed.username !== ${JSON.stringify(identity.ownerName)} || parsed.pathname !== ${JSON.stringify('/'+identity.database)}`);
  replace("current_user = 'jg_task01_owner' AND session_user = current_user",`current_user = '${identity.ownerName}' AND session_user = current_user`);
  replace('d.datdba = 10 AND current_user::regrole::oid = 10',`d.datdba = ${identity.ownerOid} AND current_user::regrole::oid = ${identity.ownerOid}`);
  replace('[329, 330, 331, 332, 334, 346, 349, 350, 352, 353].find(', '[329, 330, 331, 332, 334, 346, 349, 350, 352, 353, 354].find(');
 }else{
  replace('parsed.username === "jg_task01_owner"',`parsed.username === ${JSON.stringify(identity.ownerName)}`);
  replace('parsed.pathname === "/jg_task01_" + ownedRun',`parsed.pathname === ${JSON.stringify('/'+identity.database)}`);
 }
 return source;
}
async function runSyntheticIssue413(baseline,identity,scope='issue413_353'){
 assertBackupAclTarget(baseline,identity);const t=targets.get(baseline);
 need(t.synthetic&&baseline.scope==='SYNTHETIC_TEST_ONLY','SYNTHETIC_TARGET');
 const label=spawnSync(t.docker,['image','inspect',t.image,'--format','{{index .Config.Labels "org.jiangkong.contract-finance.source-sha"}}'],{env:t.env,encoding:'utf8',timeout:10000});
 need(!label.error&&label.status===0&&label.stdout.trim()===baseline.syntheticSourceSha,'SYNTHETIC_BUSINESS_SOURCE');
 const base='../../../.github/task12-install-295/contract-finance/',checks=require(base+'issue-ordered/post-business-checks.cjs');
 const issue418={issue418_recognized_dedup_353:['src/database/issue418-recognized-dedup.pg.spec.ts','ISSUE418_RECOGNIZED_DEDUP_RUN','ISSUE418_RECOGNIZED_DEDUP_DATABASE_URL'],issue418_signed_operating_353:['src/database/issue418-signed-operating.pg.spec.ts','ISSUE418_SIGNED_OPERATING_RUN','ISSUE418_SIGNED_OPERATING_DATABASE_URL'],issue418_paired_funds_353:['src/database/issue418-paired-funds.pg.spec.ts','ISSUE418_PAIRED_FUNDS_RUN','ISSUE418_PAIRED_FUNDS_DATABASE_URL'],issue418_cash_attribution_353:['src/database/issue418-cash-attribution.pg.spec.ts','ISSUE418_CASH_ATTRIBUTION_RUN','ISSUE418_CASH_ATTRIBUTION_DATABASE_URL'],issue418_source_unique_353:['src/database/issue418-signed-operating.pg.spec.ts','ISSUE418_SOURCE_UNIQUE_RUN','ISSUE418_SOURCE_UNIQUE_DATABASE_URL'],issue418_guard_353:['src/database/issue418-settlement-guard.pg.spec.ts','ISSUE418_SETTLEMENT_GUARD_RUN','ISSUE418_SETTLEMENT_GUARD_DATABASE_URL'],issue418_contract_drilldown_353:['src/database/issue418-contract-drilldown.pg.spec.ts','ISSUE418_CONTRACT_DRILLDOWN_RUN','ISSUE418_CONTRACT_DRILLDOWN_DATABASE_URL']};
 const expenseMatch=/^expense_(execution|finance|receipt)_app$/u.exec(scope),expenseLane=expenseMatch?.[1];
 if(expenseLane){
  need(baseline.syntheticExpenseLane===expenseLane&&['app','recovery'].includes(baseline.syntheticExpenseMode),'SYNTHETIC_TARGET');
  if(baseline.syntheticExpenseMode==='recovery'){
   const session=recoverySessions.get(baseline);need(session,'RECOVERY_PROOF');
   syntheticRecoveryExpectedLedger(baseline,identity,session.source,354);
  }
 }
 const issue417=scope==='issue417_353',a28=scope==='historical_takeover_a28_354';
 const projection=['issue426_company_refund_353','issue426_legacy_projection_353'].includes(scope);
 need(a28||issue417||Boolean(expenseLane)||Object.hasOwn(issue418,scope)||projection||['issue434_353','issue435_353','issue400_353','issue403_353','issue404_353','issue426_a01_353','issue405_353','issue411_353','issue413_353','issue414_353','issue416_his_353','issue416_handover_353','issue420_353','issue421_353','issue421b_353','issue422_353'].includes(scope),'SYNTHETIC_BUSINESS_SOURCE');
 if(projection)need(typeof t.runtimeSecret==='string','SYNTHETIC_BUSINESS_SOURCE');
 const expense=expenseLane?stageSyntheticExpenseApp(baseline,identity,expenseLane):null;
 const titles={execution:'keeps remaining amount, idempotency, voucher and funding facts atomic',finance:'keeps idempotency, cumulative money, audit and archive facts closed',receipt:'closes receipt, audit, actor and idempotency facts under concurrency'};
 const issue417Sources=issue417?checks.orderedIssue417Sources({ownerName:identity.ownerName,database:identity.database}):null;
 const a28Sources=a28?checks.orderedA28Sources({ownerName:identity.ownerName,database:identity.database}):null;
 const profile=a28?{file:'src/contract-takeover/contract-takeover-a28.http.pg.spec.ts',titles:['由实际岗位接管并继续办理 outside 历史合同','由实际岗位接管并继续办理 inside 历史合同','由实际岗位接管并继续办理 upward 历史合同'],requiresOperatingLedgerWriteSecret:true}:issue417?{file:'src/database/issue417-history-expense.pg.spec.ts',titles:['imports 20 rows, verifies 18, keeps 2 pending, posts only verified rows once'],requiresOperatingLedgerWriteSecret:false}:expense?{file:'src/database/'+expense.profile.spec,titles:[titles[expenseLane]],requiresOperatingLedgerWriteSecret:false}:require(base+'issue-ordered/profiles.cjs').profileFor(scope),api=path.resolve(__dirname,'..');
 const fileName=a28||issue417?profile.file:expense?.profile?profile.file:issue418[scope]?.[0]??{issue426_company_refund_353:'src/database/issue426-company-refund-projection.pg.spec.ts',issue426_legacy_projection_353:'src/database/issue411-third-company-repayment.pg.spec.ts',issue434_353:'src/database/general-procurement-http-postgres.spec.ts',issue435_353:'src/database/issue411-third-company-repayment.pg.spec.ts',issue400_353:'src/database/issue400-financial-correction-refund.pg.spec.ts',issue403_353:'src/database/issue403-actual-purchase-batch.pg.spec.ts',issue404_353:'src/database/issue404-reimbursement.pg.spec.ts',issue426_a01_353:'src/expense-claim/expense-claim-a01-precision.http.pg.spec.ts',issue405_353:'src/database/issue405-other-project-payment.pg.spec.ts',issue411_353:'src/database/issue411-third-company-repayment.pg.spec.ts',issue413_353:'src/database/issue413-construction-enterprise-paid.pg.spec.ts',issue414_353:'src/database/issue414-construction-enterprise-deduction.pg.spec.ts',issue416_his_353:'src/database/issue416-his-gap.pg.spec.ts',issue416_handover_353:'src/database/issue416-takeover-handover.pg.spec.ts',issue420_353:'src/database/issue420-approval-center.http.pg.spec.ts',issue421_353:'src/database/issue421-signed-settlement-ledger.http.pg.spec.ts',issue421b_353:'src/database/issue421b-four-ledger.http.pg.spec.ts',issue422_353:'src/database/issue422-archives.http.pg.spec.ts'}[scope];
 need(profile.file===fileName,'SYNTHETIC_BUSINESS_SOURCE');const original=a28?a28Sources.spec:issue417?issue417Sources.spec:expense?expense.source:fs.readFileSync(path.join(api,fileName),'utf8');
 if(!expense&&!issue417&&!a28)need(sha(original)===profile.sourceDigest,'SYNTHETIC_BUSINESS_SOURCE');const spec=a28||issue417?original:expense?original:scope==='issue413_353'?adaptIssue413Spec(original,identity):scope==='issue426_a01_353'?adaptIssue426A01Spec(original,identity):Object.hasOwn(issue418,scope)&&scope!=='issue418_source_unique_353'?original:adaptIssueFixture(original,identity,profile,scope,baseline.syntheticSourceSha);
 const grants=fs.readFileSync(path.join(__dirname,'payment-financial-runtime-grants.sql'),'utf8');
 need(sha(grants)===require(base+'payment-refund-353-profile.cjs').grantsSha256,'SYNTHETIC_BUSINESS_SOURCE');
 const scram=a28||issue417||['issue405_353','issue411_353','issue435_353','issue416_his_353','issue416_handover_353','issue426_legacy_projection_353'].includes(scope);
 if(scram)enableSyntheticOwnerScram(baseline,identity);
 const read=query=>JSON.parse(runBackupAclTargetSql(baseline,identity,'owner',`BEGIN READ ONLY;\n${query}\nROLLBACK;`));
 const fundSql=checks.orderedFundCatalogs(identity.ownerOid),fund=()=>Object.fromEntries(Object.entries(fundSql).map(([k,q])=>[k,read(q)]));
 const issue417Profile=issue417?require(base+'historical-expense-335-profile.cjs'):null;
 const issue417Before=issue417?read(issue417Sources.catalogSql):null;if(issue417)issue417Profile.assertCatalog(issue417Before,true);
 const paymentProfile=expense?require(base+'payment-execution-353.cjs'):null;
 const paymentBefore=expense?read(paymentProfile.catalogSql):null;if(expense)paymentProfile.assertCatalog(paymentBefore);
 const b7=captureIssue413B7(baseline,identity),multi=captureIssue413MultiWitness(baseline,identity),history=captureIssue413History(baseline,identity),fundBefore=fund();
 checks.assertOrderedFundCatalogs(fundBefore,fundBefore);
 const roleAbsent=()=>runBackupAclTargetSql(baseline,identity,'admin',"SELECT NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='jg_payment_refund_353_runtime');").trim()==='t';
 need(roleAbsent(),'SYNTHETIC_BUSINESS_ROLE');let created=false,granted=false,guardBefore,grantBefore,runtimeBefore,columnsBefore,transferBefore,runtimeGranted=false,transferGranted=false,columnsGranted=false;
 const sql=(actor,query)=>runBackupAclTargetSql(baseline,identity,actor,query);
 const a28Run=a28?randomBytes(16).toString('hex'):null,a28Role=a28?'finance_runtime_'+a28Run:null;
 const ownerStateSql=`SELECT json_build_object('oid',r.oid::text,'login',r.rolcanlogin,'inherit',r.rolinherit,'super',r.rolsuper,'createRole',r.rolcreaterole,'createDb',r.rolcreatedb,'replication',r.rolreplication,'bypass',r.rolbypassrls,'limit',r.rolconnlimit,'memberships',(SELECT coalesce(json_agg(json_build_object('role',m.roleid::text,'grantor',m.grantor::text,'admin',m.admin_option,'inherit',m.inherit_option,'set',m.set_option) ORDER BY m.roleid,m.grantor),'[]'::json) FROM pg_auth_members m WHERE m.member=r.oid)) FROM pg_roles r WHERE r.oid=${identity.ownerOid}::oid;`;
 const a28OwnerBefore=a28?JSON.parse(sql('admin',ownerStateSql)):null;
 if(a28)need(a28OwnerBefore&&a28OwnerBefore.oid===identity.ownerOid&&a28OwnerBefore.createRole===false&&a28OwnerBefore.super===false,'SYNTHETIC_BUSINESS_SOURCE');
 let a28Elevated=false,a28HelperCreated=false;
 const create=checks.paymentRoleCreateSql.split(';');need(create.length===5&&!create[4].trim(),'SYNTHETIC_BUSINESS_SOURCE');
 const marker='\\getenv runtime_role OPERATING_LEDGER_RUNTIME_ROLE';need(grants.split(marker).length===2,'SYNTHETIC_BUSINESS_SOURCE');
 const boundGrants=grants.replace(marker,'\\set runtime_role jg_payment_refund_353_runtime');
 const runtimeSql=checks.paymentGrantsSql.replaceAll('jg_payment_refund_353_runtime','jg_task01_runtime');
 const transferSignature='public.jg_company_transfer_correction_delta(text,timestamp without time zone,boolean,text)';
 const transferSql=`SELECT json_build_object('allowed',has_function_privilege('jg_task01_runtime',p.oid,'EXECUTE'),'grantable',has_function_privilege('jg_task01_runtime',p.oid,'EXECUTE WITH GRANT OPTION'),'publicAllowed',EXISTS (SELECT 1 FROM aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a WHERE a.grantee=0 AND a.privilege_type='EXECUTE')) FROM pg_proc p WHERE p.oid=to_regprocedure('${transferSignature}');`;
 const acl=projection?require(base+'issue-ordered/issue426-company-read-acl.cjs'):null;
 let passed=false;
 try{
  created=true;sql('admin',create[0]+';');sql('owner',create.slice(1).join(';'));granted=true;sql('owner',boundGrants);
  if(a28){
   need(sql('admin',`SELECT NOT EXISTS(SELECT FROM pg_roles WHERE rolname=${lit(a28Role)});`).trim()==='t','SYNTHETIC_BUSINESS_ROLE');
   const hba=`hostssl rehearsal ${a28Role} 127.0.0.1/32 scram-sha-256`;
   const configured=spawnSync(t.docker,['exec','-i',t.cid,'bash','-s'],{env:t.env,input:`printf '%s\\n' '${hba}' | cat - /tmp/pgdata/pg_hba.conf > /tmp/pgdata/a28-hba && mv /tmp/pgdata/a28-hba /tmp/pgdata/pg_hba.conf\n`,timeout:10000,maxBuffer:4096});
   need(!configured.error&&configured.status===0,'SYNTHETIC_SCRAM');sql('admin','SELECT pg_reload_conf();');
   need(sql('admin',`SELECT EXISTS(SELECT FROM pg_hba_file_rules WHERE line_number=1 AND type='hostssl' AND database=ARRAY['rehearsal'] AND user_name=ARRAY[${lit(a28Role)}] AND auth_method='scram-sha-256' AND error IS NULL);`).trim()==='t','SYNTHETIC_SCRAM');
   a28Elevated=true;sql('admin',`ALTER ROLE ${ident(identity.ownerName)} CREATEROLE;`);
   need(sql('admin',`SELECT rolcreaterole AND NOT rolsuper FROM pg_roles WHERE oid=${identity.ownerOid}::oid;`).trim()==='t','SYNTHETIC_BUSINESS_ROLE');
   need(/^[1-9][0-9]*$/u.test(identity.ownerOid)&&/^[1-9][0-9]*$/u.test(identity.adminOid)&&/^[1-9][0-9]*$/u.test(identity.databaseOid)&&/^[0-9]+$/u.test(identity.systemIdentifier),'SYNTHETIC_TARGET');
   need(sql('admin',"SELECT to_regprocedure('public.jg_a28_synthetic_cleanup_v1()') IS NULL;").trim()==='t','SYNTHETIC_BUSINESS_ROLE');
   const body=` BEGIN
    IF session_user::regrole::oid<>${identity.ownerOid}::oid OR current_database()<>'rehearsal'
      OR (SELECT oid FROM pg_database WHERE datname=current_database())<>${identity.databaseOid}::oid
      OR (SELECT system_identifier::text FROM pg_control_system())<>${lit(identity.systemIdentifier)}
      OR NOT EXISTS(SELECT FROM pg_authid r WHERE r.rolname=${lit(a28Role)} AND r.rolcanlogin AND NOT r.rolsuper
        AND NOT r.rolcreatedb AND NOT r.rolcreaterole AND NOT r.rolinherit AND NOT r.rolreplication AND NOT r.rolbypassrls
        AND r.rolconnlimit=3 AND r.rolpassword LIKE 'SCRAM-SHA-256$%'
        AND EXISTS(SELECT FROM pg_auth_members m WHERE m.roleid=r.oid AND m.member=${identity.ownerOid}::oid AND m.admin_option))
    THEN RAISE EXCEPTION 'A28_SYNTHETIC_CLEANUP_SCOPE'; END IF;
    EXECUTE ${lit('DROP OWNED BY '+ident(a28Role))};
   END `;
   a28HelperCreated=true;sql('admin',`CREATE FUNCTION public.jg_a28_synthetic_cleanup_v1() RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $cleanup$${body}$cleanup$; REVOKE ALL ON FUNCTION public.jg_a28_synthetic_cleanup_v1() FROM PUBLIC; GRANT EXECUTE ON FUNCTION public.jg_a28_synthetic_cleanup_v1() TO ${ident(identity.ownerName)};`);
   const helperCheck=`SELECT EXISTS(SELECT FROM pg_proc p WHERE p.oid=to_regprocedure('public.jg_a28_synthetic_cleanup_v1()') AND p.proowner=${identity.adminOid}::oid AND p.prosecdef AND p.proconfig=ARRAY['search_path=pg_catalog, pg_temp'] AND encode(sha256(convert_to(p.prosrc,'UTF8')),'hex')=${lit(sha(body))} AND (SELECT count(*)=2 AND bool_and(a.grantor=p.proowner AND a.grantee IN (p.proowner,${identity.ownerOid}::oid) AND a.privilege_type='EXECUTE' AND NOT a.is_grantable) FROM aclexplode(p.proacl) a));`;
   need(sql('admin',helperCheck).trim()==='t','SYNTHETIC_BUSINESS_ROLE');
  }
  if(projection){
   runtimeBefore=read(runtimeSql);need(require('node:util').isDeepStrictEqual(runtimeBefore,{restricted:true,functionCount:0}),'SYNTHETIC_BUSINESS_ACL');
   const hidden=sql('owner',`SELECT NOT has_any_column_privilege('jg_task01_runtime', 'public."PaymentExecutionCorrection"', 'SELECT') OR (NOT has_column_privilege('jg_task01_runtime','public."PaymentExecutionCorrection"','originalSnapshot','SELECT') AND NOT has_column_privilege('jg_task01_runtime','public."PaymentExecutionCorrection"','reversalSnapshot','SELECT') AND NOT has_column_privilege('jg_task01_runtime','public."PaymentExecutionCorrection"','correctionSnapshot','SELECT'));`).trim();
   need(hidden==='t','SYNTHETIC_BUSINESS_ACL');columnsBefore=read(acl.snapshotSql);acl.validateSnapshot(columnsBefore);
   const add=acl.commands(columnsBefore,'GRANT');if(add){columnsGranted=true;sql('owner',add);}
   const afterColumns=read(acl.snapshotSql);acl.validateSnapshot(afterColumns);need(afterColumns.every(row=>row.allowed),'SYNTHETIC_BUSINESS_ACL');
   const eligible=read(`SELECT json_build_object('requestId',has_column_privilege('jg_task01_runtime','public."PaymentRequest"','id','SELECT'),'requestProject',has_column_privilege('jg_task01_runtime','public."PaymentRequest"','projectId','SELECT'),'executionId',has_column_privilege('jg_task01_runtime','public."PaymentExecution"','id','SELECT'),'executionRequest',has_column_privilege('jg_task01_runtime','public."PaymentExecution"','paymentRequestId','SELECT'),'refundAmount',has_column_privilege('jg_task01_runtime','public."PaymentExecutionRefund"','amountCents','SELECT'));`);
   need(eligible&&Object.keys(eligible).length===5&&['requestId','requestProject','executionId','executionRequest','refundAmount'].every(k=>typeof eligible[k]==='boolean'),'SYNTHETIC_BUSINESS_ACL');
   runtimeGranted=true;sql('owner',grants.replace(marker,'\\set runtime_role jg_task01_runtime'));
   need(require('node:util').isDeepStrictEqual(read(runtimeSql),{restricted:true,functionCount:3}),'SYNTHETIC_BUSINESS_ACL');
   transferBefore=read(transferSql);need(transferBefore&&typeof transferBefore.allowed==='boolean'&&transferBefore.grantable===false&&transferBefore.publicAllowed===false,'SYNTHETIC_BUSINESS_ACL');
   if(!transferBefore.allowed){transferGranted=true;sql('owner',`GRANT EXECUTE ON FUNCTION ${transferSignature} TO jg_task01_runtime;`);}
   need(require('node:util').isDeepStrictEqual(read(transferSql),{allowed:true,grantable:false,publicAllowed:false}),'SYNTHETIC_BUSINESS_ACL');
  }
  grantBefore=read(checks.paymentGrantsSql);need(require('node:util').isDeepStrictEqual(grantBefore,{restricted:true,functionCount:3}),'SYNTHETIC_BUSINESS_ACL');
  guardBefore=read(checks.paymentGuardsSql);const names=['jg_payment_execution_refund_guard','jg_payment_refund_effective_capacity_v1','jg_payment_correction_refund_capacity'];
  need(guardBefore.functions?.length===3&&names.every(n=>guardBefore.triggers?.some(x=>x.function===n&&x.enabled==='O')),'SYNTHETIC_BUSINESS_GUARDS');
  const setup=spawnSync(t.docker,['exec',t.cid,'bash','-c','mkdir -p /tmp/qualification/source/packages /tmp/qualification/source/services /tmp/jg413-files; test -e /tmp/qualification/source/node_modules || ln -s /qualification/source/node_modules /tmp/qualification/source/node_modules; test -e /tmp/qualification/source/packages/shared-domain || ln -s /qualification/source/packages/shared-domain /tmp/qualification/source/packages/shared-domain; test -d /tmp/qualification/source/services/api || cp -a /qualification/source/services/api /tmp/qualification/source/services/api'],{env:t.env,timeout:60000});
  need(!setup.error&&setup.status===0,'SYNTHETIC_BUSINESS_SETUP');
  const file='/tmp/qualification/source/services/api/'+fileName;
  const write=spawnSync(t.docker,['exec','-i',t.cid,'tee',file],{env:t.env,input:spec,timeout:10000,maxBuffer:1024*1024});need(!write.error&&write.status===0,'SYNTHETIC_BUSINESS_SETUP');
  if(a28){const patched=spawnSync(t.docker,['exec','-i',t.cid,'tee','/tmp/qualification/source/services/api/prisma/signed-settlement-qualification.cjs'],{env:t.env,input:a28Sources.qualification,timeout:10000,maxBuffer:1024*1024});need(!patched.error&&patched.status===0,'SYNTHETIC_BUSINESS_SETUP');}
  if(scope==='issue403_353'||scope==='issue426_company_refund_353'||Object.hasOwn(issue418,scope)){
   const helper=adaptIssue403Guard(fs.readFileSync(path.join(api,'test-support/ordered-issue333-fixture.ts'),'utf8'),identity);
   const saved=spawnSync(t.docker,['exec','-i',t.cid,'tee','/tmp/qualification/source/services/api/test-support/ordered-issue333-fixture.ts'],{env:t.env,input:helper,timeout:10000,maxBuffer:1024*1024});
   need(!saved.error&&saved.status===0,'SYNTHETIC_BUSINESS_SETUP');
  }
  const secret=randomBytes(32).toString('hex');let url=`postgresql://${encodeURIComponent(identity.ownerName)}@127.0.0.1:5432/rehearsal?sslmode=require&sslaccept=strict&sslcert=%2Ftmp%2Fpgdata%2Fserver.crt`,workDir=scope==='issue426_company_refund_353'?'/tmp':undefined;
  if(scram||['issue400_353','issue420_353','issue421_353','issue421b_353','issue422_353'].includes(scope)){
   workDir='/tmp/jg394-'+randomBytes(12).toString('hex');
   const cert=spawnSync(t.docker,['exec',t.cid,'bash','-c',`mkdir -m 700 '${workDir}' && cp /tmp/pgdata/server.crt '${workDir}/ca.crt'`],{env:t.env,timeout:10000});
   need(!cert.error&&cert.status===0&&(!scram||typeof t.ownerSecret==='string'),'SYNTHETIC_BUSINESS_SETUP');
   url=`postgresql://${encodeURIComponent(identity.ownerName)}${scram?':'+t.ownerSecret:''}@127.0.0.1:5432/rehearsal?sslmode=require&sslaccept=strict&sslcert=${encodeURIComponent(workDir+'/ca.crt')}`;
   if(issue417){const owned=spawnSync(t.docker,['exec',t.cid,'chown','postgres:postgres',workDir,workDir+'/ca.crt'],{env:t.env,timeout:10000});need(!owned.error&&owned.status===0,'SYNTHETIC_BUSINESS_SETUP');}
   if(scope==='issue411_353'||scope==='issue435_353'||scope==='issue426_legacy_projection_353')url+='&schema=public&connection_limit=1&connect_timeout=5&pool_timeout=5';
  }
  const enable={issue400_353:`ISSUE400_FINANCIAL_CORRECTION_RUN=1 JG_ISSUE400_ORDERED_DATABASE=rehearsal ISSUE400_FINANCIAL_CORRECTION_DATABASE_URL='${url}'`,issue403_353:`ISSUE403_ACTUAL_PURCHASE_RUN=1 JG_ORDERED_ISSUE333_DATABASE=rehearsal ISSUE403_DATABASE_URL='${url}' TMPDIR=/tmp`,issue404_353:`ISSUE404_REIMBURSEMENT_RUN=1 JG_ISSUE404_ORDERED_344_DATABASE=rehearsal ISSUE404_DATABASE_URL='${url}'`,issue426_a01_353:'RUN_A01_EXPENSE_PRECISION_PG16=1 JG_A01_EXPENSE_PRECISION_DATABASE=rehearsal',issue405_353:`ISSUE405_OTHER_PROJECT_PAYMENT_RUN=1 JG_ISSUE405_ORDERED_DATABASE=rehearsal ISSUE405_OTHER_PROJECT_PAYMENT_DATABASE_URL='${url}' TMPDIR='${workDir}'`,issue411_353:`RUN_ISSUE411_THIRD_COMPANY_REPAYMENT=1 JG_ISSUE411_ORDERED_DATABASE=rehearsal TMPDIR='${workDir}'`,issue413_353:'RUN_ISSUE413_CONSTRUCTION_PAID_DATABASE=1 JG_ISSUE413_ORDERED_DATABASE=rehearsal',issue414_353:'RUN_ISSUE414_CONSTRUCTION_DEDUCTION_DATABASE=1 JG_ISSUE414_ORDERED_DATABASE=rehearsal',issue416_his_353:`RUN_ISSUE416_HIS_DATABASE=1 JG_ISSUE416_HIS_ORDERED_DATABASE=rehearsal ISSUE416_HIS_DATABASE_URL='${url}' TMPDIR='${workDir}'`,issue416_handover_353:`RUN_ISSUE416_HANDOVER_DATABASE=1 JG_ISSUE416_HANDOVER_ORDERED_DATABASE=rehearsal ISSUE416_HANDOVER_DATABASE_URL='${url}' TMPDIR='${workDir}'`,issue420_353:'RUN_ISSUE420_REAL_DB=1 JG_ISSUE420_ORDERED_DATABASE=rehearsal',issue421_353:'ISSUE421_LEDGER_RUN=1 JG_ISSUE421_ORDERED_DATABASE=rehearsal',issue421b_353:'ISSUE421B_LEDGER_RUN=1 JG_ISSUE421B_ORDERED_DATABASE=rehearsal',issue422_353:'RUN_ISSUE422_REAL_DB=1 JG_ISSUE422_ORDERED_DATABASE=rehearsal'}[scope];
  const runtimeUrl=projection?`postgresql://jg_task01_runtime:${t.runtimeSecret}@127.0.0.1:5432/rehearsal${new URL(url).search}`:null;
  const issue417RunId=issue417?randomBytes(16).toString('hex'):null;
  if(issue417){
   const raceBase64=Buffer.from(issue417Sources.race).toString('base64');
   const runner=`const M=require('module'),{spawnSync}=require('child_process');const m=new M('/tmp/issue417-race.cjs',module);m.filename='/tmp/issue417-race.cjs';m.paths=module.paths;m._compile(Buffer.from('${raceBase64}','base64').toString(),'issue417-race.cjs');const u=new URL(process.env.DATABASE_URL);const env={PATH:'/usr/local/bin:/usr/bin:/bin',PGHOST:u.hostname,PGPORT:u.port,PGUSER:u.username,PGPASSWORD:decodeURIComponent(u.password),PGDATABASE:u.pathname.slice(1),PGSSLMODE:'verify-full',PGSSLROOTCERT:process.env.ISSUE417_CERT};const sql=async input=>{const p=spawnSync('psql',['-X','-qAt','-v','ON_ERROR_STOP=1'],{env,input,encoding:'utf8',timeout:30000,maxBuffer:1048576});if(p.error||p.status!==0)throw Error('ISSUE417_SQL');return {stdout:p.stdout};};m.exports.verifyHistoryExpenseInvariant({ownerUrl:process.env.DATABASE_URL,workDir:process.env.ISSUE417_WORK,database:'rehearsal',runId:process.env.ISSUE417_RUN,sql},354).then(x=>process.stdout.write(JSON.stringify(x))).catch(()=>{process.stderr.write('ISSUE417_RACE_FAILED');process.exitCode=1});`;
   const command=`export DATABASE_URL='${url}' ISSUE417_WORK='${workDir}' ISSUE417_CERT='${workDir}/ca.crt' ISSUE417_RUN='${issue417RunId}'\nprintf '%s' '${Buffer.from(runner).toString('base64')}' | base64 -d | node\n`;
   const outcome=spawnSync(t.docker,['exec','-u','postgres','-i',t.cid,'bash','-s'],{env:t.env,input:command,encoding:'utf8',timeout:180000,maxBuffer:1048576});
   let race;try{race=JSON.parse(outcome.stdout);}catch{throw Error('TASK16_BACKUP_ACL_SYNTHETIC_BUSINESS_FAILED');}
   need(!outcome.error&&outcome.status===0&&require('node:util').isDeepStrictEqual(race,{oldStatesAllowed:true,validPartial:true,wrongScenesRejected:true,distinctSessions:true,staleSceneWriteSqlstate:'40001',fixtureCleaned:true}),'SYNTHETIC_BUSINESS_FAILED');
  }
  const expenseRunId=randomBytes(16).toString('hex');
  const fixedEnable=a28?`RUN_CONTRACT_TAKEOVER_A28_PG16=1 JG_HISTORICAL_ACCEPTANCE_SCENARIO=a28-continuation JG_NATIVE_A28_DATABASE=rehearsal JG_A28_SYNTHETIC_RUN='${a28Run}'`:issue417?`ISSUE417_HISTORY_EXPENSE_RUN=1 ISSUE417_EXACT_FORWARD_RUN_ID='${issue417RunId}' ISSUE417_EXACT_FORWARD_COUNT=354`:expense?`${expense.profile.runFlag}=1 ${expense.profile.runIdKey}='${expenseRunId}' JG_CONTRACT_FINANCE_LEDGER=354`:Object.hasOwn(issue418,scope)?`${issue418[scope][1]}=1 ${issue418[scope][2]}='${url}' JG_ORDERED_ISSUE333_DATABASE=rehearsal TMPDIR=/tmp`:scope==='issue434_353'?'RUN_GENERAL_PROCUREMENT_PG16=1 JG_ISSUE434_ORDERED_DATABASE=rehearsal':scope==='issue435_353'?`RUN_ISSUE411_THIRD_COMPANY_REPAYMENT=1 RUN_ISSUE435_SETTLED_RETURN=1 JG_ISSUE411_ORDERED_DATABASE=rehearsal TMPDIR='${workDir}'`:scope==='issue426_company_refund_353'?`ISSUE426_COMPANY_REFUND_RUN=1 JG_ORDERED_ISSUE333_DATABASE=rehearsal ISSUE426_COMPANY_REFUND_DATABASE_URL='${url}' ISSUE426_COMPANY_REFUND_APP_DATABASE_URL='${runtimeUrl}' TMPDIR='${workDir}'`:scope==='issue426_legacy_projection_353'?`RUN_ISSUE411_THIRD_COMPANY_REPAYMENT=1 RUN_ISSUE435_SETTLED_RETURN=1 JG_ISSUE411_ORDERED_DATABASE=rehearsal ISSUE426_COMPANY_REFUND_APP_DATABASE_URL='${runtimeUrl}' TMPDIR='${workDir}'`:enable;
  if(scope==='issue426_a01_353'||scope==='issue434_353')sql('owner',`INSERT INTO public."OperatingLedgerWriteSecret" ("id", "secretHash") VALUES (1, public.crypt('${secret}', public.gen_salt('bf')));`);
  const writeSecret=profile.requiresOperatingLedgerWriteSecret?`OPERATING_LEDGER_DB_WRITE_SECRET='${secret}'`:'';
  const script=`export PATH='/usr/local/bin:/usr/bin:/bin' NODE_ENV=test CI=true ${fixedEnable} DATABASE_URL='${url}' ${writeSecret} FILE_STORAGE_DRIVER=local FILE_STORAGE_ROOT=/tmp/jg413-files FILE_DOWNLOAD_SECRET='${secret}' JWT_ACCESS_SECRET='${secret}' JWT_REFRESH_SECRET='${secret}' APPROVAL_SMS_ENABLED=false SMS_ENABLED=false; cd /tmp/qualification/source/services/api; exec node node_modules/jest/bin/jest.js --no-cache --runInBand --runTestsByPath ${fileName} --json --outputFile=/tmp/jg413-report.json`;
  const child=spawnSync(t.docker,['exec','-i',t.cid,'bash','-s'],{env:t.env,input:script,timeout:1800000,maxBuffer:4*1024*1024});
  need(!child.error&&child.status===0,'SYNTHETIC_BUSINESS_FAILED');
  const reportBytes=spawnSync(t.docker,['exec',t.cid,'cat','/tmp/jg413-report.json'],{env:t.env,encoding:'utf8',timeout:10000,maxBuffer:8*1024*1024});
  need(!reportBytes.error&&reportBytes.status===0,'SYNTHETIC_BUSINESS_FAILED');let report;try{report=JSON.parse(reportBytes.stdout);}catch{throw Error('TASK16_BACKUP_ACL_SYNTHETIC_BUSINESS_FAILED');}
  need(checks.orderedSuiteComplete(report,child,file,profile.titles),'SYNTHETIC_BUSINESS_FAILED');passed=true;
 }finally{
  if(created){
   let cleanupFailed=false;const attempt=fn=>{try{fn();}catch{cleanupFailed=true;}};
   if(a28HelperCreated){
    attempt(()=>sql('admin','DROP FUNCTION IF EXISTS public.jg_a28_synthetic_cleanup_v1();'));
    attempt(()=>need(sql('admin',"SELECT to_regprocedure('public.jg_a28_synthetic_cleanup_v1()') IS NULL;").trim()==='t','SYNTHETIC_BUSINESS_ROLE'));
   }
   if(a28Elevated){
    attempt(()=>need(sql('admin',`SELECT NOT EXISTS(SELECT FROM pg_roles WHERE rolname=${lit(a28Role)});`).trim()==='t','SYNTHETIC_BUSINESS_ROLE'));
    attempt(()=>sql('admin',`ALTER ROLE ${ident(identity.ownerName)} NOCREATEROLE;`));
    attempt(()=>need(require('node:util').isDeepStrictEqual(JSON.parse(sql('admin',ownerStateSql)),a28OwnerBefore),'SYNTHETIC_BUSINESS_ROLE'));
   }
   if(projection){
    if(transferBefore)attempt(()=>{if(transferGranted)sql('owner',`REVOKE EXECUTE ON FUNCTION ${transferSignature} FROM jg_task01_runtime;`);
     need(require('node:util').isDeepStrictEqual(read(transferSql),transferBefore),'SYNTHETIC_BUSINESS_ACL');});
    if(runtimeGranted){attempt(()=>sql('owner',checks.paymentRuntimeRevokeSql));
     attempt(()=>need(require('node:util').isDeepStrictEqual(read(runtimeSql),runtimeBefore),'SYNTHETIC_BUSINESS_ACL'));}
    if(columnsBefore){attempt(()=>{if(columnsGranted){const revoke=acl.commands(columnsBefore,'REVOKE');if(revoke)sql('owner',revoke);}});
     attempt(()=>{const after=read(acl.snapshotSql);acl.validateSnapshot(after);need(require('node:util').isDeepStrictEqual(after,columnsBefore),'SYNTHETIC_BUSINESS_ACL');});}
   }
   if(granted){
    if(grantBefore)attempt(()=>need(require('node:util').isDeepStrictEqual(read(checks.paymentGrantsSql),grantBefore),'SYNTHETIC_BUSINESS_ACL'));
    if(guardBefore)attempt(()=>need(require('node:util').isDeepStrictEqual(read(checks.paymentGuardsSql),guardBefore),'SYNTHETIC_BUSINESS_GUARDS'));
    attempt(()=>sql('owner',checks.paymentRoleRevokeSql));
    attempt(()=>need(require('node:util').isDeepStrictEqual(read(checks.paymentGrantsSql),{restricted:true,functionCount:0}),'SYNTHETIC_BUSINESS_ACL'));
   }
   attempt(()=>sql('admin',checks.paymentRoleDropSql));attempt(()=>need(roleAbsent(),'SYNTHETIC_BUSINESS_ROLE'));
   need(!cleanupFailed,'SYNTHETIC_BUSINESS_CLEANUP_UNKNOWN');
  }
 }
 need(passed,'SYNTHETIC_BUSINESS_FAILED');if(issue417){const after=read(issue417Sources.catalogSql);issue417Profile.assertCatalog(after,true);need(require('node:util').isDeepStrictEqual(after,issue417Before),'SYNTHETIC_BUSINESS_GUARDS');}
 if(expense){const after=read(paymentProfile.catalogSql);paymentProfile.assertCatalog(after);need(require('node:util').isDeepStrictEqual(after,paymentBefore),'SYNTHETIC_BUSINESS_GUARDS');stageSyntheticExpenseApp(baseline,identity,expenseLane);}
 verifyIssue413B7(b7,baseline,identity);verifyIssue413MultiWitness(multi,baseline,identity);verifyIssue413History(history,baseline,identity);
 checks.assertOrderedFundCatalogs(fundBefore,fund());assertBackupAclTarget(baseline,identity);
 return Object.freeze({scope,tests:profile.titles.length,status:'PASSED_SYNTHETIC_354_ONLY'});
}
function normalizedRuntimeAcl(snapshot){
 need(snapshot&&Array.isArray(snapshot.entries)&&Array.isArray(snapshot.effectiveTablePrivileges)&&Array.isArray(snapshot.effectiveColumnPrivileges),'OUTPUT');
 const normalize=(rows,fields)=>rows.map(row=>{need(row&&fields.every(k=>Object.hasOwn(row,k)),'OUTPUT');return fields.map(k=>row[k]);}).sort((a,b)=>JSON.stringify(a).localeCompare(JSON.stringify(b),'en'));
 return [normalize(snapshot.entries,['name','kind','column','ownerName','grantorName','privilege','grantable']),
  normalize(snapshot.effectiveTablePrivileges,['kind','object','privilege','grantable']),
  normalize(snapshot.effectiveColumnPrivileges,['object','column','privilege','grantable'])];
}
const frozenRoleSnapshotSql=`SELECT json_build_object('roles',coalesce((SELECT json_agg(json_build_object('name',rolname,'super',rolsuper,'inherit',rolinherit,'createRole',rolcreaterole,'createDb',rolcreatedb,'login',rolcanlogin,'replication',rolreplication,'bypass',rolbypassrls,'limit',rolconnlimit,'until',rolvaliduntil::text) ORDER BY rolname COLLATE "C") FROM pg_roles WHERE left(rolname,3)<>'pg_'),'[]'::json),'memberships',coalesce((SELECT json_agg(json_build_object('role',r.rolname,'member',u.rolname,'grantor',g.rolname,'admin',m.admin_option,'inherit',m.inherit_option,'set',m.set_option) ORDER BY r.rolname COLLATE "C",u.rolname COLLATE "C",g.rolname COLLATE "C") FROM pg_auth_members m JOIN pg_roles r ON r.oid=m.roleid JOIN pg_roles u ON u.oid=m.member JOIN pg_roles g ON g.oid=m.grantor),'[]'::json))`;
const frozenExtensionsSql=`SELECT coalesce(json_agg(json_build_object(
 'name',e.extname,'schema',n.nspname,'version',e.extversion,'owner',owner.rolname,'routines',(
  SELECT coalesce(json_agg(json_build_array(s.nspname,p.proname,pg_get_function_identity_arguments(p.oid),r.rolname)
    ORDER BY s.nspname COLLATE "C",p.proname COLLATE "C",pg_get_function_identity_arguments(p.oid) COLLATE "C"),'[]'::json)
  FROM pg_depend d JOIN pg_proc p ON d.classid='pg_proc'::regclass AND d.objid=p.oid
  JOIN pg_namespace s ON s.oid=p.pronamespace JOIN pg_roles r ON r.oid=p.proowner
  WHERE d.refclassid='pg_extension'::regclass AND d.refobjid=e.oid AND d.deptype='e'))
 ORDER BY e.extname COLLATE "C"),'[]'::json)
 FROM pg_extension e JOIN pg_namespace n ON n.oid=e.extnamespace JOIN pg_roles owner ON owner.oid=e.extowner`;
function installFrozenCrypto(catalog,sql){
 if(catalog.extensionSource===undefined)return;
 need(Array.isArray(catalog.extensionSource),'INPUT');
 const crypto=catalog.extensionSource.find(extension=>extension.name==='pgcrypto');
 if(!crypto)return;
 need(typeof crypto.owner==='string'&&crypto.schema==='public'&&typeof crypto.version==='string'&&
  Array.isArray(crypto.routines)&&crypto.routines.length>0,'INPUT');
 sql(`BEGIN; SET LOCAL ROLE ${ident(crypto.owner)};
 CREATE EXTENSION pgcrypto WITH SCHEMA public VERSION ${lit(crypto.version)};
 RESET ROLE; COMMIT;`);
 const installed=JSON.parse(sql(frozenExtensionsSql)).find(extension=>extension.name==='pgcrypto');
 need(installed&&installed.owner===crypto.owner&&installed.version===crypto.version&&installed.schema===crypto.schema&&
  installed.routines.length===crypto.routines.length,'ACL_MISMATCH');
 const changes=[];
 for(const [index,[schema,name,args,owner]] of installed.routines.entries()){
  const prior=crypto.routines[index];
  need(Array.isArray(prior)&&prior.length===4&&prior[0]===schema&&prior[1]===name&&prior[2]===args&&
   typeof prior[3]==='string','ACL_MISMATCH');
  if(prior[3]!==owner)changes.push(`ALTER ROUTINE ${ident(schema)}.${ident(name)}(${args}) OWNER TO ${ident(prior[3])};`);
 }
 if(changes.length)sql(`BEGIN; ${changes.join('\n')} COMMIT;`);
}
const frozenOtherAclSql=`WITH entries AS (
 SELECT 'relation'::text kind,c.relname::text object,NULL::text col,o.rolname::text owner,a.grantor,a.grantee,a.privilege_type,a.is_grantable FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace JOIN pg_roles o ON o.oid=c.relowner CROSS JOIN LATERAL aclexplode(coalesce(c.relacl,acldefault(CASE WHEN c.relkind='S' THEN 's'::"char" ELSE 'r'::"char" END,c.relowner))) a WHERE n.nspname='public' AND c.relkind IN ('r','p','v','m','f','S')
 UNION ALL SELECT 'column',c.relname::text,t.attname::text,o.rolname::text,a.grantor,a.grantee,a.privilege_type,a.is_grantable FROM pg_attribute t JOIN pg_class c ON c.oid=t.attrelid JOIN pg_namespace n ON n.oid=c.relnamespace JOIN pg_roles o ON o.oid=c.relowner CROSS JOIN LATERAL aclexplode(t.attacl) a WHERE n.nspname='public' AND t.attnum>0 AND NOT t.attisdropped
 UNION ALL SELECT 'routine',p.proname::text||'('||pg_get_function_identity_arguments(p.oid)||')',NULL,o.rolname::text,a.grantor,a.grantee,a.privilege_type,a.is_grantable FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace JOIN pg_roles o ON o.oid=p.proowner CROSS JOIN LATERAL aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a WHERE n.nspname='public'
 UNION ALL SELECT 'type',t.typname::text,NULL,o.rolname::text,a.grantor,a.grantee,a.privilege_type,a.is_grantable FROM pg_type t JOIN pg_namespace n ON n.oid=t.typnamespace JOIN pg_roles o ON o.oid=t.typowner CROSS JOIN LATERAL aclexplode(coalesce(t.typacl,acldefault('T',t.typowner))) a WHERE n.nspname='public' AND t.typtype IN ('c','d','e','r','m')
 UNION ALL SELECT 'language',l.lanname::text,NULL,o.rolname::text,a.grantor,a.grantee,a.privilege_type,a.is_grantable FROM pg_language l JOIN pg_roles o ON o.oid=l.lanowner CROSS JOIN LATERAL aclexplode(coalesce(l.lanacl,acldefault('l',l.lanowner))) a WHERE l.lanispl
 UNION ALL SELECT 'schema',n.nspname::text,NULL,o.rolname::text,a.grantor,a.grantee,a.privilege_type,a.is_grantable FROM pg_namespace n JOIN pg_roles o ON o.oid=n.nspowner CROSS JOIN LATERAL aclexplode(coalesce(n.nspacl,acldefault('n',n.nspowner))) a WHERE n.nspname='public'
 UNION ALL SELECT 'database','DATABASE',NULL,o.rolname::text,a.grantor,a.grantee,a.privilege_type,a.is_grantable FROM pg_database d JOIN pg_roles o ON o.oid=d.datdba CROSS JOIN LATERAL aclexplode(coalesce(d.datacl,acldefault('d',d.datdba))) a WHERE d.datname=current_database()
 UNION ALL SELECT 'default',coalesce(n.nspname,'GLOBAL')::text||':'||d.defaclobjtype::text,NULL,o.rolname::text,a.grantor,a.grantee,a.privilege_type,a.is_grantable FROM pg_default_acl d LEFT JOIN pg_namespace n ON n.oid=d.defaclnamespace JOIN pg_roles o ON o.oid=d.defaclrole CROSS JOIN LATERAL aclexplode(d.defaclacl) a WHERE d.defaclnamespace=0 OR n.nspname='public'
) SELECT coalesce(json_agg(json_build_array(e.kind,e.object,e.col,e.owner,g.rolname,CASE WHEN e.grantee=0 THEN 'PUBLIC' ELSE u.rolname END,e.privilege_type,e.is_grantable) ORDER BY e.kind COLLATE "C",e.object COLLATE "C",e.col COLLATE "C",e.owner COLLATE "C",g.rolname COLLATE "C",u.rolname COLLATE "C",e.privilege_type COLLATE "C",e.is_grantable),'[]'::json) FROM entries e JOIN pg_roles g ON g.oid=e.grantor LEFT JOIN pg_roles u ON u.oid=e.grantee`;
const frozenAclObjectsSql=`WITH objects AS (
 SELECT 'relation'::text kind,c.relname::text object,NULL::text col,o.rolname::text owner,CASE WHEN c.relacl IS NULL THEN 'null' WHEN cardinality(c.relacl)=0 THEN 'empty' ELSE 'explicit' END state FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace JOIN pg_roles o ON o.oid=c.relowner WHERE n.nspname='public' AND c.relkind IN ('r','p','v','m','f','S')
 UNION ALL SELECT 'column',c.relname::text,t.attname::text,o.rolname::text,CASE WHEN t.attacl IS NULL THEN 'null' WHEN cardinality(t.attacl)=0 THEN 'empty' ELSE 'explicit' END FROM pg_attribute t JOIN pg_class c ON c.oid=t.attrelid JOIN pg_namespace n ON n.oid=c.relnamespace JOIN pg_roles o ON o.oid=c.relowner WHERE n.nspname='public' AND t.attnum>0 AND NOT t.attisdropped
 UNION ALL SELECT 'routine',p.proname::text||'('||pg_get_function_identity_arguments(p.oid)||')',NULL,o.rolname::text,CASE WHEN p.proacl IS NULL THEN 'null' WHEN cardinality(p.proacl)=0 THEN 'empty' ELSE 'explicit' END FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace JOIN pg_roles o ON o.oid=p.proowner WHERE n.nspname='public'
 UNION ALL SELECT 'type',t.typname::text,NULL,o.rolname::text,CASE WHEN t.typacl IS NULL THEN 'null' WHEN cardinality(t.typacl)=0 THEN 'empty' ELSE 'explicit' END FROM pg_type t JOIN pg_namespace n ON n.oid=t.typnamespace JOIN pg_roles o ON o.oid=t.typowner WHERE n.nspname='public' AND t.typtype IN ('c','d','e','r','m')
 UNION ALL SELECT 'language',l.lanname::text,NULL,o.rolname::text,CASE WHEN l.lanacl IS NULL THEN 'null' WHEN cardinality(l.lanacl)=0 THEN 'empty' ELSE 'explicit' END FROM pg_language l JOIN pg_roles o ON o.oid=l.lanowner WHERE l.lanispl
 UNION ALL SELECT 'schema',n.nspname::text,NULL,o.rolname::text,CASE WHEN n.nspacl IS NULL THEN 'null' WHEN cardinality(n.nspacl)=0 THEN 'empty' ELSE 'explicit' END FROM pg_namespace n JOIN pg_roles o ON o.oid=n.nspowner WHERE n.nspname='public'
 UNION ALL SELECT 'database','DATABASE',NULL,o.rolname::text,CASE WHEN d.datacl IS NULL THEN 'null' WHEN cardinality(d.datacl)=0 THEN 'empty' ELSE 'explicit' END FROM pg_database d JOIN pg_roles o ON o.oid=d.datdba WHERE d.datname=current_database()
 UNION ALL SELECT 'default',coalesce(n.nspname,'GLOBAL')::text||':'||d.defaclobjtype::text,NULL,o.rolname::text,CASE WHEN d.defaclacl IS NULL THEN 'null' WHEN cardinality(d.defaclacl)=0 THEN 'empty' ELSE 'explicit' END FROM pg_default_acl d LEFT JOIN pg_namespace n ON n.oid=d.defaclnamespace JOIN pg_roles o ON o.oid=d.defaclrole WHERE d.defaclnamespace=0 OR n.nspname='public'
) SELECT coalesce(json_agg(json_build_array(kind,object,col,owner,state) ORDER BY kind COLLATE "C",object COLLATE "C",col COLLATE "C",owner COLLATE "C",state COLLATE "C"),'[]'::json) FROM objects`;
function restoreFrozenDatabaseAcl(baseline,identity,catalog){
 need(baseline.scope==='FROZEN_RESTORE_OBSERVATION_ONLY'&&Array.isArray(catalog.aclObjectsSource)&&Array.isArray(catalog.otherAclSource),'INPUT');
 const markers=catalog.aclObjectsSource.filter(x=>Array.isArray(x)&&x[0]==='database');
 need(markers.length===1&&markers[0].length===5&&markers[0][1]==='DATABASE'&&markers[0][2]===null&&markers[0][3]===identity.ownerName&&['null','empty','explicit'].includes(markers[0][4]),'ACL_MISMATCH');
 const rows=catalog.otherAclSource.filter(x=>Array.isArray(x)&&x[0]==='database'),seen=new Set();
 for(const row of rows){
  need(row.length===8&&row[1]==='DATABASE'&&row[2]===null&&row[3]===identity.ownerName&&
   typeof row[4]==='string'&&row[4].length>0&&typeof row[5]==='string'&&row[5].length>0&&
   ['CONNECT','CREATE','TEMPORARY'].includes(row[6])&&typeof row[7]==='boolean'&&!(row[5]==='PUBLIC'&&row[7]),'ACL_MISMATCH');
  const key=JSON.stringify([row[4],row[5],row[6]]);need(!seen.has(key),'ACL_MISMATCH');seen.add(key);
 }
 if(markers[0][4]==='null')return;
 need((markers[0][4]==='empty'&&rows.length===0)||(markers[0][4]==='explicit'&&rows.length>0),'ACL_MISMATCH');
 const fresh=JSON.parse(runBackupAclTargetSql(baseline,identity,'admin',"BEGIN READ ONLY; SELECT json_build_object('nullAcl',datacl IS NULL,'ownerOid',datdba::text) FROM pg_database WHERE datname=current_database(); ROLLBACK;"));
 need(fresh&&fresh.nullAcl===true&&fresh.ownerOid===identity.ownerOid,'ACL_MISMATCH');
 const inserts=rows.map((r,i)=>`(${i},${lit(r[4])},${lit(r[5])},${lit(r[6])},${r[7]?'true':'false'})`).join(',');
 const sql=`BEGIN;
 REVOKE ALL PRIVILEGES ON DATABASE rehearsal FROM PUBLIC;
 REVOKE ALL PRIVILEGES ON DATABASE rehearsal FROM ${ident(identity.ownerName)};
 CREATE TEMP TABLE jg_frozen_db_acl (id integer PRIMARY KEY,grantor_name text NOT NULL,grantee_name text NOT NULL,privilege_name text NOT NULL,grantable boolean NOT NULL) ON COMMIT DROP;
 ${inserts?'INSERT INTO jg_frozen_db_acl VALUES '+inserts+';':''}
 DO $restore$ DECLARE item record; progressed boolean; BEGIN LOOP
  EXIT WHEN NOT EXISTS (SELECT 1 FROM pg_temp.jg_frozen_db_acl); progressed:=false;
  FOR item IN SELECT * FROM pg_temp.jg_frozen_db_acl ORDER BY id LOOP
   IF has_database_privilege(item.grantor_name,current_database(),item.privilege_name||' WITH GRANT OPTION') THEN
    BEGIN
     EXECUTE format('SET LOCAL ROLE %I',item.grantor_name);
     EXECUTE format('GRANT %s ON DATABASE %I TO %s%s GRANTED BY %I',item.privilege_name,current_database(),CASE WHEN item.grantee_name='PUBLIC' THEN 'PUBLIC' ELSE quote_ident(item.grantee_name) END,CASE WHEN item.grantable THEN ' WITH GRANT OPTION' ELSE '' END,item.grantor_name);
     RESET ROLE;
    EXCEPTION WHEN OTHERS THEN RESET ROLE; RAISE; END;
    DELETE FROM pg_temp.jg_frozen_db_acl WHERE id=item.id; progressed:=true;
   END IF;
  END LOOP;
  IF NOT progressed THEN RAISE EXCEPTION 'FROZEN_DB_ACL_AUTHORIZATION_CHAIN'; END IF;
 END LOOP; END $restore$;
 COMMIT;`;
 runBackupAclTargetSql(baseline,identity,'admin',sql);
}
function observeFrozenRestore(input){
 const keys=['catalogPath','catalogSha256','dumpPath','dumpSha256','globalsPath','globalsSha256','runToken','sourceSha','tempPath'];
 const referenceKeys=['manifestPath','manifestSha256','restoreRoot'];
 need(input&&typeof input==='object'&&!Array.isArray(input),'INPUT');
 const supplied=Object.keys(input).sort(),withReferences=JSON.stringify(supplied)===JSON.stringify([...keys,...referenceKeys].sort());
 need(withReferences||JSON.stringify(supplied)===JSON.stringify(keys),'INPUT');
 need(typeof input.sourceSha==='string'&&/^[a-f0-9]{40}$/u.test(input.sourceSha),'INPUT');
 let baseline;
 try{
  baseline=createBackupAclBaseline({...input,scope:'FROZEN_RESTORE_OBSERVATION_ONLY',retainTarget:true,frozenProof:frozenRestoreInvocation,frozenTempPath:input.tempPath,frozenRunToken:input.runToken});
  const capturedCatalog=JSON.parse(readPrivate(input.catalogPath,input.catalogSha256).toString('utf8'));
  need(JSON.stringify(normalizedRuntimeAcl(capturedCatalog.aclSource))===JSON.stringify(normalizedRuntimeAcl(baseline)),'ACL_MISMATCH');
  const identity=getBackupAclTargetIdentity(baseline);
  restoreFrozenDatabaseAcl(baseline,identity,capturedCatalog);
  const restoredRoles=JSON.parse(runBackupAclTargetSql(baseline,identity,'admin',`BEGIN READ ONLY; SET LOCAL TIME ZONE 'UTC'; ${frozenRoleSnapshotSql}; ROLLBACK;`));
  need(require('node:util').isDeepStrictEqual(capturedCatalog.roleSource,restoredRoles),'ROLES_MISMATCH');
  const restoredOtherAcl=JSON.parse(runBackupAclTargetSql(baseline,identity,'admin',`BEGIN READ ONLY; ${frozenOtherAclSql}; ROLLBACK;`));
  need(require('node:util').isDeepStrictEqual(capturedCatalog.otherAclSource,restoredOtherAcl),'ACL_MISMATCH');
  const restoredObjects=JSON.parse(runBackupAclTargetSql(baseline,identity,'admin',`BEGIN READ ONLY; ${frozenAclObjectsSql}; ROLLBACK;`));
  need(require('node:util').isDeepStrictEqual(capturedCatalog.aclObjectsSource,restoredObjects),'ACL_MISMATCH');
  if(capturedCatalog.extensionSource!==undefined){
   const restoredExtensions=JSON.parse(runBackupAclTargetSql(baseline,identity,'admin',`BEGIN READ ONLY; ${frozenExtensionsSql}; ROLLBACK;`));
   need(require('node:util').isDeepStrictEqual(capturedCatalog.extensionSource,restoredExtensions),'ACL_MISMATCH');
  }
  const query=`BEGIN READ ONLY; SELECT json_build_object('completed',count(*) FILTER (WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL),'unfinished',count(*) FILTER (WHERE finished_at IS NULL AND rolled_back_at IS NULL),'rolledBack',count(*) FILTER (WHERE rolled_back_at IS NOT NULL),'ledger',coalesce(json_agg(json_build_array(migration_name,checksum,finished_at IS NOT NULL,rolled_back_at IS NOT NULL) ORDER BY migration_name COLLATE "C",started_at,id),'[]'::json)) FROM public._prisma_migrations; ROLLBACK;`;
  const result=JSON.parse(runBackupAclTargetSql(baseline,identity,'admin',query));
  need(result&&Number.isSafeInteger(result.completed)&&result.completed>0&&result.unfinished===0&&result.rolledBack===0&&Array.isArray(result.ledger),'RESTORE_LEDGER');
  let references;
  if(withReferences){
   try{references=require('./task16-readonly-cutover.cjs').verifyRecoveredReferences({baseline,identity},{manifestPath:input.manifestPath,restoreRoot:input.restoreRoot,manifestSha256:input.manifestSha256,candidateSha:input.sourceSha,sourceCatalog:capturedCatalog.referenceCatalog},module.exports);}
   catch{throw Error('TASK16_BACKUP_ACL_REFERENCE_FAILED');}
   need(references&&references.status==='RECOVERED_KNOWN_REFERENCES_CHECKED_NOT_ADMISSION'&&references.omittedSourceCount===0&&references.executionAllowed===false&&Array.isArray(references.historicallyAbsentSources)&&references.historicallyAbsentSourceCount===references.historicallyAbsentSources.length,'REFERENCES_INCOMPLETE');
  }
  assertBackupAclTarget(baseline,identity);
  return {status:'ISOLATED_RESTORE_OBSERVED_NOT_ADMISSION',sourceSha:input.sourceSha,dumpSha256:input.dumpSha256,
   globalsSha256:input.globalsSha256,catalogSha256:input.catalogSha256,completedMigrations:result.completed,
   ledgerSha256:sha(JSON.stringify(result.ledger)),aclSha256:sha(JSON.stringify(normalizedRuntimeAcl(baseline))),
   ...(references?{referencesStatus:references.status,omittedSourceCount:references.omittedSourceCount,referenceCount:references.referenceCount,verifiedBlobCount:references.verifiedBlobCount,deleteMarkerCount:references.deleteMarkerCount,historicallyAbsentSourceCount:references.historicallyAbsentSourceCount,historicallyAbsentSourcesSha256:sha(JSON.stringify(references.historicallyAbsentSources))}: {})};
 }finally{if(baseline)closeBackupAclTarget(baseline);}
}
module.exports=Object.freeze({createVoucherShard197,runVoucherShardRecovery,voucherShardRecoveryLedger,voucherShardFixtureRoles,voucherShardHistoricalRoot,voucherShardReleaseRows,createSynthetic197,inspectSynthetic197,closeSynthetic197,createBackupAclBaseline,createFrozenAclBaseline,bindFrozenAclPrefixLedger,frozenArchiveIsolation,assertBackupAclBaseline,assertBackupAclTarget,getBackupAclTargetIdentity,runBackupAclTargetSql,runBackupAclTargetPrisma,enableSyntheticAdminPeer,enableSyntheticOwnerScram,bindSyntheticArchiveScram,bindSyntheticRuntimeScram,createSyntheticBackupReader,createOnlineBackupReader,createFrozenBackupReader,requireBackupReaderOid,runSyntheticFunded354,runSyntheticPaymentFresh,runSyntheticFundV7,fundV7ReplicaParameterPlan,verifySyntheticPaymentRetained,runSyntheticRemainingSchemas354,runSyntheticRemainingFunds354,captureIssue413MultiWitness,verifyIssue413MultiWitness,verifySyntheticExpenseRecovery,issueSyntheticExpenseRecoveryProof,consumeSyntheticExpenseRecoveryProof,syntheticRecoveryExpectedLedger,verifySyntheticRecoveryOutside289,verifySyntheticRecoveryOutside354,captureIssue413ExpenseCheckpoint,captureIssue413SignedCheckpoint,captureIssue413HistoricalCheckpoint,captureIssue413B7,verifyIssue413B7,captureIssue413History,verifyIssue413History,verifySyntheticExpenseRetained,stageSyntheticExpenseApp,adaptIssue413Spec,runSyntheticIssue413,closeBackupAclTarget});
if(require.main===module&&process.argv[2]==='--match-online-backup-role'){
 try{
  need(process.argv.length===4&&!process.stdout.isTTY,'INPUT');
  const bytes=readPrivate(process.argv[3],ONLINE_GLOBALS);
  const roles=[...bytes.toString('utf8').matchAll(/^CREATE ROLE ([a-z_][a-z0-9_$]{0,62});$/gmu)].map(match=>sha(match[1]));
  need(roles.length>0&&roles.length<=64,'ROLES');
  process.stdout.write(JSON.stringify({readerRoleSha256:matchedOnlineBackupRole(roles)})+'\n');
 }catch{process.stderr.write('ISOLATED_REHEARSAL_BACKUP_ROLE_UNCONFIRMED\n');process.exitCode=1;}
}else if(require.main===module){
 try{
  need(process.argv.length===3&&['--observe-frozen-restore','--source-acl-sql'].includes(process.argv[2]),'INPUT');
  const raw=fs.readFileSync(0);need(raw.length>0&&raw.length<=8192,'INPUT');
  const value=JSON.parse(raw.toString('utf8'));
  if(process.argv[2]==='--source-acl-sql'){
   need(value&&Object.keys(value).length===1&&typeof value.runtime==='string'&&/^[a-z_][a-z0-9_]{0,62}$/u.test(value.runtime),'INPUT');
   process.stdout.write(JSON.stringify({aclSql:frozenAclSnapshotSql(value.runtime),roleSql:frozenRoleSnapshotSql,otherAclSql:frozenOtherAclSql,aclObjectsSql:frozenAclObjectsSql,extensionSql:frozenExtensionsSql,referenceCatalogSql:require('./task16-readonly-cutover.cjs').referenceCatalogSql()}));
  }else process.stdout.write(JSON.stringify(observeFrozenRestore(value))+'\n');
 }catch(error){
  const allowed=new Set(['INPUT','FILE','DIGEST','ROLES','ROLES_MISMATCH','IMAGE','ISOLATED','TARGET','TARGET_SQL_UNKNOWN','OUTPUT','ACL_MISMATCH','RESTORE_LEDGER','REFERENCE_FAILED','REFERENCES_INCOMPLETE','CLEANUP_UNKNOWN']);
  const match=typeof error?.message==='string'&&/^TASK16_BACKUP_ACL_([A-Z_]+)$/u.exec(error.message);
  process.stderr.write('STATE=ISOLATED_RESTORE_UNAVAILABLE;CLASS='+(match&&allowed.has(match[1])?match[1]:'UNKNOWN')+'\n');process.exitCode=1;
 }
}
