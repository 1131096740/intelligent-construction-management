from pathlib import Path, PurePosixPath
import gzip
import hashlib
import json
import runpy
import subprocess
import sys
import tarfile
import tempfile

archive, common, workspace, out, source = map(Path,sys.argv[1:])
plan=Path(__file__).parent
pins=json.loads((archive/'pins.json').read_text())
for name, expected in pins['resources'].items():
    if hashlib.sha256((archive/name).read_bytes()).hexdigest()!=expected:
        raise SystemExit('ONBOARDING_295_ARCHIVE_PIN '+name)
source_record=json.loads(source.read_text())
count=source_record['migrationCount']
mode=source_record.get('mode')
text_direct=mode=='text-direct-330'
voucher=mode=='voucher-354'
payment_refund=mode=='payment-refund-353' or voucher
company=payment_refund or mode=='company-history-352'
signed_settlement=company or mode=='signed-settlement-350'
precision=signed_settlement or mode=='expense-witness-349'
expense_witness=precision or mode=='expense-witness-346'
historical_settlement=mode=='historical-settlement-334' or expense_witness
upward_archive=mode=='upward-archive-332' or historical_settlement
payment_remainder=mode=='payment-remainder-331' or upward_archive
forward=mode=='current-320' or text_direct or payment_remainder
if count!={'voucher-354':354,'payment-refund-353':353,'company-history-352':352,'signed-settlement-350':350,'expense-witness-349':349,'expense-witness-346':346,'historical-settlement-334':334,'upward-archive-332':332,'payment-remainder-331':331,'text-direct-330':330,'current-320':329}.get(mode,295):
    raise SystemExit('ONBOARDING_SOURCE_LEDGER')
application_tree=source_record['sourceTree'] if forward else '67644d9465a0ab4ee80ede099139d9c129d66f14'
if forward:
    import re
    if not re.fullmatch('[0-9a-f]{40}',application_tree):
        raise SystemExit('ONBOARDING_320_SOURCE_TREE')
old=json.loads(gzip.decompress((archive/'workspace-inputs.json.gz').read_bytes()))
expected_drift=json.loads((plan/f'onboarding-{329 if forward else 295}-source-drift.json').read_text())
if text_direct or payment_remainder:
    expected_drift.update(json.loads((plan/'onboarding-330-source-drift.json').read_text()))
additional={}
test_overrides={}
if payment_remainder:
    candidate_drift=json.loads((plan/'onboarding-331-source-drift.json').read_text())
    if upward_archive:
        candidate_drift.update(json.loads((plan/'onboarding-332-source-drift.json').read_text()))
    if historical_settlement:
        candidate_drift.update(json.loads((plan/'onboarding-334-source-drift.json').read_text()))
    if expense_witness:
        candidate_drift.update(json.loads((plan/'onboarding-346-source-drift.json').read_text()))
    if precision:
        candidate_drift.update(json.loads((plan/'onboarding-349-source-drift.json').read_text()))
    if signed_settlement:
        candidate_drift.update(json.loads((plan/'onboarding-350-source-drift.json').read_text()))
    if company:
        candidate_drift.update(json.loads((plan/'onboarding-352-source-drift.json').read_text()))
    if payment_refund:
        candidate_drift.update(json.loads((plan/'onboarding-353-source-drift.json').read_text()))
    expected_drift.update({name:digest for name,digest in candidate_drift.items() if name in old['files']})
    # Also pin reviewed files absent from the sealed inventory.
    additional={name:digest for name,digest in candidate_drift.items() if name not in old['files']}
