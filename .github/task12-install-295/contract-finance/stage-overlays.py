from pathlib import Path
from hashlib import sha256
import gzip
import json
import os
import runpy
import subprocess
import sys

plan = Path(__file__).resolve().parent
workspace, destination = map(Path, sys.argv[1:3])
lane = sys.argv[3]
assert lane in ('bank', 'restore')
mode = sys.argv[4:]
voucher_sha = None
if len(mode)==2 and mode[0]=='--voucher-354':
    voucher_sha=mode[1]
    if len(voucher_sha)!=40 or any(c not in '0123456789abcdef' for c in voucher_sha): raise RuntimeError('BANK354_SOURCE_SHA')
    mode=['--payment-refund-353'] if lane=='bank' else []
bank_profiles = {
    '--current-320': ('staging-320.json',),
    '--text-direct-330': ('staging-330.json',),
    '--payment-remainder-331': ('staging-330.json', 'staging-331.json'),
    '--historical-settlement-334': ('staging-330.json', 'staging-331.json', 'staging-332.json', 'staging-334.json'),
    '--expense-witness-346': ('staging-330.json', 'staging-331.json', 'staging-332.json', 'staging-334.json', 'staging-346.json'),
    '--expense-witness-349': ('staging-330.json', 'staging-331.json', 'staging-332.json', 'staging-334.json', 'staging-346.json', 'staging-349.json'),
    '--signed-settlement-350': ('staging-330.json', 'staging-331.json', 'staging-332.json', 'staging-334.json', 'staging-346.json', 'staging-349.json', 'staging-350.json'),
    '--company-history-352': ('staging-330.json', 'staging-331.json', 'staging-332.json', 'staging-334.json', 'staging-346.json', 'staging-349.json', 'staging-350.json', 'staging-352.json'),
    '--payment-refund-353': ('staging-330.json', 'staging-331.json', 'staging-332.json', 'staging-334.json', 'staging-346.json', 'staging-349.json', 'staging-350.json', 'staging-353.json'),
    '--upward-archive-332': ('staging-330.json', 'staging-331.json', 'staging-332.json'),
}
assert mode == [] or (lane == 'bank' and len(mode) == 1 and mode[0] in bank_profiles)
voucher_bank = voucher_sha is not None and lane=='bank'
os.umask(0o022)
rows = json.loads((plan / 'staging-manifest.json').read_bytes())
for manifest in bank_profiles[mode[0]] if mode else ():
    current = json.loads((plan / 'bank' / manifest).read_bytes())
    assert all(name.startswith('bank/') and name in rows for name in current)
    rows.update(current)
destination.mkdir()
original_overlay={}
if voucher_sha:
    repo=plan.parents[2]
    if subprocess.check_output(['git','-C',str(repo),'rev-parse','HEAD'],text=True).strip()!=voucher_sha:
        raise RuntimeError('BANK354_SOURCE_SHA')
    fixed_runtime=frozenset(('package.json','services/api/prisma/database-dynamic-gate-manifest.json',
      'services/api/src/clearing/clearing.service.ts',
      'services/api/src/contract/contract-direct-archive-runtime.ts',
      'services/api/src/contract/contract-direct-outside-operating-executor-qualification.ts',
      'services/api/src/contract/contract-direct-pending-source.ts',
      'services/api/src/contract/contract-upward-archive-catalog.ts',
      'services/api/src/contract/contract-upward-direct-archive-native.ts',
      'services/api/src/contract/contract-upward-direct-source-pins.ts','services/api/src/file/file-business-binding.ts'))
if voucher_bank:
<<<<<<< HEAD
    history_expense_page='apps/web-admin/src/pages/projects/HistoryExpensePage.vue'
    onboarding_pins=json.loads((plan/'onboarding'/'onboarding-354-source-drift.json').read_bytes())
    approved_candidate_digests={history_expense_page:onboarding_pins.get(history_expense_page)}
    linked_document_sources={
        'services/api/src/payment/payment-read.service.ts',
        'services/api/src/settlement/settlement-read.service.ts',
    }
    approved_candidate_digests.update({
        row['path']:row['candidate']
        for row in json.loads((plan/'procurement'/'candidate-delta354.json').read_bytes())
        if row['path'] in linked_document_sources
    })
