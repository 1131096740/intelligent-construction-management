'use strict';

const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { readFileSync, realpathSync } = require('node:fs');
const { join, dirname } = require('node:path');
const Module = require('node:module');

// The staged text-direct 352 runner remains the authority for role setup,
// financial witnesses, the original case and post-business cleanup. This
// adapter only inserts a named callback after those role gates have passed.
const stagedSha256 = 'd78b8c17acb67fff45cf9041029181f9d7b92cdca3b29b156235e763f5e655b9';
function replaceOnce(source, before, after) {
  assert.equal(source.split(before).length, 2, 'TASK426_SHARED_CONTEXT_ANCHOR');
  return source.replace(before, after);
}
function buildTask398SharedContext(source) {
  assert.equal(typeof source, 'string');
  assert.equal(createHash('sha256').update(source).digest('hex'), stagedSha256, 'TASK426_SHARED_CONTEXT_SOURCE');
  let output = replaceOnce(source,
    'correctionCatalog,standard290,textDirectReceipt}){',
    'correctionCatalog,standard290,textDirectReceipt,chainCallback}){');
  output = replaceOnce(output,
    'console.log(`TASK398_PRIVATE_PG_LOG_DIR ${privateLogDir}`);',
    'console.error(`TASK398_PRIVATE_PG_LOG_DIR ${privateLogDir}`);');
  output = replaceOnce(output,
    'process.stdout.write(output.replaceAll(password,"[redacted]").replaceAll(secret,"[redacted]"))',
    'process.stderr.write(output.replaceAll(password,"[redacted]").replaceAll(secret,"[redacted]"))');
  const refundProfile = 'require("/qualification/payment-refund-353-profile.cjs")';
  assert.equal(output.split(refundProfile).length, 3, 'TASK426_SHARED_CONTEXT_REFUND_PROFILE');
  output = output.replaceAll(refundProfile,
    'require(path.join(root,".github/task12-install-295/contract-finance/payment-refund-353-profile.cjs"))');
  output = replaceOnce(output,
    'require("/qualification/company-history-352-profile.cjs")',
    'require(path.join(root,".github/task12-install-295/contract-finance/company-history-352-profile.cjs"))');
  output = replaceOnce(output,
    'candidate!=="0a5b607cf912ffbb50237af2608ac8b2a5360c16"',
    '(chainCallback ? candidate!==context.verifiedCandidate : candidate!=="0a5b607cf912ffbb50237af2608ac8b2a5360c16")');
  output = replaceOnce(output,
    '  : [scenario];',
    '  : [chainCallback ? "src/database/task426-sealed-text-direct.http.pg.spec.ts" : scenario];');
  output = replaceOnce(output,
    'async function runTask398Owned282Voucher(context, mode="standard", receipt){',
    'async function runTask398Owned282Voucher(context, mode="standard", receipt, chainCallback){\n if(chainCallback!==undefined&&(mode!=="text-direct-353"||typeof chainCallback!=="function"))throw new Error("TASK426_SHARED_CONTEXT_SCOPE");');
  output = replaceOnce(output,
    'const check=await sql("jiangkong",`SELECT CASE WHEN NOT EXISTS(SELECT FROM pg_catalog.pg_roles r',
    'const roleCheckSql=`SELECT CASE WHEN NOT EXISTS(SELECT FROM pg_catalog.pg_roles r');
  output = replaceOnce(output,
    "THEN 'TASK398_ROLE_CHECK_OK' ELSE 'TASK398_ROLE_CHECK_FAILED' END;`);",
    "THEN 'TASK398_ROLE_CHECK_OK' ELSE 'TASK398_ROLE_CHECK_FAILED' END;`; const check=await sql(\"jiangkong\",roleCheckSql);");
  output = replaceOnce(output,
    'const output=command("pnpm",["--filter","@jiangkong/api","exec","jest","--runInBand",...scenarios,...selection],{env,timeout:300000});',
    `if(chainCallback){
   const exceptionCheck=async expected=>{
    const result=await sql("jg_task01_owner",\`SELECT (has_table_privilege('jg_task01_runtime','public."SignedContractSettlement"','SELECT') = \${expected}
      AND (\${expected} OR NOT has_any_column_privilege('jg_task01_runtime','public."SignedContractSettlement"','SELECT'))
      AND NOT has_table_privilege('jg_task01_runtime','public."SignedContractSettlement"','SELECT WITH GRANT OPTION,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
      AND NOT has_any_column_privilege('jg_task01_runtime','public."SignedContractSettlement"','SELECT WITH GRANT OPTION')
      AND NOT has_any_column_privilege('jg_task01_runtime','public."SignedContractSettlement"','INSERT,UPDATE,REFERENCES'))::text;\`);
    if(result.trim()!=="true")throw Error("TASK426_SIGNED_READ_EXCEPTION_SCOPE");
   };
   const guardSnapshot=async()=>JSON.parse(await sql("jg_task01_owner",\`SELECT jsonb_build_object('count',count(*), 'valid',coalesce(bool_and(t.tgenabled='A' AND NOT t.tgisinternal AND p.proowner=10 AND NOT p.prosecdef),false),
      'fingerprint',md5(coalesce(string_agg(pg_get_triggerdef(t.oid)||p.prosrc||coalesce(p.proacl::text,''),'|' ORDER BY t.tgname),'')))
      FROM pg_trigger t JOIN pg_proc p ON p.oid=t.tgfoid WHERE (t.tgrelid,t.tgname) IN
      (('public."ContractVersion"'::regclass,'jg_task16_runtime_version_read_only'),('public."UserPosition"'::regclass,'jg_task16_runtime_user_position_read_only'),
       ('public."CompanyEntity"'::regclass,'jg_task16_runtime_company_read_only'),('public."HandwrittenSignatureVersion"'::regclass,'jg_task398_signature_read_only'),
       ('public."PaymentExecution"'::regclass,'jg_task16_runtime_voucher_payment_no_update'),('public."FileObject"'::regclass,'jg_task16_runtime_voucher_file_no_update'),
       ('public."FileObject"'::regclass,'jg_task16_runtime_voucher_file_insert'));\`));
   await exceptionCheck(false);
   const before=await guardSnapshot();
   if(before.count!==7||!before.valid)throw Error("TASK426_CHAIN_GUARD_BEFORE");
   const baselineRead=businessReadCheckSql(advanceExcludedReads,current280);
   const readAnchor=" AND has_table_privilege('jg_task01_runtime',c.oid,'SELECT')";
   if(baselineRead.split(readAnchor).length!==2||roleCheckSql.split(baselineRead).length!==2)throw Error("TASK426_CHAIN_BASELINE_ANCHOR");
   const exceptionRead=baselineRead.replace(readAnchor," AND c.relname <> 'SignedContractSettlement'"+readAnchor);
   const exceptionRoleCheckSql=roleCheckSql.replace(baselineRead,exceptionRead);
   await sql("jg_task01_owner",'GRANT SELECT ON public."SignedContractSettlement" TO jg_task01_runtime;');
   try {
    await exceptionCheck(true);
    if(!(await sql("jg_task01_owner",exceptionRoleCheckSql)).includes("TASK398_ROLE_CHECK_OK"))throw Error("TASK426_CHAIN_EXCEPTION_BEFORE");
    const chain=await chainCallback({runtimeUrl:env.DATABASE_URL,observerUrl:env.TASK398_OBSERVER_URL,jwtAccessSecret:env.JWT_ACCESS_SECRET,jwtRefreshSecret:env.JWT_REFRESH_SECRET,operatingWriteSecret:env.OPERATING_LEDGER_DB_WRITE_SECRET});
    if(chain!=="TASK426_PROJECT_CHAIN_PASSED")throw new Error("TASK426_SHARED_CONTEXT_BUSINESS");
    await exceptionCheck(true);
    if(!(await sql("jg_task01_owner",exceptionRoleCheckSql)).includes("TASK398_ROLE_CHECK_OK"))throw Error("TASK426_CHAIN_EXCEPTION_AFTER");
    const after=await guardSnapshot();
    if(JSON.stringify(after)!==JSON.stringify(before))throw Error("TASK426_CHAIN_GUARD_AFTER");
   } finally {
    await sql("jg_task01_owner",'REVOKE SELECT ON public."SignedContractSettlement" FROM jg_task01_runtime;');
    await exceptionCheck(false);
    if(!(await sql("jg_task01_owner",roleCheckSql)).includes("TASK398_ROLE_CHECK_OK"))throw Error("TASK426_CHAIN_BASELINE_RESTORATION");
   }
   textDirectReceipt.projectChainQualification={signedSettlementTableSelectException:true,nonProductionOnly:true,baselineBeforeAndAfter:true,guardBeforeAndAfter:true};
  }
  const output=command("pnpm",["--filter","@jiangkong/api","exec","jest","--runInBand",...scenarios,...selection],{env,timeout:300000});`);
  output = replaceOnce(output,
    'try { catalog=await runBusiness(options,{candidate,short,storage,url,sql,env,current280:true,readPostgresLog,',
    'try { catalog=await runBusiness(options,{candidate,short,storage,url,sql,env,current280:true,readPostgresLog,chainCallback,');
  output = replaceOnce(output,
    '   receipt.refund353GrantsRestored=true;\n  }\n }\n await closeOwned280CashProfile(sql,protectedExec,fences);',
    '   receipt.refund353GrantsRestored=true;\n  }\n  await closeOwned280CashProfile(sql,protectedExec,fences);\n }');
  return output;
}
function loadTask398SharedContext(rootPath, stagedPath) {
  const root = realpathSync(rootPath);
  const textCase = readFileSync(join(root, 'services/api/src/database/task426-sealed-text-direct.http.pg.spec.ts'));
  assert.equal(createHash('sha256').update(textCase).digest('hex'), 'c238fc6996f42ab02dcc053e537e360c2dfa1e9993dd151c9fafd0b3443401e2', 'TASK426_SHARED_CONTEXT_CASE');
  const staged = realpathSync(stagedPath);
  let source = buildTask398SharedContext(readFileSync(staged, 'utf8'));
  const overlays = new Map();
  for (const [name, digest] of [
    ['contract-bank-runtime-fixture.cjs', '594c180e22acc8453dc5ea5f758baa03e95b98047019a676d34db7b505d503b8'],
    ['task398-owned-280-business-read-baseline.json', '88b44411322e857b9c1b3f6a562ca7655d998a41fd15db8449b8e79ae4b309b2']
  ]) {
    const file = realpathSync(join(dirname(staged), name));
    const bytes = readFileSync(file);
    assert.equal(createHash('sha256').update(bytes).digest('hex'), digest, 'TASK426_SHARED_CONTEXT_OVERLAY');
    if (name.endsWith('.json')) overlays.set('./' + name, JSON.parse(bytes));
    else {
      const bankFilename = join(root, 'services/api/prisma', name);
      const bank = new Module(bankFilename, module);
      bank.filename = bankFilename;
      bank.paths = Module._nodeModulePaths(dirname(bankFilename));
      bank._compile(bytes.toString('utf8'), bankFilename);
      overlays.set('./' + name, bank.exports);
    }
  }
  const filename = join(root, 'services/api/prisma/task426-sealed-shared-runtime.cjs');
  const instance = new Module(filename, module);
  instance.filename = filename;
  instance.paths = Module._nodeModulePaths(join(root, 'services/api/prisma'));
  instance.require = function(request) {
    return overlays.has(request) ? overlays.get(request) : Module.prototype.require.call(this, request);
  };
  instance._compile(source, filename);
  return instance.exports.runTask398Owned282Voucher;
}
module.exports = { buildTask398SharedContext, loadTask398SharedContext, stagedSha256 };