if voucher:
    import re
    if not re.fullmatch('[0-9a-f]{40}',source_record.get('sourceSha','')):
        raise SystemExit('ONBOARDING_SOURCE_LEDGER')
    root=Path(__file__).resolve().parents[4]
    tree=subprocess.check_output(['git','-C',str(root),'rev-parse',source_record['sourceSha']+'^{tree}'],text=True).strip()
    if tree!=application_tree:
        raise SystemExit('ONBOARDING_SOURCE_LEDGER')
    verify_jxc_inputs = runpy.run_path(str(plan.parent / 'jxc_sso_354_inputs.py'))['jxc_sso_inputs']
    jxc_inputs = verify_jxc_inputs(root, workspace, source_record['sourceSha'], scope='onboarding')
    for name, entry in jxc_inputs.items():
        if name in old['files']:
            expected_before = expected_drift.get(name, old['files'][name])
            if expected_before != entry['historicalSha256']:
                raise SystemExit('ONBOARDING_354_JXC_SSO_CLOSURE ' + name)
        elif name in additional:
            if additional[name] != entry['historicalSha256']:
                raise SystemExit('ONBOARDING_354_JXC_SSO_CLOSURE ' + name)
    raw=subprocess.check_output(['git','-C',str(root),'ls-tree','-r','-z',source_record['sourceSha']])
    blobs={}
    for row in raw.split(b'\0'):
        if not row: continue
        metadata,name=row.split(b'\t',1);mode_value,kind,oid=metadata.decode().split(' ')
        if kind=='blob' and mode_value in ('100644','100755'):blobs[name.decode()]=oid
    def candidate_digest(name):
        file=workspace/name
        if name not in blobs:
            if file.exists() or file.is_symlink():raise SystemExit('ONBOARDING_354_SOURCE_INPUT')
            return None
        if not file.is_file() or file.is_symlink():raise SystemExit('ONBOARDING_354_SOURCE_INPUT')
        data=file.read_bytes()
        if hashlib.sha1(b'blob '+str(len(data)).encode()+b'\0'+data).hexdigest()!=blobs[name]:raise SystemExit('ONBOARDING_354_SOURCE_INPUT')
        return hashlib.sha256(data).hexdigest()
    original_353_drift=dict(expected_drift)
    candidate_values={name:candidate_digest(name) for name in old['files']}
    changes=json.loads((root/'services/api/prisma/production-install-changes.json').read_bytes())
    if changes.get('baseCommit')!='37da07d23d38f55ab7395d0ca7667cba4fa7524d':raise SystemExit('ONBOARDING_354_SOURCE_INPUT')
    migrations={f"services/api/prisma/migrations/{row['migration']}/migration.sql":row['candidateSha256'] for row in changes['migrations']}
    if len(migrations)!=len(changes['migrations']):raise SystemExit('ONBOARDING_354_SOURCE_INPUT')
    runtime_files=frozenset(('services/api/prisma/local-staged-current259-profile.cjs','services/api/prisma/local-staged-migration-acl.sql','services/api/prisma/local-staged-migration-controls.cjs',
        'services/api/prisma/local-staged-tail-qualification.cjs','services/api/prisma/task16-current259-access.json',
        'services/api/prisma/task16-current259-archive-install.cjs','services/api/prisma/task16-current259-catalog.cjs',
        'services/api/prisma/task16-current259-profile.cjs','services/api/prisma/task16-current259-role-provision.cjs',
        'services/api/prisma/task16-current259-seven-install.cjs','services/api/prisma/task16-current259-seven-preimage.cjs',
        'services/api/prisma/task16-schema205-scope.cjs','services/api/prisma/testdata/historical-qualification-schema.cjs',
        'services/api/src/clearing/clearing.service.ts',
        'services/api/src/contract/contract-direct-archive-runtime.ts'))
    ui_drift=json.loads((plan/'onboarding-354-source-drift.json').read_text())
    history_expense_page='apps/web-admin/src/pages/projects/HistoryExpensePage.vue'
    for name,expected in ui_drift.items():
        sealed_ui=name in old['files'] and name not in original_353_drift
        reviewed_additional_ui=name==history_expense_page and name in additional
        if (not name.startswith('apps/web-admin/') or not (sealed_ui or reviewed_additional_ui) or
                name.endswith(('.test.cjs','.test.ts','.spec.ts')) or not re.fullmatch('[0-9a-f]{64}',expected)):
            raise SystemExit('ONBOARDING_354_CANDIDATE_PIN '+name)
        value=candidate_values[name] if sealed_ui else candidate_digest(name)
        if value!=expected:
            raise SystemExit('ONBOARDING_354_CANDIDATE_PIN '+name)
    for name,value in candidate_values.items():
        if name.endswith(('.test.cjs','.test.ts','.spec.ts')) and value!=original_353_drift.get(name,old['files'][name]):
            preserved=subprocess.check_output(['git','-C',str(root),'show','37da07d23d38f55ab7395d0ca7667cba4fa7524d:'+name])
            expected=original_353_drift.get(name,old['files'][name])
            if hashlib.sha256(preserved).hexdigest()!=expected:
                raise SystemExit('ONBOARDING_354_ORIGINAL_TEST_UNCONFIRMED '+name)
            test_overrides[name]=preserved
            candidate_values[name]=expected
            value=expected
        if (value!=old['files'][name] and name not in original_353_drift and name not in ui_drift and
                name not in runtime_files and name not in jxc_inputs and migrations.get(name)!=value):
            raise SystemExit('ONBOARDING_354_SOURCE_INPUT '+name)
    expected_drift={name:value for name,previous in old['files'].items() if (value:=candidate_values[name])!=previous}
    for name,historical_digest in list(additional.items()):
        expected=ui_drift.get(name,historical_digest)
        value=candidate_digest(name)
        if name.endswith(('.test.cjs','.test.ts','.spec.ts')) and value!=expected:
            preserved=subprocess.check_output(['git','-C',str(root),'show','37da07d23d38f55ab7395d0ca7667cba4fa7524d:'+name])
            if hashlib.sha256(preserved).hexdigest()!=expected:
                raise SystemExit('ONBOARDING_354_ORIGINAL_TEST_UNCONFIRMED '+name)
            test_overrides[name]=preserved
            value=expected
        elif value!=expected and name!='services/api/prisma/dynamic-gate-353.cjs' and name not in jxc_inputs and migrations.get(name)!=value:
            raise SystemExit('ONBOARDING_354_SOURCE_INPUT '+name)
        additional[name]=value
    additional.update({name: entry['candidateSha256'] for name, entry in jxc_inputs.items()
                       if name not in old['files']})
