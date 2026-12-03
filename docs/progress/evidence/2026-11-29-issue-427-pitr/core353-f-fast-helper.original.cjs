'use strict';
// Single synthetic 353 core callback. Not a production or cross-version restore.
const assert=require('node:assert/strict');
const {spawn,spawnSync}=require('node:child_process');
const {randomBytes}=require('node:crypto');
const fs=require('node:fs');
const net=require('node:net');
const path=require('node:path');
const REPL='jg427_f_backup', READER='jg427_f_reader';
const hbaDenied=r=>!r.error && Number.isInteger(r.status) && r.status!==0 && /(?:no pg_hba\.conf entry|pg_hba\.conf rejects connection)/.test(r.stderr??'');
const cloneMatches=(expected,actual,args,dir)=>Boolean(expected && JSON.stringify(expected)===JSON.stringify(actual) && args[0]?.endsWith('/postgres') && args.includes(dir));
const TABLES=['_prisma_migrations','PaymentRequest','PaymentExecution','PaymentExecutionRefund','PaymentExecutionCorrection','PaymentExecutionAllocation','RegisteredPaymentFunding','RegisteredPaymentProjectAdvance','RegisteredPaymentEvent','RegisteredPaymentVoucher','RegisteredFundAccount','FundAccountSourceBatch','RegisteredFundAdvanceReceipt','RegisteredFundCompanyOwnedReceipt','PublicCashCustody','PublicCashHandover','PublicCashHandoverReceipt','FundAccountBalanceRegistration','FundMovement','FundMovementLeg','Settlement','OperatingFact','OperatingImpactEntry','ApprovalInstance','ApprovalActionLog','AuditLog'];
function backupDiagnostic(r){
 if(r.error?.code==='ETIMEDOUT') return 'TIMEOUT';
 if(r.error?.code==='ENOENT') return 'CLIENT_MISSING';
 if(r.signal) return 'SIGNAL';
 const text=r.stderr??'';
 if(/no pg_hba\.conf entry|pg_hba\.conf rejects connection/i.test(text)) return 'HBA_DENIED';
 if(/password authentication failed|no password supplied/i.test(text)) return 'AUTH_DENIED';
 if(/permission denied/i.test(text)) return 'PERMISSION_DENIED';
 if(/could not connect|connection refused/i.test(text)) return 'CONNECTION_FAILED';
 return 'OTHER_EXIT';
}
function cmd(bin,args,env,input){const r=spawnSync(bin,args,{env,input,encoding:'utf8',timeout:180000,maxBuffer:2*1024*1024});if(r.error||r.status!==0){const e=Error('F_BACKUP_'+bin.toUpperCase()+'_FAILED');if(bin==='pg_basebackup')e.fBackupDiagnostic=backupDiagnostic(r);throw e;}return r.stdout.trim();}
const PHASES=new Set(['initializing','waiting for checkpoint to finish','estimating backup size','streaming database files','waiting for wal files to be archived','transferring wal files']);
const WAITS=new Set(['Activity','Client','IO','Lock','LWLock','Timeout','IPC','BufferPin']);
function safeProgress(rows){return rows.map(x=>({phase:PHASES.has(x.phase)?x.phase:(x.phase==null?'NONE':'OTHER'),wait:WAITS.has(x.wait)?x.wait:(x.wait==null?'NONE':'OTHER')})).sort((a,b)=>JSON.stringify(a).localeCompare(JSON.stringify(b)));}
function superviseChild(child, timeoutMs, graceMs=5000){
 return new Promise(resolve=>{
  let error,timedOut=false,done=false,killTimer,uncertainTimer;
  const finish=value=>{if(done)return;done=true;clearTimeout(timeout);clearTimeout(killTimer);clearTimeout(uncertainTimer);resolve(value)};
  child.on('error',e=>{error=e;});
  child.once('close',(status,signal)=>finish({status,signal,error,timedOut,exitProven:true}));
  const timeout=setTimeout(()=>{timedOut=true;child.kill('SIGTERM');killTimer=setTimeout(()=>{child.kill('SIGKILL');uncertainTimer=setTimeout(()=>finish({error,timedOut,exitProven:false}),graceMs)},graceMs)},timeoutMs);
 });
}
async function backupWithProgress(dir,repl,base){
 const observations=[];let stderr='',sampleUnconfirmed=false,pending;
 const start=process.hrtime.bigint();
 const seconds=()=>Number(process.hrtime.bigint()-start)/1e9;
 const child=spawn('pg_basebackup',['-D',dir,'-X','stream','--checkpoint=fast','--no-password'],{env:repl,stdio:['ignore','ignore','pipe']});
 child.stderr.on('data',chunk=>{if(stderr.length<4096)stderr+=(String(chunk).slice(0,4096-stderr.length));});
 const progressSql=`SELECT COALESCE(json_agg(json_build_object('phase',p.phase,'wait',a.wait_event_type)),'[]'::json)::text FROM pg_stat_activity a LEFT JOIN pg_stat_progress_basebackup p ON p.pid=a.pid WHERE a.usename='${REPL}'`;
 const sample=async()=>{
  const atSeconds=Math.round(seconds()*1000)/1000;
  const p=spawn('psql',['-X','-q','-A','-t','-v','ON_ERROR_STOP=1','--dbname','postgres'],{env:base,stdio:['pipe','pipe','ignore']});
  let output='';p.stdout.on('data',chunk=>{if(output.length<16384)output+=String(chunk).slice(0,16384-output.length)});
  p.stdin.on('error',()=>{});p.stdin.end(progressSql);
  const r=await superviseChild(p,3000,1000);if(!r.exitProven)sampleUnconfirmed=true;
  let row={atSeconds,status:'UNAVAILABLE'};if(r.exitProven&&!r.error&&r.status===0){try{row={atSeconds,status:'OK',states:safeProgress(JSON.parse(output))}}catch{}}
  observations.push(row);
 };
 const interval=setInterval(()=>{if(!pending)pending=sample().finally(()=>{pending=undefined})},5000);
 const terminal=await superviseChild(child,180000);
 clearInterval(interval);if(pending)await pending;
 if(!terminal.exitProven||sampleUnconfirmed||terminal.timedOut||terminal.error||terminal.status!==0){
  const e=Error('F_BACKUP_PG_BASEBACKUP_FAILED');e.fBackupDiagnostic=!terminal.exitProven?'PROCESS_EXIT_UNPROVEN':terminal.timedOut?'TIMEOUT':backupDiagnostic({...terminal,stderr});e.fBackupProgress=observations;e.fIsolationHold=!terminal.exitProven||sampleUnconfirmed;throw e;
 }
 return observations;
}
function parseContext(x){
 assert.match(x.database,/^jg_task01_[a-f0-9]{32}$/);assert.match(x.runId,/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/);assert.equal(x.database,'jg_task01_'+x.runId.replaceAll('-',''));
 const u=new URL(x.ownerUrl);assert.equal(u.hostname,'127.0.0.1');assert.equal(u.username,'jg_task01_owner');assert.equal(u.pathname,'/'+x.database);const root=fs.realpathSync(x.workDir);assert.match(root,/^\/tmp\/jg394-[^/]+$/);
 const pid=fs.readFileSync(path.join(root,'data','postmaster.pid'),'utf8').split('\n');assert.equal(fs.realpathSync(pid[1]),path.join(root,'data'));assert.equal(pid[3],u.port);assert.ok(Number(u.port)>1024&&Number(u.port)!==5432);assert.equal(u.searchParams.get('sslcert'),path.join(root,'ca.crt'));assert.equal(typeof x.sql,'function');
 return {root,port:u.port,password:decodeURIComponent(u.password),cert:path.join(root,'ca.crt'),pid:pid.slice(0,4)};
}
async function port(){return new Promise((resolve,reject)=>{const s=net.createServer();s.once('error',reject);s.listen(0,'127.0.0.1',()=>{const n=s.address().port;s.close(e=>e?reject(e):resolve(n))})});}
async function captureF(context){
 const c=parseContext(context),db=context.database,ident='"'+db+'"';
 const base={PATH:'/usr/lib/postgresql/16/bin:/usr/bin:/bin',PGHOST:'127.0.0.1',PGPORT:c.port,PGUSER:'jg_task01_owner',PGPASSWORD:c.password,PGSSLMODE:'verify-full',PGSSLROOTCERT:c.cert,PGCONNECT_TIMEOUT:'5',LC_ALL:'C'};
 const sql=(database,text,env=base)=>cmd('psql',['-X','-q','-A','-t','-v','ON_ERROR_STOP=1','--dbname',database],env,text);
 const replPassword=randomBytes(32).toString('hex'),readerPassword=randomBytes(32).toString('hex');
 const root=c.root,dir=path.join(root,'jg427-f-physical'),socket=path.join(root,'jg427-f-socket'),hba=path.join(root,'data','pg_hba.conf');
 const rules=`hostssl replication ${REPL} 127.0.0.1/32 scram-sha-256\nhostssl postgres jg_task01_owner 127.0.0.1/32 scram-sha-256\nhostssl ${db} ${READER} 127.0.0.1/32 scram-sha-256\nhost all all 127.0.0.1/32 reject\n`;
 let originalHba,created=false,locked=false,hbaChanged=false,cloneAttempted=false,cloneReady=false,clonePid,copyEnv,result,primary;const cleanup=[];
 const clean=(label,fn)=>{try{fn()}catch{cleanup.push(label)}};
 try{
  const sourceIdentity=JSON.parse((await context.sql(`SELECT json_build_object('database',current_database(),'system', (SELECT system_identifier::text FROM pg_control_system()),'version',current_setting('server_version_num'),'port',current_setting('port'),'started',pg_postmaster_start_time()::text)::text`)).stdout.trim());
  assert.equal(sourceIdentity.database,db);assert.equal(sourceIdentity.port,c.port);assert.match(sourceIdentity.version,/^16\d{4}$/);
  assert.equal(sql('postgres',`SELECT count(*) FROM pg_roles WHERE rolname IN ('${REPL}','${READER}')`),'0');
  sql('postgres',`CREATE ROLE ${REPL} LOGIN REPLICATION NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOBYPASSRLS PASSWORD '${replPassword}'; CREATE ROLE ${READER} LOGIN NOREPLICATION NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOBYPASSRLS PASSWORD '${readerPassword}';`);created=true;
  const quoted=TABLES.map(t=>'"'+t+'"').join(',');
  sql(db,`GRANT CONNECT ON DATABASE ${ident} TO ${READER}; GRANT USAGE ON SCHEMA public TO ${READER}; GRANT SELECT ON ${quoted} TO ${READER};`);
  assert.equal(sql(db,`SELECT count(*) FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname NOT IN ('pg_catalog','information_schema') AND n.nspname NOT LIKE 'pg_toast%' AND c.relkind IN ('r','p','v','m','f') AND has_table_privilege('${REPL}',c.oid,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')`),'0');
  assert.equal(sql(db,`SELECT count(*) FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname NOT IN ('pg_catalog','information_schema') AND n.nspname NOT LIKE 'pg_toast%' AND c.relkind IN ('r','p','v','m','f') AND has_table_privilege('${READER}',c.oid,'INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')`),'0','F_BACKUP_READER_WRITE');
  assert.equal(sql('postgres',`SELECT count(*) FROM pg_roles r WHERE r.rolname='${READER}' AND (r.rolinherit OR r.rolreplication OR r.rolsuper OR r.rolcreatedb OR r.rolcreaterole OR r.rolbypassrls OR EXISTS(SELECT 1 FROM pg_auth_members m WHERE m.member=r.oid))`),'0','F_BACKUP_READER_ATTRIBUTES');
  assert.equal(sql(db,`SELECT has_schema_privilege('${READER}','public','CREATE')`),'f','F_BACKUP_READER_SCHEMA_CREATE');
  assert.equal(sql(db,`SELECT count(*) FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='public' AND p.prosecdef AND has_function_privilege('${READER}',p.oid,'EXECUTE')`),'0','F_BACKUP_READER_DEFINER');
  originalHba=fs.readFileSync(hba,'utf8');assert.ok(!originalHba.includes(REPL)&&!originalHba.includes(READER));fs.writeFileSync(hba,rules+originalHba,{mode:0o600});hbaChanged=true;assert.equal(sql('postgres','SELECT pg_reload_conf()'),'t');
  sql('postgres',`ALTER DATABASE ${ident} ALLOW_CONNECTIONS false`);locked=true;
  assert.equal(sql('postgres',`SELECT count(*) FROM pg_stat_activity WHERE datname='${db}' AND (state <> 'idle' OR xact_start IS NOT NULL)`),'0','F_BACKUP_ACTIVE_TRANSACTION');
  sql('postgres',`SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname='${db}'`);assert.equal(sql('postgres',`SELECT count(*) FROM pg_stat_activity WHERE datname='${db}'`),'0');
  const backupProgress=await backupWithProgress(dir,{...base,PGUSER:REPL,PGPASSWORD:replPassword},base);fs.mkdirSync(socket,{mode:0o700});const copyPort=await port();cloneAttempted=true;
  cmd('pg_ctl',['-D',dir,'-l',path.join(root,'jg427-f-clone.log'),'-o',`-p ${copyPort} -c unix_socket_directories=${socket}`,'-w','-t','30','start'],base);cloneReady=true;copyEnv={...base,PGPORT:String(copyPort)};
  clonePid=fs.readFileSync(path.join(dir,'postmaster.pid'),'utf8').split('\n').slice(0,4);
  assert.match(clonePid[0],/^[1-9][0-9]*$/);assert.equal(fs.realpathSync(clonePid[1]),dir);assert.equal(clonePid[3],String(copyPort));
  const cloneArgs=fs.readFileSync('/proc/'+clonePid[0]+'/cmdline','utf8').split('\0');assert.ok(cloneArgs[0].endsWith('/postgres'));assert.ok(cloneArgs.includes(dir));
  const cloneIdentity=JSON.parse(sql('postgres',`SELECT json_build_object('system',(SELECT system_identifier::text FROM pg_control_system()),'version',current_setting('server_version_num'),'port',current_setting('port'),'started',pg_postmaster_start_time()::text)::text`,copyEnv));assert.equal(cloneIdentity.system,sourceIdentity.system);assert.equal(cloneIdentity.version,sourceIdentity.version);assert.equal(cloneIdentity.port,String(copyPort));
  sql('postgres',`ALTER DATABASE ${ident} ALLOW_CONNECTIONS true`,copyEnv);sql('postgres',`ALTER DATABASE ${ident} ALLOW_CONNECTIONS true`);locked=false;
  // Frozen HBA permits only the read-only role into the target database.
  const denial=spawnSync('psql',['-X','-q','-A','-t','-v','ON_ERROR_STOP=1','--dbname',db],{env:base,input:'SELECT 1',encoding:'utf8',timeout:5000});assert.ok(hbaDenied(denial),'F_BACKUP_OWNER_NOT_HBA_DENIED');
  const reader={...base,PGUSER:READER,PGPASSWORD:readerPassword},copyReader={...copyEnv,PGUSER:READER,PGPASSWORD:readerPassword};
  assert.equal(sql(db,'SELECT 1',reader),'1','F_BACKUP_READER_UNAVAILABLE');
  const rejectWrite=spawnSync('psql',['-X','-q','-A','-t','-v','ON_ERROR_STOP=1','--dbname',db],{env:reader,input:'UPDATE "PaymentRequest" SET id=id WHERE false',encoding:'utf8',timeout:5000});
  assert.ok(!rejectWrite.error && rejectWrite.status!==0 && /permission denied for table PaymentRequest/.test(rejectWrite.stderr),'F_BACKUP_READER_WRITE_NOT_DENIED');
  const q='SELECT json_build_object('+TABLES.map(t=>`'${t}',(SELECT json_build_object('count',count(*),'digest',md5(COALESCE(string_agg(row_to_json(x)::text,chr(10) ORDER BY row_to_json(x)::text),''))) FROM "${t}" x)`).join(',')+')::text';
  assert.deepEqual(JSON.parse(sql(db,q,reader)),JSON.parse(sql(db,q,copyReader)),'F_BACKUP_COMPARISON');
  const finished='SELECT count(*) FROM "_prisma_migrations" WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL';assert.equal(sql(db,finished,reader),'353');assert.equal(sql(db,finished,copyReader),'353');
  assert.equal(sql('postgres',`SELECT count(*) FROM pg_stat_activity WHERE datname='${db}' AND usename <> '${READER}'`),'0');
  assert.deepEqual(fs.readFileSync(path.join(root,'data','postmaster.pid'),'utf8').split('\n').slice(0,4),c.pid);
  result={backupProgress,sameVersionFPhysical:true,migrations:353,tableCount:TABLES.length,scope:'SELECTED_TABLES_ONLY',managementConnection:'OWNER_POSTGRES_ALLOWED',files:'NOT_COVERED',external:'NOT_COVERED'};
 }catch(e){primary=e;}
 if(primary?.fIsolationHold){primary.fCleanupFailures=['backup_or_sampler_exit_unproven_isolation_held'];throw primary;}
 // Restore HBA before owner can remove read-only grants on each database.
 if(cloneReady) clean('clone_role_hba',()=>{const f=path.join(dir,'pg_hba.conf');assert.equal(fs.readFileSync(f,'utf8'),rules+originalHba);fs.writeFileSync(f,originalHba,{mode:0o600});assert.equal(sql('postgres','SELECT pg_reload_conf()',copyEnv),'t');sql(db,`DROP OWNED BY ${READER}; DROP ROLE ${READER};`,copyEnv);sql('postgres',`DROP ROLE ${REPL}`,copyEnv);assert.equal(sql('postgres',`SELECT count(*) FROM pg_roles WHERE rolname IN ('${REPL}','${READER}')`,copyEnv),'0');});
 if(cloneAttempted&&!cloneReady&&fs.existsSync(path.join(dir,'postmaster.pid'))) cleanup.push('clone_auth_unverified');
 if(cloneAttempted&&fs.existsSync(path.join(dir,'postmaster.pid'))) clean('clone_stop',()=>{assert.ok(clonePid,'F_BACKUP_CLONE_IDENTITY_UNPROVEN');const pid=fs.readFileSync(path.join(dir,'postmaster.pid'),'utf8').split('\n').slice(0,4);const args=fs.readFileSync('/proc/'+pid[0]+'/cmdline','utf8').split('\0');assert.ok(cloneMatches(clonePid,pid,args,dir),'F_BACKUP_CLONE_IDENTITY_UNPROVEN');cmd('pg_ctl',['-D',dir,'-m','fast','-w','-t','30','stop'],base);assert.ok(!fs.existsSync(path.join(dir,'postmaster.pid')))});
 if(locked) clean('database_unlock',()=>sql('postgres',`ALTER DATABASE ${ident} ALLOW_CONNECTIONS true`));
 if(hbaChanged) clean('source_hba',()=>{assert.equal(fs.readFileSync(hba,'utf8'),rules+originalHba);fs.writeFileSync(hba,originalHba,{mode:0o600});assert.equal(sql('postgres','SELECT pg_reload_conf()'),'t');});
 if(created) clean('source_roles',()=>{sql(db,`DROP OWNED BY ${READER}; DROP ROLE ${READER};`);sql('postgres',`DROP ROLE ${REPL}`);assert.equal(sql('postgres',`SELECT count(*) FROM pg_roles WHERE rolname IN ('${REPL}','${READER}')`),'0');});
 if(!cleanup.length) {try{await context.sql('SELECT 1')}catch{cleanup.push('source_continuity')}}
 if(primary||cleanup.length){const e=primary??Error('F_BACKUP_CLEANUP_FAILED');e.fCleanupFailures=cleanup;throw e;}
 return {...result,cleanupFailures:[]};
}
module.exports={captureF,parseContext,TABLES,hbaDenied,cloneMatches,backupDiagnostic,safeProgress,superviseChild};
