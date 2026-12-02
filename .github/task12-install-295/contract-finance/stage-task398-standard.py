import hashlib
import json
import subprocess
import sys
from pathlib import Path

if len(sys.argv) not in (4,5) or (len(sys.argv)==5 and sys.argv[4]!='--voucher-354'):
    raise SystemExit('TASK398_STANDARD_STAGE_MODE')
archive, workspace, work = map(Path, sys.argv[1:4])
candidate354 = len(sys.argv)==5
pins = json.loads((archive / 'fixed-overlay-pins.json').read_text())
names = [
    'services/api/src/database/task16-shared-standard.http.pg.spec.ts',
    'services/api/src/database/task398-owned-database.test-support.ts',
    'services/api/src/database/task398-voucher281.test-support.ts',
    'services/api/prisma/run-task398-shared-standard-local.cjs',
    'services/api/prisma/contract-bank-runtime-fixture.cjs',
    'services/api/prisma/task398-owned-280-business-read-baseline.json',
]


def verify(data, expected, name):
    if hashlib.sha256(data).hexdigest() != expected:
        raise SystemExit(f'TASK398_STANDARD_FIXED_PIN {name}')


for name in names:
    source = workspace / name
    result = work / name
    result.parent.mkdir(parents=True, exist_ok=True)
    pin = pins[name]
    if 'verbatim' in pin:
        if source.exists():
            raise SystemExit(f'TASK398_STANDARD_UNEXPECTED_FILE {name}')
        data = (archive / source.name).read_bytes()
        verify(data, pin['verbatim'], name)
        result.write_bytes(data)
        continue
    data = source.read_bytes()
    if candidate354 and name == 'services/api/src/database/task16-shared-standard.http.pg.spec.ts':
        delta=Path(__file__).with_name('task398-standard-354.fixture.patch')
        verify(data,'72e00a1f8dacede7206337759df459b895e2b416824dd17575178e9baa3035e4',name)
        verify(delta.read_bytes(),'2de2ff2f3593ff3bfe6e4526931f0c11642a2b8b5df4302c53368fb54d2e4ff0',delta.name)
        result.write_bytes(data)
        subprocess.run(['patch','--batch','--forward','--fuzz=0','--silent',str(result),str(delta)],check=True)
        verify(result.read_bytes(),'bff71e655901f704fd531b7d8e6ff68813bb0578d733aeb1e7f0015bb580dab2',name)
        continue
    delta = archive / (source.name + '.patch')
    verify(data, pin['base'], name)
    verify(delta.read_bytes(), pin['patch'], delta.name)
    result.write_bytes(data)
    subprocess.run(['patch', '--batch', '--forward', '--fuzz=0', '--silent', str(result), str(delta)], check=True)
    verify(result.read_bytes(), pin['result'], name)

runner = work / names[3]
delta = Path(__file__).with_name('task398-standard-295.patch')
subprocess.run(['patch', '--batch', '--forward', '--fuzz=0', '--silent', str(runner), str(delta)], check=True)
for name in names:
    (work / name).chmod(0o644)
    print(name)