actual={}
changes={}
absent=[]
for name, previous in old['files'].items():
    file=workspace/name
    if forward and name in expected_drift and expected_drift[name] is None and not file.exists() and not file.is_symlink():
        changes[name]=None
        absent.append(name)
        continue
    digest=hashlib.sha256(test_overrides[name] if name in test_overrides else file.read_bytes()).hexdigest()
    actual[name]=digest
    if digest!=previous:
        changes[name]=digest
if changes!=expected_drift:
    raise SystemExit('ONBOARDING_295_SOURCE_INPUT_DELTA '+str(sorted(changes.keys()^expected_drift.keys() | {k for k in changes.keys()&expected_drift.keys() if changes[k]!=expected_drift[k]})))
for name,content in test_overrides.items():
    target=out/'workspace-overrides'/name
    target.parent.mkdir(parents=True,exist_ok=True)
    target.write_bytes(content);target.chmod(0o644)
for name,want in additional.items():
    file=workspace/name
    if name not in test_overrides and (not file.is_file() or file.is_symlink() or hashlib.sha256(file.read_bytes()).hexdigest()!=want):
        raise SystemExit(f'ONBOARDING_{count}_ADDITIONAL_SOURCE_PIN '+name)
    actual[name]=want
with tarfile.open(archive/'lanes.tar.gz') as sealed:
    for row in sealed:
        rel=PurePosixPath(row.name)
        if not row.isfile() or rel.is_absolute() or '..' in rel.parts or rel.parts[0]!='lanes':
            raise SystemExit('ONBOARDING_295_ARCHIVE_PATH')
        file=out/row.name
        file.parent.mkdir(parents=True,exist_ok=True)
        with file.open('xb') as target:
            target.write(sealed.extractfile(row).read())
        file.chmod(0o644)
