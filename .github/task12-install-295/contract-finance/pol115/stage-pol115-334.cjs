'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { execFileSync } = require('node:child_process');
const cases = require('./cases.json');
const { pol115Scope } = require('./verify-pol115-jest.cjs');
const historical = require('../historical-settlement-334-profile.cjs');
const { final } = require('../common/multi-witness.cjs');

const [prepared, candidateSha, scope, output] = process.argv.slice(2);
assert.equal(process.argv.length, 6);
const selected = pol115Scope(cases, scope);
assert.match(candidateSha, /^[a-f0-9]{40}$/u);
const source = require(path.join(prepared, 'source.json'));
assert.equal(source.sourceSha, candidateSha);
const voucher=source.mode === 'voucher-354';
const paymentRefund = voucher || source.mode === 'payment-refund-353';
const company = paymentRefund || source.mode === 'company-history-352';
const precision = company || source.mode === 'expense-witness-349';
const expenseWitness = precision || source.mode === 'expense-witness-346' ? require('../expense-witness-346-profile.cjs') : null;
const profile = voucher ? require('../voucher-354-profile.cjs') : paymentRefund ? require('../payment-refund-353-profile.cjs') : company ? require('../company-history-352-profile.cjs') : precision ? require('../expense-witness-349-profile.cjs') : expenseWitness ?? historical;
profile.assertSource(source, voucher ? candidateSha : final);

const workspace = path.join(prepared, 'prepared/context/workspace');
const api = path.join(workspace, 'services/api');
const { coveredGroups } = require(path.join(api, 'prisma/database-dynamic-gate-manifest.json'));
const { BATCH_FILES, POL113_POL115_GROUP } = require(path.join(api, 'prisma/pol113-pol115-shards.cjs'));
const group = coveredGroups.find(entry => entry.id === POL113_POL115_GROUP);
assert.equal(group.pendingTests, 191);
const registered = new Map(group.testFiles.map(({ path: file, pendingTests }) => [file, pendingTests]));
const batch = scope === 'spot' ? 'spot' : 'pol115';
assert.deepEqual(cases[batch].map(({ file }) => file), BATCH_FILES[batch]);

const hash = bytes => createHash('sha256').update(bytes).digest('hex');
function read(file) {
  assert.ok(fs.lstatSync(file).isFile(), file);
  return fs.readFileSync(file);
}
function write(relative, bytes) {
  assert.match(relative, /^src\/(?:[a-z0-9.-]+\/)*[a-z0-9.-]+$/u);
  const target = path.join(output, 'fixtures', relative);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, bytes, { flag: 'wx', mode: 0o644 });
  if (expenseWitness) fs.chmodSync(target, 0o644);
}
function once(text, before, after) {
  assert.equal(text.split(before).length, 2, before);
  return text.replace(before, after);
}

