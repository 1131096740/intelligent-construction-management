from pathlib import Path
from hashlib import sha256
import gzip
import json
import runpy
import subprocess
import sys
import tempfile
import re

plan = Path(__file__).resolve().parent
lane, repo_name, workspace_name, out_name, *opts = sys.argv[1:]
profile_count = {'--text-direct-330': 330, '--payment-remainder-331': 331, '--upward-archive-332': 332, '--historical-settlement-334': 334,
                 '--expense-witness-346': 346, '--expense-witness-349': 349, '--signed-settlement-350': 350, '--company-history-352': 352, '--payment-refund-353': 353, '--voucher-354': 354}
qualified_count = profile_count.get(opts[0]) if len(opts) == 2 else None
if qualified_count is None and opts not in ([], ['--current-320']):
    sys.exit('PROCUREMENT_MODE')
forward = bool(opts)
count = qualified_count or (329 if forward else 295)
voucher = count == 354
source = json.loads(Path(opts[1]).read_bytes()) if voucher else None
if voucher and (source.get('mode') != 'voucher-354' or source.get('migrationCount') != 354 or
                not re.fullmatch(r'[a-f0-9]{40}', source.get('sourceSha', ''))):
    raise ValueError('PROCUREMENT_SOURCE_COUNT')
if lane not in ('general16', 'project11'):
    sys.exit('PROCUREMENT_295_MODE')
repo, workspace, out = map(Path, (repo_name, workspace_name, out_name))
voucher_runtime_files = frozenset(('services/api/prisma/local-staged-current259-profile.cjs','services/api/prisma/local-staged-migration-acl.sql','services/api/prisma/local-staged-migration-controls.cjs',
    'services/api/src/clearing/clearing.service.ts',
    'services/api/prisma/local-staged-migrations.cjs','services/api/prisma/local-staged-tail-qualification.cjs',
    'services/api/prisma/task16-current259-access.json','services/api/prisma/task16-current259-archive-install.cjs',
    'services/api/prisma/task16-current259-catalog.cjs','services/api/prisma/task16-current259-profile.cjs',
    'services/api/prisma/task16-current259-role-provision.cjs','services/api/prisma/task16-current259-seven-install.cjs',
    'services/api/prisma/task16-current259-seven-preimage.cjs','services/api/prisma/task16-schema205-scope.cjs',
    'services/api/prisma/testdata/historical-qualification-schema.cjs','services/api/src/contract/contract-direct-archive-runtime.ts'))
voucher_changed_delta = frozenset(('package.json','services/api/prisma/database-dynamic-gate-manifest.json',
    'services/api/prisma/run-database-dynamic-gate-local.cjs','services/api/src/contract/contract-direct-outside-operating-executor-qualification.ts',
    'services/api/src/contract/contract-direct-pending-source.ts','services/api/src/contract/contract-upward-archive-catalog.ts',
    'services/api/src/contract/contract-upward-direct-archive-native.ts','services/api/src/contract/contract-upward-direct-source-pins.ts',
    'services/api/src/file/file-business-binding.ts'))
voucher_migrations = {}
if voucher:
    verify_jxc_inputs = runpy.run_path(str(plan.parent / 'jxc_sso_354_inputs.py'))['jxc_sso_inputs']
    jxc_inputs = verify_jxc_inputs(repo, workspace, source['sourceSha'], scope='procurement')
    changes=json.loads((repo/'services/api/prisma/production-install-changes.json').read_bytes())
    if changes.get('baseCommit')!='37da07d23d38f55ab7395d0ca7667cba4fa7524d':raise ValueError('PROCUREMENT_354_MIGRATIONS')
    voucher_migrations={f"services/api/prisma/migrations/{row['migration']}/migration.sql":row['candidateSha256'] for row in changes['migrations']}
    if len(voucher_migrations)!=len(changes['migrations']):raise ValueError('PROCUREMENT_354_MIGRATIONS')
prior = repo / '.github/task12-install-290/procurement'
common = repo / '.github/task12-install-295/contract-finance/common'
port = json.loads((plan / 'port-pins.json').read_bytes())
original = json.loads((prior / 'pins.json').read_bytes())[lane]
delta_file = 'candidate-delta320.json' if forward else 'candidate-delta.json'
delta = {row['path']: row for row in json.loads((plan / delta_file).read_bytes())}
for candidate_count in (version for version in (330, 331, 332, 334, 346, 349, 350, 352, 353, 354) if version <= count):
    delta.update({row['path']: row for row in
                  json.loads((plan / f'candidate-delta{candidate_count}.json').read_bytes())})
digest = lambda data: sha256(data).hexdigest()
out.mkdir()


def read(file):
    if not file.is_file() or file.is_symlink():
        raise ValueError(f'PROCUREMENT_295_INPUT {file.name}')
    return file.read_bytes()


def write(file, content):
    file.parent.mkdir(parents=True, exist_ok=True)
    file.write_bytes(content)
    file.chmod(0o644)


def patch(source, target, expected, patch_name):
    before = read(source)
    if digest(before) != expected['base']:
        raise ValueError(f'PROCUREMENT_295_PATCH_PREIMAGE {source.name}')
    write(target, before)
    subprocess.run(['patch', '--batch', '--fuzz=0', '--no-backup-if-mismatch', str(target)],
                   input=read(plan / patch_name), stdout=subprocess.DEVNULL, check=True)
    if digest(read(target)) != expected['after']:
        raise ValueError(f'PROCUREMENT_295_PATCH_POSTIMAGE {source.name}')


def stage_approval_fixture(relative, expected, current, anchors):
    if original['overlays'].get(relative, {}).get('after') != expected:
        raise ValueError(f'PROCUREMENT_329_SEALED_FIXTURE_PIN {relative}')
    sealed = read(prior / 'overlays' / expected)
    if digest(sealed) != expected:
        raise ValueError(f'PROCUREMENT_329_SEALED_FIXTURE_BYTES {relative}')

    def approval_range(content):
        start, end = (anchor.encode() for anchor in anchors)
        if content.count(start) != 1 or content.count(end) != 1:
            raise ValueError(f'PROCUREMENT_329_APPROVAL_FIXTURE_ANCHOR {relative}')
        first = content.index(start) + len(start)
        last = content.index(end)
        if first >= last:
            raise ValueError(f'PROCUREMENT_329_APPROVAL_FIXTURE_ORDER {relative}')
        return first, last

    first, last = approval_range(sealed)
    candidate = read(current)
    candidate_first, candidate_last = approval_range(candidate)
    write(out / 'workspace' / relative, sealed[:first] + candidate[candidate_first:candidate_last] + sealed[last:])