profiles=json.loads((archive/'lanes.json').read_text())
if any(name in profile['fixturePins'] for profile in profiles.values() for name in test_overrides):
    raise SystemExit('ONBOARDING_354_ORIGINAL_TEST_FIXTURE_COLLISION')
for lane in pins['lanes']:
    for name,sha in profiles[lane]['fixturePins'].items():
        file=out/'lanes'/lane/'fixtures'/name
        if hashlib.sha256(file.read_bytes()).hexdigest()!=sha:
            raise SystemExit('ONBOARDING_295_FIXTURE_PIN '+name)
    if forward and lane=='roster':
        fixture_name='services/api/src/database/project-roster-http-postgres.owned282.spec.ts'
        fixture_file=out/'lanes'/lane/'fixtures'/fixture_name
        fixture=fixture_file.read_text()
        current_fixture=(workspace/'services/api/src/database/project-roster-http-postgres.spec.ts').read_text()
        archived_case='  it("普通借款的后续项目经理审批阻止调出，实际退回后可调出且保留单据",'
        current_case='  it("零星费用的后续项目经理审批阻止调出，退回草稿后可调出且保留单据",'
        next_case='  it("本项目未交接转审和后续节点委托阻止调出，交接或到期后只移除本项目关系",'
        if (fixture.count(archived_case)!=1 or current_fixture.count(current_case)!=1
                or any(text.count(next_case)!=1 for text in (fixture,current_fixture))):
            raise SystemExit('ONBOARDING_329_ROSTER_EXPENSE_CASE_ANCHOR')
        start=fixture.index(archived_case)
        end=fixture.index(next_case,start)
        current_start=current_fixture.index(current_case)
        current_end=current_fixture.index(next_case,current_start)
        fixture_file.write_text(fixture[:start]+current_fixture[current_start:current_end]+fixture[end:])
        profiles[lane]['fixturePins'][fixture_name]=hashlib.sha256(fixture_file.read_bytes()).hexdigest()
    lane_root=out/'lanes'/lane
    entry=lane_root/'entry.cjs'
    text=entry.read_text().replace('290','295').replace('?.size!==289','?.size!==295')
    if forward:
        if text.count('_295_PASSED')!=1:
            raise SystemExit('ONBOARDING_320_STATUS_ANCHOR')
        text=text.replace('_295_PASSED',f'_{count}_PASSED')
    entry.write_text(text)
    runner=lane_root/'onboarding-full.cjs'
    text=runner.read_text()
    if text.count('a1be083076018686dd8afba68c44ff9c75502014')!=1:
        raise SystemExit('ONBOARDING_295_RUNTIME_ANCHOR')
    text=text.replace('a1be083076018686dd8afba68c44ff9c75502014',application_tree)
    if forward and lane=='roster':
        anchor="          return {caseSha256:createHash('sha256').update(test.fullName).digest('hex'),"
        frame=r"          const frame=/\bproject-roster-http-postgres(?:\.owned282)?\.spec\.ts:(\d{1,5}):(\d{1,4})\b/u.exec(failure);"
        if text.count(anchor)!=1:
            raise SystemExit('ONBOARDING_329_ROSTER_FAILURE_FRAME_ANCHOR')
        text=text.replace(anchor, frame+'\n'+anchor+'\n            ...(frame&&{frame:[Number(frame[1]),Number(frame[2])]}),',1)
    runner.write_text(text)
    if count in (331, 332, 334, 346, 349, 350, 352, 353, 354) and lane in ('reset-case12', 'lifecycle-mobile'):
        subprocess.run(['patch','--batch','--forward','--fuzz=0','--no-backup-if-mismatch','--silent',
                        str(runner),str(plan/'reset-case12-memory-observation.patch')],check=True)
    if lane=='roster':
        seed=lane_root/'onboarding-roster-seed.cjs'
        material=seed.read_bytes()
        if hashlib.sha256(material).hexdigest()!='9646d99e10a4aa3fde4bf7d9c5f4e9bd6a24cae83b5ae2bbeaa3a02e51b01b91' or material.count(b'a1be083076018686dd8afba68c44ff9c75502014')!=1:
            raise SystemExit('ONBOARDING_295_ROSTER_SEED_PREIMAGE')
        material=material.replace(b'a1be083076018686dd8afba68c44ff9c75502014',application_tree.encode())
        if voucher:
            for before,after in (
                (b'd.datdba=10',b'd.datdba=current_user::regrole::oid'),
                (b'current_user::regrole::oid=10',b"""current_user::regrole::oid<>10
      AND system_user=('scram-sha-256:'||session_user::text)
      AND EXISTS(SELECT FROM pg_catalog.pg_roles r WHERE r.oid=d.datdba
        AND NOT (r.rolsuper OR r.rolcreatedb OR r.rolcreaterole OR r.rolreplication OR r.rolbypassrls))"""),
            ):
                if material.count(before)!=1:
                    raise SystemExit('ONBOARDING_354_ROSTER_SEED_OWNER')
                material=material.replace(before,after)
        seed.write_bytes(material)
        subprocess.run(['node','--check',str(seed)],check=True)
    staged_scripts = [entry,runner]
    if forward:
        admission = lane_root/'task12-onboarding-282-admission.cjs'
        if hashlib.sha256(admission.read_bytes()).hexdigest()!='799d0d437bc7dee46f6426526b66cededadbf9f50143b929c8f9ff0491578a91':
            raise SystemExit('ONBOARDING_329_FILE_REGISTRY_PREIMAGE')
        subprocess.run(['patch','--batch','--forward','--fuzz=0','--silent',str(admission),
                        str(plan/'onboarding-signed-settlement-registry.patch')],check=True)
        if voucher:
            source=admission.read_text()
            if source.count('d.datdba = 10') != 1:
                raise SystemExit('ONBOARDING_354_DATABASE_OWNER')
            admission.write_text(source.replace('d.datdba = 10', 'd.datdba <> 10', 1))
            alias=lane_root/'task12-onboarding-metadata-alias.cjs'
            source=alias.read_text()
            for before,after,occurrences in (
                ('DECLARE\n', 'DECLARE\n  owner_oid oid := current_user::regrole::oid;\n', 1),
                ('OR current_user::regrole::oid <> 10', '''OR owner_oid = 10
    OR NOT EXISTS (SELECT FROM pg_catalog.pg_roles WHERE oid=owner_oid
      AND NOT (rolsuper OR rolcreatedb OR rolcreaterole OR rolreplication OR rolbypassrls))''', 1),
                ('datdba=10', 'datdba=owner_oid', 1),
                ('p.proowner=10', 'p.proowner=owner_oid', 2),
                ('grantee=10 AND grantor=10', 'grantee=owner_oid AND grantor=owner_oid', 1),
                ('c.relowner=10', 'c.relowner=owner_oid', 1),
                ('a.grantor<>10', 'a.grantor<>owner_oid', 1),
            ):
                if source.count(before)!=occurrences:
                    raise SystemExit('ONBOARDING_354_METADATA_ALIAS_OWNER')
                source=source.replace(before,after)
            alias.write_text(source)
            staged_scripts.append(alias)
            acl=lane_root/'onboarding-original-acl.cjs'
            original=acl.read_bytes()
            if hashlib.sha256(original).hexdigest()!='5fdcc65bb0756ca7056fc30c47881ca5819eca80c68685e2c23079cb9b359d33':
                raise SystemExit('ONBOARDING_354_ACL_SOURCE')
            source=original.decode()
            first=source.index('  for(const [setup,cleanup,message] of material.negatives){')
            last=source.index('  await check();\n  return Object.freeze',first)
            acl.write_text(source[:first]+'''  for(const [index] of material.negatives.entries()){
    context.fixtureRoles.onboardingAclCase('negative',index);
    await check();
  }
  for(let index=0;index<material.positives.length/3;index++){
    context.fixtureRoles.onboardingAclCase('positive',index);
    await check();
  }
  context.fixtureRoles.onboardingAclCase('rollback');
'''+source[last:])
            staged_scripts.append(acl)
        staged_scripts.append(admission)
    for file in staged_scripts:
        subprocess.run(['node','--check',str(file)],check=True)