=======
    verify_jxc_inputs = runpy.run_path(str(plan / 'jxc_sso_354_inputs.py'))['jxc_sso_inputs']
    jxc_inputs = verify_jxc_inputs(repo, workspace, voucher_sha, scope='bank')
>>>>>>> feat/452-deputy-gm-parallel-approval
for name, row in sorted(rows.items(), key=lambda item: item[1]['kind'].endswith('-manifest')):
    if not name.startswith(lane + '/'):
        continue
    target = destination / name
    target.parent.mkdir(parents=True, exist_ok=True)
    kind = row['kind']
    if kind in ('copy', 'patch'):
        original = workspace / row['source']
        source = original.read_bytes()
        if sha256(source).hexdigest() != row['sourceSha256']:
            raise RuntimeError(f'CONTRACT_FINANCE_OVERLAY_PREIMAGE {name}')
    if kind != 'copy':
        material = gzip.decompress((plan / 'materials' / row['material']).read_bytes())
        if sha256(material).hexdigest() + '.gz' != row['material']:
            raise RuntimeError(f'CONTRACT_FINANCE_OVERLAY_MATERIAL {name}')
    if kind == 'patch':
        target.write_bytes(source)
        subprocess.run(
            ['patch', '--batch', '--fuzz=0', '--no-backup-if-mismatch', str(target)],
            input=material, check=True, stdout=subprocess.DEVNULL,
        )
    elif kind in ('copy', 'full'):
        target.write_bytes(source if kind == 'copy' else material)
    elif kind in ('execution-manifest', 'correction-manifest'):
        def digest(relative, overlay):
            item = overlay / relative
            return sha256((item if item.is_file() else workspace / relative).read_bytes()).hexdigest()
        result = json.loads(material)
        if kind == 'execution-manifest':
            overlay = destination / ('bank/overlay' if lane == 'bank' else 'restore/loan')
            if voucher_bank:
                original_overlay=runpy.run_path(str(plan/'bank/stage-voucher.py'))['stage'](overlay)
                historical=[]; candidate=[]; changed_runtime=set(); changed_jxc=set()
                for relative in result:
                    item=overlay/relative
                    if item.is_file():
                        actual=item.read_bytes(); old=original_overlay.get(relative,actual)
                    else:
                        old=subprocess.check_output(['git','-C',str(repo),'show','37da07d23d38f55ab7395d0ca7667cba4fa7524d:'+relative])
                        source_file = workspace / relative
                        if not source_file.is_file() or source_file.is_symlink():
                            raise RuntimeError('BANK354_CANDIDATE_INPUT '+relative)
                        actual=source_file.read_bytes()
                        committed=subprocess.check_output(['git','-C',str(repo),'show',voucher_sha+':'+relative])
                        if actual!=committed: raise RuntimeError('BANK354_CANDIDATE_INPUT '+relative)
                        if actual!=old:
                            if relative.endswith(('.test.cjs', '.test.ts', '.spec.ts')):
                                item.parent.mkdir(parents=True, exist_ok=True)
                                item.write_bytes(old)
                                actual=old
                            elif relative in fixed_runtime:
                                changed_runtime.add(relative)
                            elif (relative in jxc_inputs and
                                  jxc_inputs[relative]['historicalSha256'] == sha256(old).hexdigest() and
                                  jxc_inputs[relative]['candidateSha256'] == sha256(actual).hexdigest()):
                                changed_jxc.add(relative)
                            elif sha256(actual).hexdigest()!=approved_candidate_digests.get(relative):
                                raise RuntimeError('BANK354_UNEXPECTED_INPUT '+relative)
                    historical.append([relative,sha256(old).hexdigest()]);candidate.append([relative,sha256(actual).hexdigest()])
                if changed_runtime!=fixed_runtime: raise RuntimeError('BANK354_INPUT_CLOSURE')
                if changed_jxc != {name for name, entry in jxc_inputs.items() if entry['historicalSha256'] is not None}:
                    raise RuntimeError('BANK354_JXC_SSO_CLOSURE')
                if sha256(json.dumps(historical,ensure_ascii=False,separators=(',', ':')).encode()).hexdigest()!=row['sha256']:
                    raise RuntimeError('BANK354_HISTORICAL_POSTIMAGE')
                for relative, entry in jxc_inputs.items():
                    if entry['historicalSha256'] is None:
                        if relative in result or (overlay / relative).exists():
                            raise RuntimeError('BANK354_JXC_SSO_CLOSURE')
                        candidate.append([relative, entry['candidateSha256']])
                result=candidate
            else:
                result = [[relative, digest(relative, overlay)] for relative in result]
        else:
            for field, overlay in (('actual', destination / 'restore/correction'), ('exact', workspace)):
                result[field] = {
                    relative: digest('services/api/src/' + relative, overlay) for relative in result[field]
                }
        target.write_text(json.dumps(result, ensure_ascii=False, separators=(',', ':')), encoding='utf-8')
    else:
        raise RuntimeError(f'CONTRACT_FINANCE_OVERLAY_KIND {name}')
    if not (voucher_bank and kind=='execution-manifest') and sha256(target.read_bytes()).hexdigest() != row['sha256']:
        raise RuntimeError(f'CONTRACT_FINANCE_OVERLAY_POSTIMAGE {name}')