runtime = prior / 'plans' / lane
manifest = gzip.decompress(read(runtime / 'source-inputs.json.gz'))
if digest(manifest) != original['runtime']['source-inputs.json']:
    raise ValueError('PROCUREMENT_295_ORIGINAL_INVENTORY')
seen = set()
role_material = {
    'services/api/prisma/general-procurement-owned-ci.cjs',
    'services/api/prisma/general-procurement-runtime-grants.sql',
    'services/api/prisma/local-staged-migration-qualification.json',
    'services/api/prisma/task398-owned-280-business-read-baseline.json',
}
# Preserve named database admission, archive/expense witnesses and browser staging.
# Only the linked-expense approval requests and assertions follow current 329.
current_test_fixtures = {
    'services/api/src/database/general-procurement-http-postgres.spec.ts': (
        '    const claimPath = `/expense-claims/${claim.body.id}`;\n',
        '    const uploadVoucher = async (token: string) => {',
    ),
    'services/api/src/database/project-business-scope-http-postgres.spec.ts': (
        '    const claimRoute = `/expense-claims/${claim.body.id}`;\n',
        '    expect((await request(claimRoute, director)).body).toMatchObject({ projectId: second, status: "approved_pending_payment",',
    ),
} if forward else {}
staged_role = set()
checked_jxc = set()
for row in json.loads(manifest)['files']:
    relative, expected = row['file'], row['sha256']
    current = workspace / relative
    tested = digest(read(current)) if current.is_file() else None
    if voucher and relative in jxc_inputs:
        entry = jxc_inputs[relative]
        if entry['candidateSha256'] != tested or relative in original['overlays']:
            raise ValueError(f'PROCUREMENT_354_JXC_SSO_PIN {relative}')
        if relative in delta:
            proof = delta[relative]
            archived = proof['expected'][lane] if isinstance(proof['expected'], dict) else proof['expected']
            if archived != expected or proof['candidate'] != entry['historicalSha256']:
                raise ValueError(f'PROCUREMENT_354_JXC_SSO_PIN {relative}')
            seen.add(relative)
        elif entry['historicalSha256'] != expected:
            raise ValueError(f'PROCUREMENT_354_JXC_SSO_PIN {relative}')
        checked_jxc.add(relative)
        continue
    if voucher and relative in voucher_runtime_files:
        committed = subprocess.check_output(['git', '-C', str(repo), 'show', source['sourceSha'] + ':' + relative])
        if tested is None or read(current) != committed:
            raise ValueError(f'PROCUREMENT_354_CANDIDATE_RUNTIME {relative}')
    if tested == expected:
        if relative in role_material:
            write(out / 'workspace' / relative, read(current))
            staged_role.add(relative)
        continue
    if relative in delta:
        proof = delta[relative]
        if proof['candidate'] is None and (current.exists() or current.is_symlink()):
            raise ValueError(f'PROCUREMENT_329_CANDIDATE_EXPECTED_ABSENT {relative}')
        archived = proof['expected']
        if isinstance(archived, dict):
            archived = archived[lane]
        if voucher and relative.endswith(('.test.cjs','.test.ts','.spec.ts')) and proof['candidate'] != tested:
            preserved=subprocess.check_output(['git','-C',str(repo),'show','37da07d23d38f55ab7395d0ca7667cba4fa7524d:'+relative])
            if archived != expected or digest(preserved) != proof['candidate']:
                raise ValueError(f'PROCUREMENT_354_ORIGINAL_TEST_PIN {relative}')
            if relative in current_test_fixtures:
                stage_approval_fixture(relative, expected, current, current_test_fixtures[relative])
            else:
                write(out / 'workspace' / relative,preserved)
            seen.add(relative)
            continue
        if archived != expected or (proof['candidate'] != tested and not (voucher and relative in voucher_changed_delta and current.is_file() and
                subprocess.check_output(['git','-C',str(repo),'show',source['sourceSha']+':'+relative]) == read(current))):
            raise ValueError(f'PROCUREMENT_295_CANDIDATE_PIN {relative}')
        seen.add(relative)
        # 角色材料同时是候选增量时，仍须把候选字节送进容器；否则容器会用旧镜像副本，
        # 既丢失新授权又让 staged_role 闭合失败。
        if relative in role_material:
            write(out / 'workspace' / relative, read(current))
            staged_role.add(relative)
        elif relative in current_test_fixtures:
            stage_approval_fixture(relative, expected, current, current_test_fixtures[relative])
        continue
    if voucher and relative.endswith(('.test.cjs','.test.ts','.spec.ts')) and relative not in original['overlays']:
        preserved=subprocess.check_output(['git','-C',str(repo),'show','37da07d23d38f55ab7395d0ca7667cba4fa7524d:'+relative])
        if digest(preserved)!=expected:raise ValueError(f'PROCUREMENT_354_ORIGINAL_TEST_PIN {relative}')
        write(out / 'workspace' / relative,preserved)
        continue
    if voucher and original['overlays'].get(relative) != {'candidate': tested, 'after': expected} and (
            relative in voucher_runtime_files or (relative in voucher_migrations and voucher_migrations[relative] == tested and
            current.is_file() and subprocess.check_output(['git', '-C', str(repo), 'show', source['sourceSha'] + ':' + relative]) == read(current))):
        if relative in role_material:
            write(out / 'workspace' / relative, read(current)); staged_role.add(relative)
        elif relative in current_test_fixtures:
            stage_approval_fixture(relative, expected, current, current_test_fixtures[relative])
        elif relative in original['overlays']:
            if original['overlays'][relative].get('after') != expected or digest(read(prior / 'overlays' / expected)) != expected:
                raise ValueError(f'PROCUREMENT_295_ORIGINAL_OVERLAY_PIN {relative}')
            write(out / 'workspace' / relative, read(prior / 'overlays' / expected))
        continue
    if original['overlays'].get(relative) != {'candidate': tested, 'after': expected}:
        raise ValueError(f'PROCUREMENT_295_ORIGINAL_OVERLAY_PIN {relative}')
    bytes_ = read(prior / 'overlays' / expected)
    if digest(bytes_) != expected:
        raise ValueError(f'PROCUREMENT_295_ORIGINAL_OVERLAY_BYTES {relative}')
    write(out / 'workspace' / relative, bytes_)
    if relative in role_material:
        staged_role.add(relative)
