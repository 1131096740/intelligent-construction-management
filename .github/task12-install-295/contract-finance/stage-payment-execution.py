import hashlib
import json
import re
import shutil
import subprocess
import sys
from pathlib import Path

archive_arg, common_arg, stage_arg, *options = sys.argv[1:]
if options == ['--voucher-354']:
    # Preserve the exact 353 material; only the staged candidate copy changes.
    subprocess.run([sys.executable, __file__, archive_arg, common_arg, stage_arg, '--payment-refund-353'], check=True)
    installer = Path(stage_arg) / 'installer.cjs'
    contents = installer.read_text()
    root = Path(__file__).resolve().parents[3]
    base = '37da07d23d38f55ab7395d0ca7667cba4fa7524d'
    manifest = json.loads((root / 'services/api/prisma/production-migration-source.json').read_text())
    entries = manifest['migrations']
    if len(entries) != 354:
        raise SystemExit('PAYMENT_354_LEDGER_COUNT')
    candidate = []
    historical = []
    changes = json.loads((root / 'services/api/prisma/production-install-changes.json').read_text())
    if changes['baseCommit'] != base:
        raise SystemExit('PAYMENT_354_HISTORY_SOURCE')
    allowed = {row['migration']: row for row in changes['migrations']}
    if len(allowed) != len(changes['migrations']):
        raise SystemExit('PAYMENT_354_HISTORY_CHANGES')
    seen = set()
    changed_sources = []
    for index, entry in enumerate(entries):
        name, digest = entry['name'], entry['sha256']
        file = f'services/api/prisma/migrations/{name}/migration.sql'
        if hashlib.sha256((root / file).read_bytes()).hexdigest() != digest:
            raise SystemExit('PAYMENT_354_CANDIDATE_SOURCE')
        candidate.append(dict(name=name, sha256=digest, finished=True, rolledBack=False))
        if index < 353:
            original = subprocess.check_output(['git', '-C', str(root), 'show', base + ':' + file])
            old = hashlib.sha256(original).hexdigest()
            historical.append(dict(name=name, sha256=old, finished=True, rolledBack=False))
            if old != digest:
                row = allowed.get(name)
                if index < 203 or not row or row['baseSha256'] != old or row['candidateSha256'] != digest:
                    raise SystemExit('PAYMENT_354_HISTORY_CHANGES')
                seen.add(name)
                if index < 334:
                    changed_sources.append((name, original.decode(), (root / file).read_text()))
    if seen != set(allowed):
        raise SystemExit('PAYMENT_354_HISTORY_CHANGES')
    subprocess.run(['node', '-e',
        "const p=require(process.argv[1]),r=JSON.parse(require('fs').readFileSync(0,'utf8'));for(let n=292;n<=354;n++)p.assertPrefix(n,r.slice(0,n));",
        str((Path(__file__).parent / 'voucher-354-profile.cjs').resolve())],
        input=json.dumps(candidate), text=True, check=True, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
    def ledger_hash(rows):
        return hashlib.sha256(json.dumps(rows, separators=(',', ':'), ensure_ascii=False).encode()).hexdigest()
    old_final = subprocess.check_output(['node', '-p',
        "require(process.argv[1]).ledgerSha256", str((Path(__file__).parent / 'payment-refund-353-profile.cjs').resolve())], text=True).strip()
    if ledger_hash(historical) != old_final:
        raise SystemExit('PAYMENT_354_HISTORY_LEDGER')
    # The 291 predecessor and 292 successor are candidate facts.  Keep the
    # historical scope untouched; the caller separately binds the candidate tree.
    candidate_292 = candidate[:292]
    candidate_scope = {
        'prefixCount': 291,
        'prefixLedgerSha256': ledger_hash(candidate_292[:291]),
        'terminal': candidate_292[291],
        'expectedLedgerSha256': ledger_hash(candidate_292),
    }
    candidate_sql = root / 'services/api/prisma/migrations' / candidate_292[291]['name'] / 'migration.sql'
    if hashlib.sha256(candidate_sql.read_bytes()).hexdigest() != candidate_scope['terminal']['sha256']:
        raise SystemExit('PAYMENT_354_292_SQL')
    (Path(stage_arg) / 'candidate-292-scope.json').write_text(json.dumps(candidate_scope, sort_keys=True) + '\n')
    shutil.copyfile(candidate_sql, Path(stage_arg) / 'candidate-292.sql')
    replacements = {historical[i]['sha256']: candidate[i]['sha256'] for i in range(203, 353)
                    if historical[i]['sha256'] != candidate[i]['sha256']}
    replacements.update({ledger_hash(historical[:n]): ledger_hash(candidate[:n]) for n in range(263, 354)
                         if ledger_hash(historical[:n]) != ledger_hash(candidate[:n])})
    (Path(stage_arg)/'candidate-ledger-replacements.json').write_text(json.dumps(replacements,sort_keys=True)+'\n')
    cash_entry=(Path(__file__).parent/'task398-cash-principal-entry.cjs').read_bytes()
    if hashlib.sha256(cash_entry).hexdigest()!='1f5450350b6367ce9ec1bfdcf03b411b5ec890fc4743a6a853ba12ff44524992':
        raise SystemExit('CASH_PRINCIPAL_354_ENTRY_SOURCE')
    cash=cash_entry.decode()
    for before,after in [
        ("const paymentRefund=source.mode==='payment-refund-353';", "const voucher=source.mode==='voucher-354';\nconst paymentRefund=voucher||source.mode==='payment-refund-353';"),
        ("const profile=paymentRefund?require('./payment-refund-353-profile.cjs'):", "const profile=voucher?require('./voucher-354-profile.cjs'):paymentRefund?require('./payment-refund-353-profile.cjs'):"),
        ("profile.assertSource(source,require('./multi-witness.cjs').final);", "profile.assertSource(source,voucher?source.sourceSha:require('./multi-witness.cjs').final);")]:
        if cash.count(before)!=1: raise SystemExit('CASH_PRINCIPAL_354_ENTRY_ANCHOR')
        cash=cash.replace(before,after,1)
    (Path(stage_arg)/'task398-cash-principal-entry-354.cjs').write_text(cash)
    proxy_entry=(Path(__file__).parent/'task410-entry.cjs').read_bytes()
    if hashlib.sha256(proxy_entry).hexdigest()!='4b8363fc375aa9753f04628f96dd59a0d1fe8cb1c08386c0039cda66df33a761':
        raise SystemExit('TASK410_354_ENTRY_SOURCE')
    proxy=proxy_entry.decode()
    for before,after in [
        ("const paymentRefund=source.mode==='payment-refund-353';", "const voucher=source.mode==='voucher-354';\nconst paymentRefund=voucher||source.mode==='payment-refund-353';"),
        ("const profile=paymentRefund?require('./payment-refund-353-profile.cjs'):", "const profile=voucher?require('./voucher-354-profile.cjs'):paymentRefund?require('./payment-refund-353-profile.cjs'):"),
        ("profile.assertSource(source,require('./multi-witness.cjs').final);", "profile.assertSource(source,voucher?source.sourceSha:require('./multi-witness.cjs').final);")]:
        if proxy.count(before)!=1: raise SystemExit('TASK410_354_ENTRY_ANCHOR')
        proxy=proxy.replace(before,after,1)
    proxy_path = Path(stage_arg) / 'task410-entry-354.cjs'
    proxy_path.write_text(proxy)
    subprocess.run(['patch', '--batch', '--forward', '--fuzz=0', '--silent', str(proxy_path),
                    str(Path(__file__).with_name('task410-proxy-354.patch').resolve())], check=True)
    standard_bytes=(Path(__file__).parent/'task398-standard-entry.cjs').read_bytes()
    if hashlib.sha256(standard_bytes).hexdigest()!='398a60c6ca4e87ec2fe611e3578fd22d26f0ee7997b49b694068ba8f47763f51':
        raise SystemExit('TASK398_354_ENTRY_SOURCE')
    standard=standard_bytes.decode()
    for before,after in [
        ('const refund=source.mode==="payment-refund-353"?require("./payment-refund-353-profile.cjs"):null;', 'const voucher=source.mode==="voucher-354";\nconst refund=voucher?require("./voucher-354-profile.cjs"):source.mode==="payment-refund-353"?require("./payment-refund-353-profile.cjs"):null;'),
        ('withCombinedExpenseWitness,withCombinedPaymentRefund353} = require', 'withCombinedExpenseWitness,withCombinedPaymentRefund353,withCombinedVoucher354} = require'),
        ("readFileSync('/qualification/installer.cjs')).digest('hex'),profile.installerSha256);", "readFileSync('/qualification/installer.cjs')).digest('hex'),voucher&&standard?profile.task398VoucherInstallerSha256:profile.installerSha256);"),
        ("profile.assertSource(source,require('./multi-witness.cjs').final);", "profile.assertSource(source,voucher?sourceSha:require('./multi-witness.cjs').final);"),
        ('const installed=refund?receipt.paymentRefundForward:', 'const installed=voucher?receipt.voucher354Forward:refund?receipt.paymentRefundForward:'),
        ('const prefixCount=refund?source.predecessor352.migrationCount', 'const prefixCount=voucher?source.predecessor353.migrationCount-source.predecessor.migrationCount:refund?source.predecessor352.migrationCount'),
        ('await withCombinedPaymentRefund353(receipt,consume,{...source,migrations:', "await (voucher?withCombinedVoucher354:withCombinedPaymentRefund353)(receipt,voucher?context=>require('./finance-adjacent-payment-353.cjs').withPaymentRefund353(context,receipt,require('./payment-refund-353-profile.cjs'),()=>consume(context)):consume,{...source,migrations:"),
        ("  receipt.status = receipt.purpose+'_PASSED';", "  if(voucher) require('./voucher-354-profile.cjs').assertInstallation(receipt,source);\n  receipt.status = receipt.purpose+'_PASSED';")]:
        if standard.count(before)!=1: raise SystemExit('TASK398_354_ENTRY_ANCHOR')
        standard=standard.replace(before,after,1)
    (Path(stage_arg)/'task398-standard-entry-354.cjs').write_text(standard)
    history_entry=(Path(__file__).parent/'historical-expense-335-entry.cjs').read_bytes()
    if hashlib.sha256(history_entry).hexdigest()!='8e5df906f8e5be2e887c23bb8d51264572d54066283778ed1c6b329b2e045e61':
        raise SystemExit('ISSUE417_354_ENTRY_SOURCE')
    history=history_entry.decode()
    for before,after in [
        ('withCombinedCompanyHistory352, withCombinedPaymentRefund353 }', 'withCombinedCompanyHistory352, withCombinedPaymentRefund353, withCombinedVoucher354 }'),
        ("const paymentRefund = source.mode === 'payment-refund-353';", "const voucher = source.mode === 'voucher-354';\nconst paymentRefund = voucher || source.mode === 'payment-refund-353';"),
        ("const profile = paymentRefund ? require('./payment-refund-353-profile.cjs') :", "const profile = voucher ? require('./voucher-354-profile.cjs') : paymentRefund ? require('./payment-refund-353-profile.cjs') :"),
        ('profile.assertSource(source, final);', 'profile.assertSource(source, voucher ? source.sourceSha : final);'),
        ("paymentRefund ? '134dda7757179187cc25c9c0a6cf51ecdcef38affbdb1b2377c4b6db7cee1d0d'", "voucher ? '735304b49843fcd0b41e1ce5a8e15b037a7f5e20d1f07118b36946645bbcb2ae' : paymentRefund ? '134dda7757179187cc25c9c0a6cf51ecdcef38affbdb1b2377c4b6db7cee1d0d'"),
        ("await withCombinedPaymentRefund353(receipt, context=>require('./finance-adjacent-payment-353.cjs').withPaymentRefund353(context,receipt,profile,()=>consume(context)), {...source,...material});", "await (voucher ? withCombinedVoucher354 : withCombinedPaymentRefund353)(receipt, context=>require('./finance-adjacent-payment-353.cjs').withPaymentRefund353(context,receipt,voucher?require('./payment-refund-353-profile.cjs'):profile,()=>consume(context)), {...source,...material});"),
        ('const forward = paymentRefund ? receipt.paymentRefundForward', 'const forward = voucher ? receipt.voucher354Forward : paymentRefund ? receipt.paymentRefundForward'),
        ('profile.ledgerSha256', '(voucher ? source.ledgerSha256 : profile.ledgerSha256)')]:
        expected_count=2 if before=='profile.ledgerSha256' else 1
        if history.count(before)!=expected_count: raise SystemExit('ISSUE417_354_ENTRY_ANCHOR')
        history=history.replace(before,after)
    (Path(stage_arg)/'historical-expense-335-entry-354.cjs').write_text(history)
    for name,digest in [('line-a-entry.cjs','e3787387706739052d3ca5e264161ca976f3aeb242924a38ace5607518e7131c'),
                        ('historical-takeover-333-entry.cjs','a999c4f470d4f1b391851ffbfd30d256181576cfa94d085952543e15fd34d800')]:
        raw=(Path(__file__).parent/name).read_bytes()
        if hashlib.sha256(raw).hexdigest()!=digest: raise SystemExit('LINE_A_354_ENTRY_SOURCE')
        value=raw.decode()
        changes=[
          ('withCombinedPaymentRefund353', 'withCombinedPaymentRefund353'),
          ("const paymentRefund = source.mode === 'payment-refund-353';", "const voucher = source.mode === 'voucher-354';\nconst paymentRefund = voucher || source.mode === 'payment-refund-353';"),
          ("profile.assertSource(source, final);", "profile.assertSource(source, voucher ? source.sourceSha : final);"),
          ('withCombinedPaymentRefund353(receipt,', '(voucher ? withCombinedVoucher354 : withCombinedPaymentRefund353)(receipt,')]
        if name=='line-a-entry.cjs':
            changes += [
              ('withCombinedCompanyHistory352, withCombinedPaymentRefund353\n', 'withCombinedCompanyHistory352, withCombinedPaymentRefund353, withCombinedVoucher354\n'),
              ("require(paymentRefund ? './payment-refund-353-profile.cjs'", "require(voucher ? './voucher-354-profile.cjs' : paymentRefund ? './payment-refund-353-profile.cjs'"),
              ("const signedSubcentFixture = paymentRefund ?", "const signedSubcentFixture = voucher ? 'ed758dd7392072162990801f298dc3909a6a465ef506f936cd62fbfe2092ae18' : paymentRefund ?")]
        else:
            changes += [
              ("const profile = paymentRefund ? require('./payment-refund-353-profile.cjs')", "const profile = voucher ? require('./voucher-354-profile.cjs') : paymentRefund ? require('./payment-refund-353-profile.cjs')"),
              ('installer.withCombinedPaymentRefund353(receipt,', '(voucher ? installer.withCombinedVoucher354 : installer.withCombinedPaymentRefund353)(receipt,'),
              ('qualify({context,receipt,', 'qualify({context,receipt,voucherShard:voucher,'),
              ('paymentRefund ? -1 : undefined', 'paymentRefund ? (voucher ? -2 : -1) : undefined'),
              ('profile.ledgerSha256', '(voucher ? source.ledgerSha256 : profile.ledgerSha256)')]
            changes=[item for item in changes if item[0]!='withCombinedPaymentRefund353(receipt,']
        for before,after in changes:
            if before==after: continue
            expected=3 if before=='profile.ledgerSha256' else 1
            if value.count(before)!=expected: raise SystemExit('LINE_A_354_ENTRY_ANCHOR '+before)
            value=value.replace(before,after)
        for old,new in replacements.items(): value=value.replace(old,new)
        (Path(stage_arg)/(name.replace('.cjs','-354.cjs'))).write_text(value)
    def rebind_section(begin, end):
        global contents
        if contents.count(begin) != 1 or contents.count(end) != 1:
            raise SystemExit('PAYMENT_354_LEDGER_PREIMAGE')
        left, tail = contents.split(begin)
        section, right = tail.split(end)
        for old, new in replacements.items():
            section = section.replace(old, new)
        contents = left + begin + section + end + right
    # These sections compare only the candidate's forward milestones. Historical
    # 109/110 fixtures and the original 353 material are never rewritten.
    rebind_section('const expectedLedger = ', 'const outsideBodies = Object.freeze({')
    rebind_section('const batches = forward320.textDirect ?', 'receipt.forward320=expenseWitness')
    rebind_section('function readForward320({sourceTree,migrations,tails},target=329) {', 'module.exports.withCombinedExpenseWitness =')
    # Keep the original SQL/ACL assertions; only rebind their fixed ledger and
    # migration bytes to the independently verified candidate at each stage.
    common = Path(common_arg)
    witness_sources = {
        'terminal.cjs': 'e223f3c296bf002fce4d01546af910ae77b4ba4d019d71871e0080a3080d0b57',
        'payout-terminal.cjs': '0502d28c4a88f0d7cb3075c344a75d9a2ca64fe6c36c53890e78ad8cf2a31a71',
        'multi-witness.cjs': '0907280df7519ccbb5b54104ef098209588cd96696dcff6b2184ef151b0b5f68',
    }
    for name, expected in witness_sources.items():
        value = (common / name).read_bytes()
        if hashlib.sha256(value).hexdigest() != expected:
            raise SystemExit('PAYMENT_354_WITNESS_SOURCE')
        text = value.decode()
        for old, new in replacements.items():
            text = text.replace(old, new)
        (Path(stage_arg) / name).write_text(text)
    # These 333/334 checks concern fixed constraint definitions and six fixed
    # routine bodies. Verify those bodies did not change in any revised input
    # before retaining the original SQL and metadata/ACL assertions.
    constraints = ['ContractTakeover_level_check', 'ContractTakeoverConfirmationEvent_side_check',
                   'ContractTakeoverConfirmationEvent_action_check', 'ContractTakeoverConfirmationEvent_withdraw_reason_check']
    routines = ['jg_save_signed_settlement_draft_v1', 'jg_submit_signed_settlement_draft_v1',
                'jg_review_signed_settlement_draft_v1', 'jg_signed_settlement_confirmed_projection_v1',
                'jg_signed_settlement_contract_read_v1', 'jg_historical_signed_settlement_source_v1']
    for _, old_source, new_source in changed_sources:
        if any(name in old_source or name in new_source for name in constraints):
            raise SystemExit('PAYMENT_354_333_CONSTRAINT_SOURCE')
        for name in routines:
            pattern = re.compile(r'CREATE(?: OR REPLACE)? FUNCTION public\.' + re.escape(name) +
                r'\s*\([\s\S]*?\bAS\s+(\$[\w]*\$)([\s\S]*?)\1', re.IGNORECASE)
            if [body for _, body in pattern.findall(old_source)] != [body for _, body in pattern.findall(new_source)]:
                raise SystemExit('PAYMENT_354_334_ROUTINE_SOURCE')
    profile_sources = {
        'upward-archive-332-profile.cjs': '2a92976c637ed65304246d0658da9b60f6c6f8ac7ad6ed5edba89ccddf96c2bf',
        'historical-takeover-333-profile.cjs': 'afab58acca2a8cf730bf9e24419fe79c01aa55b1f182acfc845bd563fbe7b908',
        'historical-settlement-334-profile.cjs': '7648c3cc6d969c00fbc3ddc2c75aaaaaa44d37c5404a5c2c990d7adb809cd0d4',
    }
    for name, expected in profile_sources.items():
        value = (Path(__file__).parent / name).read_bytes()
        if hashlib.sha256(value).hexdigest() != expected:
            raise SystemExit('PAYMENT_354_HISTORICAL_PROFILE_SOURCE')
        text = value.decode()
        for old, new in replacements.items():
            text = text.replace(old, new)
        (Path(stage_arg) / name).write_text(text)
    # Retain the original expense validator/trigger checks only when the two
    # touched installer recipes and every direct validator body are unchanged.
    validators = ['validateOperatingFactReferences', 'validateOperatingImpactEntryReferences']
    for name, old_source, new_source in changed_sources:
        for validator in validators:
            pattern = re.compile(r'CREATE(?: OR REPLACE)? FUNCTION public\."?' + re.escape(validator) +
                r'"?\s*\([\s\S]*?\bAS\s+(\$[\w]*\$)([\s\S]*?)\1', re.IGNORECASE)
            if [body for _, body in pattern.findall(old_source)] != [body for _, body in pattern.findall(new_source)]:
                raise SystemExit('PAYMENT_354_EXPENSE_VALIDATOR_SOURCE')
        if name == '20261111082000_contract_direct_outside_operating_reference_clock_v2':
            def recipe(value):
                start='  FOR recipe IN SELECT * FROM (VALUES\n'
                end=') expected(kind,signature,relation,hook,pre,post) LOOP'
                if value.count(start) != 1 or value.count(end) != 1:
                    raise SystemExit('PAYMENT_354_EXPENSE_RECIPE_SOURCE')
                return value.split(start)[1].split(end)[0]
            if recipe(old_source) != recipe(new_source):
                raise SystemExit('PAYMENT_354_EXPENSE_RECIPE_SOURCE')
        if name == '20261118233000_legacy_procurement_expense_voucher_fixed_binding':
            start='-- A pre-existing owner default may grant the bound application SELECT on new\n'
            end='END $binding_inherited_acl$;\n\n'
            if new_source.count(start) != 1 or new_source.count(end) != 1:
                raise SystemExit('PAYMENT_354_EXPENSE_VOUCHER_SOURCE')
            left, tail = new_source.split(start)
            _, right = tail.split(end)
            if left + right != old_source:
                raise SystemExit('PAYMENT_354_EXPENSE_VOUCHER_SOURCE')
    # The original 335–353 migrations create the later catalog bodies and
    # constraints. Do not reuse their checks if any such migration changed.
    if historical[334:353] != candidate[334:353]:
        raise SystemExit('PAYMENT_354_LATE_CATALOG_SOURCE')
    expense_sources = {
        'expense-witness-345-profile.cjs': '78ebdd4746b599ec9a9dcba13bffb7dada1ee53cce6444024d16bdc5dc617108',
        'expense-witness-346-profile.cjs': '97ff2ef28f6e391511b667b42aa60c779d3f68118e9203178da7e1e92e4c7f94',
        'expense-witness-349-profile.cjs': '85770028fffad317bf8e09d88d6ae8954bf24d822ab2766ef1bf40b1d7b1de98',
        'signed-settlement-350-profile.cjs': '836e8a95bce4f2b4e00674b8503fe10f4c3f33b120ae6d043dfe724ad1e10db9',
        'company-history-352-profile.cjs': '51f642ffc119fc3577b62682f4648290c285b31dd5f312f606ed3d54c6533154',
        'payment-refund-353-profile.cjs': '590abfaf374456cab39556e1a0a2f6544c2d0e542bb07ef40ffbadaf78c61c4f',
    }
    for name, expected in expense_sources.items():
        value = (Path(__file__).parent / name).read_bytes()
        if hashlib.sha256(value).hexdigest() != expected:
            raise SystemExit('PAYMENT_354_EXPENSE_PROFILE_SOURCE')
        text = value.decode()
        for old, new in replacements.items():
            text = text.replace(old, new)
        (Path(stage_arg) / name).write_text(text)
    voucher_profile = (Path(__file__).parent / 'voucher-354-profile.cjs').read_bytes()
    if hashlib.sha256(voucher_profile).hexdigest() != 'eb858267b801b6a78f32b2ae2fc39492b4329be812bc7cdc3b164691f20776da':
        raise SystemExit('PAYMENT_354_PROFILE_SOURCE')
    (Path(stage_arg) / 'voucher-354-profile.cjs').write_bytes(voucher_profile)
    fixture_source = (root / 'services/api/prisma/task16-backup-acl-baseline.cjs').read_text()
    fixture_anchor = " finishSynthetic197Owner(run,'owner','admin','jg_task01_owner',synthetic197Locks());"
    if fixture_source.count(fixture_anchor) != 1:
        raise SystemExit('VOUCHER_354_NAMED_FIXTURE_BASELINE')
    named_fixture_acl = r''' const fixtureRegistry=Object.keys(require('./local-staged-migration-qualification.json').collision_routines)
  .filter(signature=>/^public\.jg_(?:has_exclusive_file_business_binding\(pg_catalog\.text\)|file_business_(?:collision_columns|binding_columns(?:_before_[a-z0-9_]+)?)\(\))$/u.test(signature));
 target.sql('owner',`DO $named_fixture_acl$
 DECLARE signature text; routine record;
 BEGIN
   FOREACH signature IN ARRAY ARRAY[${fixtureRegistry.map(value=>"'"+value+"'").join(',')}] LOOP
     SELECT p.oid,p.proowner,p.proacl INTO STRICT routine FROM pg_proc p
     WHERE p.oid=to_regprocedure(signature) AND p.pronamespace=to_regnamespace('public')
       AND p.proowner=current_user::regrole::oid AND NOT p.prosecdef;
     IF EXISTS (SELECT FROM aclexplode(coalesce(routine.proacl,acldefault('f',routine.proowner))) acl
       WHERE acl.grantee=0 AND acl.privilege_type='EXECUTE') THEN
       EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO jg_fixture_runtime',routine.oid::regprocedure);
       EXECUTE format('REVOKE EXECUTE ON FUNCTION %s FROM PUBLIC RESTRICT',routine.oid::regprocedure);
     END IF;
   END LOOP;
 END $named_fixture_acl$;`);
'''
    (Path(stage_arg) / 'task16-backup-acl-named-fixture.cjs').write_text(fixture_source.replace(fixture_anchor, named_fixture_acl + fixture_anchor))
    adapter_bytes=(Path(__file__).parent / 'payment-execution-353.cjs').read_bytes()
    if hashlib.sha256(adapter_bytes).hexdigest() != '396e874a349860c44ef1845d84e5397cec6979258107adf25ed7e5f9a344a2bb':
        raise SystemExit('PAYMENT_354_ADAPTER_SOURCE')
    adapter=adapter_bytes.decode()
    for before, after in [
        ("const profile = require('./payment-refund-353-profile.cjs');", "const profile = require('./payment-refund-353-profile.cjs');\nconst voucher = require('./voucher-354-profile.cjs');"),
        ("profile.assertSource(source, require('./multi-witness.cjs').final);", "voucher.assertSource(source, source.sourceSha);"),
        ("profile.assertRuntimeBaseline(require(path.join(api, 'prisma/migration-baseline.cjs')));", "voucher.assertRuntimeBaseline(require(path.join(api, 'prisma/migration-baseline.cjs')));"),
        ('withCombinedPaymentRefund353', 'withCombinedVoucher354'),
        ('profile.assertInstallation(receipt, source);', 'voucher.assertInstallation(receipt, source);')]:
        expected_count = 2 if before == 'withCombinedPaymentRefund353' else 1
        if adapter.count(before) != expected_count:
            raise SystemExit('PAYMENT_354_ADAPTER_PREIMAGE')
        adapter = adapter.replace(before, after)
    (Path(stage_arg) / 'payment-execution-354.cjs').write_text(adapter)
    finance_bytes=(Path(__file__).parent / 'finance-adjacent-entry.cjs').read_bytes()
    if hashlib.sha256(finance_bytes).hexdigest() != '88f4dfd0fa817005cfccf591943de887efde35f2d047ff4cae35b24b55eeb9ab':
        raise SystemExit('FINANCE_354_ENTRY_SOURCE')
    finance=finance_bytes.decode()
    for before,after in [
        ('withCombinedPaymentRefund353}=require', 'withCombinedPaymentRefund353,withCombinedVoucher354}=require'),
        ("const paymentRefund=mode==='--payment-refund-353';", "const voucher=mode==='--voucher-354';\nconst paymentRefund=voucher||mode==='--payment-refund-353';"),
        ('const count=paymentRefund?353:', 'const count=voucher?354:paymentRefund?353:'),
        ("const expenseProfile=paymentRefund?require('./payment-refund-353-profile.cjs'):", "const expenseProfile=voucher?require('./voucher-354-profile.cjs'):paymentRefund?require('./payment-refund-353-profile.cjs'):"),
        ('expenseProfile.assertSource(source,final);', 'if(voucher) expenseProfile.assertSource(source,source.sourceSha); else expenseProfile.assertSource(source,final);'),
        ('if(paymentRefund) await withCombinedPaymentRefund353(receipt,consume,{...source,...material});', 'if(voucher) await withCombinedVoucher354(receipt,consume,{...source,...material});\n      else if(paymentRefund) await withCombinedPaymentRefund353(receipt,consume,{...source,...material});')]:
        if finance.count(before)!=1:
            raise SystemExit('FINANCE_354_ENTRY_PREIMAGE')
        finance=finance.replace(before,after,1)
    (Path(stage_arg) / 'finance-adjacent-entry-354.cjs').write_text(finance)
    contract_bytes=(Path(__file__).parent/'contract-adjacent-entry.cjs').read_bytes()
    if hashlib.sha256(contract_bytes).hexdigest() != 'f1400e6223cc627837a5deb608ccc7d523d08b23bc5895318cbc5187f9fd2757':
        raise SystemExit('CONTRACT_354_ENTRY_SOURCE')
    contract=contract_bytes.decode()
    for before,after in [
      ("const signed=mode==='--payment-refund-353'?", "const signed=mode==='--voucher-354'?require('./payment-execution-354.cjs'):\n  mode==='--payment-refund-353'?"),
      ("const expenseProfile=mode==='--payment-refund-353'?", "const expenseProfile=mode==='--voucher-354'?require('./voucher-354-profile.cjs'):\n  mode==='--payment-refund-353'?"),
      ('expenseProfile.assertSource(source,final);', "expenseProfile.assertSource(source,count===354?source.sourceSha:final);"),
      ("plan[`draft${count}FixtureSha256`]", "(count===354?'d6365909b89e7f8c759a232b3eb8e1c15c5cf1a001cec1eeaf5d3f4567d00079':plan[`draft${count}FixtureSha256`])"),
      ("if(count===353) require('./contract-adjacent-consumer-check.cjs')", "if(count===353 || count===354) require('./contract-adjacent-consumer-check.cjs')")]:
        if contract.count(before)!=1: raise SystemExit('CONTRACT_354_ENTRY_ANCHOR')
        contract=contract.replace(before,after,1)
    (Path(stage_arg)/'contract-adjacent-entry-354.cjs').write_text(contract)
    pol109_bytes=(Path(__file__).parent / 'pol109-295-entry.cjs').read_bytes()
    if hashlib.sha256(pol109_bytes).hexdigest() != '6fe2c46f046a182cb38b8e2f94a46cdada4579912f8470507c5d886d91906e49':
        raise SystemExit('POL109_354_ENTRY_SOURCE')
    pol109=pol109_bytes.decode()
    for before,after in [
        ("const paymentRefund=mode==='--payment-refund-353'?", "const voucher=mode==='--voucher-354'?require('./voucher-354-profile.cjs'):undefined;\nconst paymentRefund=voucher??(mode==='--payment-refund-353'?"),
        ("require('./payment-refund-353-profile.cjs'):undefined;", "require('./payment-refund-353-profile.cjs'):undefined);"),
        ('withCombinedPaymentRefund353}=require', 'withCombinedPaymentRefund353,withCombinedVoucher354}=require'),
        ('expenseWitness.assertSource(source,final);', 'if(voucher) expenseWitness.assertSource(source,sourceSha); else expenseWitness.assertSource(source,final);'),
        ('if(paymentRefund) return withCombinedPaymentRefund353(receipt,consume,{...source,...material});', 'if(voucher) return withCombinedVoucher354(receipt,consume,{...source,...material});\n  if(paymentRefund) return withCombinedPaymentRefund353(receipt,consume,{...source,...material});')]:
        if pol109.count(before)!=1: raise SystemExit('POL109_354_ENTRY_ANCHOR')
        pol109=pol109.replace(before,after,1)
    (Path(stage_arg) / 'pol109-354-entry.cjs').write_text(pol109)
    issue_bytes=(Path(__file__).parent / 'issue-ordered/entry.cjs').read_bytes()
    if hashlib.sha256(issue_bytes).hexdigest() != '6b938c06daebe434cc8e01af9b48b3dc421c1f8a59db71d798ffb838d69c2ab7':
        raise SystemExit('ISSUE_354_ENTRY_SOURCE')
    issue=issue_bytes.decode()
    for before,after in [
        ('profile.fixtureDigest ?? profile.sourceDigest', 'profile.voucherFixtureDigest ?? profile.fixtureDigest ?? profile.sourceDigest'),
        ('withCombinedSignedSettlement350, withCombinedCompanyHistory352, withCombinedPaymentRefund353 }',
         'withCombinedSignedSettlement350, withCombinedCompanyHistory352, withCombinedPaymentRefund353, withCombinedVoucher354 }'),
        ("const payment353 = source.mode === 'payment-refund-353';", "const voucher = source.mode === 'voucher-354';\nconst payment353 = voucher || source.mode === 'payment-refund-353';"),
        ("const ledgerProfile = payment353 ? require('./payment-refund-353-profile.cjs') :", "const ledgerProfile = voucher ? require('./voucher-354-profile.cjs') : payment353 ? require('./payment-refund-353-profile.cjs') :"),
        ('ledgerProfile.assertSource(source, final);', 'if (voucher) ledgerProfile.assertSource(source,source.sourceSha); else ledgerProfile.assertSource(source, final);'),
        ('await withCombinedPaymentRefund353(receipt, consume, { ...source, ...material });',
         'if (voucher) await withCombinedVoucher354(receipt, consume, { ...source, ...material });\n    else await withCombinedPaymentRefund353(receipt, consume, { ...source, ...material });')]:
        if issue.count(before)!=1:
            raise SystemExit('ISSUE_354_ENTRY_PREIMAGE')
        issue=issue.replace(before,after,1)
    (Path(stage_arg) / 'issue-ordered-entry-354.cjs').write_text(issue)
    for name in ['fresh.cjs','valid.cjs']:
        file=Path(stage_arg) / name
        text=file.read_text()
        changes354=[
            ("const expenseWitness=source.mode==='payment-refund-353' ?", "const expenseWitness=source.mode==='voucher-354' ? require('./payment-execution-354.cjs') : source.mode==='payment-refund-353' ?"),
            ("const count=expenseWitness?(source.mode==='payment-refund-353'?353:", "const count=expenseWitness?(source.mode==='voucher-354'?354:source.mode==='payment-refund-353'?353:")]
        for before,after in changes354:
            if text.count(before)!=1:
                raise SystemExit('PAYMENT_354_FIXTURE_PREIMAGE')
            text=text.replace(before,after,1)
        if name == 'fresh.cjs':
            before = 'r.oid=10 AND r.rolsuper'
            after = ('r.oid=current_user::regrole::oid AND r.oid<>10 AND r.rolcanlogin '
                     'AND NOT (r.rolsuper OR r.rolcreatedb OR r.rolcreaterole OR r.rolreplication OR r.rolbypassrls)')
            if text.count(before) != 1:
                raise SystemExit('PAYMENT_354_FIXTURE_PREIMAGE')
            text = text.replace(before, after, 1)
        file.write_text(text)
    spec=Path(stage_arg) / 'payment-execution-concurrency.spec.ts'
    text=spec.read_text()
    before='["332", "334", "346", "349", "350", "352", "353"].includes'
    if text.count(before)!=1:
        raise SystemExit('PAYMENT_354_SPEC_PREIMAGE')
    spec.write_text(text.replace(before,'["332", "334", "346", "349", "350", "352", "353", "354"].includes',1))
    support=Path(stage_arg) / 'contract-finance-owned.test-support.ts'
    text=support.read_text()
    for old,new in replacements.items():
        text=text.replace(old,new)
    legacy_owner = ('session_user = current_user AND current_user::regrole::oid = 10\n'
                    '      AND EXISTS (SELECT FROM pg_catalog.pg_database WHERE datname = current_database() AND datdba = 10)')
    restricted_owner = ("session_user = current_user AND system_user = 'scram-sha-256:' || session_user::text\n"
                        '      AND EXISTS (SELECT FROM pg_catalog.pg_database d JOIN pg_catalog.pg_roles r ON r.oid = d.datdba\n'
                        '        WHERE d.datname = current_database() AND r.oid = current_user::regrole::oid AND r.oid <> 10\n'
                        '          AND r.rolcanlogin AND NOT (r.rolsuper OR r.rolcreatedb OR r.rolcreaterole OR r.rolreplication OR r.rolbypassrls))')
    if text.count(legacy_owner) != 1:
        raise SystemExit('PAYMENT_354_LEDGER_SUPPORT_PREIMAGE')
    text = text.replace(legacy_owner, restricted_owner, 1)
    before='configured !== "353")'
    if text.count(before)!=1:
        raise SystemExit('PAYMENT_354_LEDGER_SUPPORT_PREIMAGE')
    text=text.replace(before,'configured !== "353" && configured !== "354")',1)
    before='(count === 353 && createHash("sha256").update(JSON.stringify(ledger)).digest("hex") !==\n        "'+ledger_hash(candidate[:353])+'")'
    if text.count(before)!=1:
        raise SystemExit('PAYMENT_354_LEDGER_SUPPORT_PREIMAGE')
    text=text.replace(before,'(count >= 353 && createHash("sha256").update(JSON.stringify(ledger.slice(0,353))).digest("hex") !==\n        "'+ledger_hash(candidate[:353])+'") ||\n      (count === 354 && createHash("sha256").update(JSON.stringify(ledger)).digest("hex") !==\n        "'+ledger_hash(candidate)+'")',1)
    support.write_text(text)
    prefixes_file = Path(__file__).parent / 'expense-witness-prefixes.json'
    if hashlib.sha256(prefixes_file.read_bytes()).hexdigest() != '08a45e786dbee9bd10be52eee54b8a955a9f5c7ea8b766e338ce13857320baf1':
        raise SystemExit('PAYMENT_354_EXPENSE_PREFIX_SOURCE')
    old_prefixes = json.loads(prefixes_file.read_text())
    if [row['count'] for row in old_prefixes] != list(range(334,346)):
        raise SystemExit('PAYMENT_354_EXPENSE_PREFIX_SOURCE')
    candidate_prefixes = []
    for row in old_prefixes:
        n = row['count']
        if row['ledgerSha256'] != ledger_hash(historical[:n]) or row['terminal'] != historical[n-1]:
            raise SystemExit('PAYMENT_354_EXPENSE_PREFIX_SOURCE')
        candidate_prefixes.append({'count':n,'ledgerSha256':ledger_hash(candidate[:n]),'terminal':candidate[n-1]})
    (Path(stage_arg) / 'expense-witness-prefixes.json').write_text(json.dumps(candidate_prefixes, separators=(',', ':')) + '\n')
    terminal_path = common / 'terminal.json'
    terminal = json.loads(terminal_path.read_text())
    if terminal != {'name': historical[292]['name'], 'sha256': historical[292]['sha256'],
                    'ledgerSha256': ledger_hash(historical[:293])}:
        raise SystemExit('PAYMENT_354_NOTICE_SOURCE')
    (Path(stage_arg) / 'terminal.json').write_text(json.dumps({
        'name': candidate[292]['name'], 'sha256': candidate[292]['sha256'],
        'ledgerSha256': ledger_hash(candidate[:293])}, separators=(',', ':')) + '\n')
    def replace_once(before, after):
        global contents
        if contents.count(before) != 1:
            raise SystemExit('PAYMENT_354_INSTALLER_PREIMAGE')
        contents = contents.replace(before, after, 1)
    replace_once('function verifyPinnedInputs(historical, product, seal, release) {', '''function voucher354CashMatches(cash,previous,proof) {
  return Boolean(cash?.writer && previous?.writer && proof?.valid===true && Array.isArray(proof.priorAcl)
    && equal(cash.writer.acl,proof.currentAcl) && equal({...cash,writer:{...cash.writer,acl:proof.priorAcl}},previous));
}
function verifyPinnedInputs(historical, product, seal, release) {
  const candidate = require('/qualification/contract-finance-source.json');
  if (candidate.mode === 'voucher-354') {
    const verified = require('./voucher-354-profile.cjs').assertInstallerInputs(historical,product,seal,candidate,candidate.sourceSha);
    const runtimePrisma='/qualification/workspace/services/api/prisma';
    need(capture(path.join(runtimePrisma,'task16-current259-profile.cjs')).sha256===capture(path.join(product,'task16-current259-profile.cjs')).sha256,'VOUCHER_354_RUNTIME_SOURCE');
    return {ledger:candidate.ledger,profile:verified.candidateProfile,schema:capture(path.join(product,'schema.prisma')),
      fromHistory:createRequire(path.join(runtimePrisma,'schema.prisma')),candidate354:true,archiveSourceTree:candidate.sourceTree,
      historicalLedgerSha256:verified.historicalProfile.ledgerSha256};
  }''')
    replace_once('const {ledger, profile, schema, fromHistory} = verifyPinnedInputs(historical, product, seal, release);',
                 'const {ledger, profile, schema, fromHistory, candidate354, archiveSourceTree=stageTree, historicalLedgerSha256=profile.ledgerSha256} = verifyPinnedInputs(historical, product, seal, release);')
    replace_once("  const native = fromHistory('./run-task12-native-con18-once.cjs');", """  const native = fromHistory('./run-task12-native-con18-once.cjs');
  const historicalNative = path.join(historical,'run-task12-native-con18-once.cjs');
  if (candidate354) need(capture(historicalNative).sha256==='1c884f11fcb532132e32f5afea5d2311e3e2b800b1b1d71a540f6e9acc191236','VOUCHER_354_HISTORICAL_NATIVE');
  const {stageCombined279Prefix} = candidate354 ? require(historicalNative) : native;""")
    replace_once('native.stageCombined279Prefix(folder,ledger,size,previous,schema.bytes,',
                 'stageCombined279Prefix(folder,ledger,size,previous,schema.bytes,')
    negative_purposes = "['PAYMENT_EXECUTION_ORIGINAL_REMAINING_13_NEGATIVES','PAYMENT_EXECUTION_ORIGINAL_PAID_MISMATCH_DIAGNOSTIC'].includes(receipt?.purpose)"
    replace_once('const historicalNegative='+negative_purposes+';', 'const historicalNegative=isRetainedPaymentNegative(receipt);')
    migrate_start = 'async function migrateNativeTask16('
    replace_once(migrate_start, 'function isRetainedPaymentNegative(receipt){return '+negative_purposes+';}\n'+migrate_start)
    historical_native = "const historicalNative = path.join(historical,'run-task12-native-con18-once.cjs');"
    replace_once(historical_native, 'const separateOwner=candidate354&&!isRetainedPaymentNegative(receipt);\n  '+historical_native)
    replace_once("Object.fromEntries(['owner','runtime','observer'].map", "Object.fromEntries(['owner','runtime','observer',...(separateOwner?['admin']:[])].map")
    replace_once("write('initdb.secret',credentials.owner+'\\n');", "write('initdb.secret',(separateOwner?credentials.admin:credentials.owner)+'\\n');")
    replace_once('async function migrateNativeTask16(plan,root,port,password,sql,jsonSql,command,enter,fromHistory,receipt){','async function migrateNativeTask16(plan,root,port,password,sql,jsonSql,command,enter,fromHistory,receipt,adminPassword){')
    replace_once('await migrateNativeTask16(plan,root,port,credentials.owner,sql,jsonSql,command,enter,fromHistory,receipt);','await migrateNativeTask16(plan,root,port,credentials.owner,sql,jsonSql,command,enter,fromHistory,receipt,credentials.admin);')
    replace_once("['-D',data,'-U',owner,'--encoding=UTF8'", "['-D',data,'-U',separateOwner?'postgres':owner,'--encoding=UTF8'")
    replace_once('const hba = `local all all reject', "const hba = `${separateOwner ? 'local postgres,'+database+' postgres peer\\nhostssl '+database+' postgres 127.0.0.1/32 scram-sha-256\\n' : ''}local all all reject")
    bank_probe_hba="${separateOwner && receipt.scope==='NAMED_BANK_ORIGINAL_FULL_12' ? 'hostssl '+database+' finance_untrusted_'+runId.replaceAll('-','')+' 127.0.0.1/32 scram-sha-256\\n' : ''}"
    pol280_probe_hba="${separateOwner && receipt.purpose==='ORIGINAL_FINANCE_ADJACENT_EXACT_354' && receipt.lane==='pol280' ? 'hostssl '+database+' pol280_probe_'+runId.replaceAll('-','')+' 127.0.0.1/32 scram-sha-256\\n' : ''}"
    replace_once('const hba = `${separateOwner ?', 'const hba = `'+bank_probe_hba+pol280_probe_hba+'${separateOwner ?')
    replace_once("'pg_isready',['--host','127.0.0.1','--port',String(port),'--username',owner]", "'pg_isready',['--host',separateOwner?abs('socket'):'127.0.0.1','--port',String(port),'--username',separateOwner?'postgres':owner]")
    replace_once("    enter('TLS_SCRAM');", """    const adminPeer = {PGHOST:abs('socket'),PGUSER:'postgres',PGPASSWORD:'',PGSSLMODE:'disable'};
    if (separateOwner) {
      await sql(`CREATE ROLE ${owner} LOGIN NOINHERIT SUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS PASSWORD '${credentials.owner}';`,{database:'postgres',extra:adminPeer});
    }
    enter('TLS_SCRAM');""")
    replace_once("'scram',(SELECT rolpassword LIKE 'SCRAM-SHA-256$%' FROM pg_authid WHERE rolname=current_user)",
                 ''''scram',${separateOwner ? "system_user=('scram-sha-256:'||current_user::text)" : "(SELECT rolpassword LIKE 'SCRAM-SHA-256$%' FROM pg_authid WHERE rolname=current_user)"}''')
    replace_once('...(plan.profileUpgrade?[125,126]:[]),203,205,',
                 '...(plan.profileUpgrade?[125,126]:[]),...(plan.migrationSource?[197]:[]),203,205,')
    locale = '    const locale = await jsonSql('
    replace_once(locale, '''    if(separateOwner) {
      const bound=await jsonSql(`SELECT json_build_object('database',d.datname,'databaseOid',d.oid::text,'namespaceOid',to_regnamespace('public')::oid::text,
        'systemIdentifier',(SELECT system_identifier::text FROM pg_control_system()),'ownerName',r.rolname,'ownerOid',r.oid::text,
        'bootstrap',r.rolcanlogin AND r.rolsuper AND NOT (r.rolinherit OR r.rolcreatedb OR r.rolcreaterole OR r.rolreplication OR r.rolbypassrls),
        'peer',current_user=session_user AND current_user='postgres' AND current_user::regrole::oid=10 AND system_user='peer:postgres'
          AND inet_client_addr() IS NULL AND inet_server_addr() IS NULL)
        FROM pg_database d JOIN pg_roles r ON r.oid=d.datdba WHERE d.datname=current_database();`,{extra:adminPeer});
      need(bound.peer===true && bound.bootstrap===true && bound.database===database && bound.ownerName===owner && bound.ownerOid!=='10' &&
        [bound.ownerOid,bound.databaseOid,bound.namespaceOid,bound.systemIdentifier].every(v=>/^[1-9][0-9]*$/u.test(v)),'VOUCHER_354_BOOTSTRAP_OWNER');
      plan.bootstrapOwner=Object.freeze(bound);
    }
'''+locale)
    old_identity = "row.database===database&&row.ownerOid==='10'&&row.actorOid==='10'"
    replace_once(old_identity, "row.database===database&&row.ownerOid===(plan.bootstrapOwner?.ownerOid??'10')&&row.actorOid===row.ownerOid" +
                 "&&(!plan.bootstrapOwner||(row.systemIdentifier===plan.bootstrapOwner.systemIdentifier" +
                 "&&(database!==plan.bootstrapOwner.database||(row.databaseOid===plan.bootstrapOwner.databaseOid&&row.namespaceOid===plan.bootstrapOwner.namespaceOid))))")
    replace_once(' await deploy(203);const first=', ''' if(plan.migrationSource && !plan.stopAt205){
   await deploy(197);
   const before=await jsonSql(controls.inspectSql());checkLedger(before,197);
   const prefixIdentity=identity(before);
   if(receipt?.retainedPayment)need(equal(prefixIdentity,receipt.retainedPayment.identity),'PAYMENT_RETAINED_POST197_IDENTITY');
   if(profileIdentity)need(equal(prefixIdentity,profileIdentity),'REMAINING_PROFILE_HISTORY_IDENTITY');
   const profile=plan.source.witness.profile,admitted=require('/qualification/contract-finance-source.json');
   const source=Object.freeze({candidateSha:profile.candidateSha,sourceSealSha256:profile.sealSha256,tree:admitted.sourceTree,profile});
   enter('VOUCHER_354_OWNER_197');
   const resources=fromHistory('./task16-backup-acl-baseline.cjs');
   const baseline=resources.createVoucherShard197({root,database,source,password,adminPassword});
   const registered=resources.getBackupAclTargetIdentity(baseline);
   need(before.ownerOid===registered.ownerOid && before.databaseOid===registered.databaseOid && before.systemIdentifier===registered.systemIdentifier,'VOUCHER_354_PREFIX_IDENTITY');
   return {voucherShard:{source,isolation:{baseline,identity:registered}}};
 }
 await deploy(203);const first=''')
    role_identity=next(line for line in contents.splitlines() if 'const roleIdentity=await jsonSql(' in line)
    roles_start="enter('ROLES');const roles=fromHistory('./task16-current259-role-provision.cjs');"
    replace_once(roles_start,roles_start+'''
 if(migration.voucherShard){
  const {source,isolation}=migration.voucherShard,{identity}=isolation;
  const address=new URL(`postgresql://${identity.ownerName}@127.0.0.1:${identity.serverPort}/${identity.database}`);address.searchParams.set('sslmode','require');
  const installed=await fromHistory('./task16-isolated-cutover.cjs').installIsolatedArchivePrefix({source,isolation,databaseUrl:address.toString(),
    allowedBefore:[[],[],[]],phase:async name=>enter('VOUCHER_354_'+name.toUpperCase()),syntheticAdminPeer:true});
  const resource=fromHistory('./task16-backup-acl-baseline.cjs');resource.assertBackupAclTarget(isolation.baseline,identity);
  const archive=fromHistory('./task16-production-archive-supervisor.cjs').claimProductionArchiveResult(installed.installed,isolation);
  const roleSecrets=roles.takeProductionRoleCredentials(installed.receipt);credentials.runtime=roleSecrets.runtime;credentials.observer=roleSecrets.observer;
'''+role_identity+'''
  need(roleIdentity.ownerOid===identity.ownerOid && roleIdentity.actorOid===identity.ownerOid && roleIdentity.databaseOid===identity.databaseOid &&
    roleIdentity.systemIdentifier===identity.systemIdentifier && roleIdentity.tls===true && roleIdentity.clientAddress==='127.0.0.1' &&
    roleIdentity.serverAddress==='127.0.0.1' && roleIdentity.serverPort===port,'VOUCHER_354_PREFIX_IDENTITY');
  enter('ARCHIVE_SEVEN_COMMITTED');receipt.databaseIdentity=roleIdentity;
  receipt.archive={roles:installed.receipt.roles.length,roleCommitXid:installed.receipt.commitXid,installXid:archive.installXid,
    bindingSha256:archive.bindingSha256,upwardClosureSha256:archive.closureSha256,sevenCatalogSha256:archive.sevenCatalogSha256};
  return {fixtureRoles:resource.voucherShardFixtureRoles(isolation.baseline,identity),materials:{from:197,to:262,scope:isolation.baseline.scope,ledgerSha256:source.profile.ledgerSha256}};
 }''')
    replace_once("          enter('COMPANY_HISTORY_MIGRATE_'+(qualifiedLedger.length+1));", """          if (candidate354 && qualifiedLedger.length===353) {
            enter('VOUCHER_354_TLS_ADMIN');
            const tlsAdmin=capture(path.join(product,'registered-voucher-tls-admin.sql'));
            need(tlsAdmin.sha256==='bea89c918dc380a6576e574e1693cc9161924f061c058b3c1cc2ba33880b6a31','VOUCHER_354_TLS_ADMIN_SOURCE');
            await sql(tlsAdmin.bytes.toString('utf8'),{extra:adminPeer});
          }
          enter('COMPANY_HISTORY_MIGRATE_'+(qualifiedLedger.length+1));""")
    replace_once('sourceSeal:seal, ledgerSha256:profile.ledgerSha256,', 'sourceSeal:seal, ledgerSha256:historicalLedgerSha256,')
    replace_once('fromHistory, stageTree, receipt)).materials', 'fromHistory, archiveSourceTree, receipt)).materials')
    replace_once('function installHistory(plan,root,port,credentials,sql,jsonSql,command,enter,fromHistory,stageTree,receipt){',
                 'function installHistory(plan,root,port,credentials,sql,jsonSql,command,enter,fromHistory,archiveSourceTree,receipt){')
    replace_once("  const provisioned={status:'CURRENT259_ROLES_PROVISIONED_NOT_ADMISSION',executionAllowed:false,nativeAdmission:false,sourceSha:stageSha,runId,",
                 "  const profile=plan.source.witness.profile;\n  const provisioned={status:'CURRENT259_ROLES_PROVISIONED_NOT_ADMISSION',executionAllowed:false,nativeAdmission:false,sourceSha:profile.candidateSha,runId,")
    replace_once(' const source={candidateSha:stageSha,sourceSealSha256:plan.source.witness.profile.sealSha256,profile:plan.source.witness.profile,tree:stageTree};',
                 ' const source={candidateSha:profile.candidateSha,sourceSealSha256:profile.sealSha256,profile,tree:archiveSourceTree};')
    replace_once(" const archive=fromHistory('./task16-current259-archive-install.cjs').beginNativeTask12ArchiveProtocol(JSON.stringify({source,completion:provisioned,serverPort:port}));",
                 """ const archiveProtocol=plan.migrationSource
  ? require('./voucher-354-profile.cjs').loadArchiveProtocol(root,plan.historical,plan.migrationSource,profile)
  : fromHistory('./task16-current259-archive-install.cjs');
 const archive=archiveProtocol.beginNativeTask12ArchiveProtocol(JSON.stringify({source,completion:provisioned,serverPort:port}));""")
    replace_once('PAYMENT_EXECUTION_ORIGINAL_RETAINED_VALID_(295|329|330|331|332|334|346|349|350|352|353)',
                 'PAYMENT_EXECUTION_ORIGINAL_RETAINED_VALID_(295|329|330|331|332|334|346|349|350|352|353|354)')
    replace_once("capture(path.join(plan.historical,'migrations',row.name,'migration.sql')).bytes",
                 "capture(path.join(plan.migrationSource || plan.historical,'migrations',row.name,'migration.sql')).bytes")
    # The 221 prefix contains migration 220, which needs the application role again after the 205 controls are removed.
    replace_once(' for(const size of [213,215,218,221]){await deploy(size);', """ for(const size of [213,215,218,221]){
  if(plan.migrationSource && size===221) {
   baseUrl.searchParams.set('options','-c app.contract_archive_v2_application_role_oid='+setup.appOid);
  }
  await deploy(size);""")
    replace_once('const plan = {runId, database, historical, source:{witness:{profile}}, prismaTools:{cli, engine}, limits:{migrationMs:180000},',
                 'const plan = {runId, database, historical, ...(candidate354?{migrationSource:product}:{}), source:{witness:{profile}}, prismaTools:{cli, engine}, limits:{migrationMs:180000},')
    historical_digest = "(paymentRefund?.ledgerSha256 ?? companyHistory?.ledgerSha256 ?? signedPrecision?.ledgerSha256 ?? precision?.ledgerSha256 ?? forward320.expenseWitness?.ledgerSha256 ?? signed?.ledgerSha256 ?? a28.ledgerSha256)"
    replace_once("hash(JSON.stringify(afterConsumer.ledger))==="+historical_digest,
                 "hash(JSON.stringify(afterConsumer.ledger))===(candidate354&&qualifiedLedger.length===354?require('./voucher-354-profile.cjs').prefixes[354]:"+historical_digest+")")
    previous_history = next(line for line in contents.splitlines() if 'receipt.migrationMaterials = (await installHistory(' in line)
    replace_once(previous_history, previous_history.replace('receipt.migrationMaterials = (await ', 'const history = await ').replace(')).materials;', ');') + '\n    receipt.migrationMaterials = history.materials;')
    context_sql = 'sql:statement => { assertLive(); return sql(statement); },'
    replace_once(context_sql, '...(history.fixtureRoles?{fixtureRoles:history.fixtureRoles}:{}),\n          '+context_sql)
    checks = json.loads(subprocess.check_output(['node', '-e',
        "const p=require(process.argv[1]);process.stdout.write(JSON.stringify({...Object.fromEntries(['prefix288','prefix289','final354'].map(x=>[x,p.orderedOutsideWitness289(x).sql])),b7:p.orderedB7Sql354(),fund:{...p.orderedFundCatalogs('4294967295'),multi:p.multiWitnessCatalogForOwner('4294967295')}}));",
        str((Path(__file__).parent / 'issue-ordered/post-business-checks.cjs').resolve())], text=True))
    owner_identity = 'const roleIdentity = receipt.databaseIdentity;'
    owner_sentinel = '4294967295'
    fund_templates = checks['fund']
    assert {kind:sql.count(owner_sentinel) for kind,sql in fund_templates.items()} == {'balance':2,'payout':2,'notice':5,'multi':3}
    replace_once(owner_identity, owner_identity + "\n    const fundCatalogs=candidate354?Object.fromEntries(Object.entries(" +
                 json.dumps(fund_templates,ensure_ascii=True) + ").map(([kind,sql])=>[kind,sql.replaceAll('4294967295',roleIdentity.ownerOid)])):null;")
    for variable,kind in [('successor','balance'),('notice','notice'),('terminal','payout'),('payout','payout'),('multi','multi')]:
        original = f'jsonSql({variable}.catalogSql)'
        if original not in contents: raise ValueError('voucher fund catalog source')
        contents = contents.replace(original, f'jsonSql(fundCatalogs?.{kind}??{variable}.catalogSql)')
    outside = 'function outsideWitnessSql(count, signedSettlementInstalled = false, upwardArchiveInstalled = false) {'
    staged_checks = ''.join(
        f'\n  if ({condition}) return {json.dumps(checks[name], ensure_ascii=True)};'
        for name, condition in [
            ('prefix288', 'count===288 && !signedSettlementInstalled && !upwardArchiveInstalled'),
            ('prefix289', 'count===289 && !signedSettlementInstalled && !upwardArchiveInstalled'),
            ('final354', 'count===289 && signedSettlementInstalled && upwardArchiveInstalled')
        ])
    replace_once(outside, outside + staged_checks)
    replace_once('const final = await jsonSql(finalSql);',
        'const final = await jsonSql(finalSql);\n    const voucher354B7Sql = '+json.dumps(checks['b7'], ensure_ascii=True)+';\n    let voucher354B7;')
    replace_once("need(equal(await jsonSql(finalSql),final),'FORWARD_320_BASE_B7');",
        "if(candidate354 && qualifiedLedger.length===354){voucher354B7=await jsonSql(voucher354B7Sql);need(equal(voucher354B7,expectedFinal),'FORWARD_320_BASE_B7');} else need(equal(await jsonSql(finalSql),final),'FORWARD_320_BASE_B7');")
    replace_once("need(equal(await jsonSql(finalSql), final), 'CONSUMER_PROTECTED_CATALOG_CONTINUITY');",
        "if(candidate354 && qualifiedLedger.length===354) { need(equal(await jsonSql(voucher354B7Sql),voucher354B7) && equal(voucher354B7,expectedFinal),'CONSUMER_PROTECTED_CATALOG_CONTINUITY'); receipt.voucher354B7AfterBusiness=true; } else need(equal(await jsonSql(finalSql), final), 'CONSUMER_PROTECTED_CATALOG_CONTINUITY');")
    replace_once("if (count>=334) (paymentRefund ?? companyHistory ?? signedPrecision ?? precision ?? expenseWitness).assertPrefix(count,hash(JSON.stringify(current.ledger)));",
        "if (count>=334) { if(candidate354 && count===354) require('./voucher-354-profile.cjs').assertDigest(count,hash(JSON.stringify(current.ledger))); else (paymentRefund ?? companyHistory ?? signedPrecision ?? precision ?? expenseWitness).assertPrefix(count,hash(JSON.stringify(current.ledger))); }")
    replace_once("else need(equal(cash,receipt.expenseWitnessVoucher344),'EXPENSE_WITNESS_344_VOUCHER_PRESERVED');", '''else if(candidate354 && count===354 && !equal(cash,receipt.expenseWitnessVoucher344)) {
              need(capture(path.join(product,'general-procurement-runtime-grants.sql')).sha256==='1160b6af200aeda110c7c82d13f37658721d888d39f3edbf8d1305a44b5d9680','VOUCHER_354_CASH_GRANT_SOURCE');
              const proof=await jsonSql(`SELECT jsonb_build_object('valid',
                p.proowner=${roleIdentity.ownerOid}::oid AND b."applicationRoleOid"<>p.proowner
                AND b."anchorOwnerOid"=p.proowner AND b."databaseOid"=${roleIdentity.databaseOid}::oid
                AND (SELECT count(*)=2 AND count(*) FILTER(WHERE a.grantee=p.proowner)=1
                  AND count(*) FILTER(WHERE a.grantee=b."applicationRoleOid")=1
                  AND bool_and(a.grantor=p.proowner AND a.privilege_type='EXECUTE' AND NOT a.is_grantable) FROM aclexplode(p.proacl) a),
                'currentAcl',to_jsonb(p.proacl),
                'priorAcl',to_jsonb(ARRAY(SELECT u.entry FROM unnest(p.proacl) WITH ORDINALITY u(entry,ord)
                  WHERE NOT EXISTS(SELECT 1 FROM aclexplode(ARRAY[u.entry]) a WHERE a.grantee=b."applicationRoleOid"
                    AND a.grantor=p.proowner AND a.privilege_type='EXECUTE' AND NOT a.is_grantable) ORDER BY u.ord)))
                FROM pg_proc p CROSS JOIN public.jg_contract_direct_pending_binding_v1 b
                WHERE p.oid=to_regprocedure('public.jg_record_expense_public_cash_voucher(text,text,bigint,timestamp,text,text,text,text,text)')
                  AND b."protocolVersion"=1;`);
              need(voucher354CashMatches(cash,receipt.expenseWitnessVoucher344,proof),'EXPENSE_WITNESS_344_VOUCHER_PRESERVED');
            } else need(equal(cash,receipt.expenseWitnessVoucher344),'EXPENSE_WITNESS_344_VOUCHER_PRESERVED');
            if(candidate354 && count===354) receipt.voucher354CashPreserved=true;''')
    replace_once("'FORWARD_320_LEDGER_IDENTITY');", "'FORWARD_320_LEDGER_IDENTITY');\n        if(candidate354 && current.ledger.length===354) receipt.voucher354Forward={count:354,ledgerSha256:hash(JSON.stringify(current.ledger)),sameIdentity:true,sourceTree,tails:tails.slice(353-295,354-295)};")
    replace_once("const paymentRefund=target===353 ? require('./payment-refund-353-profile.cjs') : null;",
                 "const paymentRefund=[353,354].includes(target) ? require('./payment-refund-353-profile.cjs') : null;")
    for before, after in [
        ('[352,353].includes(target)', '[352,353,354].includes(target)'),
        ('[350,352,353].includes(target)', '[350,352,353,354].includes(target)'),
        ('[349,350,352,353].includes(target)', '[349,350,352,353,354].includes(target)'),
        ('[346,349,350,352,353].includes(target)', '[346,349,350,352,353,354].includes(target)')]:
        replace_once(before, after)
    contents += '''
module.exports.voucher354CashMatches = voucher354CashMatches;
module.exports.withCombinedVoucher354 = (receipt,consume,material) => {
  need(typeof consume==='function' && material && typeof material==='object','VOUCHER_354_ARGUMENTS');
  require('./voucher-354-profile.cjs').assertSource(material,material.sourceSha);
  return withCombinedOrdinaryLoan(receipt,consume,exactMultiWitness295,false,readForward320(material,354));
};
'''
    replace_once("    && scope.prefixLedgerSha256===ordinaryApprovalRelease.ledgerSha256,'INSTALL_ONLY_292_ARGUMENTS');",
                 "    && hash(JSON.stringify(require('/qualification/contract-finance-source.json').ledger.slice(0,291)))===ordinaryApprovalRelease.ledgerSha256,'INSTALL_ONLY_292_ARGUMENTS');")
    replace_once("      const expected=successor.expectedLedger(ledger);\n      fs.copyFileSync('/qualification/successor.sql',successor.stage(folder));",
                 "      const expected=ledger.slice(0,292);\n      require('./voucher-354-profile.cjs').assertPrefix(292,expected);\n      const candidateFile=path.join(product,'migrations',expected[291].name,'migration.sql');\n      need(capture(candidateFile).sha256===expected[291].sha256,'INSTALL_ONLY_292_CANDIDATE_SOURCE');\n      fs.copyFileSync(candidateFile,successor.stage(folder));")
    installer.write_text(contents)
    if hashlib.sha256(installer.read_bytes()).hexdigest() != '5055a132d601b2dbfcf7c90a62676e77d5aa1678b029349d9d19d6bd0ab274f1':
        raise SystemExit('PAYMENT_354_INSTALLER_POSTIMAGE')
    # The restore lane must keep the 295 preparation lease within the same
    # installation transaction.  Keep the normal candidate installer immutable.
    restore_tail = """
module.exports.withCombinedVoucher354ForRestore = (receipt,prepare295,consume,material) => {
  need(typeof prepare295==='function' && typeof consume==='function' && material && typeof material==='object',
    'BACKUP354_INSTALLER_ARGUMENTS');
  require('./voucher-354-profile.cjs').assertSource(material,material.sourceSha);
  return withCombinedOrdinaryLoan(receipt,consume,exactMultiWitness295,true,{...readForward320(material,354),prepare295});
};
"""
    core_runner=(Path(__file__).parent / 'core-payment-runner.cjs').read_bytes()
    if hashlib.sha256(core_runner).hexdigest()!='66afc507d85e9f5095f3e9226cfc14034f74cf7a2a6bd0ac3e513b0d4f33a1b0': raise SystemExit('CORE354_RUNNER_SOURCE')
    core_runner=core_runner.decode()
    for before,after in [('[295, 329, 330, 331, 332, 334, 346, 349, 350, 352, 353].includes(ledgerCount)', '[295, 329, 330, 331, 332, 334, 346, 349, 350, 352, 353, 354].includes(ledgerCount)'),('[346, 349, 350, 352, 353].includes(ledgerCount)', '[346, 349, 350, 352, 353, 354].includes(ledgerCount)')]:
        if core_runner.count(before)!=1: raise SystemExit('CORE354_RUNNER_ANCHOR')
        core_runner=core_runner.replace(before,after,1)
    (Path(stage_arg)/'core-payment-runner-354.cjs').write_text(core_runner)
    core_entry=(Path(__file__).parent / 'core-payment-entry.cjs').read_bytes()
    if hashlib.sha256(core_entry).hexdigest()!='567f6063d373d8c8c01d0a624816979cf5205d0f0bfc71db8b6c2d2279a2a3c7':
        raise SystemExit('CORE354_ENTRY_SOURCE')
    core_entry=core_entry.decode()
    for before,after in [
        ('withCombinedPaymentRefund353} = require', 'withCombinedPaymentRefund353,withCombinedVoucher354} = require'),
        ("const paymentRefund=source.mode==='payment-refund-353'?require('./payment-refund-353-profile.cjs'):undefined;", "const voucher=source.mode==='voucher-354';\nconst paymentRefund=voucher?require('./voucher-354-profile.cjs'):source.mode==='payment-refund-353'?require('./payment-refund-353-profile.cjs'):undefined;"),
        ('expenseProfile.assertSource(source,final);', 'expenseProfile.assertSource(source,voucher?source.sourceSha:final);'),
        ('withPaymentRefund353(context,receipt,paymentRefund,business)', "withPaymentRefund353(context,receipt,voucher?require('./payment-refund-353-profile.cjs'):paymentRefund,business)"),
        ('await withCombinedPaymentRefund353(receipt,consume,', 'await (voucher?withCombinedVoucher354:withCombinedPaymentRefund353)(receipt,consume,')]:
        if core_entry.count(before)!=1: raise SystemExit('CORE354_ENTRY_ANCHOR')
        core_entry=core_entry.replace(before,after,1)
    (Path(stage_arg)/'core-payment-entry-354.cjs').write_text(core_entry)
    # The restricted bank definer must still see the original caller's TLS status.
    bank_consume = '        await consume(context(forward320?.sourceTree ?? originalTree,restore && !forward320));'
    if contents.count(bank_consume) != 1:
        raise SystemExit('BANK_354_TLS_OBSERVER_SCOPE')
    bank_contents = contents.replace(bank_consume, '''        need(await jsonSql("SELECT to_json(NOT pg_has_role(current_user,'pg_read_all_stats','MEMBER'));"),'BANK_354_TLS_OBSERVER_PREIMAGE');
        await sql(`GRANT pg_read_all_stats TO ${owner} WITH ADMIN FALSE, INHERIT TRUE, SET FALSE;`,{extra:adminPeer});
        try {
  ''' + bank_consume + '''
        } finally {
          await sql(`REVOKE pg_read_all_stats FROM ${owner};`,{extra:adminPeer});
        }''', 1)
    (Path(stage_arg)/'bank-installer.cjs').write_text(bank_contents)
    bank_entry=(Path(__file__).parent / 'bank/named-bank-ci.cjs').read_bytes()
    if hashlib.sha256(bank_entry).hexdigest()!='556416d9616fa4386bfc5436bf3368a827a93eaf543dfacea25ba614d0615975':
        raise SystemExit('BANK354_ENTRY_SOURCE')
    bank_entry=bank_entry.decode()
    for before,after in [
        ('withCombinedPaymentRefund353}=require', 'withCombinedPaymentRefund353,withCombinedVoucher354}=require'),
        ("const refund=args[0]==='--payment-refund-353'?require('./payment-refund-353-profile.cjs'):undefined;", "const voucher=args[0]==='--voucher-354';\nconst refund=voucher?require('./voucher-354-profile.cjs'):args[0]==='--payment-refund-353'?require('./payment-refund-353-profile.cjs'):undefined;"),
        ('files.length,company?1952:', 'files.length,voucher?1957:company?1952:'),
        ("activeProfile.assertSource(source,require('./multi-witness.cjs').final);", "activeProfile.assertSource(source,voucher?source.sourceSha:require('./multi-witness.cjs').final);"),
        ('),activeProfile.installerSha256,', "),voucher?'a11d985cc87a3259fb693f58db8f83442bc6e7357cb6e5d60f2b2d67b014081d':activeProfile.installerSha256,"),
        ("const exact=require('./exact-353.cjs');", "const exact=voucher?require('./exact-353.cjs').candidate354(refund):require('./exact-353.cjs');"),
        ('await withCombinedPaymentRefund353(receipt,consume,', "await (voucher?withCombinedVoucher354:withCombinedPaymentRefund353)(receipt,voucher?context=>require('./finance-adjacent-payment-353.cjs').withPaymentRefund353(context,receipt,require('./payment-refund-353-profile.cjs'),()=>consume(context)):consume,"),
        ("    require('./exact-353.cjs').forward(receipt,source,historical);", "    (voucher?require('./exact-353.cjs').candidate354(refund):require('./exact-353.cjs')).forward(receipt,source,historical);"),
        ("  receipt.status='BANK_'+count+'_ORIGINAL_FULL_12_PASSED';", "  if(voucher) refund.assertInstallation(receipt,source);\n  receipt.status='BANK_'+count+'_ORIGINAL_FULL_12_PASSED';")]:
        if bank_entry.count(before)!=1: raise SystemExit('BANK354_ENTRY_ANCHOR')
        bank_entry=bank_entry.replace(before,after,1)
    (Path(stage_arg)/'named-bank354.cjs').write_text(bank_entry)
    restore_entry = (Path(__file__).parent / 'restore/run.cjs').read_bytes()
    if hashlib.sha256(restore_entry).hexdigest() != '3bda72147746200ccef3426b27adde9508e9fa1fe680b7dd88d6074da552435b':
        raise SystemExit('BACKUP354_ENTRY_SOURCE')
    restore_entry = restore_entry.decode()
    for before,after in [
        ('withCombinedPaymentRefund353ForRestore} = require', 'withCombinedPaymentRefund353ForRestore,withCombinedVoucher354ForRestore} = require'),
        ("const paymentRefund353=args[0]==='--payment-refund-353';", "const voucher354=args[0]==='--voucher-354';\nconst paymentRefund353=voucher354||args[0]==='--payment-refund-353';"),
        ('const expenseCount=paymentRefund353?353:', 'const expenseCount=voucher354?354:paymentRefund353?353:'),
        ("const exact=signedSettlement350||expenseWitness349||expenseWitness346?require('./exact-'+expenseCount+'.cjs'):undefined;", "const exact=voucher354?require('./exact-353.cjs').candidate354(require('./voucher-354-profile.cjs')):signedSettlement350||expenseWitness349||expenseWitness346?require('./exact-'+expenseCount+'.cjs'):undefined;"),
        ("const signedProfile=paymentRefund353?require('./payment-refund-353-profile.cjs'):", "const signedProfile=voucher354?require('./voucher-354-profile.cjs'):paymentRefund353?require('./payment-refund-353-profile.cjs'):"),
        ("(signedProfile??require('./expense-witness-'+count+'-profile.cjs')).assertSource(source,base);", "(signedProfile??require('./expense-witness-'+count+'-profile.cjs')).assertSource(source,voucher354?source.sourceSha:base);"),
        ('const install=paymentRefund353?withCombinedPaymentRefund353ForRestore:', 'const install=voucher354?withCombinedVoucher354ForRestore:paymentRefund353?withCombinedPaymentRefund353ForRestore:'),
        ('async function main(){', 'async function main(){\n  let restoreConsumerFirst;'),
        ("  if(paymentRefund353) assert.equal(receipt.restore?.expense353?.refundGuardCatalogMatched,true,'BACKUP353_RESTORED_GUARDS');",
         """  if(voucher354 && receipt.consumerFailure)
    throw Object.assign(new Error(restoreConsumerFirst?.code??receipt.consumerFailure.code??'BACKUP354_CONSUMER_FAILED'),
      restoreConsumerFirst);
  if(paymentRefund353) assert.equal(receipt.restore?.[voucher354?'expense354':'expense353']?.refundGuardCatalogMatched,true,'BACKUP353_RESTORED_GUARDS');"""),
        ("return runBackup320(context,receipt,{forward320:terminal,namedRoles:ctx=>namedRoles(ctx,terminal),\n          textDirectSource:textDirect330?source:undefined});", r"""const run=()=>runBackup320(context,receipt,{forward320:terminal,namedRoles:ctx=>namedRoles(ctx,terminal),
          textDirectSource:textDirect330?source:undefined});
        if(!voucher354)return run();
        return require('./finance-adjacent-payment-353.cjs').withPaymentRefund353(
          context,receipt,require('./payment-refund-353-profile.cjs'),async()=>{
            try { await context.withSourceClearingRead(run); }
            catch(error){
              const code=[error.message,error.code].find(value=>/^[A-Z0-9_]{1,96}$/u.test(value));
              const frames=[...(error.stack??'').matchAll(/\/qualification\/(?:[^():\s]+\/)*([a-z0-9-]+\.cjs):(\d+):(\d+)/gu)]
                .slice(0,4).map(([,file,line,column])=>[file,Number(line),Number(column)]);
              restoreConsumerFirst={code,frames,sqlstate:error.sqlstate,restoreDiagnostic:error.restoreDiagnostic};
              throw error;
            }
          });"""),
        ("  receipt.status='BACKUP'+count+'_RESTORED_AND_VERIFIED';", "  if(voucher354) signedProfile.assertInstallation({...receipt,sourceSha:receipt.candidateSha},source);\n  receipt.status='BACKUP'+count+'_RESTORED_AND_VERIFIED';"),
        ('psqlObservation:error.psqlObservation};', r'''psqlObservation:error.psqlObservation};
  if(voucher354 && receipt.failure.stage==='BACKUP294_ORIGINAL_LOAN') {
    const {compilerCode,fixtureCode,denied,failedTest,passed,finite,observerUnavailable,hookFrames}=error;
    receipt.failure.loan={compilerCode,fixtureCode,denied,failedTest,passed,finite,observerUnavailable,hookFrames};
  }
  if(voucher354 && error.frames) receipt.failure.frames=error.frames;
  if(voucher354 && receipt.failure.stage==='VOUCHER_354_ARCHIVE') {
    receipt.failure.frames=[...(error.stack??'').matchAll(/\/services\/api\/prisma\/([a-z0-9-]+\.cjs):(\d+):(\d+)/gu)]
      .slice(0,4).map(([,file,line,column])=>[file,Number(line),Number(column)]);
  }''')]:
        if restore_entry.count(before)!=1:
            raise SystemExit('BACKUP354_ENTRY_ANCHOR')
        restore_entry=restore_entry.replace(before,after,1)
    (Path(stage_arg) / 'restore-run354.cjs').write_text(restore_entry)
    restore_installer = Path(stage_arg) / 'restore-installer.cjs'
    if contents.count(context_sql) != 1:
        raise SystemExit('BACKUP354_RESTORE_TARGET_ANCHOR')
    restore_target = """...(candidate354&&restore&&allowCorrection?{
          withCorrectionMarker:async run=>{
            assertLive();
            need(typeof run==='function','BACKUP354_CORRECTION_MARKER_SCOPE');
            await sql(`ALTER DATABASE ${database} SET jg.task398_run_id='${runId.replaceAll('-', '')}';`,{extra:adminPeer});
            try { return await run(); }
            finally { await sql(`ALTER DATABASE ${database} RESET jg.task398_run_id;`,{extra:adminPeer}); }
          },
          withLoanRoles:async (password,run)=>{
            assertLive();
            need(typeof run==='function'&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(password),'BACKUP354_LOAN_ROLE_SCOPE');
            const suffix=runId.replaceAll('-', '');
            const writer='finance_runtime_'+suffix, denied='finance_untrusted_'+suffix;
            const flags='NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS';
            need(await jsonSql("SELECT to_json(NOT pg_has_role(current_user,'pg_read_all_stats','MEMBER'));"),'BACKUP354_LOAN_STATS_PREIMAGE');
            await sql(`BEGIN;
              CREATE ROLE ${writer} LOGIN PASSWORD '${password}' ${flags};
              CREATE ROLE ${denied} NOLOGIN ${flags};
              GRANT ${denied} TO ${owner} WITH ADMIN FALSE, INHERIT FALSE, SET TRUE;
              GRANT pg_read_all_stats TO ${owner} WITH ADMIN FALSE, INHERIT TRUE, SET FALSE;
              COMMIT;`,{extra:adminPeer});
            try { return await run(); }
            finally {
              await sql(`BEGIN;
                DROP OWNED BY ${writer}, ${denied};
                DROP ROLE ${writer}, ${denied};
                REVOKE pg_read_all_stats FROM ${owner};
                COMMIT;`,{extra:adminPeer});
            }
          },
          }:{}),
          ...(candidate354&&restore&&!allowCorrection?{createRestoreDatabase:()=>{
            assertLive();
            return sql(`CREATE DATABASE contract_restored OWNER ${owner} TEMPLATE template0 ENCODING 'UTF8' LC_COLLATE 'C' LC_CTYPE 'C';`,
              {database:'postgres',extra:adminPeer});
          },withSourceClearingRead:async consumeRestore=>{
            assertLive();
            const snapshot=()=>jsonSql(`SELECT json_agg(json_build_array(c.relname,c.relowner::text,c.relacl::text) ORDER BY c.relname)
              FROM pg_class c WHERE c.oid IN (${voucherRestoreClearingTables.map(table=>"'"+table+"'::regclass").join(',')})
                AND c.relowner='jg_pol275_owner'::regrole;`,{extra:adminPeer});
            const baseline=await snapshot();
            need(Array.isArray(baseline)&&baseline.length===voucherRestoreClearingTables.length,'BACKUP354_CLEARING_SOURCE');
            await sql(`GRANT SELECT ON TABLE ${voucherRestoreClearingTables.join(',')} TO ${owner} WITH GRANT OPTION;`,{extra:adminPeer});
            try { return await consumeRestore(); }
            finally {
              await sql(`REVOKE SELECT ON TABLE ${voucherRestoreClearingTables.join(',')} FROM ${owner} RESTRICT;`,{extra:adminPeer});
              need(equal(await snapshot(),baseline),'BACKUP354_CLEARING_SOURCE_RESTORED');
            }
          },restoreSchema:async (section,file)=>{
            assertLive();
            need(['pre-data','post-data'].includes(section)&&['contract-business.dump','owner-technical-schema.dump'].some(name=>abs(name)===file),
              'BACKUP354_SCHEMA_RESTORE_SCOPE');
            runCommand('pg_restore',['--dbname','contract_restored','--exit-on-error','--single-transaction','--section='+section,file],
              {extra:{...adminPeer,PGPORT:String(port)}});
            if(section==='pre-data'&&file===abs('contract-business.dump'))
              await sql(`BEGIN;
                GRANT SELECT ON TABLE ${voucherRestoreClearingTables.join(',')} TO ${owner};
                GRANT INSERT ON TABLE ${voucherRestoreClearingTables.join(',')} TO ${owner} WITH GRANT OPTION;
                COMMIT;`,{database:'contract_restored',extra:adminPeer});
          }}:{}),
          """
    restore_clearing = "\nconst voucherRestoreClearingTables=['Coverage','DecisionSeal','DefinitionReversal','Item','Resolution','ResolutionLine','Revision']\n  .map(name=>'public.\"ClearingReconciliation'+name+'\"');\n"
    restore_peer_route = "local postgres,'+database+' postgres peer\\n"
    if contents.count(restore_peer_route) != 1:
        raise SystemExit('BACKUP354_RESTORE_TARGET_PEER')
    restore_contents = contents.replace(restore_peer_route, "local postgres,'+database+',contract_restored postgres peer\\n", 1)
    correction_catalog = 'const shape=await jsonSql(correction.catalogSql);'
    if restore_contents.count(correction_catalog) != 1:
        raise SystemExit('BACKUP354_CORRECTION_CATALOG_ANCHOR')
    restore_contents = restore_contents.replace(correction_catalog,
        'const shape=await jsonSql(fundCatalogs?.balance??correction.catalogSql);', 1)
    restore_installer.write_text(restore_contents.replace(context_sql, restore_target + context_sql, 1) + restore_tail + restore_clearing)
    if hashlib.sha256(restore_installer.read_bytes()).hexdigest() != 'f80bf7efec24d8df837211d48084a40d589f2f7a4a3199cc2c8610cbe2c45c28':
        raise SystemExit('BACKUP354_INSTALLER_POSTIMAGE')
    for file in Path(stage_arg).rglob('*'):
        if file.is_file(): file.chmod(0o644)
    raise SystemExit(0)
if options == ['--payment-refund-353']:
    subprocess.run([sys.executable, __file__, archive_arg, common_arg, stage_arg, '--company-history-352'], check=True)
    stage = Path(stage_arg)
    plan = Path(__file__).parent
    subprocess.run(['git', 'apply', '--unidiff-zero', str((plan / 'expense-witness/installer-353.patch').resolve())], cwd=stage, check=True)
    subprocess.run(['git', 'apply', '--unidiff-zero', '-p0', str((plan / 'payment-execution-353-fixtures.patch').resolve())], cwd=stage, check=True)
    installer = stage / 'installer.cjs'
    old = b'PAYMENT_EXECUTION_ORIGINAL_RETAINED_VALID_(295|329|330|331|332|334|346|349|350|352)'
    contents = installer.read_bytes()
    if contents.count(old) != 1:
        raise SystemExit('PAYMENT_353_RETAINED_VALID_PREIMAGE')
    installer.write_bytes(contents.replace(old, old[:-1] + b'|353)'))
    for name, digest in {
        'installer.cjs': '39c9facd8fdc08026441c248d47150f2e68d8a147891bbc24aacac31b5bb58ca',
        'fresh.cjs': 'dedeeda3f6ca3294b2628bbccd03a591959830924d0d4c91734f20db6010e865',
        'valid.cjs': '908d6ef2dbf5833894898dc4baf6e17c94dd267084eb2f5c5eb5dd7bfb033c4e',
        'payment-execution-concurrency.spec.ts': 'f5b44b9e802d970fef550ee661cb995538756835afddad12aad90c53c0693635',
        'contract-finance-owned.test-support.ts': '62f29fa9a2247aca300464c1aa57a54236d288fd3a0ebfad64dceb70cc15738d',
    }.items():
        if hashlib.sha256((stage / name).read_bytes()).hexdigest() != digest:
            raise SystemExit(f'PAYMENT_353_POSTIMAGE {name}')
    for file in stage.rglob('*'):
        if file.is_file(): file.chmod(0o644)
    raise SystemExit(0)
if options == ['--company-history-352']:
    subprocess.run([sys.executable, __file__, archive_arg, common_arg, stage_arg, '--signed-settlement-350'], check=True)
    stage = Path(stage_arg)
    plan = Path(__file__).parent
    for patch in ('expense-witness/installer-352.patch', 'payment-execution-352-fixtures.patch'):
        subprocess.run(['git', 'apply', '--unidiff-zero', '-p0' if patch.startswith('payment-') else '-p1', str((plan / patch).resolve())], cwd=stage, check=True)
    installer = stage / 'installer.cjs'
    old = b'PAYMENT_EXECUTION_ORIGINAL_RETAINED_VALID_(295|329|330|331|332|334|346|349|350)'
    contents = installer.read_bytes()
    if contents.count(old) != 1:
        raise SystemExit('PAYMENT_352_RETAINED_VALID_PREIMAGE')
    installer.write_bytes(contents.replace(old, old[:-1] + b'|352)'))
    for name, digest in {
        'installer.cjs': 'f51860f93670e10534cad3173d8a5d1e415a3e31ac0c5cf5d4355dbf8d38674a',
        'fresh.cjs': 'b2a8367928d1f9656ac3146710fe613c6b5ca7aced79736760585083c5bef2ec',
        'valid.cjs': 'a2ba2d80cb43a52baa0cf0debf02f18d8b204fa9569d5bcaeb0ead6134645f3d',
        'payment-execution-concurrency.spec.ts': 'ec78af354d1c0904ea6e7e3e87a5f92e5fa62b3fd3f27ed5875dfa6a9be3d916',
        'contract-finance-owned.test-support.ts': 'd12ddb8a4d8a898f5f33f6e166e1b7fbdc6884ebde4a0a153e0dacd6819c515c',
    }.items():
        if hashlib.sha256((stage / name).read_bytes()).hexdigest() != digest:
            raise SystemExit(f'PAYMENT_352_POSTIMAGE {name}')
    for file in stage.rglob('*'):
        if file.is_file():
            file.chmod(0o644)
    raise SystemExit(0)
modes = ([], ['--text-direct-330'], ['--payment-remainder-331'], ['--upward-archive-332'], ['--historical-settlement-334'], ['--expense-witness-346'], ['--expense-witness-349'], ['--signed-settlement-350'])
if options not in modes:
    raise SystemExit('PAYMENT_STAGE_MODE')
archive, common, stage = map(Path, (archive_arg, common_arg, stage_arg))
plan = Path(__file__).parent
pins = json.loads((archive / 'material.json').read_text())['inputs']
for name, checksum in pins.items():
    source = archive / name
    if source.is_symlink() or hashlib.sha256(source.read_bytes()).hexdigest() != checksum:
        raise SystemExit(f'PAYMENT_295_MATERIAL_PIN {name}')
    target = stage / name
    target.parent.mkdir(parents=True, exist_ok=True)
    shutil.copyfile(source, target)

installer = stage / 'installer.cjs'
expense_witness = options in modes[5:]
precision = options in modes[6:]
signed_settlement = options == ['--signed-settlement-350']
historical_settlement = options in modes[4:]
if historical_settlement:
    subprocess.run(['node', str((plan / 'stage-historical-takeover-333.cjs').resolve()),
                    str(stage.resolve()), 'historical-settlement-334'], check=True)
    if expense_witness:
        subprocess.run(['git', 'apply', '--unidiff-zero',
                        str((plan / 'expense-witness/installer.patch').resolve())], cwd=stage, check=True)
        if hashlib.sha256(installer.read_bytes()).hexdigest() != '50208a12c5ac61b396655807e87f8c86ea92db83aa2a3297c38f253735ce155d':
            raise SystemExit('PAYMENT_346_INSTALLER_PREIMAGE')
        if precision:
            subprocess.run(['git', 'apply', '--unidiff-zero',
                            str((plan / 'expense-witness/installer-349.patch').resolve())], cwd=stage, check=True)
            if hashlib.sha256(installer.read_bytes()).hexdigest() != 'a38d1424c1f096d1ed43cffbdd70f99521281a30d09bf5792261a4bbd3ff540a':
                raise SystemExit('PAYMENT_349_INSTALLER_PREIMAGE')
        if signed_settlement:
            subprocess.run(['git', 'apply', '--unidiff-zero',
                            str((plan / 'expense-witness/installer-350.patch').resolve())], cwd=stage, check=True)
            if hashlib.sha256(installer.read_bytes()).hexdigest() != '092c7fc57d3c8c9a065264cee5b0253b2b91497448198ab02ed46362be6ee2c0':
                raise SystemExit('PAYMENT_350_INSTALLER_PREIMAGE')
else:
    shutil.copyfile(common / 'installer.cjs', installer)
subprocess.run(['git', 'apply', '-p0',
                str((plan / 'payment-execution-installer.patch').resolve())], cwd=stage, check=True)
for name in ('fresh.cjs','valid.cjs','payment-execution-concurrency.spec.ts'):
    subprocess.run(['patch','--silent','--batch','--fuzz=0',str(stage/name),str(plan/(name+'.patch'))],check=True)
subprocess.run(['patch','--silent','--batch','--fuzz=0',str(stage/'payment-execution-concurrency.spec.ts'),
                str(plan/('payment-concurrency-330.patch' if options else 'payment-concurrency-320.patch'))],check=True)
if options in modes[2:]:
    support = 'contract-finance-owned.test-support.ts'
    shutil.copyfile(plan / support, stage / support)
    for name, delta, before, after in [
        ('fresh.cjs', 'payment-execution-331-fresh.cjs.patch',
         '1f5957b83f6d5326fbfac99f379f8c00e77e8ac98b5dbbcf1a876ace6e8a2231', '1694f94fb0248da07f88f7f7b76d83c64195d1fcb13379aadc321b71c6da48b0'),
        ('valid.cjs', 'payment-execution-331-valid.cjs.patch',
         '6bf94f42923a2113a5b5c9818b429fdc21e8f8d35f933661a7bf2798bd9063cf', '677fee72f86c38beab8cb47938be858aa59a648146d0fed1556bf5d9028eb6c0'),
        ('payment-execution-concurrency.spec.ts', 'payment-execution-331-payment-execution-concurrency.spec.ts.patch',
         'd487a5eb5c61992366e9c370999986c43f161c26b7fcd7c0e41278b6fcc16a50', '0cd8ebc9938760d0af40b4825cd00d23d4bcdf733df65a5cc96e7b178e20e020'),
        ('contract-finance-owned.test-support.ts', 'payment-execution-331-contract-finance-owned.test-support.ts.patch',
         'ac5534e836fce1a78b9e50523bf5edd35b751be6d18525fd7fa2af775150771d', '2c3ab7ebeedc7da20ae1a1b1c189fb3e36781b9b6fd6e69e62c59a1d00d70377'),
    ]:
        target = stage / name
        if hashlib.sha256(target.read_bytes()).hexdigest() != before:
            raise SystemExit(f'PAYMENT_331_PREIMAGE {name}')
        subprocess.run(['patch', '--silent', '--batch', '--forward', '--fuzz=0',
                        str(target), str(plan / delta)], check=True)
        if hashlib.sha256(target.read_bytes()).hexdigest() != after:
            raise SystemExit(f'PAYMENT_331_POSTIMAGE {name}')
if options in modes[3:]:
    for name, delta, before, after in [
        ('fresh.cjs', 'payment-execution-332-fresh.cjs.patch',
         '1694f94fb0248da07f88f7f7b76d83c64195d1fcb13379aadc321b71c6da48b0', 'c68867cf66ec834c5d05be44bdfe17975497d9d216a0a4b654a8dcfb9ce891cf'),
        ('valid.cjs', 'payment-execution-332-valid.cjs.patch',
         '677fee72f86c38beab8cb47938be858aa59a648146d0fed1556bf5d9028eb6c0', '213b61fbd163f4ac150f33c463419e382240cd1b78d6ed1a60f724c001a2bd2f'),
        ('payment-execution-concurrency.spec.ts', 'payment-execution-332-payment-execution-concurrency.spec.ts.patch',
         '0cd8ebc9938760d0af40b4825cd00d23d4bcdf733df65a5cc96e7b178e20e020', '60fadabef257b2eab2eb359f8add2e8c2455a1b44be09aba4bcf8d8bece1b56e'),
        ('contract-finance-owned.test-support.ts', 'payment-execution-332-contract-finance-owned.test-support.ts.patch',
         '2c3ab7ebeedc7da20ae1a1b1c189fb3e36781b9b6fd6e69e62c59a1d00d70377', 'be618a894a7aaf7f0ab007b1049a2f98f81c330f2352f01f97aeebf0bcd63cc5'),
    ]:
        target = stage / name
        if hashlib.sha256(target.read_bytes()).hexdigest() != before:
            raise SystemExit(f'PAYMENT_332_PREIMAGE {name}')
        subprocess.run(['patch', '--silent', '--batch', '--forward', '--fuzz=0',
                        str(target), str(plan / delta)], check=True)
        if hashlib.sha256(target.read_bytes()).hexdigest() != after:
            raise SystemExit(f'PAYMENT_332_POSTIMAGE {name}')
if historical_settlement:
    core = json.loads((plan / 'core-payment-334-fixtures.json').read_bytes())
    entries = (
        ('installer.cjs', '1c8fc6101879482fd323988bc19b218a5ef63b001b98c1d6146cd9186595d1cb',
         '6e6e8036a5e0af54a0ab161fdae44a01b29055173193263be1821b041cea52f1'),
        ('fresh.cjs', 'c68867cf66ec834c5d05be44bdfe17975497d9d216a0a4b654a8dcfb9ce891cf',
         'f4e7f359d1e130584e0c1832305935569162615ae9c83802eb928aef8108f45c'),
        ('valid.cjs', '213b61fbd163f4ac150f33c463419e382240cd1b78d6ed1a60f724c001a2bd2f',
         '244f4bd15389f1b7559c9f575f65c875649657e7ad4921ec6c0be853c1a5dc3a'),
        ('payment-execution-concurrency.spec.ts', '60fadabef257b2eab2eb359f8add2e8c2455a1b44be09aba4bcf8d8bece1b56e',
         'd57ee4073dd761d704cc9ab7fc2c45d38a0125653d8e3e985772c9d74abb60d9'),
        ('contract-finance-owned.test-support.ts', 'be618a894a7aaf7f0ab007b1049a2f98f81c330f2352f01f97aeebf0bcd63cc5',
         core['fixtures']['contract-finance-owned.test-support.ts']),
    )
    for name, before, after in entries:
        if expense_witness and name == 'installer.cjs':
            continue
        target = stage / name
        delta = f'payment-execution-334-{name}.patch'
        if hashlib.sha256(target.read_bytes()).hexdigest() != before:
            raise SystemExit(f'PAYMENT_334_PREIMAGE {name}')
        if delta in core['materials'] and hashlib.sha256((plan / delta).read_bytes()).hexdigest() != core['materials'][delta]:
            raise SystemExit(f'PAYMENT_334_MATERIAL {name}')
        subprocess.run(['patch', '--silent', '--batch', '--forward', '--fuzz=0',
                        str(target), str(plan / delta)], check=True)
        if hashlib.sha256(target.read_bytes()).hexdigest() != after:
            raise SystemExit(f'PAYMENT_334_POSTIMAGE {name}')

if expense_witness:
    old = b'PAYMENT_EXECUTION_ORIGINAL_RETAINED_VALID_(295|329|330|331|332)'
    contents = installer.read_bytes()
    if contents.count(old) != 1:
        raise SystemExit('PAYMENT_346_RETAINED_VALID_PREIMAGE')
    final_modes = b'|334|346'
    if precision:
        final_modes += b'|349'
    if signed_settlement:
        final_modes += b'|350'
    final_modes += b')'
    installer.write_bytes(contents.replace(old, old[:-1] + final_modes))
    subprocess.run(['git', 'apply', '-p0',
                    str((plan / 'payment-execution-346-fixtures.patch').resolve())], cwd=stage, check=True)

    for name, digest in {
        'installer.cjs': '7f9e10a584ac09252a292064013b950897cfbdb35da2fbd142759f44efb1d38f',
        'fresh.cjs': '905653234f6bfde440594050d1bb13d514d710337c21d7a093b7937a6d42534a',
        'valid.cjs': 'c2294fb345d4b43024cb08231ddc529d6660eb2946fa792be8eda4aba52ecfa1',
        'payment-execution-concurrency.spec.ts': '56d1cb18351ea8d9fbe36a33bc3542f20f8ac174ba212d15960f304b56941235',
        'contract-finance-owned.test-support.ts': 'e2afc9fe3da2262eee0c2cb3d13c113eff125c24fda9f959eb09949639ffa8ff',
    }.items():
        if precision and name == 'installer.cjs':
            continue
        if hashlib.sha256((stage / name).read_bytes()).hexdigest() != digest:
            raise SystemExit(f'PAYMENT_346_POSTIMAGE {name}')

if precision:
    subprocess.run(['git', 'apply', '-p0',
                    str((plan / 'payment-execution-349-fixtures.patch').resolve())], cwd=stage, check=True)
    for name, digest in {
        'installer.cjs': 'c330c490d5659ff6a9f785f844d4317d7f3d61a76598ab3920bb8bcaf7c5ff89',
        'fresh.cjs': 'e012450b438a72878451249284ffc6f4ab8c845456365412bcdaf39068bd0909',
        'valid.cjs': 'f0074c37cc2e85d2c99df33709d980446141056e89d44bd5254dcecc1fcabffa',
        'payment-execution-concurrency.spec.ts': '34123b38d07507b6a589980877144bc7c08a14195d118c0a4de17f728da3baa2',
        'contract-finance-owned.test-support.ts': 'fc17a8068503366316ef5cba8c86e376d2b8ddb88dd5cf82237e80d2b9229e39',
    }.items():
        if signed_settlement and name == 'installer.cjs':
            continue
        if hashlib.sha256((stage / name).read_bytes()).hexdigest() != digest:
            raise SystemExit(f'PAYMENT_349_POSTIMAGE {name}')

if signed_settlement:
    subprocess.run(['git', 'apply', '--unidiff-zero', '-p0',
                    str((plan / 'payment-execution-350-fixtures.patch').resolve()),
                    str((plan / 'core-payment-350-ledger.patch').resolve())], cwd=stage, check=True)
    for name, digest in {
        'installer.cjs': '485b3c7ed1191d6e88c93545c1937dd65726b76f573039ba765d46a1341b458a',
        'fresh.cjs': '16b69dc37f2f0792c1b6ae9e31333ee0e70bb9c1d5fb606675d7de11ac7e2a74',
        'valid.cjs': 'bd4f0cee52a630fd2ff9358582ea1bb2ad04c05b79ec076ec5f9cd800d940559',
        'payment-execution-concurrency.spec.ts': 'd4422a89e7a95046b27ef66318f536072590854d3d18bad4cb1607f50c81c610',
        'contract-finance-owned.test-support.ts': '87bb2cae10d3cb927c5e2f32c624f57c53e992949bf8ea7efe357cd989c28e7e',
    }.items():
        if hashlib.sha256((stage / name).read_bytes()).hexdigest() != digest:
            raise SystemExit(f'PAYMENT_350_POSTIMAGE {name}')

for file in stage.rglob('*'):
    if file.is_file():
        file.chmod(0o644)
