#!/usr/bin/env python3
"""Offline exploratory test using the existing isolated restore harness.

This is not a production migration or an exact-37da deployment receipt.
"""
import hashlib
import pathlib

HARNESS = pathlib.Path("/private/tmp/jg427-voucher-production-prototype-20261130/explore-apply.py")
source = HARNESS.read_text()
if hashlib.sha256(source.encode()).hexdigest() != "3f80844279a2cffdec9b5560dbf6ea4b190d415728ae168e72729d26b8cd5ae3":
    raise RuntimeError("HARNESS_DIGEST")
mounts = [
    ("services/api/src", "services/api/src"),
    ("services/api/prisma", "services/api/prisma"),
    ("services/api/scripts", "services/api/scripts"),
    ("services/api/tsconfig.json", "services/api/tsconfig.json"),
    ("packages/shared-domain", "packages/shared-domain"),
]
root = pathlib.Path(__file__).resolve().parents[3]
args = ", ".join(
    "'--mount'," + repr("type=bind,src=" + str(root / local) + ",dst=/qualification/source/" + remote + ",readonly")
    for local, remote in mounts
)
target = "'--entrypoint','sleep',IMAGE,'1800'"
if source.count(target) != 1:
    raise RuntimeError("HARNESS_SHAPE")
source = source.replace(
    target,
    args + ", '--tmpfs','/qualification/source/node_modules/.pnpm/@prisma+client@5.22.0_prisma@5.22.0/node_modules/.prisma/client:rw,uid=999,gid=999,mode=0700'," + target,
)
start = source.index("  prototype=pathlib.Path('/private/tmp/jg427-voucher-production-prototype-20261130')")
end = source.index("  STEP='COMPARE_SELECTED_AFTER'", start)
block = r'''
  STEP='FORMAL_SQL'
  root=pathlib.Path('/Users/leoyang/Projects/jiangkong-437-production-cutover/services/api/prisma')
  admin=(root/'registered-voucher-tls-admin.sql').read_bytes()
  owner_sql=(root/'migrations/20261130010000_registered_payment_voucher_runtime_v2/migration.sql').read_bytes()
  for label,sql,cmdargs in [('admin',admin,adb),('owner',owner_sql,actorpsql)]:
   applied=subprocess.run(['docker','exec','-i',cid,'env','PGSSLMODE=require',*cmdargs,'-v','VERBOSITY=verbose'],input=sql,stdout=subprocess.PIPE,stderr=subprocess.PIPE,timeout=180,env=ENV)
   if applied.returncode:
    err=applied.stderr.decode('utf8','replace');code=re.search(r'ERROR:\s*([0-9A-Z]{5}):',err);markers=sorted(set(re.findall(r'(?:PROTOTYPE|REGISTERED_[A-Z0-9_]+|CURRENT259)[A-Z0-9_]*',err)))
    result['voucherPrototype']={'status':'FORMAL_SQL_FAILED','part':label,'sqlstate':code.group(1) if code else None,'markers':markers}
    raise ValueError('formal_sql')
  result['voucherPrototype']={'status':'FORMAL_SQL_APPLIED'}
  STEP='VOUCHER_HTTP_TEST'
  import uuid,urllib.parse,secrets
  rid=uuid.uuid4().hex
  setting='ALTER ROLE '+qi(cat['owner'])+' IN DATABASE rehearsal SET "jg.task398_run_id" = '+repr(rid)+'; ALTER ROLE '+qi(cat['runtime'])+' IN DATABASE rehearsal SET "jg.task398_run_id" = '+repr(rid)+';'
  ex(adb,setting.encode())
  ex(adb,b"""UPDATE public."OperatingLedgerWriteSecret" SET "secretHash"=public.crypt('synthetic-isolated-rehearsal-only',public.gen_salt('bf')) WHERE id=1;""")
  if ex(adb,b"""SELECT EXISTS(SELECT 1 FROM public."OperatingLedgerWriteSecret" WHERE id=1 AND "secretHash"=public.crypt('synthetic-isolated-rehearsal-only',"secretHash"));""").strip()!=b't':raise ValueError('synthetic_secret')
  ex(['mkdir','-m','700','/tmp/voucher-storage'])
  ex(['pg_basebackup','-h','127.0.0.1','-p','55432','-U','postgres','-D','/tmp/fixture-checkpoint','-X','stream','-c','fast'],timeout=180)
  appdir='/qualification/source/services/api'
  generated=subprocess.run(['docker','run','--rm','--platform','linux/amd64','--network','none','--mount','type=bind,src=/Users/leoyang/Projects/jiangkong-437-production-cutover/services/api/prisma,dst=/qualification/source/services/api/prisma,readonly','-w',appdir,'--entrypoint','sh',IMAGE,'-c','./node_modules/.bin/prisma generate --schema prisma/schema.prisma >/dev/null && tar -C /qualification/source/node_modules/.pnpm/@prisma+client@5.22.0_prisma@5.22.0/node_modules/.prisma/client -cf - .'],stdout=subprocess.PIPE,stderr=subprocess.PIPE,timeout=90,env=ENV)
  if generated.returncode or len(generated.stdout)>100000000:raise ValueError('prisma_generate')
  ex(['tar','-xf','-','-C','/qualification/source/node_modules/.pnpm/@prisma+client@5.22.0_prisma@5.22.0/node_modules/.prisma/client'],generated.stdout,timeout=60)
  uri=lambda role:'postgresql://'+urllib.parse.quote(role,safe='')+'@127.0.0.1:55432/rehearsal?schema=public&connect_timeout=5&sslmode=require'
  envs={'NODE_ENV':'test','CI':'true','DATABASE_URL':uri(cat['runtime'])+'&application_name=jg398_runtime','TASK398_OWNER_URL':uri(cat['owner']),'TASK398_OBSERVER_URL':uri(cat['owner']),'RUN_TASK398_SHARED_PG16':'1','TASK398_RESTORED_COPY':'1','TASK398_RUN_ID':rid,'FILE_STORAGE_DRIVER':'local','FILE_STORAGE_ROOT':'/tmp/voucher-storage','OPERATING_LEDGER_DB_WRITE_SECRET':secrets.token_hex(32),'JWT_ACCESS_SECRET':secrets.token_hex(32),'JWT_REFRESH_SECRET':secrets.token_hex(32),'FILE_DOWNLOAD_SECRET':secrets.token_hex(32),'SMS_ENABLED':'false','APPROVAL_SMS_ENABLED':'false'}
  config=json.dumps({'rootDir':'.','testEnvironment':'node','transform':{'^.+\\.ts$':['ts-jest',{'tsconfig':{'isolatedModules':True}}]}})
  cmd=['docker','exec','-i','-w',appdir]
  for k,v in envs.items():cmd+=['-e',k+'='+v]
  cmd += [cid,'./node_modules/.bin/jest','--config',config,'src/database/task16-shared-standard.http.pg.spec.ts','--runInBand','--testTimeout=180000','-t','rejects a project source gap']
  attempt=0
  data_dir='/tmp/pgdata'
  while True:
   test=subprocess.run(cmd,stdout=subprocess.PIPE,stderr=subprocess.PIPE,timeout=330,env=ENV)
   output=(test.stdout+test.stderr).decode('utf8','replace')
   fixed=sorted(set(re.findall(r'TASK398_[A-Z_]+ (?:\{[^\n]{0,500}\}|[A-Z_]+)',output)))
   states=sorted(set(re.findall(r'(?:SQLSTATE|code:)\s*["\']?([0-9A-Z]{5})',output)))
   lines=sorted(set(re.findall(r'task16-shared-standard\.http\.pg\.spec\.ts:(\d+):\d+',output)))
   result['voucherHttp']={'status':'PASSED' if test.returncode==0 else 'FAILED','sqlstates':states,'fixedMarkers':fixed[:10],'assertionLines':lines,
    'permissionDenied':bool(re.search('permission denied|42501',output,re.I)),
    'moduleMissing':bool(re.search('Cannot find module',output)),
    'testTimeout':bool(re.search('Exceeded timeout',output)),
    'assertionFailed':bool(re.search('expect\(',output))}
   if test.returncode==0 or os.environ.get('JG427_DEBUG_RETRY')!='1':break
   print(json.dumps({'stage':'VOUCHER_HTTP_TEST','result':result['voucherHttp']}),flush=True)
   if input().strip()!='retry':break
   attempt+=1
   ex(['/usr/lib/postgresql/16/bin/pg_ctl','-D',data_dir,'-m','fast','stop'],timeout=60)
   data_dir='/tmp/pg-retry-'+str(attempt)
   ex(['cp','-a','/tmp/fixture-checkpoint',data_dir],timeout=120)
   ex(['/usr/lib/postgresql/16/bin/pg_ctl','-D',data_dir,'-l','/tmp/retry-log-'+str(attempt),'-o','-c listen_addresses=127.0.0.1 -c unix_socket_directories=/tmp -c ssl=on -c port=55432','start'],timeout=120)
   storage='/tmp/voucher-storage-'+str(attempt)
   ex(['mkdir','-m','700',storage])
   cmd[next(i for i,value in enumerate(cmd) if value.startswith('FILE_STORAGE_ROOT='))]='FILE_STORAGE_ROOT='+storage
'''
source = source[:start] + block + source[end:]
exec(compile(source, "isolated-voucher-rehearsal", "exec"))
