import hashlib
import json
import shutil
import subprocess
import sys
from pathlib import Path

archive, common, stage = map(Path, sys.argv[1:4])
mode_args = sys.argv[4:]
if mode_args == ['--voucher-354']:
    subprocess.run([sys.executable,__file__,str(archive),str(common),str(stage),'--payment-refund-353'],check=True)
    plan=Path(__file__).parent
    subprocess.run([sys.executable,str(plan/'stage-payment-execution.py'),str(archive.parent/'payment'),str(common),str(stage/'candidate'),'--voucher-354'],check=True)
    subprocess.run(['git','apply','--unidiff-zero',str((plan/'expense-354.patch').resolve())],cwd=stage,check=True)
    if hashlib.sha256((stage/'installer.cjs').read_bytes()).hexdigest() != '89977441af391a0fd8a6d68e2151fcf97b6af30c73d1bce7841a1023b062c81a':
        raise SystemExit('EXPENSE_354_INSTALLER_POSTIMAGE')
    # Start from the shared, candidate-bound installation. Keep the original
    # expense seeds, expected failure observer and business callback verbatim.
    sys.dont_write_bytecode = True
    from stage_voucher_recovery import bind_recovery
    original = (stage/'installer.cjs').read_text()
    installer = bind_recovery((stage/'candidate/installer.cjs').read_text())

    def section(start, end):
        if original.count(start) != 1 or original.count(end) != 1:
            raise SystemExit('EXPENSE_354_ORIGINAL_HOOK ' + start)
        return original[original.index(start):original.index(end)]

    def replace_once(before, after):
        global installer
        if installer.count(before) != 1:
            raise SystemExit('EXPENSE_354_INSTALLER_HOOK ' + before)
        installer = installer.replace(before, after, 1)

    marker = 'function isRetainedPaymentNegative('
    replace_once(marker, section('const retainedFinanceValidMaterial=', 'async function migrateNativeTask16(') + marker)
    marker = ' const historicalNegative=isRetainedPaymentNegative(receipt);'
    replace_once(marker, """ const retained=plan.recoveryProfile?require(plan.recoveryProfile.module):undefined;
""" + section(' const valid=receipt.purpose===', ' const ledger=plan.source.witness.profile.ledger,migrations=') + marker)
    replace_once('...(historicalNegative||historicalValid?[109,110]:[])', '...history,...(historicalNegative||historicalValid?[109,110]:[])')
    seed = section(' let retainedIdentity;', ' if(negative){')
    seed = seed.replace('await retained.recover({', "await fromHistory('./task16-backup-acl-baseline.cjs').runVoucherShardRecovery(receipt.lane,{")
    seed = seed.replace('receipt.expenseRecovery=recovery.receipt;', 'plan.shardRecovery=recovery;plan.shardRecoveryLane=receipt.lane;receipt.expenseRecovery=recovery.receipt;')
    seed = seed.replace('observePfqFailure', 'plan.observePfqFailure')
    marker = ' if(historicalNegative){'
    replace_once(marker, seed + marker)
    marker = '   const prefixIdentity=identity(before);'
    replace_once(marker, marker + "\n   if(retainedIdentity)need(equal(prefixIdentity,retainedIdentity),'EXPENSE_HISTORY_IDENTITY');")
    marker = '  receipt.runId = runId;'
    replace_once(marker, section('  const recoveryProfile=receipt.purpose', '  const plan = {runId') + '  plan.recoveryProfile=recoveryProfile;\n' + marker)
    marker = '    const history = await installHistory('
    observer = section('    const observePfqFailure = plan.recoveryProfile', '    const installed=await installHistory(')
    replace_once(marker, observer.replace('const observePfqFailure =', 'plan.observePfqFailure =') + marker)
    replace_once('multiWitnessDiagnostic} = {})', 'multiWitnessDiagnostic, cwd} = {})')
    replace_once("cwd:process.env.JG_RUN_ROOT || '/tmp',", "cwd:cwd ?? (process.env.JG_RUN_ROOT || '/tmp'),")
    replace_once('return {stdout:result.stdout, code:result.status,', "return {stdout:result.stdout, code:result.status,...(allowFailure?{stderr:result.stderr??''}:{}),")
    wrapper = section('const installExpenseWitness =', 'module.exports.voucher354CashMatches =')
    (stage/'installer.cjs').write_text(installer + '\n' + wrapper)
    pins354={'app/entry.cjs':'49d1cc4d8cce33ea47936fc11afff2439079182fabff6b718c7ba470594ce0c4',
      'valid/entry.cjs':'f46bfa301521bc1b2889ba9b784e6d52ca07f88e240c42e8e273e1d4dc2e8f67',
      'recovery/entry.cjs':'cd3208659b6ec817587b0a6ee21966d4607caa4fdf2e60a16d0fa0d24b099af8',
      'app/expense-app.cjs':'e80023b4b0cf62c7cd1b725253985bb3311dc003b836d680345515abf2814bd7',
      'app/receipt/project-expense-receipt-concurrency.spec.ts':'d39af0d3a112f29218727c43a0fad2fbd2394b89b502427521405f4aa7322b81'}
    for name,digest in pins354.items():
        file=stage/name
        if hashlib.sha256(file.read_bytes()).hexdigest()!=digest: raise SystemExit('EXPENSE_354_PREIMAGE '+name)
        text=file.read_text()
        if name.endswith('entry.cjs'):
            anchor="source.mode==='payment-refund-353'?353:"
            if text.count(anchor)!=1: raise SystemExit('EXPENSE_354_COUNT_ANCHOR')
            text=text.replace(anchor,"source.mode==='voucher-354'?354:"+anchor,1)
            anchor='const material=forward?{mode:source.mode,sourceTree:source.sourceTree,'
            if text.count(anchor)!=1: raise SystemExit('EXPENSE_354_SOURCE_ANCHOR')
            text=text.replace(anchor,"const material=forward?{...(count===354?source:{}),mode:source.mode,sourceTree:source.sourceTree,",1)
        if name.endswith('.cjs'):
            anchor='receipt.paymentRefundForward??receipt.companyHistoryForward'
            if text.count(anchor)!=1: raise SystemExit('EXPENSE_354_FORWARD_ANCHOR')
            text=text.replace(anchor,'receipt.voucher354Forward??'+anchor,1)
        if name=='app/expense-app.cjs':
            anchor='assert.equal(state.ownerOid,10);'
            if text.count(anchor)!=1: raise SystemExit('EXPENSE_354_OWNER_ANCHOR')
            text=text.replace(anchor, "assert.equal(String(state.ownerOid),receipt.databaseIdentity.ownerOid);\n  assert.equal(receipt.databaseIdentity.actorOid,receipt.databaseIdentity.ownerOid);",1)
        if name.endswith('.spec.ts'):
            anchor='329, 330, 331, 332, 334, 346, 349, 350, 352, 353'
            if text.count(anchor)!=1: raise SystemExit('EXPENSE_354_FIXTURE_ANCHOR')
            text=text.replace(anchor,anchor+', 354',1)
            anchor='d.datdba = 10 AND current_user::regrole::oid = 10 AND'
            if text.count(anchor)!=1: raise SystemExit('EXPENSE_354_RECEIPT_OWNER')
            text=text.replace(anchor,"d.datdba = current_user::regrole::oid AND d.datdba <> 10 AND\n          system_user = 'scram-sha-256:' || session_user::text AND\n          EXISTS (SELECT 1 FROM pg_roles r WHERE r.oid=d.datdba AND NOT (r.rolsuper OR r.rolcreatedb OR r.rolcreaterole OR r.rolreplication OR r.rolbypassrls)) AND",1)
        file.write_text(text)
    profile_path=stage/'app/profiles.json';profiles=json.loads(profile_path.read_text())
    profiles['receipt']['sha256']=hashlib.sha256((stage/'app/receipt/project-expense-receipt-concurrency.spec.ts').read_bytes()).hexdigest()
    profile_path.write_text(json.dumps(profiles,indent=2)+'\n')
    for file in stage.rglob('*'):
        if file.is_file(): file.chmod(0o644)
    raise SystemExit(0)