if staged_role != role_material:
    raise ValueError('PROCUREMENT_295_ROLE_MATERIAL_CLOSURE')
if seen != set(delta):
    raise ValueError('PROCUREMENT_295_DELTA_CLOSURE')
if voucher and checked_jxc != {name for name, entry in jxc_inputs.items() if entry['historicalSha256'] is not None}:
    raise ValueError('PROCUREMENT_354_JXC_SSO_CLOSURE')

if voucher and lane == 'project11':
    fixture = out / 'workspace/services/api/src/database/procurement-owned.test-support.ts'
    material = read(fixture)
    original_owner = b"""AND current_user='jg_task01_owner' AND current_user=session_user AND current_user::regrole::oid=10
      AND EXISTS (SELECT FROM pg_catalog.pg_database WHERE datname=current_database() AND datdba=10)"""
    restricted_owner = b"""AND current_user='jg_task01_owner' AND current_user=session_user
      AND system_user=('scram-sha-256:'||session_user::text)
      AND EXISTS (SELECT FROM pg_catalog.pg_database d JOIN pg_catalog.pg_roles r ON r.oid=d.datdba
        WHERE d.datname=current_database() AND r.oid=current_user::regrole::oid AND r.oid<>10
          AND NOT (r.rolsuper OR r.rolcreatedb OR r.rolcreaterole OR r.rolreplication OR r.rolbypassrls))"""
    if material.count(original_owner) != 1:
        raise ValueError('PROCUREMENT_354_PROJECT_FIXTURE_OWNER_SCOPE')
    write(fixture, material.replace(original_owner, restricted_owner))

