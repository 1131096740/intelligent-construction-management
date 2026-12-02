from pathlib import Path
import hashlib
import json
import os
import shutil
import subprocess
import sys


def bind_pfq_354(out):
    from stage_voucher_recovery import bind_recovery

    # The pinned PFQ material owns its original 114/115 fixtures, their
    # migration/resolve operations and the business callback. The candidate
    # owns the single database, its administrator, and the 197→354 installation.
    donor = (out/'installer.cjs').read_text()
    installer = bind_recovery((out/'candidate/installer.cjs').read_text())

    def section(start, end):
        head = donor.index(start)
        return donor[head:donor.index(end, head + len(start))]

    def replace(text, old, new):
        if text.count(old) != 1:
            raise SystemExit('PFQ_354_CANDIDATE_ANCHOR: ' + old[:80])
        return text.replace(old, new, 1)

    def before(anchor, material):
        nonlocal installer
        installer = replace(installer, anchor, material + anchor)

    before('async function migrateNativeTask16(', section('const pfqRecoveryModule=', 'async function migrateNativeTask16('))
    before('   ...(historicalNegative||historicalValid?[109,110]:[]),',
           '   ...(plan.recoveryProfile?[114,115]:[]),...(plan.pfqPositive?[plan.pfqPositive.prefix]:[]),\n')
    before('  const plan = {runId, database, historical,', section('  const pfqMode=', '  const plan = {'))
    before('    ...(profileUpgrade?{profileUpgrade:receipt,profileSchema:schema.bytes}:{})};',
           section('    ...(pfqPositiveModes.includes(pfqMode)', '    ...(profileUpgrade?'))
    original_log = section('    const observePfqFailure = plan.recoveryProfile ?', '    const installed=await installHistory(')
    before('    const history = await installHistory(', original_log.replace('const observePfqFailure =', 'plan.observePfqFailure ='))
    before('    ...(allowFailure && {scopePermissionDenied:', '    ...(allowFailure ? {stderr:result.stderr??""} : {}),\n')

    preparation = section(' let retainedIdentity;', ' const profileIdentity=plan.profileUpgrade?')
    preparation = replace(preparation, 'retained && await retained.recover({', """plan.recoveryProfile &&
   await fromHistory('./task16-backup-acl-baseline.cjs').runVoucherShardRecovery('pfq',{""")
    preparation = preparation.replace('observePfqFailure', 'plan.observePfqFailure')
    preparation = replace(preparation, '  receipt.pfqRecovery=recovery.receipt;',
                          "  plan.shardRecovery=recovery;plan.shardRecoveryLane='pfq';\n  receipt.pfqRecovery=recovery.receipt;")
    before(' const profileIdentity=plan.profileUpgrade?', preparation)
    before('   if(receipt?.retainedPayment)need(equal(prefixIdentity,receipt.retainedPayment.identity)',
           "   if(retainedIdentity)need(equal(prefixIdentity,retainedIdentity),'PFQ_HISTORY_IDENTITY');\n")
    before('          if (count>=334) { if(candidate354',
           """          if ([334,346,349,350,352,353,354].includes(count)) {
            const seen=plan.shardRecovery ? plan.shardRecoveryObserved.get(count)
              : {count:current.ledger.length,sha256:hash(JSON.stringify(current.ledger))};
            receipt['pfqObserved'+count]={rows:seen.count,sha256:seen.sha256};
          }
""")
    installer = replace(installer, 'count:334,ledgerSha256:signed.ledgerSha256,sameIdentity:true,sourceTree,tails:tails.slice(0,39)',
                        'count:334,ledgerSha256:signed.ledgerSha256,observedLedgerSha256:receipt.pfqObserved334.sha256,sameIdentity:true,sourceTree,tails:tails.slice(0,39)')
    app_gate = section("    if(pfqMode==='--pfq-app-289-local'){", '    if (consume) {')
    before('    if (consume) {\n      let active = true;', app_gate.replace('migrationLedgerMatches(', 'equal('))
    installer += '\n' + section('async function withPfq(', 'module.exports.voucher354CashMatches')
    (out/'installer.cjs').write_text(installer)

    spec_path = out/'project-financing-quota-concurrency.owned282.spec.ts'
    spec = spec_path.read_text()
    old_hash = hashlib.sha256(spec.encode()).hexdigest()
    spec = replace(spec, 'identity.ownerOid !== "10"', 'identity.ownerOid === "10" || !/^[1-9][0-9]{0,9}$/u.test(identity.ownerOid)')
    spec_path.write_text(spec)
    app_path = out/'task12-pfq-app.cjs'
    app = replace(app_path.read_text(), old_hash, hashlib.sha256(spec.encode()).hexdigest())
    app = replace(app, 'current_user::regrole::oid=10', 'current_user::regrole::oid=d.datdba')
    app = replace(app, 'd.datdba=10', 'd.datdba<>10')
    app = replace(app, 'observed.systemIdentifier===receipt.databaseIdentity.systemIdentifier',
                  'observed.ownerOid===receipt.databaseIdentity.ownerOid&&observed.systemIdentifier===receipt.databaseIdentity.systemIdentifier')
    app_path.write_text(app)