manifest={'tree':application_tree,'sourceSha':source_record['sourceSha'],'files':actual}
if voucher:manifest['originalTestOverrides']={name:hashlib.sha256(data).hexdigest() for name,data in sorted(test_overrides.items())}
if forward:
    manifest['absent']=sorted(absent)
(out/'workspace-inputs.json').write_text(json.dumps(manifest,ensure_ascii=False)+'\n')
verifier=(archive/'verify-application-source.cjs').read_text()
verifier=verifier.replace(old['tree'],application_tree).replace('return {tree:manifest.tree,',"assert.equal(manifest.sourceSha,require('./contract-finance-source.json').sourceSha);\n  return {sourceSha:manifest.sourceSha,tree:manifest.tree,")
if forward:
    anchor='  for(const [file,want] of Object.entries(rows)){'
    if verifier.count(anchor)!=1:
        raise SystemExit('ONBOARDING_329_ABSENCE_CHECK_ANCHOR')
    verifier=verifier.replace(anchor, '''  for(const file of manifest.absent){
    assert.ok(!Object.hasOwn(rows,file),'ONBOARDING_329_ABSENCE_FIXTURE_CONFLICT');
    assert.throws(()=>fs.lstatSync(path.join(base,file)),{code:'ENOENT'},'ONBOARDING_329_WORKSPACE_EXPECTED_ABSENT');
  }
'''+anchor)
(out/'verify-application-source.cjs').write_text(verifier)
if forward:
    (out/'lanes.json').write_text(json.dumps(profiles,ensure_ascii=False)+'\n')