if qualified_count:
    source = json.loads(read(Path(opts[1])))
    if source['migrationCount'] != count or source['mode'] != opts[0][2:]:
        raise ValueError('PROCUREMENT_SOURCE_COUNT')
    if count >= 332:
        terminal_count = {332: 1, 334: 3, 346: 15, 349: 18, 350: 19, 352: 21, 353: 22, 354: 23}[count]
        for terminal in source['tails'][-terminal_count:]:
            migration = workspace / 'services/api/prisma/migrations' / terminal['name'] / 'migration.sql'
            if digest(read(migration)) != terminal['sha256']:
                raise ValueError(f'PROCUREMENT_{count}_TERMINAL_SOURCE_PIN')
    installer = out / 'installer.cjs'
    before = read(common / 'installer.cjs')
    relative = (common / 'installer.cjs').relative_to(repo)
    if before != subprocess.check_output(['git', '-C', str(repo), 'show', source['sourceSha'] + ':' + str(relative)]):
        raise ValueError(f'PROCUREMENT_{count}_INSTALLER_SOURCE_PIN')
    if count >= 334:
        subprocess.run(['node', str(plan/'../stage-historical-takeover-333.cjs'), str(out),
                        'historical-settlement-334'], check=True)
        if count >= 346:
            subprocess.run(['git', 'apply', '--unidiff-zero', str(plan/'../expense-witness/installer.patch')],
                           cwd=out, check=True)
            if digest(read(installer)) != '50208a12c5ac61b396655807e87f8c86ea92db83aa2a3297c38f253735ce155d':
                raise ValueError('PROCUREMENT_346_EXPENSE_WITNESS_INSTALLER_POSTIMAGE')
        if count >= 349:
            subprocess.run(['git', 'apply', '--unidiff-zero', str(plan/'../expense-witness/installer-349.patch')],
                           cwd=out, check=True)
            expected = subprocess.check_output(
                ['node', '-p', 'require(process.argv[1]).installerSha256',
                 str(plan/'../expense-witness-349-profile.cjs')], text=True).strip()
            if digest(read(installer)) != expected:
                raise ValueError('PROCUREMENT_349_EXPENSE_WITNESS_INSTALLER_POSTIMAGE')
        if count >= 350:
            subprocess.run(['git', 'apply', '--unidiff-zero', str(plan/'../expense-witness/installer-350.patch')],
                           cwd=out, check=True)
            expected = subprocess.check_output(
                ['node', '-p', 'require(process.argv[1]).installerSha256',
                 str(plan/'../signed-settlement-350-profile.cjs')], text=True).strip()
            if digest(read(installer)) != expected:
                raise ValueError('PROCUREMENT_350_SIGNED_SETTLEMENT_INSTALLER_POSTIMAGE')
        if count >= 352:
            subprocess.run(['git', 'apply', '--unidiff-zero', str(plan/'../expense-witness/installer-352.patch')], cwd=out, check=True)
            expected = subprocess.check_output(['node', '-p', 'require(process.argv[1]).installerSha256',
                str(plan/'../company-history-352-profile.cjs')], text=True).strip()
            if digest(read(installer)) != expected:
                raise ValueError('PROCUREMENT_352_COMPANY_HISTORY_INSTALLER_POSTIMAGE')
        if count >= 353:
            subprocess.run(['git','apply','--unidiff-zero',str(plan/'../expense-witness/installer-353.patch')],cwd=out,check=True)
            expected=subprocess.check_output(['node','-p','require(process.argv[1]).installerSha256',str(plan/'../payment-refund-353-profile.cjs')],text=True).strip()
            if digest(read(installer)) != expected:
                raise ValueError('PROCUREMENT_353_INSTALLER_POSTIMAGE')
        if voucher:
            with tempfile.TemporaryDirectory(prefix='jg-procurement-354-') as tmp:
                candidate=Path(tmp)/'material'
                subprocess.run([sys.executable,str(plan/'../stage-payment-execution.py'),str(repo/'.github/task12-install-290/payment'),str(common),str(candidate),'--voucher-354'],check=True)
                for name in ('installer.cjs','terminal.cjs','terminal.json','payout-terminal.cjs','multi-witness.cjs','upward-archive-332-profile.cjs','historical-takeover-333-profile.cjs','historical-settlement-334-profile.cjs','expense-witness-345-profile.cjs','expense-witness-346-profile.cjs','expense-witness-349-profile.cjs','expense-witness-prefixes.json','signed-settlement-350-profile.cjs','company-history-352-profile.cjs','payment-refund-353-profile.cjs','voucher-354-profile.cjs','candidate-ledger-replacements.json'):
                    write(out/name,read(candidate/name))
                write(out/'workspace/services/api/prisma/task16-backup-acl-baseline.cjs',read(candidate/'task16-backup-acl-named-fixture.cjs'))
            consume = b'        await consume(context(forward320?.sourceTree ?? originalTree,restore && !forward320));'
            body = read(installer)
            if body.count(consume) != 1:
                raise ValueError('PROCUREMENT_354_MARKER_SCOPE')
            write(installer, body.replace(consume, b'''        need(await jsonSql("SELECT to_json(NOT pg_has_role(current_user,'pg_read_all_stats','MEMBER'));"),'PROCUREMENT_354_TLS_OBSERVER_PREIMAGE');
        await sql(`BEGIN;
          GRANT pg_read_all_stats TO ${owner} WITH ADMIN FALSE, INHERIT TRUE, SET FALSE;
          ALTER DATABASE ${database} SET jg.procurement_run_id='${runId.replaceAll('-', '')}';
          COMMIT;`,{extra:adminPeer});
        try {
  ''' + consume + b'''
        } finally {
          await sql(`BEGIN;
            ALTER DATABASE ${database} RESET jg.procurement_run_id;
            REVOKE pg_read_all_stats FROM ${owner};
            COMMIT;`,{extra:adminPeer});
        }'''))
    else:
        write(installer, before)
    role_patch, marker, old_entry = read(plan / 'installer-procurement.patch').rpartition(b'\n@@ -1388,3 ')
    if not marker or old_entry.count(b'function withProcurement') != 1:
        raise ValueError(f'PROCUREMENT_{count}_INSTALLER_ENTRY_ANCHOR')
    subprocess.run(['patch', '--batch', '--fuzz=0', '--no-backup-if-mismatch', str(installer)],
                   input=role_patch+b'\n', stdout=subprocess.DEVNULL, check=True)
    profile_name = opts[0][2:] + '-profile.cjs'
    with installer.open('a') as script:
        script.write("""
function withProcurement(receipt,consume,lane) {
  const source=require('./contract-finance-source.json');
  const profile=require('./PROFILE_NAME');
  ASSERT_SOURCE;
  const material=readForward320({
    sourceTree:source.sourceTree,migrations:'/qualification/workspace/services/api/prisma/migrations',tails:source.tails
  },source.migrationCount);
  return withCombinedOrdinaryLoan(receipt,async context=>{
    ASSERT_INSTALLATION;
    CONSUME_BODY;
  },exactMultiWitness295,false,material,undefined,lane);
}
module.exports.withCombined295GeneralProcurement=(receipt,consume)=>withProcurement(receipt,consume,'general16');
module.exports.withCombined295ProjectProcurement=(receipt,consume)=>withProcurement(receipt,consume,'project11');
""".replace('PROFILE_NAME',profile_name)
                 .replace('ASSERT_SOURCE', "profile.assertSource(source,source.sourceSha)" if voucher else "profile.assertSource(source,source.sourceSha,require('./multi-witness.cjs').final)")
                 .replace('CONSUME_BODY', "await require('./payment353-qualification.cjs').qualify({context,receipt,consume:()=>consume(context),grantBytes:require('node:fs').readFileSync('/qualification/workspace/services/api/prisma/payment-financial-runtime-grants.sql'),expectedHash:profile.grantsSha256VOUCHER_SHARD})" if count>=353 else 'await consume(context)')
                 .replace('VOUCHER_SHARD', ',voucherShard:true' if voucher else '')
                 .replace('profile.assertSource(source,source.sourceSha,', 'profile.assertSource(source,' if count >= 334 else 'profile.assertSource(source,source.sourceSha,')
                 .replace('ASSERT_INSTALLATION', {
                     334: 'profile.assertFinanceInstallation(receipt,source)',
                     346: "require('./historical-settlement-334-profile.cjs').assertFinanceInstallation(receipt,{...source,tails:source.tails.slice(0,39)})",
                     349: "require('./historical-settlement-334-profile.cjs').assertFinanceInstallation(receipt,{...source,tails:source.tails.slice(0,39)})",
                     350: "require('./historical-settlement-334-profile.cjs').assertFinanceInstallation(receipt,{...source,tails:source.tails.slice(0,39)})",
                     352: "require('./historical-settlement-334-profile.cjs').assertFinanceInstallation(receipt,{...source,tails:source.tails.slice(0,39)})",
                     353: "require('./historical-settlement-334-profile.cjs').assertFinanceInstallation(receipt,{...source,tails:source.tails.slice(0,39)})",
                     354: "require('./historical-settlement-334-profile.cjs').assertFinanceInstallation(receipt,{...source,tails:source.tails.slice(0,39)})",
                 }.get(count, 'profile.assertInstallation(receipt,source)')))
    installer_pin = {
        334: '56e3855710cb8d049a33f02421d85feedf5186a9130c9aa6a52b6cb29648cc16',
        346: 'a8dbb55acaba9489b88e3bf412687ec9fd0444e814d193ff415b7e5f6311ae32',
        349: '7edf0731dedf3e3002611351c553649910c4ca116b50965221a2a5bfcc99c735',
        350: '481cbfe138573d2c8f6b2e5413d026c9b57178bbfb5c42047b3b37fd28b010e0',
        352: '83bcf74b56ccf3ea0bea6b326a74da81cc5141459aa59b1fbbcb27ec4546ff7c',
        353: 'cfbf5c26c85bd6a7b6daaf04273eb62488f7452908bc8ae46a4f880fc313313f',
    }.get(count)
    if installer_pin and digest(read(installer)) != installer_pin:
        raise ValueError(f'PROCUREMENT_{count}_INSTALLER_POSTIMAGE')
    subprocess.run(['node', '--check', str(installer)], check=True)
    if count >= 346:
        installer.chmod(0o644)
else:
    patch(common / 'installer.cjs', out / 'installer.cjs', port['installer'], 'installer-procurement.patch')