assert mode_args in ([], ['--historical-settlement-334'], ['--expense-witness-346'],
                     ['--expense-witness-349'], ['--signed-settlement-350'], ['--company-history-352'], ['--payment-refund-353'])
plan = Path(__file__).parent
pins = json.loads((archive / 'material.json').read_text())
for mode, scope in pins.items():
    for name, checksum in scope['inputs'].items():
        source = archive / mode / name
        if source.is_symlink() or hashlib.sha256(source.read_bytes()).hexdigest() != checksum:
            raise SystemExit(f'EXPENSE_295_MATERIAL_PIN {mode}/{name}')
        target = stage / mode / name
        target.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(source, target)

installer = stage / 'installer.cjs'
shutil.copyfile(common / 'installer.cjs', installer)
deltas = [(installer, 'expense-installer.patch'),
          (stage/'app'/'expense-app.cjs','expense-app.cjs.patch'),
          (stage/'app'/'profiles.json','profiles.json.patch'),
          (stage/'app'/'receipt'/'project-expense-receipt-concurrency.spec.ts','receipt.spec.ts.patch')]
deltas += [(stage / mode / 'entry.cjs', mode + '.entry.cjs.patch') for mode in pins]
for target, delta in deltas:
    subprocess.run(['patch','--silent','--batch','--forward','--fuzz=0',str(target),str(plan/delta)],check=True)