else:
    (out/'lanes.json').write_bytes((archive/'lanes.json').read_bytes())
installer=out/'installer.cjs'
if historical_settlement:
    subprocess.run(['node', str(plan/'../stage-historical-takeover-333.cjs'), str(out), 'historical-settlement-334'], check=True)
    if expense_witness:
        subprocess.run(['git','apply','--unidiff-zero',str((plan/'../expense-witness/installer.patch').resolve())],
                       cwd=out,check=True)
        if hashlib.sha256(installer.read_bytes()).hexdigest()!='50208a12c5ac61b396655807e87f8c86ea92db83aa2a3297c38f253735ce155d':
            raise SystemExit('ONBOARDING_346_INSTALLER_PREIMAGE')
        if precision:
            subprocess.run(['git','apply','--unidiff-zero',str((plan/'../expense-witness/installer-349.patch').resolve())],
                           cwd=out,check=True)
            if hashlib.sha256(installer.read_bytes()).hexdigest()!='a38d1424c1f096d1ed43cffbdd70f99521281a30d09bf5792261a4bbd3ff540a':
                raise SystemExit('ONBOARDING_349_INSTALLER_PREIMAGE')
        if signed_settlement:
            subprocess.run(['git','apply','--unidiff-zero',str((plan/'../expense-witness/installer-350.patch').resolve())],
                           cwd=out,check=True)
            if hashlib.sha256(installer.read_bytes()).hexdigest()!='092c7fc57d3c8c9a065264cee5b0253b2b91497448198ab02ed46362be6ee2c0':
                raise SystemExit('ONBOARDING_350_INSTALLER_PREIMAGE')
        if company:
            subprocess.run(['git','apply','--unidiff-zero',str((plan/'../expense-witness/installer-352.patch').resolve())], cwd=out,check=True)
            if hashlib.sha256(installer.read_bytes()).hexdigest()!='ff94f00f81a0610558e405d0c7dbf17536c4db663276f12fe31fd336777ee98c':
                raise SystemExit('ONBOARDING_352_INSTALLER_PREIMAGE')
        if payment_refund:
            subprocess.run(['git','apply','--unidiff-zero',str((plan/'../expense-witness/installer-353.patch').resolve())], cwd=out,check=True)
            expected=subprocess.check_output(['node','-p','require(process.argv[1]).installerSha256',str((plan/'../payment-refund-353-profile.cjs').resolve())],text=True).strip()
            if hashlib.sha256(installer.read_bytes()).hexdigest()!=expected:
                raise SystemExit('ONBOARDING_353_INSTALLER_PREIMAGE')
        if voucher:
            with tempfile.TemporaryDirectory(prefix='jg-onboarding-354-') as tmp:
                candidate=Path(tmp)/'material'
                subprocess.run([sys.executable,str(plan/'../stage-payment-execution.py'),str(root/'.github/task12-install-290/payment'),str(common),str(candidate),'--voucher-354'],check=True)
                for name in ('installer.cjs','terminal.cjs','terminal.json','payout-terminal.cjs','multi-witness.cjs','upward-archive-332-profile.cjs','historical-takeover-333-profile.cjs','historical-settlement-334-profile.cjs','expense-witness-345-profile.cjs','expense-witness-346-profile.cjs','expense-witness-349-profile.cjs','expense-witness-prefixes.json','signed-settlement-350-profile.cjs','company-history-352-profile.cjs','payment-refund-353-profile.cjs','voucher-354-profile.cjs','candidate-ledger-replacements.json'):
                    target = out / name
                    target.write_bytes((candidate / name).read_bytes())
                    target.chmod(0o644)
                baseline = out/'workspace-overrides/services/api/prisma/task16-backup-acl-baseline.cjs'
                baseline.parent.mkdir(parents=True, exist_ok=True)
                baseline.write_bytes((candidate/'task16-backup-acl-named-fixture.cjs').read_bytes())
                baseline.chmod(0o644)
