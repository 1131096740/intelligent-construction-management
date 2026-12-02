'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const { final } = require('../common/multi-witness.cjs');
const cases = require('../pol115/cases.json');
const [prepared, sha, output, scope] = process.argv.slice(2);
const hash = value => createHash('sha256').update(value).digest('hex');
const source = require(path.join(prepared, 'source.json'));
const voucher = source.mode === 'voucher-354';
const paymentRefund = voucher || source.mode === 'payment-refund-353';
const company = paymentRefund || source.mode === 'company-history-352';
const signed = company || source.mode === 'signed-settlement-350';
const precision = signed || source.mode === 'expense-witness-349';
const witness = require('../expense-witness-346-profile.cjs');
const history = require('../historical-expense-335-profile.cjs');
const profile = voucher ? require('../voucher-354-profile.cjs') : paymentRefund ? require('../payment-refund-353-profile.cjs') : company ? require('../company-history-352-profile.cjs') : signed ? require('../signed-settlement-350-profile.cjs')
  : precision ? require('../expense-witness-349-profile.cjs')
  : source.mode === witness.mode ? witness : require('../expense-witness-345-profile.cjs');
if (signed && !company) assert.notEqual(process.env.GITHUB_ACTIONS, 'true', 'EXPENSE_WITNESS_350_LOCAL_ONLY');
if (precision) assert.equal(scope, '--issue417-history-expense', 'EXPENSE_WITNESS_' + profile.count + '_SCOPE');
assert.equal(source.sourceSha, sha);
profile.assertSource(source, voucher ? source.sourceSha : final);
const api = path.join(prepared, 'prepared/context/workspace/services/api');
if (signed) require('../bank/migration-inputs-346.cjs')(api, source, profile);
else if (precision) profile.assertRuntimeBaseline(require(path.join(api, 'prisma/migration-baseline.cjs')));

const file = 'src/expense-claim/expense-claim-entry.http.pg.spec.ts';
const helper = 'src/database/pol115-owned-334.test-support.ts';
const original = fs.readFileSync(path.join(api, file), 'utf8');
const helperBytes = fs.readFileSync(path.join(__dirname, '../pol115', path.basename(helper)));
const recipe = cases.pol115.find(item => item.file === file);
assert.equal(hash(original), recipe.candidateSha256);
assert.equal(hash(helperBytes), '1d8463a0aae92d9dd696eda63c56482e455f271ac90f5f028c94b4e8f2ad7526');
const before = 'url.pathname !== "/jiangkong_pol115_entry_test"';
assert.equal(original.split(before).length, 2);
const adapted = 'import { isPol115Owned334 } from "../database/pol115-owned-334.test-support";\n' +
  original.replace(before, '(' + before + ' && !isPol115Owned334(url, "pol115-main"))');