if voucher_sha and lane=='restore':
    from_bank=runpy.run_path(str(plan/'bank/stage-voucher.py'))
    ledger295=subprocess.check_output(['node', '-p', 'require(process.argv[1]).prefixes[295]',
                                       str(plan/'voucher-354-profile.cjs')],text=True).strip()
    loan=destination/'restore/loan'
    changed=from_bank['stage_restore_loan'](loan,ledger295)
    manifest=destination/'restore/loan-relocated-manifest.json'
    entries=json.loads(manifest.read_bytes())
    if not changed <= {relative for relative, _ in entries}:
        raise RuntimeError('BACKUP354_LOAN_FIXTURES_NOT_ADMITTED')
    for row in entries:
        if row[0] in changed:
            row[1]=sha256((loan/row[0]).read_bytes()).hexdigest()
    manifest.write_text(json.dumps(entries,ensure_ascii=False,separators=(',', ':')))

    relative='database/task25-public-cash-handover.http.pg.spec.ts'
    fixture=destination/'restore/correction/services/api/src'/relative
    replace=from_bank['replace']
    text=replace(fixture.read_text(), 'actor: string; superuser: boolean }',
                 'actor: string; superuser: boolean; ownsDatabase: boolean; tls: boolean }')
    text=replace(text, '(SELECT rolsuper FROM pg_roles WHERE rolname=current_user) AS superuser`',
                 '''(SELECT rolsuper FROM pg_roles WHERE rolname=current_user) AS superuser,
        current_user::regrole::oid=(SELECT datdba FROM pg_database WHERE datname=current_database()) AS "ownsDatabase",
        session_user=current_user AND system_user=('scram-sha-256:'||session_user::text)
          AND EXISTS(SELECT FROM pg_stat_ssl WHERE pid=pg_backend_pid() AND ssl) AS tls`''')
    fixture.write_text(replace(text, 'superuser: index === 0',
                               'superuser: false, ownsDatabase: index === 0, tls: true'))
    manifest=destination/'restore/app-inputs.json'
    correction=json.loads(manifest.read_bytes())
    if relative not in correction['authorizedTestOverlays']:
        raise RuntimeError('BACKUP354_CORRECTION_FIXTURE_NOT_ADMITTED')
    correction['actual'][relative]=sha256(fixture.read_bytes()).hexdigest()
    manifest.write_text(json.dumps(correction,ensure_ascii=False,separators=(',', ':')))

    for name,stage in (
        ('contract-finance-owned-ci.cjs', 'stage_role_operator'),
        ('contract-bank-runtime-fixture.cjs', 'stage_file_guard_owner'),
    ):
        target=destination/'restore/named-roles'/name
        target.write_text(from_bank[stage](target.read_text()))