else:
    installer.write_bytes((common/'installer.cjs').read_bytes())
if text_direct or payment_remainder:
    role_patch, marker, old_entry = (plan/'installer-onboarding.patch').read_bytes().rpartition(b'\n@@ -1388,3 ')
    if not marker or old_entry.count(b'module.exports.withInstalled295Onboarding')!=1:
        raise SystemExit('ONBOARDING_330_INSTALLER_ENTRY_ANCHOR')
    if voucher:
        subprocess.run([sys.executable, str(plan/'stage-voucher-role.py'), str(installer)], check=True)
    else:
        subprocess.run(['patch','--batch','--forward','--fuzz=0','--silent',str(installer)],
                        input=role_patch+b'\n',check=True)
    if expense_witness:
        with installer.open('a') as script:
            script.write("""
module.exports.withInstalled295Onboarding = receipt => {
  const source=require('./contract-finance-source.json');
  const historical=require('./historical-settlement-334-profile.cjs');
  const consume=async context=>{
    historical.assertFinanceInstallation(receipt,{...source,tails:source.tails.slice(0,39)});
    const verify=async ()=>
      assertOutsideWitness(289,JSON.parse((await context.sql(outsideWitnessSql(289,true,true))).stdout.trim()));
    await verify();
    RUN_ONBOARDING
    await verify();
    receipt.sameInstancePostConsume=true;
  };
SOURCE_RECEIPT  return require('./payment-execution-EXPENSE_COUNT.cjs').install(receipt,consume,source);
};
""".replace('EXPENSE_COUNT',str(353 if voucher else count))
                     .replace('RUN_ONBOARDING', """try { await require('./onboarding-full.cjs').run(context,receipt); }
    finally { context.fixtureRoles.drop('onboarding-reader'); context.fixtureRoles.drop('onboarding'); }""" if voucher else "await require('./onboarding-full.cjs').run(context,receipt);")
                     .replace('SOURCE_RECEIPT','  receipt.sourceSha=source.sourceSha;\n' if signed_settlement else ''))
    else:
        profile_name,installer_method={
            330: ('text-direct-330-profile.cjs','withCombined330TextAgreement'),
            331: ('payment-remainder-331-profile.cjs','withCombined331PaymentRemainder'),
            332: ('upward-archive-332-profile.cjs','withCombined332UpwardArchive'),
            334: ('historical-settlement-334-profile.cjs','withCombined334HistoricalSettlement'),
        }[count]
        with installer.open('a') as script:
            script.write("""
module.exports.withInstalled295Onboarding = receipt => {
  const source=require('./contract-finance-source.json');
  const profile=require('./PROFILE_NAME');
  profile.assertSource(source,source.sourceSha,require('./multi-witness.cjs').final);
  const consume=async context=>{
    profile.assertInstallation(receipt,source);
    const verify=async ()=>
      assertOutsideWitness(289,JSON.parse((await context.sql(outsideWitnessSql(289,trueUPWARD_ARCHIVE_ARG))).stdout.trim()));
    await verify();
    await require('./onboarding-full.cjs').run(context,receipt);
    await verify();
    receipt.sameInstancePostConsume=true;
  };
  return module.exports.INSTALLER_METHOD(receipt,consume,{
    sourceTree:source.sourceTree,migrations:'/qualification/workspace/services/api/prisma/migrations',tails:source.tails
  });
};
""".replace('PROFILE_NAME',profile_name).replace('INSTALLER_METHOD',installer_method)
                     .replace('UPWARD_ARCHIVE_ARG',',true' if upward_archive else '')
                     .replace('profile.assertSource(source,source.sourceSha,', 'profile.assertSource(source,' if historical_settlement else 'profile.assertSource(source,source.sourceSha,')
                     .replace('profile.assertInstallation', 'profile.assertFinanceInstallation' if historical_settlement else 'profile.assertInstallation'))