for name, pin in port[lane].items():
    patch(runtime / name, out / name, pin, pin['patch'])
if forward:
    consumer = out/'consumer.cjs'
    text = consumer.read_text()
    prefix_count = 334 if count >= 346 else count
    final_witness = (
        " && receipt.expenseWitnessForward?.count===346 && "
        "receipt.expenseWitnessForward?.ledgerSha256===require('./contract-finance-source.json').ledgerSha256 && "
        "receipt.expenseWitnessForward?.sameIdentity===true && receipt.expenseWitnessCatalogAfterBusiness===true"
        if count == 346 else ''
    )
    if count >= 349:
        final_witness = (
            " && receipt.expenseWitnessPrecisionForward?.count===349 && "
            "receipt.expenseWitnessPrecisionForward?.sameIdentity===true && "
            "receipt.expenseWitnessPrecisionCatalogAfterBusiness===true"
        )
    if count >= 350:
        final_witness += (
            " && receipt.signedSettlementForward?.count===350 && "
            "receipt.signedSettlementForward?.sameIdentity===true && "
            "receipt.signedSettlementCatalogAfterBusiness===true"
        )
    if count >= 352:
        final_witness += (
            " && receipt.companyHistoryForward?.count===352 && "
            "receipt.companyHistoryForward?.ledgerSha256===(require('./contract-finance-source.json').predecessor352?.ledgerSha256 ?? require('./contract-finance-source.json').ledgerSha256) && "
            "receipt.companyHistoryForward?.sameIdentity===true"
        )
    replacements = {
        'context.candidateTree===require("./scope.json").tree':
            'context.candidateTree===require("./contract-finance-source.json").sourceTree',
        'receipt.combinedAfterBusiness?.ledgerSha256===terminal.final':
            "receipt.combinedAfterBusiness?.ledgerSha256===require('./contract-finance-source.json').ledgerSha256 && "
            f"receipt.forward320?.count==={prefix_count} && "
            "receipt.forward320?.sourceTree===require('./contract-finance-source.json').sourceTree && "
            f"receipt.forward320?.sameBaseB7===true && receipt.combinedAfterBusiness?.count==={count}" + final_witness,
    }
    status = ('GENERAL_PROCUREMENT_ORIGINAL_15_PLUS_1' if lane=='general16' else 'PROJECT_SCOPE_ORIGINAL_11')
    replacements[status+'_295_PASSED'] = status+f'_{count}_PASSED'
    for old, new in replacements.items():
        if text.count(old)!=1:
            raise ValueError('PROCUREMENT_320_CONSUMER_ANCHOR')
        text = text.replace(old,new)
    if lane == 'project11':
        failure_anchor = r'''function firstFailure(report){
  const evidence=fs.existsSync(report)?JSON.parse(fs.readFileSync(report,"utf8")):null;
  const failed=evidence?.testResults.flatMap(suite=>suite.assertionResults).find(test=>test.status==="failed");
  const assertion=failed?.failureMessages.join("\n")??"";'''
        failure_probe = r'''function firstFailure(report, stderrKinds, signal){
  let reportState="missing", evidence=null;
  try {
    const stat=fs.lstatSync(report,{throwIfNoEntry:false});
    if(stat&&!stat.isFile())reportState="non_file";
    else if(stat&&stat.size>1024*1024)reportState="over_limit";
    else if(stat){
      const result=JSON.parse(fs.readFileSync(report,"utf8"));
      reportState=Array.isArray(result?.testResults)?"present":"invalid";
      if(reportState==="present")evidence=result;
    }
  }catch{reportState="invalid";}
  const suites=evidence?.testResults??[];
  const failed=suites.flatMap(suite=>suite.assertionResults??[]).find(test=>test.status==="failed");
  const assertion=failed?.failureMessages?.join("\n")??suites.find(suite=>suite.status==="failed")?.message??"";
  const counts=Object.fromEntries(["numTotalTests","numFailedTests","numFailedTestSuites"].flatMap(key=>
    Number.isSafeInteger(evidence?.[key])&&evidence[key]>=0?[[key,evidence[key]]]:[]));
'''
        stderr_anchor = '    child.stdout.resume();child.stderr.resume();'
        stderr_probe = '''    child.stdout.resume();
    const stderrKinds=new Set();
    let stderrBoundary="";
    child.stderr.on("data",chunk=>{
      const text=stderrBoundary+chunk.toString("utf8");
      const hints={
        disk_full:/\\bENOSPC\\b|No space left on device/i,
        out_of_memory:/\\bENOMEM\\b|JavaScript heap out of memory/i,
        killed:/\\bSIGKILL\\b|\\bSIGABRT\\b/,
        browser_launch:/browserType\\.launch|Failed to launch browser/i,
        browser_server:/config\\.webServer|web server failed to start/i,
        module_resolution:/ERR_MODULE_NOT_FOUND|Cannot find module/i
      };
      for(const [kind,pattern] of Object.entries(hints))if(pattern.test(text))stderrKinds.add(kind);
      stderrBoundary=text.slice(-160);
    });'''
        failure_fields = '''    reportState,
    counts,
    stderrKinds:[...stderrKinds].sort(),
    signal:/^SIG(?:ABRT|KILL|TERM)$/u.test(signal??"")?signal:undefined,
    frames,'''
        if (text.count(failure_anchor)!=1 or text.count(stderr_anchor)!=1
            or text.count('    frames,')!=1 or text.count('firstFailure(report)')!=6):
            raise ValueError('PROCUREMENT_320_PROJECT_FAILURE_OBSERVATION_ANCHOR')
        text = text.replace(failure_anchor,failure_probe).replace(stderr_anchor,stderr_probe)
        text = text.replace('    frames,',failure_fields)
        text = text.replace('firstFailure(report)','firstFailure(report,stderrKinds,child.signalCode)')
        if count >= 331:
            output_start = '    child.stdout.resume();\n    const stderrKinds=new Set();'
            output_end = '    });\n    exited=once(child,"exit");'
            if text.count(output_start) != 1 or text.count(output_end) != 1:
                raise ValueError('PROCUREMENT_331_PROJECT_PROCESS_OBSERVATION_ANCHOR')
            text = text.replace(output_start, '    const stderrKinds=new Set();')
            text = text.replace('    let stderrBoundary="";\n    child.stderr.on("data",chunk=>{',
                '    const observeOutput=stream=>{\n      let stderrBoundary="";\n      stream.on("data",chunk=>{')
            text = text.replace('        module_resolution:', r'''        jest_exit:/process\.exit called with|Jest worker encountered/u,
        process_limit:/\bEAGAIN\b|Resource temporarily unavailable/u,
        filesystem:/\b(?:EACCES|EMFILE)\b/u,
        module_resolution:''')
            text = text.replace(output_end, '      });\n    };\n    observeOutput(child.stdout);\n    observeOutput(child.stderr);\n    exited=once(child,"close");')
            text = text.replace('stderrKinds:[...stderrKinds].sort(),',
                'processOutputKinds:[...stderrKinds].sort(),')
            memory_file = '/sys/fs/cgroup/memory.events'
            failure_call = '...firstFailure(report,stderrKinds,child.signalCode)'
            if text.count(failure_call) != 1:
                raise ValueError('PROCUREMENT_331_PROJECT_MEMORY_OBSERVATION_ANCHOR')
            text = text.replace(failure_call, failure_call + f''',
        cgroupMemoryEvents:fs.existsSync("{memory_file}")
          ?Object.fromEntries([...fs.readFileSync("{memory_file}","utf8")
            .matchAll(/^(oom|oom_kill|oom_group_kill) (\\d{{1,12}})$/gmu)].map(([,key,value])=>[key,Number(value)]))
          :undefined''')
        anchor = '    const ownerTarget=new URL(context.ownerUrl);'
        observation = '''    const detailAcl=await context.sql(`SELECT jsonb_build_object(
      'activity',has_function_privilege('project_business_scope_runtime','public.jg_read_payment_detail_activity_v1(text,text,text)','EXECUTE'),
      'agreement',has_function_privilege('project_business_scope_runtime','public.jg_read_payment_contract_agreement_detail_v1(text,text,text)','EXECUTE'),
      'allocations',has_function_privilege('project_business_scope_runtime','public.jg_read_payment_detail_allocations_v1(text,text,text)','EXECUTE'),
      'snapshots',has_function_privilege('project_business_scope_runtime','public.jg_read_payment_detail_snapshots_v1(text,text,text,boolean)','EXECUTE')
    );`);
    receipt.paymentDetailExecute=JSON.parse(detailAcl.stdout);
'''
        if text.count(anchor) != 1:
            raise ValueError('PROCUREMENT_320_PAYMENT_DETAIL_OBSERVATION_ANCHOR')
        text = text.replace(anchor, observation + anchor)
        anchor = '  await ownerSql("ROLE_SETUP",defaultSetup);'
        reads = r'''  const currentSetup=defaultSetup.replace(/\nCOMMIT;\s*$/u,`
    GRANT SELECT (id,"paymentRequestId","paymentExecutionId","amountCents","receivedAt","fundRegistrationId")
      ON public."PaymentExecutionRefund" TO project_business_scope_runtime;
    GRANT SELECT (id,"paymentRequestId",status,"amountDeltaCents")
      ON public."PaymentExecutionCorrection" TO project_business_scope_runtime;
    COMMIT;`);
  condition(currentSetup!==defaultSetup,"PROJECT_SCOPE_329_PAYMENT_DETAIL_READS");
  await ownerSql("ROLE_SETUP",currentSetup);'''
        if text.count(anchor) != 1:
            raise ValueError('PROCUREMENT_320_PROJECT_READ_ANCHOR')
        text = text.replace(anchor, reads)
        spec = out / 'workspace/services/api/src/database/project-business-scope-http-postgres.spec.ts'
        fixture = spec.read_text()
        reviewers = {
            '  let financeDirector: Actor;': '  let financeDirector: Actor;\n  let contractDirector: Actor;\n  let deputyGm: Actor;',
            '    await person("contract_director", [null]);':
                '    contractDirector = await person("contract_director", [null]);\n    deputyGm = await person("deputy_general_manager", [null]);',
            'materialDirector, financeDirector, employee]) {':
                'materialDirector, financeDirector, contractDirector, deputyGm, employee]) {',
            'for (const actor of [financeDirector, chairman]) {':
                'for (const actor of [financeDirector, contractDirector, deputyGm, chairman]) {',
            'for (const reviewer of [secondManager, financeDirector, chairman]) {':
                'for (const reviewer of [secondManager, financeDirector, deputyGm, chairman]) {',
        }
        for old, new in reviewers.items():
            if fixture.count(old) != 1:
                raise ValueError('PROCUREMENT_320_PROJECT_APPROVAL_REVIEWER_ANCHOR')
            fixture = fixture.replace(old, new)
        signature = '  async function advanceInput() {'
        coordinates = '''  function paymentApprovalCoordinates(context: Record<string, unknown>) {
    const { expectedPaymentUpdatedAt, expectedApprovalInstanceId, expectedNodeIndex, expectedApprovalUpdatedAt } = context;
    return { expectedPaymentUpdatedAt, expectedApprovalInstanceId, expectedNodeIndex, expectedApprovalUpdatedAt };
  }

'''
        if fixture.count(signature) != 1:
            raise ValueError('PROCUREMENT_320_PROJECT_APPROVAL_HELPER_ANCHOR')
        fixture = fixture.replace(signature, coordinates + signature)
        start = fixture.index('  it("普通付款继承合同项目，错误全局项目经理或其他项目经理都不能代批"')
        end = fixture.index('  it("公司级合同经办可选所有启用项目，项目经办只可选所属项目"', start)
        payment_case = fixture[start:end]
        context_uses = {
            'firstView': 2, 'managerView': 1, 'view': 1, 'directorView': 1,
            'selfView': 2, 'pendingView': 2, 'delegatedView': 1,
        }
        for detail, expected in context_uses.items():
            spread = f'...{detail}.body.reviewApprovalContext'
            if payment_case.count(spread) != expected:
                raise ValueError('PROCUREMENT_320_PROJECT_APPROVAL_COORDINATES_ANCHOR')
            payment_case = payment_case.replace(spread, f'...paymentApprovalCoordinates({detail}.body.reviewApprovalContext)')
        fixture = fixture[:start] + payment_case + fixture[end:]
        current_fixture = (workspace / spec.relative_to(out / 'workspace')).read_text()
        loan_regions = [
            ('      const claim = await request("/expense-claims", materialDirector,',
             '      const position = await db.position.findUniqueOrThrow'),
            ('    const input = { claimType: ',
             '    expect((await request("/expense-claims", materialDirector, { ...input, applicantUserId: materialDirector.id }))'),
        ]
        for start_marker, end_marker in loan_regions:
            if any(text.count(start_marker) != 1 for text in (fixture, current_fixture)):
                raise ValueError('PROCUREMENT_329_EXPENSE_INTAKE_FIXTURE_ANCHOR')
            start = fixture.index(start_marker)
            end = fixture.index(end_marker, start)
            current_start = current_fixture.index(start_marker)
            current_end = current_fixture.index(end_marker, current_start)
            fixture = fixture[:start] + current_fixture[current_start:current_end] + fixture[end:]
        write(spec, fixture.encode())
    if lane == 'general16':
        anchor = '  await ownerSql("ROLE_SETUP",roleSetup("procurement",database,password));'
        reads = r'''  const originalSetup=roleSetup("procurement",database,password);
  const currentSetup=originalSetup.replace(/\nCOMMIT;\s*$/u,`
    GRANT SELECT (id,"procurementId","supplierName","effectiveTotalAmountCents","createdAt")
      ON public."ActualPurchaseBatch" TO general_procurement_runtime;
    GRANT SELECT (id,"executionType","expenseClaimPaymentExecutionId","amountCents","receivedAt",
      reason,"evidenceReference","accountId","recordedByUserId","createdAt")
      ON public."PaymentExecutionRefund" TO general_procurement_runtime;
    DO $scope$ BEGIN
      IF EXISTS (
        SELECT FROM unnest(ARRAY['public."ActualPurchaseBatch"'::regclass,'public."PaymentExecutionRefund"'::regclass]) r(oid)
        WHERE has_table_privilege('general_procurement_runtime',r.oid,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
          OR has_any_column_privilege('general_procurement_runtime',r.oid,'INSERT,UPDATE,REFERENCES')
      ) THEN RAISE EXCEPTION 'PROCUREMENT_329_READ_SCOPE'; END IF;
    END $scope$;
    COMMIT;`);
  condition(currentSetup!==originalSetup,"PROCUREMENT_329_BUSINESS_READS");
  await ownerSql("ROLE_SETUP",currentSetup);
'''
        if text.count(anchor) != 1:
            raise ValueError('PROCUREMENT_329_BUSINESS_READ_ANCHOR')
        text = text.replace(anchor, reads.rstrip())
        failure_anchor = '        pgPermission,\n        browser:'
        observation = r'''        pgPermission,
        jestReport:report?"present":"missing",
        processSignal:/^SIG(?:ABRT|KILL|TERM)$/u.test(exit[1]??"")?exit[1]:undefined,
        processFailureKinds:Object.entries({
          jest_exit:/process\.exit called with|Jest worker encountered/u,
          heap:/JavaScript heap out of memory|\bENOMEM\b/u,
          filesystem:/\b(?:ENOSPC|EMFILE|EACCES)\b/u,
          process_limit:/\bEAGAIN\b|Resource temporarily unavailable/u,
          browser_launch:/browserType\.launch|Failed to launch browser/iu,
          browser_deadline:/config\.webServer|Test timeout of [0-9]+ms exceeded/iu,
          unhandled_exception:/UnhandledPromiseRejection|uncaughtException/u,
          test_summary:/Test Suites:|Tests:/u
        }).filter(([,pattern])=>pattern.test(rawOutput)).map(([kind])=>kind),
        browser:'''
        if text.count(failure_anchor) != 1:
            raise ValueError('PROCUREMENT_329_GENERAL_FAILURE_OBSERVATION_ANCHOR')
        text = text.replace(failure_anchor, observation)
        if count == 331:
            a05_anchor = '  runtime.searchParams.set("connection_limit","2");'
            if text.count(a05_anchor) != 1:
                raise ValueError('PROCUREMENT_331_A05_ANCHOR')
            text = text.replace(a05_anchor, a05_anchor + r'''
  if(process.env.JG_PROCUREMENT_A05==="1"){
    receipt.stages.push("PROCUREMENT_A05_ORGANIZATION_AUTHORITY");
    try{
      const sequence='public."PersonnelChange_sequence_seq"';
      const preimage=await ownerSql("APPROVED_SCOPE_READ",`SELECT (NOT has_sequence_privilege('${role}','${sequence}','USAGE,SELECT,UPDATE'))::text`);
      condition(preimage.stdout.trim()==="true","PROCUREMENT_A05_SEQUENCE_PREIMAGE");
      const restricted=await ownerSql("ROLE_SETUP",`
        GRANT USAGE ON SEQUENCE ${sequence} TO ${role};
        SELECT (has_sequence_privilege('${role}','${sequence}','USAGE') AND
          NOT has_sequence_privilege('${role}','${sequence}','SELECT,UPDATE,USAGE WITH GRANT OPTION'))::text`);
      condition(restricted.stdout.trim()==="true","PROCUREMENT_A05_SEQUENCE_SCOPE");
      receipt.personnelHistorySequence={usage:true,readOrReset:false};
      const api="/qualification/workspace/services/api";
      const roots=path.join(api,"test-support");
      const reportFile=path.join(workDir,"procurement-a05.json");
      const result=require("node:child_process").spawnSync(process.execPath,[path.join(api,"node_modules/jest/bin/jest.js"),
        "--runInBand","--roots",roots,"--runTestsByPath",path.join(roots,"task426-a05-general-procurement.http.pg.spec.ts"),
        "--json","--outputFile",reportFile],{cwd:api,stdio:"ignore",timeout:180_000,env:{
          PATH:"/usr/local/bin:/usr/bin:/bin",HOME:workDir,TMPDIR:workDir,NODE_ENV:"test",CI:"true",
          DATABASE_URL:runtime.toString(),FILE_STORAGE_DRIVER:"local",FILE_STORAGE_ROOT:storage,
          APPROVAL_SMS_ENABLED:"false",SMS_ENABLED:"false",RUN_GENERAL_PROCUREMENT_PG16:"1",JG_PROCUREMENT_OWNED_RUN_ID:runId
        }});
      const report=fs.existsSync(reportFile)?JSON.parse(fs.readFileSync(reportFile,"utf8")):null;
      const assertion=report?.testResults?.[0]?.assertionResults?.[0]?.failureMessages?.join(" ")??"";
      receipt.approvalA05={exit:result.status,signal:result.signal,passed:report?.numPassedTests,failed:report?.numFailedTests,
        frame:/task426-a05-general-procurement[.]http[.]pg[.]spec[.]ts:(\d{1,5}):(\d{1,4})/u.exec(assertion)?.slice(1),
        roleRemovalPreview:/A05_ROLE_REMOVAL_PREVIEW ([1-5][0-9]{2}) (\d{1,4}|-) ([a-z_,]{1,250}|-)/u.exec(assertion)?.slice(1),
        roleRemovalApply:/A05_ROLE_REMOVAL_APPLY ([1-5][0-9]{2})/u.exec(assertion)?.[1]};
      condition(result.status===0&&report?.numTotalTests===1&&report?.numPassedTests===1,"PROCUREMENT_331_A05_JEST");
    }finally{
      await ownerSql("ROLE_TEARDOWN",roleTeardown("procurement",database));
    }
    return;
  }''')
            normal_result = "receipt.status='GENERAL_PROCUREMENT_ORIGINAL_15_PLUS_1_331_PASSED';"
            if text.count(normal_result) != 1:
                raise ValueError('PROCUREMENT_331_A05_RESULT_ANCHOR')
            text = text.replace(normal_result, 'receipt.status=process.env.JG_PROCUREMENT_A05==="1"'
                '?"PROCUREMENT_A05_331_PASSED":"GENERAL_PROCUREMENT_ORIGINAL_15_PLUS_1_331_PASSED";')
        if count >= 331:
            resource_anchor = '  let rawOutput="";'
            counters_anchor = '        jestReport:report?"present":"missing",'
            if text.count(resource_anchor) != 1 or text.count(counters_anchor) != 1:
                raise ValueError('PROCUREMENT_331_GENERAL_RESOURCE_ANCHOR')
            text = text.replace(resource_anchor, r'''  const resourceCounters=()=>Object.fromEntries(
    [["memory.events",["oom","oom_kill","oom_group_kill"]],["pids.events",["max"]]].flatMap(([file,keys])=>{
      const target="/sys/fs/cgroup/"+file;
      if(!fs.existsSync(target))return [];
      return fs.readFileSync(target,"utf8").split("\n").flatMap(line=>{
        const [key,value]=line.split(" ");
        return keys.includes(key)&&/^\d{1,12}$/u.test(value??"")?[[file+":"+key,Number(value)]]:[];
      });
    }));
  const resourcesBefore=resourceCounters();
  let rawOutput="";''')
            text = text.replace(counters_anchor, counters_anchor + '''
        scopeResourceChange:Object.fromEntries(Object.entries(resourceCounters()).flatMap(([key,value])=>
          Object.hasOwn(resourcesBefore,key)?[[key,value-resourcesBefore[key]]]:[])),''')
    if voucher:
        anchor='const ownerSql=createOwnerSql(context.sql,receipt);'
        setup='await ownerSql("ROLE_SETUP",currentSetup);'
        teardown='ownerSql("ROLE_TEARDOWN",roleTeardown('
        if text.count(anchor)!=1 or text.count(setup)!=1 or text.count(teardown)!=1:
            raise ValueError('PROCUREMENT_354_ROLE_CONSUMER')
        text=text.replace(anchor,anchor+'\n  const voucherRole=require("./voucher-role.cjs").bindVoucherRole(context,receipt,role,ownerSql);')
        text=text.replace(setup,'await voucherRole.setup(currentSetup,password);')
        text=text.replace(teardown,'voucherRole.teardown(roleTeardown(')
        if lane == 'project11':
            alias='pin.replaceAll("general_procurement_runtime",role)'
            if text.count(alias)!=1:
                raise ValueError('PROCUREMENT_354_PROJECT_ALIAS_SCOPE')
            text=text.replace(alias,'voucherRole.bindRegisteredAliasOwner('+alias+')')
        write(out/'voucher-role.cjs', read(plan/'voucher-role.cjs'))
    write(consumer,text.encode())
