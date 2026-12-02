'use strict';

const fs=require('node:fs');
const path=require('node:path');
const {networkInterfaces}=require('node:os');
const {spawnSync}=require('node:child_process');
const {createHash}=require('node:crypto');
const {createRequire}=require('node:module');
const {isDeepStrictEqual}=require('node:util');

const owner='jg_task01_owner',runtime='jg_fixture_runtime';
const rootEnv={PATH:'/usr/local/bin:/usr/bin:/bin:/usr/lib/postgresql/16/bin',LANG:'C',LC_ALL:'C'};
const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
const need=ok=>{if(!ok)throw Error('TASK16_VOUCHER_SHARD_TARGET');};

function openVoucherShard({root,database,source,password,adminPassword}){
  need(process.platform==='linux'&&process.getuid()!==0&&fs.existsSync('/.dockerenv'));
  const addresses=networkInterfaces(),routes=fs.readFileSync('/proc/net/route','utf8').trim().split('\n').slice(1);
  need(Object.keys(addresses).length===1&&addresses.lo?.length&&addresses.lo.every(address=>address.internal)
    &&routes.every(row=>row.trim().split(/\s+/u)[0]==='lo')&&/^\/tmp\/jg394-[a-zA-Z0-9]{6}$/u.test(root));
  need(/^jg_task01_[a-f0-9]{32}$/.test(database)&&[password,adminPassword].every(value=>/^[0-9a-f]{96}$/u.test(value))&&password!==adminPassword);
  const mounts=fs.readFileSync('/proc/self/mountinfo','utf8').split('\n').filter(Boolean).map(line=>line.split(' '));
  need(mounts.some(row=>row[4]==='/'&&row[5].split(',').includes('ro'))&&mounts.some(row=>row[4]==='/tmp'&&row.includes('tmpfs')));
  for(const dir of [root,path.join(root,'data'),path.join(root,'socket')]){
    const st=fs.lstatSync(dir);
    need(st.isDirectory()&&(st.mode&0o777)===0o700&&st.uid===process.getuid()&&fs.realpathSync(dir)===dir);
  }
  const sourcePath='/qualification/contract-finance-source.json',profilePath='/qualification/voucher-354-profile.cjs';
  for(const file of [sourcePath,profilePath])need(mounts.some(row=>row[4]===file&&row[5].split(',').includes('ro')));
  const admitted=JSON.parse(fs.readFileSync(sourcePath,'utf8'));
  const historical='/qualification/source/services/api/prisma',product='/qualification/product/services/api/prisma';
  const seal=fs.readFileSync('/qualification/source-seal.txt','utf8').trim();
  const verified=require(profilePath).assertInstallerInputs(historical,product,seal,admitted,admitted.sourceSha);
  need(source.candidateSha===admitted.sourceSha&&source.tree===admitted.sourceTree&&source.sourceSealSha256===seal&&isDeepStrictEqual(source.profile,verified.candidateProfile));
  const data=path.join(root,'data'),pidFile=path.join(data,'postmaster.pid');
  const pidLines=()=>fs.readFileSync(pidFile,'utf8').split('\n').slice(0,4);
  const bound=pidLines(),pid=Number(bound[0]),port=Number(bound[3]);
  need(Number.isInteger(pid)&&pid>1&&bound[1]===data&&Number.isInteger(port)&&port>1024&&port<=65535);
  function checkProcess(){
    need(isDeepStrictEqual(pidLines(),bound));
    const status=fs.readFileSync('/proc/'+pid+'/status','utf8');
    need(Number(status.match(/^PPid:\s+(\d+)$/m)?.[1])===process.pid);
    const proc='/proc/'+pid,cmd=fs.readFileSync(proc+'/cmdline','utf8').split('\0').filter(Boolean);
    const binary='/usr/lib/postgresql/16/bin/postgres',maps=fs.readFileSync(proc+'/maps','utf8');
    need(fs.statSync(proc).uid===process.getuid()&&isDeepStrictEqual(cmd,['postgres','-D',data])
      &&maps.split('\n').some(line=>line.trimEnd().endsWith(' '+binary)));
  }
  const ownerEnv={...rootEnv,PGHOST:'127.0.0.1',PGPORT:String(port),PGDATABASE:database,PGUSER:owner,PGPASSWORD:password,PGSSLMODE:'verify-full',PGSSLROOTCERT:path.join(root,'ca.crt'),PGCONNECT_TIMEOUT:'5'};
  const peerEnv={...rootEnv,PGHOST:path.join(root,'socket'),PGPORT:String(port),PGDATABASE:database,PGUSER:'postgres',PGSSLMODE:'disable',PGCONNECT_TIMEOUT:'5'};
  const adminTlsEnv={...ownerEnv,PGUSER:'postgres',PGPASSWORD:adminPassword};
  function run(file,args,options){
    checkProcess();
    const p=spawnSync(file,args,{timeout:180000,maxBuffer:96*1024*1024,...options});
    need(!p.error&&p.status===0);
    return p.stdout;
  }
  function sql(actor,query,runtimeRole=false,adminPeer=false){
    need(['owner','admin'].includes(actor)&&typeof query==='string'&&Buffer.byteLength(query)<=16*1024*1024);
    need(!adminPeer||actor==='admin');
    const env=actor==='owner'?ownerEnv:adminPeer?peerEnv:adminTlsEnv;
    need(!runtimeRole||actor==='owner');
    return run('/usr/bin/psql',['-X','-qAt','-v','ON_ERROR_STOP=1'],{env:runtimeRole?{...env,OPERATING_LEDGER_RUNTIME_ROLE:runtime}:env,input:query,encoding:'utf8'}).trim();
  }
  const dbIdentitySql=`SELECT json_build_object('database',current_database(),'databaseOid',d.oid::text,'namespaceOid',to_regnamespace('public')::oid::text,'ownerOid',d.datdba::text,'ownerName',pg_get_userbyid(d.datdba),
    'systemIdentifier',(SELECT system_identifier::text FROM pg_control_system()),'started',extract(epoch from pg_postmaster_start_time())::text,
    'adminOid',(SELECT oid::text FROM pg_roles WHERE rolname='postgres' AND rolsuper),'adminName','postgres','serverPort',current_setting('port')::int,
    'peer',system_user='peer:postgres' AND session_user=current_user AND current_user::regrole::oid=10::oid AND inet_client_addr() IS NULL AND inet_server_addr() IS NULL)
    FROM pg_database d WHERE d.datname=current_database();`;
  function identify(){
    const {peer,...id}=JSON.parse(sql('admin',dbIdentitySql,false,true));
    need(peer===true&&id.database===database&&id.ownerName===owner&&id.adminOid==='10'&&id.ownerOid!==id.adminOid&&/^[1-9][0-9]*$/u.test(id.namespaceOid)&&id.serverPort===port);
    return id;
  }
  const identity=Object.freeze(identify());
  const actualRows=JSON.parse(sql('admin',`SELECT coalesce(json_agg(json_build_object('name',migration_name,'sha256',checksum,'finished',finished_at IS NOT NULL,'rolledBack',rolled_back_at IS NOT NULL) ORDER BY migration_name),'[]'::json) FROM public._prisma_migrations;`));
  need(isDeepStrictEqual(actualRows,admitted.ledger.slice(0,197)));
  const signedIn=JSON.parse(sql('owner',`SELECT to_json(current_user=session_user AND current_user='jg_task01_owner' AND current_user::regrole::oid=(SELECT datdba FROM pg_database WHERE datname=current_database()) AND system_user='scram-sha-256:'||session_user::text AND host(inet_client_addr())='127.0.0.1' AND host(inet_server_addr())='127.0.0.1' AND (SELECT ssl FROM pg_stat_ssl WHERE pid=pg_backend_pid()));`));
  const tlsAdmin=sql('admin',`SELECT current_user=session_user AND current_user='postgres' AND current_user::regrole::oid=10::oid AND system_user='scram-sha-256:postgres' AND host(inet_client_addr())='127.0.0.1' AND host(inet_server_addr())='127.0.0.1' AND inet_server_port()=${port} AND (SELECT ssl FROM pg_stat_ssl WHERE pid=pg_backend_pid());`);
  need(signedIn===true&&tlsAdmin==='t');
  function dumpDigest(){
    const bytes=run('/usr/bin/pg_dump',['--format=custom','--no-comments','--dbname',database],{env:peerEnv});
    need(bytes.subarray(0,5).toString()==='PGDMP');
    return hash(bytes);
  }
  function migrate(stage,publicUrl){
    const u=new URL(publicUrl);
    need(u.protocol==='postgresql:'&&u.hostname==='127.0.0.1'&&u.port===String(port)&&u.username===owner&&u.pathname==='/'+database&&!u.password&&!u.hash&&u.searchParams.get('sslmode')==='require');
    const keys=[...u.searchParams.keys()],options=u.searchParams.get('options');
    need(new Set(keys).size===keys.length&&keys.every(k=>['schema','sslmode','connection_limit','pool_timeout','connect_timeout','options'].includes(k))
      &&(u.searchParams.get('schema')??'public')==='public'&&(!options||/^-c app\.contract_archive_v2_application_role_oid=[1-9][0-9]* -c app\.contract_archive_v2_file_caller_oids=\[[1-9][0-9]*(?:,[1-9][0-9]*)*\]$/u.test(options)));
    need(/^\/tmp\/jg-frozen-prefix203-[a-zA-Z0-9]{6}$/.test(stage)&&fs.realpathSync(stage)===stage);
    const staged=fs.readdirSync(path.join(stage,'migrations')).filter(name=>name!=='migration_lock.toml').sort();
    need(staged.length>=197&&staged.length<=262&&isDeepStrictEqual(staged,admitted.ledger.slice(0,staged.length).map(row=>row.name)));
    for(const [i,name] of staged.entries())need(hash(fs.readFileSync(path.join(stage,'migrations',name,'migration.sql')))===admitted.ledger[i].sha256);
    need(hash(fs.readFileSync(path.join(stage,'schema.prisma')))===hash(fs.readFileSync(path.join(product,'schema.prisma'))));
    const req=createRequire('/qualification/workspace/services/api/prisma/schema.prisma');
    const cli=req.resolve('prisma/build/index.js'),engines=path.dirname(createRequire(cli).resolve('@prisma/engines/package.json'));
    const engine=path.join(engines,process.arch==='arm64'?'schema-engine-linux-arm64-openssl-3.0.x':'schema-engine-debian-openssl-3.0.x');
    u.password=password;u.searchParams.set('sslaccept','strict');u.searchParams.set('sslcert',ownerEnv.PGSSLROOTCERT);
    run(process.execPath,[cli,'migrate','deploy','--schema',path.join(stage,'schema.prisma')],{env:{...rootEnv,DATABASE_URL:u.toString(),PRISMA_SCHEMA_ENGINE_BINARY:engine,PRISMA_HIDE_UPDATE_MESSAGE:'1',CHECKPOINT_DISABLE:'1'},encoding:'utf8'});
  }
  const issued=new Map(),fixtureNames={'line-a':'finance_runtime_'+database.slice('jg_task01_'.length),'line-a-refund':'jg_pol115_refund_353','payment-refund':'jg_payment_refund_353_runtime'};
  function fixtureName(kind){
    need(Object.hasOwn(fixtureNames,kind)&&isDeepStrictEqual(identify(),identity));
    const ledger=sql('owner',`SELECT count(*)=354 AND count(*) FILTER (WHERE finished_at IS NULL OR rolled_back_at IS NOT NULL)=0
      AND count(*) FILTER (WHERE migration_name='${admitted.ledger[353].name}' AND checksum='${admitted.ledger[353].sha256}')=1 FROM public._prisma_migrations;`);
    need(ledger==='t');return fixtureNames[kind];
  }
  const fixtureRoles=Object.freeze({
    create(kind,secret){
      const name=fixtureName(kind),login=kind==='line-a';
      need(!issued.has(name)&&(login?typeof secret==='string'&&/^[a-f0-9]{64}$/u.test(secret):secret===undefined));
      const options=login?`LOGIN NOINHERIT CONNECTION LIMIT 4 PASSWORD '${secret}'`:kind==='line-a-refund'?'NOLOGIN NOINHERIT':'NOLOGIN INHERIT';
      const oid=sql('admin',`BEGIN; CREATE ROLE ${name} ${options} NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
        SELECT oid::text FROM pg_roles WHERE rolname='${name}' AND rolcanlogin=${login} AND rolinherit=${kind==='payment-refund'} AND rolconnlimit=${login?4:-1}
        AND NOT (rolsuper OR rolcreatedb OR rolcreaterole OR rolreplication OR rolbypassrls); COMMIT;`,false,true);
      need(/^[1-9][0-9]*$/u.test(oid));issued.set(name,oid);
    },
    drop(kind){
      const name=fixtureName(kind),oid=issued.get(name);
      if(!oid){need(sql('admin',`SELECT to_regrole('${name}') IS NULL;`,false,true)==='t');return;}
      const absent=sql('admin',`BEGIN; DO $role$ BEGIN IF to_regrole('${name}')::oid IS DISTINCT FROM ${oid}::oid THEN RAISE EXCEPTION 'VOUCHER_FIXTURE_ROLE'; END IF; END $role$;
        DROP OWNED BY ${name}; DROP ROLE ${name}; COMMIT; SELECT to_regrole('${name}') IS NULL;`,false,true);
      need(absent==='t');issued.delete(name);
    },
  });
  return Object.freeze({identity,identify,sql,migrate,dumpDigest,fixtureRoles,rows:Object.freeze(admitted.ledger.map(Object.freeze)),runtime});
}
module.exports=Object.freeze({openVoucherShard});