else:
    subprocess.run(['patch','--batch','--forward','--fuzz=0','--silent',str(installer),str(plan/'installer-onboarding.patch')],check=True)
if count==334 and hashlib.sha256(installer.read_bytes()).hexdigest() != '12ab29cc7ebd344552362cec76aa7d178fd2e7887363ff18a1cb74614088d10d':
    raise SystemExit('ONBOARDING_334_INSTALLER_POSTIMAGE')
expense_installer_pins = {
    346: '24c6a40b9c09729661eeb8dac4916b8e2c3249489c264b355c3c59d41f4b2e04',
    349: 'ffc7376f8c65a98b5ddb8b3da01254c10957f306e4abe83531c38221e79b5238',
    350: '21fc66adb737dcdfff3f32377eba14c650b87101b16599a73d92f4fa03b7c98f',
    352: '3cce2c252194bba5842bc1a5fce254022b383d9a7bc6f4da42d73d5682516730',
    353: '3aa161b5423d371d7602bc8c92612b35211326a6377c43ab24e9e40088d4b172',
}
if expense_witness and not voucher and hashlib.sha256(installer.read_bytes()).hexdigest() != expense_installer_pins[count]:
    raise SystemExit(f'ONBOARDING_{count}_INSTALLER_POSTIMAGE')
subprocess.run(['node','--check',str(installer)],check=True)
for file in [out/'workspace-inputs.json',out/'verify-application-source.cjs',out/'lanes.json',installer]:
    file.chmod(0o644)