mode = sys.argv[5] if len(sys.argv) == 6 else None
if mode == '--voucher-354':
    historical, archive, common, output = sys.argv[1:5]
    subprocess.run([sys.executable, __file__, historical, archive, common, output, '--payment-refund-353'], check=True)
    out=Path(output)
    subprocess.run([sys.executable, str(Path(__file__).parent/'stage-payment-execution.py'),
                    str(Path(archive)/'payment'), common, str(out/'candidate'), '--voucher-354'], check=True)
    subprocess.run(['git','apply','--unidiff-zero',str((Path(__file__).parent/'pfq-354.patch').resolve())],cwd=out,check=True)
    if hashlib.sha256((out/'installer.cjs').read_bytes()).hexdigest() != '3637379e6a57cda0934e80ce19e726ed0aa2502cdd5a84ab10328cc4d65912d1':
        raise SystemExit('PFQ_354_ORIGINAL_INSTALLER_PREIMAGE')
    bind_pfq_354(out)
    if hashlib.sha256((out/'installer.cjs').read_bytes()).hexdigest() != '913afe5cbe6236689170c94dd2d0b0a6aada0752a312bf5b842011571f9f2cad':
        raise SystemExit('PFQ_354_INSTALLER_POSTIMAGE')
    entry=out/'entry.cjs'; text=entry.read_text()
    for before,after in [
      ("'--payment-refund-353':353}[requestedMode]", "'--payment-refund-353':353,'--voucher-354':354}[requestedMode]"),
      ("const paymentRefund=count===353?require('./payment-refund-353-profile.cjs'):undefined;", "const paymentRefund=count===354?require('./voucher-354-profile.cjs'):count===353?require('./payment-refund-353-profile.cjs'):undefined;"),
      ("if(expenseWitness) expenseWitness.assertSource(source,require('./multi-witness.cjs').final);", "if(expenseWitness) expenseWitness.assertSource(source,count===354?source.sourceSha:require('./multi-witness.cjs').final);")]:
        if text.count(before)!=1: raise SystemExit('PFQ_354_ENTRY_PREIMAGE')
        text=text.replace(before,after,1)
    entry.write_text(text)
    for file in out.rglob('*'):
        if file.is_file(): file.chmod(0o644)
    raise SystemExit(0)
if len(sys.argv) not in (5, 6) or mode not in (None, '--historical-settlement-334', '--expense-witness-346', '--expense-witness-349', '--signed-settlement-350', '--company-history-352', '--payment-refund-353'):
    raise SystemExit('PFQ_STAGING_MODE')
if mode == '--signed-settlement-350' and os.getenv('GITHUB_ACTIONS') == 'true':
    raise SystemExit('PFQ_350_LOCAL_ONLY')
historical, archive, common, out = map(Path,sys.argv[1:5])
plan=Path(__file__).parent
pins=json.loads((archive/'profile.json').read_text())['pfqAssembly']
old=historical/'pfq'
out.mkdir()
sha=lambda path:hashlib.sha256(path.read_bytes()).hexdigest()
def patch(target, delta):
    subprocess.run(['patch','--batch','--forward','--fuzz=0','--silent',str(target),str(delta)],check=True)

for name in ('entry.cjs','installer.cjs','task12-pfq-positive-fixtures.json','task12-pfq-recovery.cjs',
             'task12-pfq-recovery.json','task12-pfq-app.cjs','task12-pfq-jest-wire.cjs',
             'project-financing-quota-concurrency.owned282.spec.ts'):
    shutil.copyfile(old/name,out/name)
    if name in pins:
        pin=pins[name]
        delta=archive/('pfq-'+Path(name).stem+'.patch')
        if sha(out/name)!=pin['baseSha256'] or sha(delta)!=pin['patchSha256']:
            raise SystemExit('PFQ_290_ARCHIVE_PREIMAGE')
        patch(out/name,delta)
        if sha(out/name)!=pin['resultSha256']:
            raise SystemExit('PFQ_290_ARCHIVE_POSTIMAGE')
entry=out/'entry.cjs'
text=entry.read_text()
entry.write_text(text.replace('withOutside289Pfq','withPfq295')
    .replace('ORIGINAL_PFQ_EXACT_290','ORIGINAL_PFQ_EXACT_295')
    .replace('installOnly290?.count,290','installOnly295?.count,295')
    .replace('a1be083076018686dd8afba68c44ff9c75502014','67644d9465a0ab4ee80ede099139d9c129d66f14')
    .replace('{count:290,exactB7:true}','{count:295,exactB7:true}')
    .replace('at(-1).size,289','at(-1).size,295')
    .replace('schemaVersion:1,purpose','schemaVersion:1,sourceSha:require(\'./contract-finance-source.json\').sourceSha,purpose')
    .replace('  assert.equal(receipt.business,','  assert.equal(receipt.combinedAfterBusiness?.exactB7,true);\n  assert.equal(receipt.business,'))