for (const [name, contents] of [[file, adapted], [helper, helperBytes]]) {
  const staged = path.join(output, 'fixtures', name);
  fs.mkdirSync(path.dirname(staged), { recursive: true });
  fs.writeFileSync(staged, contents, { flag: 'wx' });
  if (profile.count >= 346) fs.chmodSync(staged, 0o644);
}
execFileSync(process.execPath, [path.join(__dirname, '../stage-historical-takeover-333.cjs'), output, 'historical-settlement-334']);
execFileSync('git', ['apply', '--unidiff-zero', path.join(__dirname, 'installer.patch')], { cwd: output });
const installer = path.join(output, 'installer.cjs');
assert.equal(hash(fs.readFileSync(installer)), witness.installerSha256);
if (precision) {
  execFileSync('git', ['apply', '--unidiff-zero', path.join(__dirname, 'installer-349.patch')], { cwd: output });
  const race = 'historical-expense-335-race.cjs';
  const staged = path.join(output, race);
  const original = fs.readFileSync(path.join(__dirname, '..', race));
  assert.equal(hash(original), history.raceSha256);
  fs.writeFileSync(staged, original, { flag: 'wx' });
  execFileSync('git', ['apply', '--unidiff-zero', path.join(__dirname, 'issue417-race-349.patch')], { cwd: output });
  assert.equal(hash(fs.readFileSync(staged)), history.race349Sha256);
  if (signed) {
    assert.equal(hash(fs.readFileSync(installer)), require('../expense-witness-349-profile.cjs').installerSha256);
    execFileSync('git', ['apply', '--unidiff-zero', path.join(__dirname, 'installer-350.patch')], { cwd: output });
    execFileSync('git', ['apply', '--unidiff-zero', path.join(__dirname, 'issue417-race-350.patch')], { cwd: output });
    assert.equal(hash(fs.readFileSync(staged)), history.race350Sha256);
    assert.equal(hash(fs.readFileSync(path.join(api, history.issue417Spec))), history.issue417SpecSha256);
    if (company) {
      execFileSync('git', ['apply', '--unidiff-zero', path.join(__dirname, 'installer-352.patch')], { cwd: output });
      execFileSync('git', ['apply', '--unidiff-zero', path.join(__dirname, 'issue417-race-352.patch')], { cwd: output });
      assert.equal(hash(fs.readFileSync(staged)), '590937ecb3d37f7014507872470053b5b80c16dc4eb1e8be5d149565fb024a6b');
      if(paymentRefund) {
        execFileSync('git', ['apply', '--unidiff-zero', path.join(__dirname, 'installer-353.patch')], { cwd: output });
        execFileSync('git', ['apply', '--unidiff-zero', path.join(__dirname, 'issue417-race-353.patch')], { cwd: output });
        assert.equal(hash(fs.readFileSync(staged)), '134dda7757179187cc25c9c0a6cf51ecdcef38affbdb1b2377c4b6db7cee1d0d');
      }
    }
  }
  fs.chmodSync(staged, 0o644);
}
if (voucher) {
  assert.equal(hash(fs.readFileSync(installer)),require('../payment-refund-353-profile.cjs').installerSha256);
  const candidate=path.join(output,'candidate');
  execFileSync('python3',[path.join(__dirname,'../stage-payment-execution.py'),
    path.join(__dirname,'../../../task12-install-290/payment'),path.join(__dirname,'../common'),candidate,'--voucher-354']);
  fs.copyFileSync(path.join(candidate,'installer.cjs'),installer);
  const race=path.join(output,'historical-expense-335-race.cjs');
  let text=fs.readFileSync(race,'utf8');
  const before='[335, 346, 349, 350, 352, 353]';
  assert.equal(text.split(before).length,2,'ISSUE417_354_RACE_ANCHOR');
  text=text.replace(before,'[335, 346, 349, 350, 352, 353, 354]');
  assert.equal(hash(text),'735304b49843fcd0b41e1ce5a8e15b037a7f5e20d1f07118b36946645bbcb2ae');
  fs.writeFileSync(race,text);
}
const installerSha256 = hash(fs.readFileSync(installer));
if (precision) assert.equal(installerSha256, profile.installerSha256);
if (profile.count >= 346) fs.chmodSync(installer, 0o644);
const input = { sourceSha: sha, sourceTree: source.sourceTree, ledgerSha256: source.ledgerSha256, installerSha256,
  fixtures: { [file]: hash(adapted), [helper]: hash(helperBytes) },
  recipe: { registered: recipe.reported, namesSha256: recipe.namesSha256 },
  ...(signed ? { issue417: { specSha256: history.issue417SpecSha256, raceSha256: voucher ? '735304b49843fcd0b41e1ce5a8e15b037a7f5e20d1f07118b36946645bbcb2ae' : paymentRefund ? '134dda7757179187cc25c9c0a6cf51ecdcef38affbdb1b2377c4b6db7cee1d0d' : company ? '590937ecb3d37f7014507872470053b5b80c16dc4eb1e8be5d149565fb024a6b' : history.race350Sha256 } } : {}) };
const inputFile = path.join(output, 'expense-witness-inputs.json');
fs.writeFileSync(inputFile, JSON.stringify(input) + '\n', { flag: 'wx' });
if (profile.count >= 346) fs.chmodSync(inputFile, 0o644);
process.stdout.write(JSON.stringify({ status: 'EXPENSE_WITNESS_' + profile.count + '_HOST_READY', ...input }) + '\n');