app = stage / 'app'
profiles = json.loads((app / 'profiles.json').read_text())
for lane, profile in profiles.items():
    spec = app / lane / profile['spec']
    if hashlib.sha256(spec.read_bytes()).hexdigest() != profile['sha256']:
        raise SystemExit(f'EXPENSE_295_TEST_SOURCE {lane}')
if mode_args:
    receipt = app / 'receipt' / profiles['receipt']['spec']
    overlays = (
        (installer, 'expense-334-installer.patch',
         '17b6debf264537c782ab60804d31bce7e3dbe38f938088081fa8a6ada2345916',
         '72e0d4878f163533debbf90ca7a528381a36d94c88072ab3b89b0b6b56aa8cb2'),
        (receipt, 'expense-334-receipt.spec.ts.patch', profiles['receipt']['sha256'],
         'f7e45cce45c77f82992714705e35b5514a744e8645ef35f1fe5f57737ccaafff'),
    )
    for target, delta, before, after in overlays:
        if hashlib.sha256(target.read_bytes()).hexdigest() != before:
            raise SystemExit(f'EXPENSE_334_PREIMAGE {target.name}')
        subprocess.run(['patch','--silent','--batch','--forward','--fuzz=0',str(target),str(plan/delta)],check=True)
        if hashlib.sha256(target.read_bytes()).hexdigest() != after:
            raise SystemExit(f'EXPENSE_334_POSTIMAGE {target.name}')
    profiles['receipt']['sha256'] = overlays[-1][-1]
    (app / 'profiles.json').write_text(json.dumps(profiles, indent=2) + '\n')

if mode_args in (['--expense-witness-346'], ['--expense-witness-349'], ['--signed-settlement-350'], ['--company-history-352'], ['--payment-refund-353']):
    historical = stage / 'installer-historical.cjs'
    shutil.copyfile(installer, historical)
    forward = json.loads((plan / 'expense-346-fixtures.json').read_text())
    for name, (before, _) in forward.items():
        if hashlib.sha256((stage / name).read_bytes()).hexdigest() != before:
            raise SystemExit(f'EXPENSE_346_PREIMAGE {name}')
    subprocess.run(
        ['patch', '--silent', '--batch', '--forward', '--fuzz=0', '-p1', '-d', str(stage),
         '-i', str((plan / 'expense-346.patch').resolve())],
        check=True,
    )
    for name, (_, after) in forward.items():
        if hashlib.sha256((stage / name).read_bytes()).hexdigest() != after:
            raise SystemExit(f'EXPENSE_346_POSTIMAGE {name}')
    key = 'app/receipt/' + profiles['receipt']['spec']
    # Each precision profile builds on its pinned predecessor.
    versions = {'--expense-witness-349': (349,), '--signed-settlement-350': (349, 350), '--company-history-352': (349, 350, 352), '--payment-refund-353': (349, 350, 352, 353)}
    for version in versions.get(mode_args[0], ()):
        forward = json.loads((plan / f'expense-{version}-fixtures.json').read_text())
        for name, (before, _) in forward.items():
            if hashlib.sha256((stage / name).read_bytes()).hexdigest() != before:
                raise SystemExit(f'EXPENSE_{version}_PREIMAGE {name}')
        subprocess.run(
            ['git', 'apply', '--unidiff-zero', str((plan / f'expense-{version}.patch').resolve())],
            cwd=stage,
            check=True,
        )
        for name, (_, after) in forward.items():
            if hashlib.sha256((stage / name).read_bytes()).hexdigest() != after:
                raise SystemExit(f'EXPENSE_{version}_POSTIMAGE {name}')
    profiles['receipt']['sha256'] = forward[key][-1]
    (app / 'profiles.json').write_text(json.dumps(profiles, indent=2) + '\n')

for file in stage.rglob('*'):
    if file.is_file():
        file.chmod(0o644)