installer=out/'installer.cjs'
shutil.copyfile(common/'installer.cjs',installer)
if sha(installer)!='5f6e2959275504ff409928e6cab08e9cffabacc8dd22e484399db3b3671056d0':
    raise SystemExit('PFQ_COMBINED_INSTALLER_PREIMAGE')
subprocess.run(['git','apply','--unidiff-zero','-p0',str((plan/'pfq-installer-295.patch').resolve())],cwd=out,check=True)
if sha(installer)!='c2dbd11c7861f6c7cfac5dd47362a19b879e95f94ebe60197a0663696b029691':
    raise SystemExit('PFQ_COMBINED_INSTALLER_POSTIMAGE')
patch(entry,plan/'pfq-entry-modes.patch')
if len(sys.argv) == 6:
    if sha(entry) != '424ab1d10b2803ad70ac2fdcc201af97ae6e91ad060f70e2197ca988b52ba628':
        raise SystemExit('PFQ_334_ENTRY_PREIMAGE')
    subprocess.run(['git','apply','--unidiff-zero',str((plan/'pfq-installer-334.patch').resolve())],cwd=out,check=True)
    patch(entry,plan/'pfq-entry-334.patch')
    if sha(installer) != 'f58e1b29b35bbfb869676f83e9f24b1b6081e8050b6c787c4e5aa9432aa61430':
        raise SystemExit('PFQ_334_INSTALLER_POSTIMAGE')
    if sha(entry) != '5b34c78754a353d92dd23dea6680e7b548193fa1054e9b8e95b15487f1bcf1ce':
        raise SystemExit('PFQ_334_ENTRY_POSTIMAGE')
if mode in ('--expense-witness-346', '--expense-witness-349', '--signed-settlement-350', '--company-history-352', '--payment-refund-353'):
    subprocess.run(['patch','--batch','--forward','--fuzz=0','--silent','-p1','-i',str((plan/'pfq-346.patch').resolve())],
                   cwd=out,check=True)
    if sha(installer) != '7c295260e5db55cef1552f13ee3eacc8f385bdedc12f1b1d20ccfaabd461ded4':
        raise SystemExit('PFQ_346_INSTALLER_POSTIMAGE')
    if sha(entry) != '2f851fbabd0d61c95df4833f81944ee80b29a4e1b343ff13c2fb1becd279081e':
        raise SystemExit('PFQ_346_ENTRY_POSTIMAGE')
if mode in ('--expense-witness-349', '--signed-settlement-350', '--company-history-352', '--payment-refund-353'):
    # The shared precision catalog witnesses operate on PFQ's qualified migration ledger.
    # The physical ledger also keeps the original rollback row in recovery lanes.
    subprocess.run(['git','apply','--unidiff-zero',str((plan/'pfq-349.patch').resolve())],cwd=out,check=True)
    if sha(installer) != '2f58de1eb12d4dcc3874bb42a990f0a600b7c637cdccff99d41f7e745f1970c8':
        raise SystemExit('PFQ_349_INSTALLER_POSTIMAGE')
    if sha(entry) != '96f2ebddc9cc67ba262e6d86ccbe42f578551826cc565b7c5e436be7dc88438f':
        raise SystemExit('PFQ_349_ENTRY_POSTIMAGE')
if mode in ('--signed-settlement-350','--company-history-352', '--payment-refund-353'):
    subprocess.run(['git','apply','--unidiff-zero',str((plan/'pfq-350.patch').resolve())],cwd=out,check=True)
    if sha(installer) != 'df168a40a98e490b778f7b8be6c31bfa77ecfe09f777cc0d1e977f0c2317cbba':
        raise SystemExit('PFQ_350_INSTALLER_POSTIMAGE')
    if sha(entry) != 'ccfa5bc7ed938c76b0cfe5171abe5175debf777e96b1f8e4230e2b9bd758f4c6':
        raise SystemExit('PFQ_350_ENTRY_POSTIMAGE')
if mode in ('--company-history-352','--payment-refund-353'):
    subprocess.run(['git','apply','--unidiff-zero',str((plan/'pfq-352.patch').resolve())],cwd=out,check=True)
    if sha(installer) != '6b20ed0df0dd539753095e95cd0d25e1e211ee95bea27ba93fbf2dfbf470f726':
        raise SystemExit('PFQ_352_INSTALLER_POSTIMAGE')
    if sha(entry) != '8f21510cec08a8946fe00e617226a2301c61681df24c39dffdcf366a4065739f':
        raise SystemExit('PFQ_352_ENTRY_POSTIMAGE')
if mode == '--payment-refund-353':
    subprocess.run(['git','apply','--unidiff-zero',str((plan/'pfq-353.patch').resolve())],cwd=out,check=True)
    if sha(installer) != '5a7cea2a9a8cc2cc5f2878e5c0296780be5b4ce60fdb3884e9c8e8276619a35f':
        raise SystemExit('PFQ_353_INSTALLER_POSTIMAGE')
    if sha(entry) != 'a85f3ccb4a6d362fc52152bc478482527a0ae07a5c54e4b6e4e5887efab03470':
        raise SystemExit('PFQ_353_ENTRY_POSTIMAGE')
for file in out.iterdir():
    file.chmod(0o644)