for name in ['owner-observation.cjs', *(
    ['project-scope-http-report.cjs', 'project-scope-browser-report.cjs', 'project-scope-browser-pins.json']
    if lane == 'project11' else []
)]:
    material = read(runtime / name)
    if digest(material) != original['runtime'][name]:
        raise ValueError(f'PROCUREMENT_295_REPORT_PIN {name}')
    if voucher and name == 'project-scope-browser-report.cjs':
        text = material.decode()
        anchors = {
            '          seen.set(key,status);': r'''          const result=test.results[0];
          const message=[result.error,...(result.errors??[])].map(error=>error?.message??'').join('\n');
          const missing=/error while loading shared libraries: (lib[A-Za-z0-9_.-]{1,80})/u.exec(message)?.[1];
          const signal=/\b(SIG(?:ABRT|BUS|ILL|KILL|SEGV|TRAP))\b/u.exec(message)?.[1];
          const errorKind=missing?'MISSING_LIBRARY':/Executable doesn't exist/u.test(message)?'ENGINE_NOT_INSTALLED':
            /browserType\.launch|browser process exited|Target page, context or browser has been closed/u.test(message)?'ENGINE_LAUNCH':
            /expect\(|AssertionError/u.test(message)?'ASSERTION':undefined;
          seen.set(key,{status,...(errorKind&&{errorKind}),...(signal&&{signal}),...(missing&&{missing})});''',
            "status:seen.get(c.id+':'+project)??'MISSING'": "...(seen.get(c.id+':'+project)??{status:'MISSING'})",
        }
        for before,after in anchors.items():
            if text.count(before)!=1:
                raise ValueError('PROCUREMENT_354_PROJECT_BROWSER_WITNESS')
            text=text.replace(before,after)
        material=text.encode()
    write(out / ('procurement-owner-observation.cjs' if name == 'owner-observation.cjs' else name), material)
print(json.dumps({'lane': lane, 'candidateDriftPaths': len(seen),
                  'runtimeWorkspaceOverlays': len([p for p in (out/'workspace').rglob('*') if p.is_file()])}))
