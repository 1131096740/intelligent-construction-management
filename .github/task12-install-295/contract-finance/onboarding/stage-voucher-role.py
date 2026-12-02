from pathlib import Path
import re
import subprocess
import sys

installer = Path(sys.argv[1])
plan = Path(__file__).resolve().parent
role_patch, marker, entry = (plan / 'installer-onboarding.patch').read_bytes().rpartition(b'\n@@ -1388,3 ')
if not marker or entry.count(b'module.exports.withInstalled295Onboarding') != 1:
    raise ValueError('ONBOARDING_354_PATCH_ENTRY')

# The original role patch supplies the HBA, error markers and business callbacks.
# The caller and the 262 role boundary now come from the dual-identity installer.
parts = re.split(rb'(?m)(?=^@@ )', role_patch)
hunks = {int(re.match(rb'@@ -(\d+),', hunk)[1]): hunk for hunk in parts[1:]}
if set(hunks) != {228, 261, 268, 307, 346, 373, 430, 890, 988}:
    raise ValueError('ONBOARDING_354_PATCH_SCOPE')
base_patch = parts[0] + b''.join(hunks[start] for start in (228, 261, 268, 346, 373, 890))
catalog = b'jsonSql(multi.catalogSql)'
if base_patch.count(catalog) != 1:
    raise ValueError('ONBOARDING_354_CATALOG_ANCHOR')
base_patch = base_patch.replace(catalog, b'jsonSql(fundCatalogs?.multi??multi.catalogSql)')
subprocess.run(['patch', '--batch', '--forward', '--fuzz=0', '--silent', str(installer)],
               input=base_patch + b'\n', check=True)
text = installer.read_text()


def replace(before, after):
    global text
    if text.count(before) != 1:
        raise ValueError('ONBOARDING_354_ROLE_ANCHOR')
    text = text.replace(before, after, 1)


before = "['owner','runtime','observer',...(separateOwner?['admin']:[])]"
replace(before, before[:-1] + ",...(onboarding?['onboarding']:[])]")
replace('fromHistory, archiveSourceTree, receipt);', 'fromHistory, archiveSourceTree, receipt,onboarding);')
replace('fromHistory,archiveSourceTree,receipt){', 'fromHistory,archiveSourceTree,receipt,onboarding){')
phase = "phase:async name=>enter('VOUCHER_354_'+name.toUpperCase())"
replace(phase, """phase:async name=>{
      enter('VOUCHER_354_'+name.toUpperCase());
      if(onboarding&&name==='archive'){
        const fixture=require('./task12-onboarding-role-fixture.cjs');
        migration.onboardingBaseline=await jsonSql(fixture.selectCatalogSql);
        fixture.verifyBaseline(migration.onboardingBaseline);
        receipt.onboardingSelectBaseline={tables:migration.onboardingBaseline.length,sha256:hash(JSON.stringify(migration.onboardingBaseline))};
      }
    }""")
replace('return {fixtureRoles:resource.voucherShardFixtureRoles(',
        'return {onboardingBaseline:migration.onboardingBaseline,fixtureRoles:resource.voucherShardFixtureRoles(')
replace("""await sql(fixture.renderOriginalSetup(database,credentials.onboarding,history.onboardingBaseline,
                await jsonSql(fixture.selectCatalogSql)));""", """const setup=fixture.renderOriginalSetup(database,credentials.onboarding,history.onboardingBaseline,
                await jsonSql(fixture.selectCatalogSql));
              const login=`CREATE ROLE onboarding_runtime LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT PASSWORD '${credentials.onboarding}';`;
              const reader='CREATE ROLE onboarding_backup_reader NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;';
              need(setup.split(login).length===2&&setup.split(reader).length===2,'ONBOARDING_FIXED_ROLE_SOURCE');
              history.fixtureRoles.create('onboarding',credentials.onboarding);
              history.fixtureRoles.create('onboarding-reader');
              await sql(setup.replace(login,'').replace(reader,''));""")
installer.write_text(text)