const support = 'src/database/pol115-owned-334.test-support.ts';
const helper = read(path.join(__dirname, path.basename(support)));
write(support, helper);
const fixtureHashes = { [support]: hash(helper) };
const browserSpecs = new Set([
  'expense-claim-entry.http.pg.spec.ts', 'fund-execution-entry.http.pg.spec.ts',
  'operating-takeover-entry.http.pg.spec.ts', 'spot-procurement-entry.http.pg.spec.ts'
]);
for (const row of selected) {
  const { file, declared, reported, skipped, candidateSha256 } = row;
  assert.equal(declared, registered.get('services/api/' + file));
  assert.equal(reported - declared, file.startsWith('src/expense-claim/') ? 2 : 0);
  assert.equal(skipped.length, scope === 'spot' ? 1 : 0);
  const original = read(path.join(api, file));
  assert.equal(hash(original), company && row.candidateSha256352 ? row.candidateSha256352 : candidateSha256, file);
  const name = path.basename(file);
  const namespace = path.dirname(file) === 'src/database' ? '.' : '../database';
  const imports = browserSpecs.has(name)
    ? 'isPol115Owned334, pol115BrowserExitError, pol115BrowserSpawnError' : 'isPol115Owned334';
  const importLine = `import { ${imports} } from "${namespace}/pol115-owned-334.test-support";\n`;
  const owned = `isPol115Owned334(url, "${scope}")`;
  let adapted = importLine + original.toString('utf8');
  if (scope === 'spot') {
    adapted = once(adapted, 'url.pathname !== expectedDatabase ||',
      `(url.pathname !== expectedDatabase && (registeredFixture || !${owned})) ||`);
    if (company) {
      adapted = once(adapted, 'import "reflect-metadata";',
        'import { ProjectService } from "../project/project.service";\nimport "reflect-metadata";');
      adapted = once(adapted, '  function expectHttpStatus<', [
        '  async function historicalQuota(projectId: string, session: Session, input: { idempotencyKey: string; amountCents: string; reason: string; attachmentFileId: string }) {',
        '    const retired = await json(`/projects/${projectId}/financing-quotas`, session, "POST", input);',
        '    expect(retired).toMatchObject({ status: 410, body: { code: "OLD_WRITE_ENTRY_RETIRED" } });',
        '    expect(await app.get(PrismaService).projectFinancingQuota.count({ where: { requestIdempotencyKey: input.idempotencyKey } })).toBe(0);',
        '    return app.get(ProjectService).requestProjectFinancingQuota(projectId, (session.user as { id: string }).id, input);',
        '  }',
        '',
        '  function expectHttpStatus<'
      ].join('\n'));
      adapted = once(adapted,
        'expectHttpStatus(`${label}垫资申请`, await json(`/projects/${projectId}/financing-quotas`, executor, "POST", { idempotencyKey: randomUUID(), amountCents: "100000", reason: `${label}测试垫资`, attachmentFileId: quotaFile.id }), 201).body as unknown as { quotaId: string }',
        'await historicalQuota(projectId, executor, { idempotencyKey: randomUUID(), amountCents: "100000", reason: `${label}测试垫资`, attachmentFileId: quotaFile.id })');
      adapted = once(adapted,
        'const quotaRequest = expectHttpStatus("项目垫资申请", await json(`/projects/${projectIds.api}/financing-quotas`, finance, "POST", {',
        'const quotaRequest = { body: await historicalQuota(projectIds.api, finance, {');
      adapted = once(adapted,
        'attachmentFileId: quotaAttachment.id\n    }), 201);',
        'attachmentFileId: quotaAttachment.id\n    }) };');
    }
  } else if (name === 'issue430-notification.pg.spec.ts') {
    adapted = once(adapted, '|| isOwnedIssue430NativeDatabase(url)).toBe(true)',
      `|| isOwnedIssue430NativeDatabase(url) || ${owned}).toBe(true)`);
  } else {
    const selector = 'url.pathname !== "/jiangkong_pol115_entry_test"';
    adapted = once(adapted, selector, `(${selector} && !${owned})`);
  }
  if (browserSpecs.has(name)) {
    const cwd = 'cwd: resolve(__dirname, "../../../../apps/web-admin")';
    adapted = once(adapted, cwd, 'cwd: process.env.JG_POL115_334_WEB_ROOT ?? resolve(__dirname, "../../../../apps/web-admin")');
    adapted = once(adapted, 'child.on("error", reject)',
      'child.on("error", (error) => reject(pol115BrowserSpawnError(error)))');
    const exit = adapted.match(/child\.on\("exit", (?:\(code\)|code) => code === 0 \? done\(\) : reject\(new Error\("[^"\r\n]+"\)\)\)/gu);
    assert.equal(exit?.length, 1, 'POL115_BROWSER_EXIT_HANDLER ' + file);
    adapted = once(adapted, exit[0],
      'child.on("exit", (code, signal) => code === 0 ? done() : reject(pol115BrowserExitError(code, signal)))');
  }
  if (name === 'expense-claim-entry.http.pg.spec.ts') {
    // The historical loan balance belongs to the existing repayment projects.
    // It must not reserve an offset against the independent approval-round case.
    adapted = once(adapted, 'await seedDisbursedLoan(projectId);',
      'await seedDisbursedLoan(browserRepaymentProjectIds.desktop);');
    adapted = once(adapted, [
      '    for (const viewport of ["desktop", "mobile"] as const) {',
      '      browserRepaymentClaimIds[viewport] = (await seedDisbursedLoan(browserRepaymentProjectIds[viewport])).claim.id;',
      '    }'
    ].join('\n'), [
      '    browserRepaymentClaimIds.desktop = claim.id;',
      '    browserRepaymentClaimIds.mobile = (await seedDisbursedLoan(browserRepaymentProjectIds.mobile)).claim.id;'
    ].join('\n'));
  }
  write(file, adapted);
  fixtureHashes[file] = hash(adapted);
}
execFileSync(process.execPath, [path.join(__dirname, '../stage-historical-takeover-333.cjs'), output, historical.mode], { stdio: 'inherit' });
const installer = path.join(output, 'installer.cjs');
if (expenseWitness) {
  execFileSync('git', ['apply', '--unidiff-zero', path.join(__dirname, '../expense-witness/installer.patch')], { cwd: output });
  assert.equal(hash(read(installer)), expenseWitness.installerSha256);
}
if (precision) {
  execFileSync('git', ['apply', '--unidiff-zero', path.join(__dirname, '../expense-witness/installer-349.patch')], { cwd: output });
}
if (company) {
  for (const patch of ['installer-350.patch','installer-352.patch',...(paymentRefund ? ['installer-353.patch'] : [])])
    execFileSync('git', ['apply', '--unidiff-zero', path.join(__dirname, '../expense-witness', patch)], { cwd: output });
}
if(voucher) {
  assert.equal(hash(read(installer)), require('../payment-refund-353-profile.cjs').installerSha256);
  fs.copyFileSync(installer, path.join(output, 'installer-historical-353.cjs'), fs.constants.COPYFILE_EXCL);
  const historicalDir=path.join(output,'historical292');
  fs.mkdirSync(historicalDir);
  const originals={
    'install-only292.cjs':'9e344b9bba5ae58ade70802c6efcca06a74adda6cc5823e8218bfa5b8b88bf47',
    'checkout.cjs':'f2d0a14b13be0ba829c31f342b493f934ffae483f92ac77a8c47b42d10c8362e',
    'successor.cjs':'939c2fdc239dc50cf8a64dd79c6d64a84f767df9c9ce9edeb2928d4a88da9b5e',
    'scope.json':'db3dded107e3c454c9fc2bda5ff3acaf6ff90a15bddfa5c475ef1d2484b7df0a',
    'tree-proof.json':'7bf3d26c2c5c8f20256e8d1482376ef83db81d20df2523bcb9a9949ff352f8f8'
  };
  for(const [name,digest] of Object.entries(originals)) {
    const bytes=read(path.join(__dirname,'../common',name));
    assert.equal(hash(bytes),digest);
    const value=name==='install-only292.cjs'
      ? once(once(bytes.toString('utf8'),"const predecessor = path.join(prefix,'product');","const predecessor = path.join(prefix,'product291');"),"verifySql(path.join(prefix,'successor.sql'));","verifySql(path.join(prefix,'historical-successor.sql'));")
      : bytes;
    fs.writeFileSync(path.join(historicalDir,name),value,{flag:'wx',mode:0o644});
  }
  fs.copyFileSync(installer,path.join(historicalDir,'installer.cjs'),fs.constants.COPYFILE_EXCL);
  const candidate=path.join(output,'candidate354');
  execFileSync('python3',[path.join(__dirname,'../stage-payment-execution.py'),path.join(__dirname,'../../../task12-install-290/payment'),path.join(__dirname,'../common'),candidate,'--voucher-354']);
  const scope292=JSON.parse(read(path.join(candidate,'candidate-292-scope.json')));
  const candidate292=source.ledger.slice(0,292);
  profile.assertPrefix(292,candidate292);
  assert.equal(scope292.prefixCount,291);
  assert.equal(scope292.prefixLedgerSha256,hash(JSON.stringify(candidate292.slice(0,291))));
  assert.deepEqual(scope292.terminal,candidate292[291]);
  assert.equal(scope292.expectedLedgerSha256,hash(JSON.stringify(candidate292)));
  assert.equal(hash(read(path.join(candidate,'candidate-292.sql'))),candidate292[291].sha256);
  const originalInstaller=read(path.join(candidate,'installer.cjs'));
  assert.equal(hash(originalInstaller),profile.installerSha256);
  let laneInstaller=originalInstaller.toString('utf8');
  laneInstaller=once(laneInstaller,
    "    && scope.prefixLedgerSha256===ordinaryApprovalRelease.ledgerSha256,'INSTALL_ONLY_292_ARGUMENTS');",
    "    && hash(JSON.stringify(require('/qualification/contract-finance-source.json').ledger.slice(0,291)))===ordinaryApprovalRelease.ledgerSha256,'INSTALL_ONLY_292_ARGUMENTS');");
  laneInstaller=once(laneInstaller,
    "      const expected=successor.expectedLedger(ledger);\n      fs.copyFileSync('/qualification/successor.sql',successor.stage(folder));",
    "      const expected=ledger.slice(0,292);\n      require('./voucher-354-profile.cjs').assertPrefix(292,expected);\n      const candidateFile=path.join(product,'migrations',expected[291].name,'migration.sql');\n      need(capture(candidateFile).sha256===expected[291].sha256,'INSTALL_ONLY_292_CANDIDATE_SOURCE');\n      fs.copyFileSync(candidateFile,successor.stage(folder));");
  const named=read(path.join(__dirname,'../../named-pol113-pol114/named295-tail.cjs'));
  assert.equal(hash(named),'f64aca03bb804428c959bdaa93210f983aa3f3536aac0f64a5ed0d7683575c55');
  const namedText=named.toString('utf8');
  const start='    checkPrivateAcl=async()=>{', end='    await checkPrivateAcl();';
  assert.equal(namedText.split(start).length,2);
  assert.equal(namedText.split(end).length,2);
  const acl=namedText.slice(namedText.indexOf(start),namedText.indexOf(end));
  const aclCheck=acl.replace(start,'    const checkPrivateAcl=async()=>{')+'    await checkPrivateAcl();\n';
  laneInstaller=once(laneInstaller,"      const balance=await jsonSql(successor.catalogSql);\n      need(successor.exactCatalog(balance)",aclCheck+"      const balance=await jsonSql(successor.catalogSql);\n      need(successor.exactCatalog(balance)");
  laneInstaller=once(laneInstaller,"        const balance=await jsonSql(successor.catalogSql);\n        if(restore)",aclCheck+"        const balance=await jsonSql(successor.catalogSql);\n        if(restore)");
  fs.writeFileSync(installer,laneInstaller);
}
const installerPin=voucher?'596c7113f3ab83a46bba994e66e06e9344c4b7546eac546275e70739bf7baaaa':profile.installerSha256;
assert.equal(hash(read(installer)),installerPin);
if (expenseWitness) fs.chmodSync(installer, 0o644);
const receipt = { sourceSha: candidateSha, sourceTree: source.sourceTree, scope, ledgerSha256: source.ledgerSha256,
  installerSha256: installerPin, fixtureSha256: fixtureHashes,
  declared: selected.reduce((sum, row) => sum + row.declared, 0),
  currentCases: selected.reduce((sum, row) => sum + row.reported, 0) };
const inputFile = path.join(output, 'pol115-334-inputs.json');
fs.writeFileSync(inputFile, JSON.stringify(receipt) + '\n', { flag: 'wx', mode: 0o644 });
if (expenseWitness) fs.chmodSync(inputFile, 0o644);
console.log(JSON.stringify({ status: 'POL115_' + source.migrationCount + '_HOST_READY', ...receipt }));
