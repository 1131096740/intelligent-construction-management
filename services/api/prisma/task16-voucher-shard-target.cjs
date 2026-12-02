'use strict';

const fs=require('node:fs');
const path=require('node:path');
const {networkInterfaces}=require('node:os');
const {execFile,spawnSync}=require('node:child_process');
const {createHash}=require('node:crypto');
const {createRequire}=require('node:module');
const {isDeepStrictEqual,promisify}=require('node:util');

const execFileAsync=promisify(execFile);
const owner='jg_task01_owner',runtime='jg_fixture_runtime';
const rootEnv={PATH:'/usr/local/bin:/usr/bin:/bin:/usr/lib/postgresql/16/bin',LANG:'C',LC_ALL:'C'};
const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
const need=ok=>{if(!ok)throw Error('TASK16_VOUCHER_SHARD_TARGET');};

function openVoucherShard({root,database,source,password,adminPassword,expenseRecoveryLane}){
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
  function verifyLedger(count){
    const expected=expenseRecoveryLane===undefined?admitted.ledger.slice(0,count):
      require('./task16-backup-acl-baseline.cjs').voucherShardRecoveryLedger(expenseRecoveryLane,admitted.ledger,count);
    const actual=JSON.parse(sql('admin',`SELECT coalesce(json_agg(json_build_object('name',migration_name,'sha256',checksum,'finished',finished_at IS NOT NULL,'rolledBack',rolled_back_at IS NOT NULL) ORDER BY migration_name COLLATE "C",rolled_back_at NULLS LAST,started_at,id),'[]'::json) FROM public._prisma_migrations;`));
    need(isDeepStrictEqual(actual,expected));
  }
  verifyLedger(197);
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
  const issued=new Map();
  const procurementSecret=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/u;
  const fixtures={
    'line-a':{name:'finance_runtime_'+database.slice('jg_task01_'.length),secret:/^[a-f0-9]{64}$/u,limit:4},
    'company-proxy':{name:'finance_runtime_'+database.slice('jg_task01_'.length),secret:/^[a-f0-9]{48}$/u,limit:1},
    'signed-settlement':{name:'finance_runtime_'+database.slice('jg_task01_'.length),secret:/^[a-f0-9]{64}$/u,limit:3},
    'named-signed-change':{name:'contract_runtime',secret:/^[a-f0-9]{64}$/u,limit:3},
    'line-a-refund':{name:'jg_pol115_refund_353'},
    'named-refund':{name:'jg_named_refund_353'},
    'payment-refund':{name:'jg_payment_refund_353_runtime',inherit:true},
    'onboarding':{name:'onboarding_runtime',secret:/^[a-f0-9]{96}$/u},
    'onboarding-reader':{name:'onboarding_backup_reader',inherit:true},
    'procurement':{name:'general_procurement_runtime',secret:procurementSecret},
    'project-procurement':{name:'project_business_scope_runtime',secret:procurementSecret},
    'bank-runtime':{name:'contract_runtime',secret:procurementSecret},
    'bank-backup':{name:'contract_backup',secret:procurementSecret},
    'bank-writer':{name:'finance_runtime_'+database.slice('jg_task01_'.length),secret:procurementSecret},
    'bank-untrusted':{name:'finance_untrusted_'+database.slice('jg_task01_'.length),secret:procurementSecret},
    'pol275-probe':{name:'pol275_probe_'+database.slice('jg_task01_'.length),secret:procurementSecret,inherit:true,memberOf:'jg_pol275_runtime'},
    'pol280-probe':{name:'pol280_probe_'+database.slice('jg_task01_'.length),secret:procurementSecret,memberOf:'jg_pol280_runtime'},
  };
  function fixtureName(kind){
    need(Object.hasOwn(fixtures,kind)&&isDeepStrictEqual(identify(),identity));
    if(expenseRecoveryLane===undefined){
      const ledger=sql('owner',`SELECT count(*)=354 AND count(*) FILTER (WHERE finished_at IS NULL OR rolled_back_at IS NOT NULL)=0
        AND count(*) FILTER (WHERE migration_name='${admitted.ledger[353].name}' AND checksum='${admitted.ledger[353].sha256}')=1 FROM public._prisma_migrations;`);
      need(ledger==='t');
    } else verifyLedger(354);
    return fixtures[kind].name;
  }
  function clearingRuntimeAccess(allowPrivateJcs){
    const admin=query=>sql('admin',query,false,true),role=identity.ownerOid+'::oid';
    const jcs='public.pol275_jcs_v1(jsonb)',member='jg_pol275_runtime';
    const tables=['Item','Revision','Coverage','Resolution','DefinitionReversal','ResolutionLine','DecisionSeal'].map(suffix=>"'ClearingReconciliation"+suffix+"'").join(',');
    const snapshot=()=>JSON.parse(admin(`SELECT json_build_object('acl',p.proacl::text,'jcs',has_function_privilege(${role},p.oid,'EXECUTE'),
      'jcsDelegable',has_function_privilege(${role},p.oid,'EXECUTE WITH GRANT OPTION'),'original',p.prosecdef AND p.provolatile='i' AND p.proowner='jg_pol275_owner'::regrole,
      'protected',pg_has_role(${role},'jg_pol275_owner','MEMBER'),'canSet',pg_has_role(${role},'${member}','SET'),
      'membership',(SELECT json_agg(json_build_array(m.admin_option,m.inherit_option,m.set_option,m.grantor::text) ORDER BY m.grantor)
        FROM pg_auth_members m WHERE m.member=${role} AND m.roleid='${member}'::regrole),
      'tables',s.n,'readable',s.readable,'writable',s.writable)
      FROM pg_proc p CROSS JOIN (SELECT count(*)::int n,count(*) FILTER(WHERE has_table_privilege(${role},c.oid,'SELECT'))::int readable,
        bool_or(has_table_privilege(${role},c.oid,'INSERT,UPDATE,DELETE,TRUNCATE,TRIGGER,REFERENCES')) writable
        FROM pg_class c WHERE c.relnamespace='public'::regnamespace AND c.relname IN (${tables}) AND c.relowner='jg_pol275_owner'::regrole) s
      WHERE p.oid='${jcs}'::regprocedure;`));
    const before=snapshot();
    need(before.original&&before.tables===7&&before.readable===0&&!before.writable&&!before.jcs&&!before.jcsDelegable&&!before.protected&&!before.canSet&&before.membership===null);
    return {
      grant(){
        admin(`BEGIN; GRANT ${member} TO ${owner} WITH ADMIN FALSE, INHERIT TRUE, SET FALSE; ${allowPrivateJcs?`GRANT EXECUTE ON FUNCTION ${jcs} TO ${owner};`:''} COMMIT;`);
        const during=snapshot();
        need(during.original&&during.tables===7&&during.readable===7&&!during.writable&&during.jcs===allowPrivateJcs&&!during.jcsDelegable&&!during.protected&&!during.canSet
          &&isDeepStrictEqual(during.membership,[[false,true,false,identity.adminOid]]));
        checkProcess();
      },
      restore(){
        admin(`BEGIN; ${allowPrivateJcs?`REVOKE EXECUTE ON FUNCTION ${jcs} FROM ${owner} RESTRICT;`:''} REVOKE ${member} FROM ${owner} RESTRICT; COMMIT;`);
        need(isDeepStrictEqual(before,snapshot())&&isDeepStrictEqual(identify(),identity));
      },
    };
  }
  function clearingOwnerUrl(){
    const url=new URL('postgresql://127.0.0.1');url.username=owner;url.password=password;url.port=String(port);url.pathname='/'+database;
    for(const [key,value] of Object.entries({schema:'public',sslmode:'require',sslaccept:'strict',sslcert:ownerEnv.PGSSLROOTCERT,connect_timeout:'5',pool_timeout:'5'}))url.searchParams.set(key,value);
    return url;
  }
  let fundStarted=false;
  let nextPol275='current';
  let pol280Started=false;
  let projectionStarted=false;
  const cashRunMarker='jg.task398_run_id='+database.slice('jg_task01_'.length);
  let cashSettingsBefore;
  function cashDatabaseSettings(){
    return JSON.parse(sql('admin',`SELECT coalesce((SELECT to_jsonb(setconfig) FROM pg_catalog.pg_db_role_setting
      WHERE setdatabase=${identity.databaseOid}::oid AND setrole=0),'[]'::jsonb);`,false,true));
  }
  function clearTask398RunId(){
    need(cashSettingsBefore!==undefined&&isDeepStrictEqual(identify(),identity));
    if(!cashSettingsBefore.includes(cashRunMarker)){
      sql('admin',`ALTER DATABASE "${database}" RESET jg.task398_run_id;`,false,true);
    }
    need(isDeepStrictEqual(cashDatabaseSettings(),cashSettingsBefore));
    cashSettingsBefore=undefined;
  }
  const fixtureRoles=Object.freeze({
    setTask398RunId(){
      need(cashSettingsBefore===undefined&&expenseRecoveryLane===undefined&&isDeepStrictEqual(identify(),identity));
      verifyLedger(354);
      const before=cashDatabaseSettings();
      need(before.every(value=>!value.startsWith('jg.task398_run_id=')||value===cashRunMarker));
      if(!before.includes(cashRunMarker)){
        sql('admin',`ALTER DATABASE "${database}" SET jg.task398_run_id='${database.slice('jg_task01_'.length)}';`,false,true);
      }
      cashSettingsBefore=before;
      try{
        need(isDeepStrictEqual(cashDatabaseSettings(),before.includes(cashRunMarker)?before:[...before,cashRunMarker])
          &&sql('owner',"SELECT 'jg.task398_run_id='||current_setting('jg.task398_run_id');")===cashRunMarker);
      }catch(error){clearTask398RunId();throw error;}
    },
    clearTask398RunId,
    create(kind,secret){
      const name=fixtureName(kind),definition=fixtures[kind],login=Boolean(definition.secret);
      need(!issued.has(name)&&(login?typeof secret==='string'&&definition.secret.test(secret):secret===undefined));
      const limit=definition.limit??-1,inherit=definition.inherit===true;
      const options=(login?`LOGIN PASSWORD '${secret}'`:'NOLOGIN')+' '+(inherit?'INHERIT':'NOINHERIT')+' CONNECTION LIMIT '+limit;
      const parentRole=definition.memberOf;
      const membership=parentRole?`GRANT ${parentRole} TO ${name} WITH ADMIN FALSE, INHERIT ${inherit}, SET TRUE;`:'';
      const members=parentRole?`(SELECT count(*)=1 AND bool_and(m.member=r.oid AND m.roleid='${parentRole}'::regrole::oid
          AND NOT m.admin_option AND m.inherit_option=${inherit} AND m.set_option) FROM pg_auth_members m WHERE m.member=r.oid OR m.roleid=r.oid)
          ${kind==='pol275-probe'?"AND NOT pg_has_role(r.oid,'jg_pol275_owner','MEMBER')":''}`:
        'NOT EXISTS (SELECT 1 FROM pg_auth_members m WHERE m.member=r.oid OR m.roleid=r.oid)';
      const oid=sql('admin',`BEGIN; CREATE ROLE ${name} ${options} NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
        ${membership}
        SELECT oid::text FROM pg_roles r WHERE rolname='${name}' AND rolcanlogin=${login} AND rolinherit=${inherit} AND rolconnlimit=${limit}
        AND NOT (rolsuper OR rolcreatedb OR rolcreaterole OR rolreplication OR rolbypassrls)
        AND ${members}; COMMIT;`,false,true);
      need(/^[1-9][0-9]*$/u.test(oid));issued.set(name,oid);return oid;
    },
    drop(kind){
      const name=fixtureName(kind),oid=issued.get(name);
      if(!oid){need(sql('admin',`SELECT to_regrole('${name}') IS NULL;`,false,true)==='t');return;}
      const parentRole=fixtures[kind].memberOf;
      const membership=parentRole?`REVOKE ${parentRole} FROM ${name};`:'';
      const absent=sql('admin',`BEGIN; DO $role$ BEGIN IF to_regrole('${name}')::oid IS DISTINCT FROM ${oid}::oid THEN RAISE EXCEPTION 'VOUCHER_FIXTURE_ROLE'; END IF; END $role$;
        DROP OWNED BY ${name}; ${membership} DROP ROLE ${name}; COMMIT; SELECT to_regrole('${name}') IS NULL;`,false,true);
      need(absent==='t');issued.delete(name);
    },
    runPol275Business(stage,writeSecret,probePassword){
      const current=stage==='current',dispute=stage==='pol280';
      const probe=fixtureName(dispute?'pol280-probe':'pol275-probe');
      const uuid=value=>typeof value==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/u.test(value);
      need(expenseRecoveryLane===undefined&&uuid(writeSecret));
      need(dispute?!pol280Started:(current||stage==='legacy')&&stage===nextPol275);
      need(current||dispute?issued.has(probe)&&uuid(probePassword):!issued.has(probe)&&probePassword===undefined);
      verifyLedger(354);
      const api=stage==='legacy'?'/qualification/pol275-legacy/services/api':'/qualification/workspace/services/api';
      const suites={
        current:['clearing-reconciliation-concurrency','7ec33772b24039eb8cd89d4b87a65d0d96c4d17a3f6784e86aaa4f8c844fd67a'],
        legacy:['clearing-reconciliation-legacy-compatibility','3e1a233ee2ed75cacd3232ba8cc92435f434833d426ded909b3530f376c6c1ae'],
        pol280:['project-fund-dispute-postgresql','4c74d39c3c5033c1de0e0a2d73d2656be5059a81c8652a137347093cc25427a8'],
      };
      const [suiteName,digest]=suites[stage],suite='src/database/'+suiteName+'.spec.ts';
      const suitePath=path.join(api,suite);
      need(fs.lstatSync(suitePath).isFile()&&hash(fs.readFileSync(suitePath))===digest);
      const access=clearingRuntimeAccess(current),url=clearingOwnerUrl();
      let flag;
      if(dispute){
        pol280Started=true;
        url.searchParams.set('connection_limit','3');
        const probeUrl=new URL(url);probeUrl.username=probe;probeUrl.password=probePassword;probeUrl.searchParams.set('connection_limit','1');
        flag={CI:'true',RUN_POL280_PROJECT_FUND_DISPUTE_PG16:'1',JG_TASK12_POL280_RUNTIME_URL:probeUrl.toString()};
      }else{
        nextPol275=undefined;
        flag=current?{RUN_POL275_CLEARING_RECONCILIATION_DATABASE:'1',POL275_VOUCHER_PROBE_PASSWORD:probePassword}:{RUN_POL275_LEGACY_PROCESS_COMPATIBILITY:'1'};
        flag.POL275_OWNED_289_RUN_ID=database.slice('jg_task01_'.length);
      }
      try{
        access.grant();
        const child=spawnSync(process.execPath,[path.join(api,'node_modules/jest/bin/jest.js'),'--config','jest.config.cjs','--runInBand','--runTestsByPath',suite,'--json'],{
          cwd:api,env:{PATH:'/usr/local/bin:/usr/bin:/bin',HOME:root,TMPDIR:root,NODE_ENV:'test',DATABASE_URL:url.toString(),FILE_STORAGE_DRIVER:'local',
            FILE_STORAGE_ROOT:path.join(root,'storage','private'),OPERATING_LEDGER_DB_WRITE_SECRET:writeSecret,...flag},
          encoding:'utf8',timeout:300000,maxBuffer:16*1024*1024});
        need(!child.error&&Number.isInteger(child.status));
        if(current&&child.status===0)nextPol275='legacy';
        return {status:child.status,stdout:child.stdout,stderr:child.stderr};
      }finally{
        access.restore();
      }
    },
    async runPol108Business(shard,writeSecret){
      const suites={
        core:['operating-projection-postgresql','c3ef2be714931a78e27d7a53e5492e211cebe97ef6a10cd8bd165211c0f3ae77'],
        facts:['operating-projection-postgresql-facts','54e258b6f82a15452b5c4cc632d2d061c5f0689265a0c1ce465744ef06d7fb7e'],
        impacts:['operating-projection-postgresql-impacts','67188a6c013f7eaa1dd70461ec7e344a84f92d0e34937ed4928ac5d884ed20c9'],
      };
      need(!projectionStarted&&Object.hasOwn(suites,shard)&&expenseRecoveryLane===undefined&&typeof writeSecret==='string'
        &&/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/u.test(writeSecret)&&isDeepStrictEqual(identify(),identity));
      verifyLedger(354);
      const api='/qualification/workspace/services/api',config='jest.runtime.config.cjs';
      const [suiteName,suiteSha]=suites[shard],suite='src/database/'+suiteName+'.spec.ts';
      const casesSha=shard==='core'?'67b9d47e9efccd163f27b5817a0c8a55386f295e8496423c2d032170e7bab118':'0404a99ee7fc417d6bbe03c32f412bed5cfdf202164bdc5e8ea2dfd0af4e9560';
      for(const [relative,digest] of [
        [suite,suiteSha],
        ['src/database/operating-projection-postgresql.cases.ts',casesSha],
        [config,'e1ace21f431b8c9dcc14a04d050a1db1713f8ba1004bcd0068efda16f3bbba07'],
      ]){
        const file=path.join(api,relative);
        need(fs.lstatSync(file).isFile()&&hash(fs.readFileSync(file))===digest);
      }
      const runId=database.slice('jg_task01_'.length).replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/u,'$1-$2-$3-$4-$5');
      const url=clearingOwnerUrl();url.searchParams.set('connection_limit','2');
      const access=clearingRuntimeAccess(false);
      projectionStarted=true;
      try{
        access.grant();
        return await execFileAsync(process.execPath,[path.join(api,'node_modules/jest/bin/jest.js'),'--config',path.join(api,config),
          '--runInBand','--runTestsByPath',suite,'--json','--outputFile',path.join(root,'pol108-jest-result.json')],{
          cwd:api,timeout:90*60*1000,maxBuffer:16*1024*1024,env:{...rootEnv,TZ:'UTC',NODE_ENV:'test',CI:'true',HOME:'/tmp',TMPDIR:root,
            DATABASE_URL:url.toString(),FILE_STORAGE_DRIVER:'local',FILE_STORAGE_ROOT:path.join(root,'storage','private'),
            OPERATING_LEDGER_DB_WRITE_SECRET:writeSecret,RUN_POL108_OPERATING_PROJECTION_PG16:'1',POL108_OWNED_289_RUN_ID:runId,
            POL108_A18_EVIDENCE_FILE:path.join(root,'pol108-a18-evidence.jsonl')},
        });
      }finally{access.restore();}
    },
    runFundV7(){
      need(!fundStarted&&expenseRecoveryLane===undefined&&isDeepStrictEqual(identify(),identity));
      verifyLedger(354);
      const api='/qualification/workspace/services/api',suite='src/fund-execution/fund-execution-service.pg.spec.ts';
      for(const [relative,digest] of [
        [suite,'536bf5d7ffa627e3720e4398539e0db24ec8d91d86e301d5cfe5d5157b103b8f'],
        ['src/fund-execution/fund-execution.pre-cutover.fixture.ts','92767e3c0ac3bec38e57b929ee5c06deb13586b1af573038686dac78d448039a'],
        ['src/fund-execution/fund-execution-selection-options.pre-cutover.fixture.ts','e1ca2ed20747aad94e3002819aee0103f9d9a33b210778efccf1c043995d91dd'],
      ]){
        const file=path.join(api,relative);need(fs.lstatSync(file).isFile()&&hash(fs.readFileSync(file))===digest);
      }
      fundStarted=true;
      const admin=query=>sql('admin',query,false,true);
      const plan=require('./task16-backup-acl-baseline.cjs').fundV7ReplicaParameterPlan(owner,identity.ownerOid,runtime,identity.adminOid);
      const snapshot=()=>JSON.parse(admin(plan.snapshotSql)),before=snapshot();
      plan.before(before);
      const roleSettings=()=>JSON.parse(admin(`SELECT coalesce(to_json(rolconfig),'null'::json) FROM pg_roles WHERE oid=${identity.ownerOid}::oid AND rolname='${owner}';`));
      const original=roleSettings();
      need(original===null||Array.isArray(original)&&original.every(setting=>!setting.startsWith('log_error_verbosity=')));
      const url=new URL('postgresql://127.0.0.1');url.username=owner;url.password=password;url.port=String(port);url.pathname='/'+database;
      for(const [key,value] of Object.entries({schema:'public',sslmode:'require',sslaccept:'strict',sslcert:path.join(root,'ca.crt'),connection_limit:'2'}))url.searchParams.set(key,value);
      try{
        admin(plan.grantSql);plan.granted(snapshot(),before);
        admin(`ALTER ROLE ${owner} SET log_error_verbosity=verbose;`);
        need(sql('owner','SHOW log_error_verbosity;')==='verbose');
        checkProcess();
        const child=spawnSync(process.execPath,[path.join(api,'node_modules/jest/bin/jest.js'),'--runInBand','--runTestsByPath',suite,'--json'],{
          cwd:api,env:{...rootEnv,HOME:root,TMPDIR:root,NODE_ENV:'test',CI:'true',DATABASE_URL:url.toString(),
            RUN_FUND_EXECUTION_V7_PG:'1',OPERATING_LEDGER_DB_WRITE_SECRET:'fund-execution-v7-pg-test-write-secret'},
          encoding:'utf8',timeout:300000,maxBuffer:8*1024*1024});
        need(!child.error&&Number.isInteger(child.status));
        return {code:child.status,stdout:child.stdout};
      }finally{
        try{admin(plan.revokeSql);plan.restored(snapshot(),before);}
        finally{
          admin(`ALTER ROLE ${owner} RESET log_error_verbosity;`);
          need(isDeepStrictEqual(roleSettings(),original)&&isDeepStrictEqual(identify(),identity));
        }
      }
    },
    onboardingAclCase(kind,index){
      const name=fixtureName('onboarding'),oid=issued.get(name);
      need(oid&&issued.has('onboarding_backup_reader')&&sql('owner',`SELECT to_regrole('${name}')::oid=${oid}::oid;`)==='t');
      const load=(file,digest)=>{
        const target='/qualification/'+file;
        need(mounts.some(row=>row[4]===target&&row[5].split(',').includes('ro')));
        const bytes=fs.readFileSync(target);
        need(hash(bytes)===digest);return bytes.toString('utf8');
      };
      const controls=JSON.parse(load('onboarding-original-acl-controls.json','67b49ecd144d2eef761d5058aed88d05c3559fa2032bfe0da8b9fd8627921f87'));
      if(kind==='rollback'){
        need(index===undefined);
        // The archived transaction switches first to the real runtime, then to its backup reader.
        sql('admin',controls.rollback,false,true);return;
      }
      const negative=kind==='negative';
      need((negative||kind==='positive')&&Number.isInteger(index)&&index>=0&&index<(negative?controls.negatives.length:controls.positives.length/3));
      const [setup,cleanup,marker]=negative?controls.negatives[index]:[controls.positives[index*3],controls.positives[index*3+2]];
      const hardening=load('employee-onboarding-runtime-grants.sql','b7681768a2539665c887a2845b50baaa0d76c38c606220ba4ecb5478e4584860');
      const binding='\\getenv runtime_role OPERATING_LEDGER_RUNTIME_ROLE';
      need(hardening.split(binding).length===2);
      const grantSql=hardening.replace(binding,'\\set runtime_role onboarding_runtime');
      function applyFixture(source){
        for(const step of source.split(';').map(part=>part.trim()).filter(Boolean)){
          need(/^(?:CREATE ROLE|DROP ROLE|GRANT |REVOKE )/u.test(step));
          const objectPrivilege=/^(?:GRANT|REVOKE) .+?\sON\s/isu.test(step);
          sql(objectPrivilege?'owner':'admin',step+';',false,!objectPrivilege);
        }
      }
      try{
        applyFixture(setup);
        if(negative){
          checkProcess();
          const result=spawnSync('/usr/bin/psql',['-X','-qAt','-v','ON_ERROR_STOP=1'],{
            env:ownerEnv,input:grantSql,encoding:'utf8',timeout:180000,maxBuffer:1024*1024});
          need(!result.error&&result.status===3&&result.stderr.includes(marker));
        }else{
          sql('owner',grantSql);
          sql('owner',controls.positives[index*3+1]);
        }
      }finally{applyFixture(cleanup);}
    },
  });
  return Object.freeze({identity,identify,sql,migrate,dumpDigest,fixtureRoles,rows:Object.freeze(admitted.ledger.map(Object.freeze)),runtime});
}
module.exports=Object.freeze({openVoucherShard});
